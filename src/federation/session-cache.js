// Cache persistente leve de detalhes de sessões remotas (peers) no Hub.
// Quando um PC secundário desliga, permite abrir o último histórico conhecido da sessão
// e assumir (handoff) em outra máquina online sem perder o contexto da conversa.
const { readJson, writeJson } = require('../infra/store');

const MAX_ENTRIES = 60;
const MAX_HISTORY = 25;
const MAX_MSG_CHARS = 4000;
const SAVE_DEBOUNCE_MS = 5000;

function compactDetail(detail, now) {
  if (!detail || typeof detail !== 'object') return null;
  const history = Array.isArray(detail.history)
    ? detail.history
        .filter((m) => m && (m.role === 'user' || m.role === 'assistant' || m.role === 'handoff'))
        .slice(-MAX_HISTORY)
        .map((m) => ({
          role: m.role,
          content: String(m.content || '').slice(0, MAX_MSG_CHARS),
          at: m.at || 0,
          ...(m.tool ? { tool: m.tool } : {}),
          ...(m.fromTool ? { fromTool: m.fromTool } : {}),
          ...(m.toTool ? { toTool: m.toTool } : {}),
          ...(Array.isArray(m.tools) && m.tools.length ? { tools: m.tools.slice(0, 6) } : {}),
        }))
    : null;
  const files = Array.isArray(detail.files) ? detail.files.slice(0, 20) : [];
  const tools = Array.isArray(detail.tools) ? detail.tools.slice(0, 8) : [];
  const sh = detail.sharedSession && typeof detail.sharedSession === 'object'
    ? {
        id: detail.sharedSession.id || '',
        rev: detail.sharedSession.rev || 0,
        status: detail.sharedSession.status || 'active',
        goal: String(detail.sharedSession.goal || '').slice(0, 600),
        summary: String(detail.sharedSession.summary || '').slice(0, 1200),
        driver: detail.sharedSession.driver || null,
        tools: Array.isArray(detail.sharedSession.tools) ? detail.sharedSession.tools.slice(0, 10) : [],
        nativesCount: detail.sharedSession.nativesCount || 0,
        decisions: Array.isArray(detail.sharedSession.decisions) ? detail.sharedSession.decisions.slice(-15) : [],
        pending: Array.isArray(detail.sharedSession.pending) ? detail.sharedSession.pending.slice(-15) : [],
        files: Array.isArray(detail.sharedSession.files) ? detail.sharedSession.files.slice(-20) : [],
        links: Array.isArray(detail.sharedSession.links) ? detail.sharedSession.links.slice(-10) : [],
        timeline: Array.isArray(detail.sharedSession.timeline) ? detail.sharedSession.timeline.slice(-25) : [],
        createdAt: detail.sharedSession.createdAt || 0,
        updatedAt: detail.sharedSession.updatedAt || 0,
      }
    : undefined;
  return {
    id: String(detail.id || ''),
    tool: String(detail.tool || ''),
    machine: String(detail.machine || ''),
    where: String(detail.where || ''),
    project: String(detail.project || ''),
    cwd: String(detail.cwd || ''),
    title: String(detail.title || '').slice(0, 600),
    models: Array.isArray(detail.models) ? detail.models.slice(0, 6) : [],
    start: detail.start || 0,
    end: detail.end || 0,
    completedAt: detail.completedAt || 0,
    prompts: detail.prompts || 0,
    toolCalls: detail.toolCalls || 0,
    input: detail.input || 0,
    output: detail.output || 0,
    cacheRead: detail.cacheRead || 0,
    cacheWrite: detail.cacheWrite || 0,
    context: detail.context || 0,
    contextWindow: detail.contextWindow || 0,
    lastTool: detail.lastTool || '',
    tools,
    files,
    lastPrompt: String(detail.lastPrompt || '').slice(0, 1200),
    lastReply: String(detail.lastReply || '').slice(0, 2500),
    lastReplyAt: detail.lastReplyAt || 0,
    testRun: detail.testRun || null,
    history,
    ...(sh ? { sharedSession: sh } : {}),
    ...(Array.isArray(detail.handoffChain) && detail.handoffChain.length ? { handoffChain: detail.handoffChain.slice(0, 10) } : {}),
    cachedAt: now,
  };
}

function createPeerSessionCache(cacheFile = null, { now = () => Date.now() } = {}) {
  const map = new Map();
  let lastSavedAt = 0;
  let dirty = false;
  let saveTimer = null;

  if (cacheFile) {
    const raw = readJson(cacheFile, null);
    if (raw && typeof raw === 'object') {
      const entries = Array.isArray(raw.entries) ? raw.entries : Object.values(raw);
      for (const item of entries) {
        if (item && item.id) map.set(String(item.id), item);
      }
    }
  }

  function trim() {
    if (map.size <= MAX_ENTRIES) return;
    const sorted = [...map.entries()].sort((a, b) => (a[1].cachedAt || 0) - (b[1].cachedAt || 0));
    const excess = map.size - MAX_ENTRIES;
    for (let i = 0; i < excess; i++) map.delete(sorted[i][0]);
  }

  function flush() {
    if (!cacheFile || !dirty) return;
    dirty = false;
    lastSavedAt = now();
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    try {
      writeJson(cacheFile, { version: 1, entries: [...map.values()] });
    } catch {}
  }

  function scheduleSave() {
    if (!cacheFile) return;
    dirty = true;
    const elapsed = now() - lastSavedAt;
    if (!lastSavedAt || elapsed >= SAVE_DEBOUNCE_MS) {
      flush();
      return;
    }
    if (!saveTimer) {
      saveTimer = setTimeout(() => {
        saveTimer = null;
        flush();
      }, SAVE_DEBOUNCE_MS - elapsed);
      if (saveTimer.unref) saveTimer.unref();
    }
  }

  function remember(id, detail) {
    const key = String(id || '').trim();
    if (!key || !detail) return null;
    const entry = compactDetail({ ...detail, id: key }, now());
    if (!entry) return null;
    map.delete(key);
    map.set(key, entry);
    trim();
    scheduleSave();
    return entry;
  }

  function get(id) {
    const key = String(id || '').trim();
    if (!key) return null;
    const exact = map.get(key);
    if (exact) return exact;
    const m = /^(m\d+:)(.+)$/.exec(key);
    if (m) {
      const prefix = m[1];
      const suffix = '-' + m[2];
      for (const [k, v] of map.entries()) {
        if (k.startsWith(prefix) && k.endsWith(suffix)) return v;
      }
    }
    return null;
  }

  function stop() {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    flush();
  }

  return { remember, get, flush, stop };
}

module.exports = { createPeerSessionCache, compactDetail };
