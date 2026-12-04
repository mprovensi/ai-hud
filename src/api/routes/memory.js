// Rotas REST da Base de Memória Compartilhada por Projeto e Dreaming (/api/memory/*).
const { createCwdAuthorizer } = require('../cwd-auth');
const { resolveWorkspaceRoot } = require('../../infra/workspace-paths');
const { readWorkspaceJson } = require('../../collect/workspace');
const { readProjectMemory, listAllProjectMemories, collectMemorySessions, readDreamUsageLog } = require('../../collect/memory');

module.exports = ({ dataDir, config, collector, memory, peers, machineName, relay, json, text }) => {
  const wsRoot = () => resolveWorkspaceRoot(dataDir, config);
  const checkAuthorizedCwd = createCwdAuthorizer({ dataDir, config, collector });

  function findTargetPeer(url, machine) {
    if (url.searchParams.get('local') === '1') return null;
    const clean = String(machine || '').trim();
    if (!clean || !machineName || clean === machineName) return null;
    if (!peers || !Array.isArray(peers.list)) return null;
    return peers.list.find((p) => p.name === clean) || null;
  }

  function authorizeMemoryRequest(cwd, mode) {
    const cleanCwd = String(cwd || '').trim();
    const cleanMode = String(mode || '').trim();
    if (cleanMode === 'in-repo' && !cleanCwd) {
      return { ok: false, status: 400, reason: 'Informe cwd autorizado para o modo in-repo.' };
    }
    if (!cleanCwd) return { ok: true };
    const chk = checkAuthorizedCwd(cleanCwd);
    return chk.ok ? { ok: true } : { ok: false, status: 403, reason: chk.reason };
  }

  return [
    { method: 'GET', path: '/api/memory', handler: async ({ res, url }) => {
      const project = (url.searchParams.get('project') || '').trim();
      const cwd = (url.searchParams.get('cwd') || '').trim();
      const mode = (url.searchParams.get('mode') || '').trim();
      const machine = (url.searchParams.get('machine') || '').trim();
      const sessions = collectMemorySessions(collector);
      if (!project && !cwd) {
        const ws = readWorkspaceJson(wsRoot());
        return json(res, {
          projects: listAllProjectMemories({ workspaceRoot: wsRoot(), sessions, workspaceEntities: ws.entities }),
          schedule: (config && config.dream && config.dream.schedule) || { enabled: false, hour: 3, workspaceOnly: true },
          usage: readDreamUsageLog(wsRoot()),
        });
      }
      const peer = findTargetPeer(url, machine);
      if (peer) {
        const q = new URLSearchParams({ local: '1' });
        if (project) q.set('project', project);
        if (cwd) q.set('cwd', cwd);
        if (mode) q.set('mode', mode);
        try {
          const r = await peers.forward(peer, 'GET', `/api/memory?${q.toString()}`);
          if (r && r.status === 200 && r.json) {
            return json(res, { ...r.json, machine: peer.name });
          }
          if (r && r.status && r.status < 500) {
            return text(res, r.status, r.text || 'falha ao ler memória no peer');
          }
        } catch {}
        // Peer offline: fallback somente leitura para o espelho workspace-hub local se o cwd for autorizado
        const authFallback = authorizeMemoryRequest(cwd, 'workspace-hub');
        if (!authFallback.ok) return text(res, authFallback.status, authFallback.reason);
        const hubMem = readProjectMemory({ workspaceRoot: wsRoot(), project, cwd, mode: 'workspace-hub', sessions });
        return json(res, { ...hubMem, offlineFallback: true, machine: peer.name });
      }
      const auth = authorizeMemoryRequest(cwd, mode);
      if (!auth.ok) return text(res, auth.status, auth.reason);
      return json(res, readProjectMemory({ workspaceRoot: wsRoot(), project, cwd, mode, sessions }));
    } },

    { method: 'PUT', path: '/api/memory/file', json: true, maxBytes: 512 * 1024, handler: async ({ res, url, body }) => {
      const peer = findTargetPeer(url, body && body.machine);
      if (peer && relay) {
        return relay(res, peers.forward(peer, 'PUT', '/api/memory/file?local=1', {
          project: body.project,
          cwd: body.cwd,
          mode: body.mode,
          file: body.file,
          content: body.content,
          baseHash: body.baseHash || '',
        }));
      }
      const auth = authorizeMemoryRequest(body.cwd, body.mode);
      if (!auth.ok) return text(res, auth.status, auth.reason);
      const r = memory.saveMemoryFile({
        project: body.project,
        cwd: body.cwd,
        mode: body.mode,
        file: body.file,
        content: body.content,
        baseHash: body.baseHash || '',
      });
      return typeof r.body === 'string' ? text(res, r.status, r.body) : json(res, r.body, r.status);
    } },

    { method: 'POST', path: '/api/memory/dream', json: true, maxBytes: 64 * 1024, handler: async ({ res, url, body }) => {
      const peer = findTargetPeer(url, body && body.machine);
      if (peer && relay) {
        return relay(res, peers.forward(peer, 'POST', '/api/memory/dream?local=1', {
          project: body.project,
          cwd: body.cwd,
          mode: body.mode,
          engine: body.engine,
          model: body.model,
          dryRun: !!body.dryRun,
          force: !!body.force,
          ignoreQuota: body.ignoreQuota === true,
        }, 120000));
      }
      const auth = authorizeMemoryRequest(body.cwd, body.mode);
      if (!auth.ok) return text(res, auth.status, auth.reason);
      const r = await memory.dream({
        project: body.project,
        cwd: body.cwd,
        mode: body.mode,
        engine: body.engine,
        model: body.model,
        dryRun: !!body.dryRun,
        force: !!body.force,
        ignoreQuota: body.ignoreQuota === true,
      });
      return typeof r.body === 'string' ? text(res, r.status, r.body) : json(res, r.body, r.status);
    } },

    { method: 'POST', path: '/api/memory/refresh-state', json: true, maxBytes: 16 * 1024, handler: async ({ res, url, body }) => {
      const peer = findTargetPeer(url, body && body.machine);
      if (peer && relay) {
        return relay(res, peers.forward(peer, 'POST', '/api/memory/refresh-state?local=1', {
          project: body.project,
          cwd: body.cwd,
          mode: body.mode,
        }));
      }
      const auth = authorizeMemoryRequest(body.cwd, body.mode);
      if (!auth.ok) return text(res, auth.status, auth.reason);
      if (typeof memory.refreshStateZeroLlm !== 'function') {
        return text(res, 501, 'Atualização 0-LLM indisponível.');
      }
      const r = await memory.refreshStateZeroLlm({
        project: body.project,
        cwd: body.cwd,
        mode: body.mode,
      });
      return typeof r.body === 'string' ? text(res, r.status, r.body) : json(res, r.body, r.status);
    } },

    { method: 'POST', path: '/api/memory/undo', json: true, handler: async ({ res, url, body }) => {
      const peer = findTargetPeer(url, body && body.machine);
      if (peer && relay) {
        return relay(res, peers.forward(peer, 'POST', '/api/memory/undo?local=1', {
          project: body.project,
          cwd: body.cwd,
          mode: body.mode,
        }));
      }
      const auth = authorizeMemoryRequest(body.cwd, body.mode);
      if (!auth.ok) return text(res, auth.status, auth.reason);
      const r = memory.undoDream({ project: body.project, cwd: body.cwd, mode: body.mode });
      return typeof r.body === 'string' ? text(res, r.status, r.body) : json(res, r.body, r.status);
    } },

    { method: 'POST', path: '/api/memory/bridges', json: true, handler: async ({ res, url, body }) => {
      const peer = findTargetPeer(url, body && body.machine);
      if (peer && relay) {
        return relay(res, peers.forward(peer, 'POST', '/api/memory/bridges?local=1', {
          project: body.project,
          cwd: body.cwd,
          mode: body.mode,
        }));
      }
      const auth = authorizeMemoryRequest(body.cwd, body.mode || 'in-repo');
      if (!auth.ok) return text(res, auth.status, auth.reason);
      const r = memory.installBridges({ project: body.project, cwd: body.cwd, mode: body.mode });
      return typeof r.body === 'string' ? text(res, r.status, r.body) : json(res, r.body, r.status);
    } },
  ];
};
