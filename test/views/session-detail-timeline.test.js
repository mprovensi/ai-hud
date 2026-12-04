const test = require('node:test');
const assert = require('node:assert/strict');
const { buildSessionDetail } = require('../../src/views/session-detail');

function makeSession() {
  const now = Date.now();
  return {
    id: 'sess-1',
    tool: 'Codex',
    project: 'ai-hud',
    cwd: 'D:\\Projetos\\ai-hud',
    start: new Date(now - 60000).toISOString(),
    end: new Date(now).toISOString(),
    models: new Set(['gpt-5.3-codex']),
    input: 1000,
    output: 500,
    cacheRead: 200,
    cacheWrite: 100,
    context: 1800,
    contextWindow: 128000,
    prompts: 2,
    toolCalls: 1,
    tools: new Map([['exec', 1]]),
    files: new Map([['src/views/session-detail.js', 1]]),
    events: [],
    history: [{ role: 'user', text: 'oi', at: now - 1000 }],
    lastPrompt: 'oi',
    lastReply: 'olá',
  };
}

test('buildSessionDetail expõe timeline, decisões, pendências, arquivos e links da sessão compartilhada', () => {
  const now = Date.now();
  const timeline = Array.from({ length: 45 }, (_, i) => ({
    at: now - (45 - i) * 1000,
    tool: i % 2 === 0 ? 'Claude Code' : 'Codex',
    type: i === 0 ? 'create' : i === 20 ? 'handoff' : 'update',
    text: `evento-${i + 1}`,
  }));
  const sharedCtx = {
    record: {
      id: 's-20261204-abc123',
      rev: 5,
      status: 'active',
      goal: 'Implementar linha do tempo',
      summary: 'Troca Claude -> Codex funcionando',
      driver: { tool: 'Codex', model: 'gpt-5.3-codex', since: now - 5000 },
      decisions: ['Usar painel retrátil no LiveHudPane'],
      pending: ['Adicionar testes de UI'],
      files: ['src/views/session-detail.js', 'workspace-app/src/components/SharedTimelinePanel.tsx'],
      links: [{ id: 's-20261203-prev01', note: 'sessão anterior' }],
      timeline,
      createdAt: now - 60000,
      updatedAt: now,
    },
    tools: ['Claude Code', 'Codex'],
    chain: [{ id: 'sess-0', tool: 'Claude Code' }, { id: 'sess-1', tool: 'Codex' }],
  };

  const detail = buildSessionDetail(makeSession(), now, () => ({}), { sharedCtx });
  assert.ok(detail.sharedSession);
  assert.equal(detail.sharedSession.id, 's-20261204-abc123');
  assert.equal(detail.sharedSession.rev, 5);
  assert.equal(detail.sharedSession.goal, 'Implementar linha do tempo');
  assert.deepEqual(detail.sharedSession.decisions, ['Usar painel retrátil no LiveHudPane']);
  assert.deepEqual(detail.sharedSession.pending, ['Adicionar testes de UI']);
  assert.equal(detail.sharedSession.files.length, 2);
  assert.equal(detail.sharedSession.links.length, 1);
  // Limite de 40 eventos mais recentes
  assert.equal(detail.sharedSession.timeline.length, 40);
  assert.equal(detail.sharedSession.timeline[0].text, 'evento-6');
  assert.equal(detail.sharedSession.timeline[39].text, 'evento-45');
  assert.deepEqual(detail.handoffChain, ['Claude Code', 'Codex']);
});
