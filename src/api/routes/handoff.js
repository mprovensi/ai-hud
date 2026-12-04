// POST /api/handoff: gera `# Handoff` de uma sessão e inicia/assume na mesma IA, Cross-IA ou em outra máquina online
// (inclusive quando o PC de origem está offline, usando o último contexto salvo em cache no Hub).
const { inheritSessionMeta } = require('../../actions/handoff');
const { buildHandoffPrompt } = require('../../core/handoff');
const { isSecretPath } = require('../../core/path-guard');
const { isLoopback } = require('../auth');
const { createCwdAuthorizer, detectPathPlatform } = require('../cwd-auth');

function isRemoteRequest(req, body) {
  if (body && body.remote === true) return true;
  const addr = req && req.socket && req.socket.remoteAddress;
  if (!isLoopback(addr)) return true;
  const headers = (req && req.headers) || {};
  if (headers['x-forwarded-for'] || headers['x-forwarded-host'] || headers['tailscale-user-login']) return true;
  return false;
}

function normalizeFilesMap(files) {
  const out = {};
  if (!files) return out;
  if (Array.isArray(files)) {
    for (const item of files.slice(0, 25)) {
      if (Array.isArray(item) && item[0]) out[String(item[0])] = Number(item[1]) || 1;
      else if (typeof item === 'string' && item) out[item] = 1;
    }
    return out;
  }
  if (typeof files === 'object') {
    for (const [k, v] of Object.entries(files).slice(0, 25)) {
      if (k) out[String(k)] = Number(v) || 1;
    }
  }
  return out;
}

function normalizeSourceSession(raw, { targetCwd = '', sourceMachine = '', peerOffline = false } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const history = Array.isArray(raw.history)
    ? raw.history
        .filter((m) => m && (m.role === 'user' || m.role === 'assistant'))
        .slice(-20)
        .map((m) => ({
          role: m.role,
          content: String(m.content || '').slice(0, 4000),
          at: m.at || 0,
        }))
    : [];
  const models = Array.isArray(raw.models)
    ? raw.models.slice(0, 6).map(String)
    : (raw.models instanceof Set ? [...raw.models].slice(0, 6).map(String) : (raw.model ? [String(raw.model)] : []));
  return {
    id: String(raw.id || 'offline-session'),
    tool: String(raw.tool || 'Claude Code'),
    project: String(raw.project || 'projeto'),
    cwd: String(targetCwd || '').trim(),
    title: String(raw.title || raw.firstPrompt || '').slice(0, 600),
    firstPrompt: String(raw.firstPrompt || raw.title || '').slice(0, 600),
    models,
    context: Number(raw.context) || 0,
    contextWindow: Number(raw.contextWindow) || 0,
    prompts: Number(raw.prompts) || 0,
    lastPrompt: String(raw.lastPrompt || '').slice(0, 1200),
    lastReply: String(raw.lastReply || '').slice(0, 2500),
    testRun: raw.testRun || null,
    files: normalizeFilesMap(raw.files),
    history,
    sharedSession: raw.sharedSession || null,
    sourceMachine: String(sourceMachine || raw.sourceMachine || '').trim(),
    peerOffline: Boolean(peerOffline || raw.peerOffline),
  };
}

function normCwdMatch(p) {
  return String(p || '').trim().replace(/^\\\\\?\\/, '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function resolveTargetCwdFromWorkspace({ workspace, sourceSession, targetMachine, sourceMachine }) {
  if (!workspace || typeof workspace.getIndex !== 'function' || !targetMachine) return '';
  try {
    const idx = workspace.getIndex();
    const entities = (idx && Array.isArray(idx.entities)) ? idx.entities : [];
    const srcCwd = normCwdMatch(sourceSession && sourceSession.cwd);
    const srcProj = String((sourceSession && sourceSession.project) || '').trim().toLowerCase();
    const srcMach = String(sourceMachine || '').trim().toLowerCase();
    const tgtMach = String(targetMachine || '').trim().toLowerCase();

    let best = null;
    for (const ent of entities) {
      const bindings = Array.isArray(ent.projectBindings) ? ent.projectBindings : [];
      const targetBinding = bindings.find((b) => String(b.machine || '').trim().toLowerCase() === tgtMach && b.cwd);
      if (!targetBinding) continue;
      let score = 0;
      if (srcCwd) {
        for (const b of bindings) {
          const bc = normCwdMatch(b.cwd);
          if (!bc) continue;
          if (srcCwd === bc || srcCwd.startsWith(`${bc}/`)) {
            const sameSrcMach = srcMach && String(b.machine || '').trim().toLowerCase() === srcMach;
            score = Math.max(score, (sameSrcMach ? 1000 : 500) + (srcCwd === bc ? 200 : 0) + bc.length);
          }
        }
      }
      if (!score && srcProj && srcProj !== '—') {
        const title = String(ent.title || '').trim().toLowerCase();
        const id = String(ent.id || '').trim().toLowerCase();
        if (title === srcProj || id === srcProj) score = 200;
        else {
          for (const b of bindings) {
            const seg = normCwdMatch(b.cwd).split('/').pop() || '';
            if (seg === srcProj) score = Math.max(score, 150);
          }
        }
      }
      if (score > 0 && (!best || score > best.score)) {
        best = { cwd: targetBinding.cwd, score };
      }
    }
    return best ? best.cwd : '';
  } catch {
    return '';
  }
}

module.exports = ({ handoff, peers, peerSessionCache, collector, detail, workspace, sessionMeta, machineName, dataDir, config, json, text }) => {
  const checkAuthorizedCwd = createCwdAuthorizer({ dataDir, config, collector });

  function validateLocalTargetCwd({ cleanCwd, tool, isRemote }) {
    if (tool === 'Ollama' || !cleanCwd) return { ok: true };
    if (isSecretPath(cleanCwd)) {
      return { ok: false, status: 403, reason: 'Pasta sensível bloqueada pela política de segurança.' };
    }
    if (config && config.strictRemoteCwd && isRemote) {
      const check = checkAuthorizedCwd(cleanCwd);
      if (!check.ok) return { ok: false, status: 403, reason: check.reason };
    }
    return { ok: true };
  }

  return [
    { method: 'POST', path: '/api/handoff', json: true, handler: async ({ req, res, url, body }) => {
      const isRemote = isRemoteRequest(req, body);
      const isLocalOnly = url.searchParams.get('local') === '1';
      const targetMachine = String(body.targetMachine || '').trim();
      const rawTargetCwd = String(body.targetCwd || '').trim();

      // 1. Execução local de takeover vindo de outra máquina (payload `sourceSession`)
      if (body.sourceSession && typeof body.sourceSession === 'object' && (isLocalOnly || !targetMachine || targetMachine === machineName)) {
        const rawTool = String(body.targetTool || body.sourceSession.tool || '').trim();
        const tool = rawTool === 'Antigravity' ? 'Gemini' : rawTool;
        const cleanCwd = tool === 'Ollama' ? '' : rawTargetCwd;
        const cwdCheck = validateLocalTargetCwd({ cleanCwd, tool, isRemote });
        if (!cwdCheck.ok) return text(res, cwdCheck.status, cwdCheck.reason);

        const synthetic = normalizeSourceSession(body.sourceSession, {
          targetCwd: cleanCwd,
          sourceMachine: body.sourceSession.sourceMachine || '',
          peerOffline: Boolean(body.sourceSession.peerOffline),
        });
        const cur = collector.current();
        const knownIds = (cur && Array.isArray(cur.sessions)) ? cur.sessions.map((x) => x.id) : [];
        const r = await handoff({
          session: synthetic,
          targetTool: tool,
          targetModel: body.targetModel,
          note: body.note,
          cardTitle: body.cardTitle || '',
          docRef: body.docRef || '',
          knownIds,
        });
        if (r.status === 200) collector.poke();
        return typeof r.body === 'string'
          ? text(res, r.status, r.body)
          : json(res, { ...r.body, machine: machineName, takenOverFrom: synthetic.sourceMachine || undefined }, r.status);
      }

      const id = String(body.id || '').trim();
      if (!id) return text(res, 400, 'sessão inválida');
      const remote = peers.byId(id);
      const sourceMachine = remote ? remote.peer.name : machineName;
      const isCrossMachine = !isLocalOnly && Boolean(targetMachine) && targetMachine !== sourceMachine;

      // 2. Takeover entre máquinas (inclusive com máquina de origem offline)
      if (isCrossMachine) {
        let sourceData = null;
        let peerOffline = false;

        if (remote) {
          const alreadyOffline = typeof peers.isOffline === 'function' && peers.isOffline(remote.peer);
          if (!alreadyOffline) {
            try {
              const liveRes = await peers.forward(remote.peer, 'GET', `/api/session?id=${encodeURIComponent(remote.rid)}`, null, 3500);
              if (liveRes.status === 200 && liveRes.json) {
                sourceData = { ...liveRes.json, id, machine: remote.peer.name };
                if (peerSessionCache && typeof peerSessionCache.remember === 'function') {
                  peerSessionCache.remember(id, sourceData);
                }
              } else if (!liveRes.status || liveRes.status >= 500) {
                peerOffline = true;
              }
            } catch {
              peerOffline = true;
            }
          } else {
            peerOffline = true;
          }
          if (!sourceData) {
            const cachedDetail = peerSessionCache && typeof peerSessionCache.get === 'function' ? peerSessionCache.get(id) : null;
            const cachedCard = typeof peers.findCachedSession === 'function' ? peers.findCachedSession(id) : null;
            if (cachedDetail || cachedCard) {
              sourceData = { ...(cachedCard || {}), ...(cachedDetail || {}), id, machine: remote.peer.name };
            }
          }
        } else {
          const localSess = collector.find((x) => !x.subagent && (x.id === id || x.id.endsWith('-' + id)));
          if (localSess) {
            sourceData = typeof detail === 'function' ? detail(localSess, Date.now()) : localSess;
          }
        }

        if (!sourceData) {
          return text(res, 404, 'sessão não encontrada em cache para assumir em outra máquina');
        }

        const rawTool = String(body.targetTool || sourceData.tool || 'Claude Code').trim();
        const tool = rawTool === 'Antigravity' ? 'Gemini' : rawTool;
        let resolvedCwd = tool === 'Ollama' ? '' : rawTargetCwd;
        if (!resolvedCwd && tool !== 'Ollama') {
          resolvedCwd = resolveTargetCwdFromWorkspace({
            workspace,
            sourceSession: sourceData,
            targetMachine,
            sourceMachine,
          });
        }
        if (!resolvedCwd && tool !== 'Ollama' && sourceData.cwd && targetMachine === machineName) {
          const srcPlat = detectPathPlatform(sourceData.cwd);
          const localIsWin = process.platform === 'win32';
          if ((srcPlat === 'win32' && localIsWin) || (srcPlat === 'posix' && !localIsWin)) {
            resolvedCwd = sourceData.cwd;
          }
        }

        const compactSource = normalizeSourceSession(sourceData, {
          targetCwd: resolvedCwd,
          sourceMachine,
          peerOffline,
        });

        // 2a. Destino é esta própria máquina (Hub)
        if (targetMachine === machineName) {
          const cwdCheck = validateLocalTargetCwd({ cleanCwd: resolvedCwd, tool, isRemote });
          if (!cwdCheck.ok) return text(res, cwdCheck.status, cwdCheck.reason);

          const cur = collector.current();
          const knownIds = (cur && Array.isArray(cur.sessions)) ? cur.sessions.map((x) => x.id) : [];
          const r = await handoff({
            session: compactSource,
            targetTool: tool,
            targetModel: body.targetModel,
            note: body.note,
            cardTitle: body.cardTitle || '',
            docRef: body.docRef || '',
            knownIds,
          });
          if (r.status === 200) {
            const newId = r.body && r.body.id ? String(r.body.id) : '';
            if (newId) inheritSessionMeta(sessionMeta, id, newId);
            collector.poke();
          }
          return typeof r.body === 'string'
            ? text(res, r.status, r.body)
            : json(res, { ...r.body, machine: machineName, takenOverFrom: sourceMachine }, r.status);
        }

        // 2b. Destino é outro peer online
        const targetPeer = peers.list.find((p) => p.name === targetMachine);
        if (!targetPeer) return text(res, 404, `máquina "${targetMachine}" não encontrada`);
        try {
          let r = await peers.forward(targetPeer, 'POST', '/api/handoff?local=1', {
            sourceSession: compactSource,
            targetTool: tool,
            targetModel: body.targetModel,
            targetCwd: resolvedCwd,
            note: body.note,
            cardTitle: body.cardTitle || '',
            docRef: body.docRef || '',
            remote: isRemote,
          });
          // Fallback para peers antigos sem suporte a `sourceSession` em /api/handoff
          if ((r.status === 400 || r.status === 404) && !r.json) {
            const fallbackPrompt = buildHandoffPrompt({
              filePath: '',
              session: compactSource,
              note: body.note || '',
              targetTool: tool,
              sourceMachine,
              peerOffline,
              cardTitle: body.cardTitle || '',
              docRef: body.docRef || '',
            });
            r = await peers.forward(targetPeer, 'POST', '/api/new?local=1', {
              tool,
              model: body.targetModel,
              cwd: resolvedCwd,
              prompt: fallbackPrompt,
              remote: isRemote,
            });
          }
          if (r.status !== 200 || !r.json) return text(res, r.status || 502, r.text || `${targetPeer.name} não respondeu`);
          collector.poke();
          if (typeof peers.poll === 'function') peers.poll(targetPeer).then((changed) => { if (changed) collector.poke(); }).catch(() => {});
          const prefixed = r.json.id ? `m${targetPeer.i}:${r.json.id}` : null;
          if (prefixed) inheritSessionMeta(sessionMeta, id, prefixed);
          return json(res, { ...r.json, id: prefixed, machine: targetPeer.name, takenOverFrom: sourceMachine });
        } catch {
          return text(res, 502, `${targetPeer.name} não respondeu`);
        }
      }

      // 3. Handoff na mesma máquina (comportamento original preservado)
      if (remote) {
        try {
          const r = await peers.forward(remote.peer, 'POST', '/api/handoff', {
            id: remote.rid,
            targetTool: body.targetTool,
            targetModel: body.targetModel,
            note: body.note,
            cardTitle: body.cardTitle || '',
            docRef: body.docRef || '',
          });
          if (r.status !== 200 || !r.json) return text(res, r.status || 502, r.text || `${remote.peer.name} não respondeu`);
          collector.poke();
          if (typeof peers.poll === 'function') peers.poll(remote.peer).then((changed) => { if (changed) collector.poke(); }).catch(() => {});
          const prefixed = r.json.id ? `m${remote.peer.i}:${r.json.id}` : null;
          if (prefixed) inheritSessionMeta(sessionMeta, id, prefixed);
          return json(res, { ...r.json, id: prefixed, machine: remote.peer.name });
        } catch {
          return text(res, 502, `${remote.peer.name} não respondeu`);
        }
      }
      const cur = collector.current();
      const s = collector.find((x) => x.id === id && !x.subagent);
      if (!s) return text(res, 404, 'sessão não encontrada');
      const knownIds = (cur && Array.isArray(cur.sessions)) ? cur.sessions.map((x) => x.id) : [];
      const r = await handoff({
        session: s,
        targetTool: body.targetTool,
        targetModel: body.targetModel,
        note: body.note,
        cardTitle: body.cardTitle || '',
        docRef: body.docRef || '',
        knownIds,
      });
      if (r.status === 200) collector.poke();
      return typeof r.body === 'string'
        ? text(res, r.status, r.body)
        : json(res, { ...r.body, machine: machineName }, r.status);
    } },
  ];
};
