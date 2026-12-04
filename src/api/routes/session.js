// GET /api/session?id=: detalhe de uma sessão (deste PC ou repassado ao PC dono).
// Se `id` for uma sessão antiga já assumida por outra IA na mesma sessão compartilhada, resolve automaticamente para o driver ativo.
// Quando o PC dono está offline, devolve o último estado em cache (com `peerOffline: true`) para leitura e takeover em outra máquina.
function buildOfflineFallback({ id, peerName, cachedDetail, cachedCard, reason }) {
  const base = cachedDetail || cachedCard;
  if (!base) return null;
  const card = cachedCard || {};
  const det = cachedDetail || {};
  const tool = det.tool || card.tool || '';
  const lastPrompt = det.lastPrompt || card.lastPrompt || '';
  const lastReply = det.lastReply || card.lastReply || '';
  let history = Array.isArray(det.history) && det.history.length ? det.history : null;
  if (!history && (lastPrompt || lastReply)) {
    history = [];
    if (lastPrompt) history.push({ role: 'user', content: lastPrompt, at: det.end || card.end || 0, tool });
    if (lastReply) history.push({ role: 'assistant', content: lastReply, at: det.lastReplyAt || card.lastReplyAt || det.end || card.end || 0, tool });
  }
  const models = Array.isArray(det.models) && det.models.length
    ? det.models
    : (card.model ? [card.model] : []);
  return {
    tool,
    id: det.id || card.id || id,
    machine: peerName,
    where: det.where || card.where || '',
    project: det.project || card.project || '—',
    cwd: det.cwd || card.cwd || '',
    title: det.title || card.title || '',
    models,
    start: det.start || card.start || 0,
    end: det.end || card.end || 0,
    completedAt: det.completedAt || card.completedAt || 0,
    state: 'closed',
    now: Date.now(),
    input: det.input || 0,
    output: det.output || 0,
    cacheRead: det.cacheRead || 0,
    cacheWrite: det.cacheWrite || 0,
    context: det.context ?? card.context ?? 0,
    contextWindow: det.contextWindow ?? card.contextWindow ?? 0,
    prompts: det.prompts ?? card.prompts ?? 0,
    toolCalls: det.toolCalls || 0,
    lastTool: det.lastTool || card.lastTool || '',
    tools: Array.isArray(det.tools) ? det.tools : [],
    files: Array.isArray(det.files) ? det.files : [],
    lastPrompt,
    lastReply,
    lastReplyAt: det.lastReplyAt || card.lastReplyAt || 0,
    testRun: det.testRun || null,
    history,
    ...(det.sharedSession ? { sharedSession: det.sharedSession } : {}),
    ...(Array.isArray(det.handoffChain) && det.handoffChain.length
      ? { handoffChain: det.handoffChain }
      : (Array.isArray(card.handoffChain) && card.handoffChain.length ? { handoffChain: card.handoffChain } : {})),
    key: '',
    listening: false,
    queued: null,
    permission: null,
    canStop: false,
    canFocus: false,
    peerOffline: true,
    offlineReason: reason || `${peerName} não respondeu`,
    cachedAt: det.cachedAt || card.cachedAt || det.end || card.end || 0,
  };
}

module.exports = ({ collector, peers, peerSessionCache, detail, resolveActiveSession, sessionMeta, running, machineName, json, text, send }) => {
  const withMeta = (id, obj) => {
    const m = sessionMeta && sessionMeta.get(id);
    return m ? { ...obj, pinned: !!m.pinned, alias: m.alias || '', group: m.group || '' } : obj;
  };
  return [
    { path: '/api/session', handler: ({ res, url }) => {
      const id = url.searchParams.get('id') || '';
      const remote = peers.byId(id);
      if (remote) {
        const respondOffline = (reason, status = 502) => {
          const cachedDetail = peerSessionCache && typeof peerSessionCache.get === 'function' ? peerSessionCache.get(id) : null;
          const cachedCard = typeof peers.findCachedSession === 'function' ? peers.findCachedSession(id) : null;
          const fallback = buildOfflineFallback({
            id,
            peerName: remote.peer.name,
            cachedDetail,
            cachedCard,
            reason,
          });
          if (fallback) return json(res, withMeta(fallback.id, fallback));
          return text(res, status, reason || `${remote.peer.name} não respondeu`);
        };
        return peers.forward(remote.peer, 'GET', `/api/session?id=${encodeURIComponent(remote.rid)}`).then((r) => {
          if (r.status === 200 && r.json) {
            const canonicalId = r.json.id ? `m${remote.peer.i}:${r.json.id}` : id;
            const payload = withMeta(canonicalId, { ...r.json, id: canonicalId, machine: remote.peer.name });
            if (peerSessionCache && typeof peerSessionCache.remember === 'function') {
              peerSessionCache.remember(canonicalId, payload);
            }
            return json(res, payload);
          }
          if (!r.status || r.status >= 500) {
            return respondOffline(r.text || `${remote.peer.name} não respondeu`, r.status || 502);
          }
          return text(res, r.status, r.text || 'sem resposta');
        }, () => respondOffline(`${remote.peer.name} não respondeu`, 502));
      }
      let s = collector.find((x) => !x.subagent && (x.id === id || x.id.endsWith('-' + id)));
      if (s && typeof resolveActiveSession === 'function') {
        s = resolveActiveSession(s) || s;
      }
      if (s) return json(res, withMeta(s.id, { ...detail(s, Date.now()), machine: machineName }));
      const err = running && running.lastError(id);
      if (err) return send(res, 502, 'text/plain; charset=utf-8', err);
      return send(res, 404, 'text/plain', 'sessão não encontrada');
    } },
  ];
};
