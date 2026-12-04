// Testes das 3 entregas enxutas de Memória: Perfil Global, Contexto em Camadas L0/L1/L2, Estado 0-LLM e filtro filePath no MCP.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  PROFILE_MAX_LINES,
  normalizeUserProfile,
  buildTieredMemoryBrief,
  buildZeroLlmCurrentState,
  buildBridgeSnippet,
} = require('../../src/core/memory');
const { readUserProfile, readProjectMemory } = require('../../src/collect/memory');
const { createMemoryActions } = require('../../src/actions/memory');
const { createHandoff } = require('../../src/actions/handoff');
const { searchMemory, readMemoryFile } = require('../../integrations/mcp/memory-server');

function mkTmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ai-hud-mem-enh-'));
}

test('Entrega 1: perfil pessoal respeita limite de linhas, redacta segredos e é lido por collect + MCP _profile', () => {
  const tmp = mkTmp();
  const wsRoot = path.join(tmp, 'workspace');
  fs.mkdirSync(path.join(wsRoot, 'context'), { recursive: true });

  const manyLines = ['# Perfil Pessoal', 'Token vazado: sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA']
    .concat(Array.from({ length: 70 }, (_, i) => `- Preferência ${i + 1}`))
    .join('\n');
  fs.writeFileSync(path.join(wsRoot, 'context', 'profile.md'), manyLines, 'utf8');

  const norm = normalizeUserProfile(manyLines, PROFILE_MAX_LINES);
  assert.ok(norm.trimEnd().split('\n').length <= PROFILE_MAX_LINES);
  assert.ok(!norm.includes('sk-ant-api03-AAAA'), 'segredo deve ser redactado no perfil');

  const prof = readUserProfile(wsRoot);
  assert.equal(prof.exists, true);
  assert.equal(prof.path, 'context/profile.md');
  assert.ok(prof.capped.includes('Preferência 1'));
  assert.ok(!prof.capped.includes('sk-ant-api03-AAAA'));

  const mcpProf = readMemoryFile(wsRoot, { project: '_profile' });
  assert.equal(mcpProf.exists, true);
  assert.equal(mcpProf.truncated, true);
  assert.match(mcpProf.precedence, /fallback abaixo/i);

  const snippet = buildBridgeSnippet('.ai-memory', { hasProfile: true });
  assert.match(snippet, /Ordem de precedência/);
  assert.match(snippet, /memory_read\(project: "_profile"\)/);

  fs.rmSync(tmp, { recursive: true, force: true });
});

test('Entrega 2: buildTieredMemoryBrief respeita orçamento, preserva pinned.md (L0) e gera índice L1 + ponteiro L2', () => {
  const pinnedMd = '- NUNCA usar dependências npm externas em src/.\n- Manter web/ em ES5 puro.';
  const profileMd = '- Responder em PT-BR.\n- Commits curtos.';
  const hugeMemory = Array.from({ length: 80 }, (_, i) => `- Regra arquitetural detalhada número ${i + 1} com texto longo para testar orçamento de caracteres`).join('\n');
  const hugeDecisions = Array.from({ length: 40 }, (_, i) => `- [Claude 2026-12-01] Decisão ${i + 1}: usar storage portátil em .ai-workspace`).join('\n');
  const pitfalls = '- [Codex 2026-12-02] Evitar CSS gap no Safari 9 do iPad mini 1.\n- [Gemini 2026-12-03] Strip \\\\?\\ no cwd Windows.';
  const currentState = '## Git\n- Branch: main\n- Tarefas abertas: 2';

  const brief = buildTieredMemoryBrief({
    pinnedMd,
    profileMd,
    memoryMd: hugeMemory,
    currentStateMd: currentState,
    decisionsMd: hugeDecisions,
    pitfallsMd: pitfalls,
    project: 'ai-hud',
    maxChars: 1400,
  });

  assert.ok(brief.length <= 1400, `brief excedeu maxChars: ${brief.length}`);
  assert.ok(brief.includes('NUNCA usar dependências npm externas em src/'), 'pinned.md (L0) não pode ser descartado');
  assert.ok(brief.includes('Perfil Pessoal (L0 fallback'), 'perfil deve entrar como fallback L0');
  assert.ok(brief.includes('Índice de Memória (L1)'), 'índice L1 deve estar presente');
  assert.ok(brief.includes('memory_read'), 'ponteiro L2 sob demanda deve estar presente');
});

test('Entrega 2: handoff injeta Contexto de memória (L0/L1) no arquivo # Handoff gerado', async () => {
  const tmp = mkTmp();
  const dataDir = path.join(tmp, 'data');
  const projDir = path.join(tmp, 'meu-proj');
  fs.mkdirSync(path.join(dataDir, 'workspace', 'context'), { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'workspace', 'memory', 'meu-proj'), { recursive: true });
  fs.mkdirSync(projDir, { recursive: true });

  fs.writeFileSync(path.join(dataDir, 'workspace', 'context', 'profile.md'), '- Sempre responder em PT-BR.\n', 'utf8');
  fs.writeFileSync(path.join(dataDir, 'workspace', 'memory', 'meu-proj', 'pinned.md'), '- Zero npm deps em src/.\n', 'utf8');
  fs.writeFileSync(path.join(dataDir, 'workspace', 'memory', 'meu-proj', 'pitfalls.md'), '- Cuidado com porta 8787 ocupada.\n', 'utf8');

  const handoff = createHandoff({
    dataDir,
    readGit: async () => ({ branch: 'main', status: '' }),
    launch: async () => ({ status: 200, body: { id: 'next-uuid-123', tool: 'Codex' } }),
  });

  const res = await handoff({
    session: {
      id: 'orig-uuid-1',
      tool: 'Claude Code',
      project: 'meu-proj',
      cwd: projDir,
      start: new Date().toISOString(),
      end: new Date().toISOString(),
      prompts: 2,
      files: { 'src/app.js': 1 },
      lastPrompt: 'Implemente X',
      lastReply: 'Metade feita',
    },
    targetTool: 'Codex',
  });

  assert.equal(res.status, 200);
  const md = fs.readFileSync(res.body.handoffFile, 'utf8');
  assert.ok(md.includes('## Contexto de memória (L0/L1)'));
  assert.ok(md.includes('Zero npm deps em src/'));
  assert.ok(md.includes('Sempre responder em PT-BR'));

  fs.rmSync(tmp, { recursive: true, force: true });
});

test('Entrega 3: buildZeroLlmCurrentState + refreshStateZeroLlm atualizam current-state.md com 0 tokens e preservam Notas manuais', async () => {
  const tmp = mkTmp();
  const dataDir = path.join(tmp, 'data');
  const projDir = path.join(tmp, 'demo-app');
  fs.mkdirSync(path.join(projDir, '.ai-workspace'), { recursive: true });

  fs.writeFileSync(path.join(projDir, '.ai-workspace', 'board.card.json'), JSON.stringify({
    format: 'ai-card',
    version: 1,
    template: 'board',
    title: 'demo-app',
    summary: '',
    items: [
      { id: 't1', title: 'Corrigir roteamento', status: 'in-progress', docRef: 'docs/specs/rota.md', updatedAt: 200 },
      { id: 't2', title: 'Tarefa já concluída', status: 'done', updatedAt: 300 },
      { id: 't3', title: 'Revisar segurança', status: 'review', updatedAt: 250 },
    ],
  }), 'utf8');

  const pureMd = buildZeroLlmCurrentState({
    project: 'demo-app',
    git: {
      isRepo: true,
      branch: 'main',
      modified: [{ code: 'M', path: 'src/api/routes/focus.js' }],
      commits: [{ hash: 'abc1234', date: '2026-12-04T10:00:00Z', message: 'fix: foco com token sk-ant-api03-BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB' }],
    },
    sessions: [
      {
        id: 's1',
        tool: 'Codex',
        project: 'demo-app',
        cwd: projDir,
        end: '2026-12-04T10:15:00Z',
        title: 'Ajustar foco',
        files: { 'src/api/routes/focus.js': 2 },
        testRun: { ok: true, command: 'npm test', summary: '235 pass' },
      },
    ],
    boardItems: [
      { id: 't1', title: 'Corrigir roteamento', status: 'in-progress', docRef: 'docs/specs/rota.md', updatedAt: 200 },
      { id: 't2', title: 'Tarefa já concluída', status: 'done', updatedAt: 300 },
    ],
    existingStateMd: '# Estado atual\n\n## Notas manuais\n- Lembrete fixo do Mateus\n',
  });

  assert.ok(pureMd.includes('0-LLM · 0 tokens'));
  assert.ok(pureMd.includes('`main`'));
  assert.ok(pureMd.includes('Corrigir roteamento'));
  assert.ok(!pureMd.includes('Tarefa já concluída'), 'tarefas done não entram como ativas');
  assert.ok(pureMd.includes('PASSOU'));
  assert.ok(pureMd.includes('Lembrete fixo do Mateus'), 'notas manuais devem ser preservadas');
  assert.ok(!pureMd.includes('sk-ant-api03-BBBB'), 'segredos devem ser mascarados');

  let llmCalled = false;
  const memActions = createMemoryActions({
    dataDir,
    config: {},
    collector: {
      current: () => ({
        sessions: [{ id: 's1', tool: 'Claude Code', project: 'demo-app', cwd: projDir, end: '2026-12-04T10:15:00Z', title: 'Testando 0-LLM' }],
        snapshot: { active: [], recent: [] },
      }),
    },
    runModel: async () => { llmCalled = true; throw new Error('não deveria chamar LLM'); },
  });

  const r = await memActions.refreshStateZeroLlm({ project: 'demo-app', cwd: projDir });
  assert.equal(r.status, 200);
  assert.equal(r.body.tokensUsed, 0);
  assert.equal(r.body.llmCalls, 0);
  assert.equal(llmCalled, false);
  const readBack = readProjectMemory({ workspaceRoot: path.join(dataDir, 'workspace'), project: 'demo-app', cwd: projDir });
  assert.ok(readBack.files['current-state.md'].includes('Corrigir roteamento'));
  assert.ok(readBack.files['current-state.md'].includes('Revisar segurança'));

  fs.rmSync(tmp, { recursive: true, force: true });
});

test('Entrega 3: MCP memory_search suporta filtro filePath (sozinho ou com query)', () => {
  const tmp = mkTmp();
  const wsRoot = path.join(tmp, 'workspace');
  const projMem = path.join(wsRoot, 'memory', 'ai-hud');
  fs.mkdirSync(projMem, { recursive: true });

  fs.writeFileSync(path.join(projMem, 'decisions.md'), '# Decisões\n- Em `src/api/routes/focus.js` priorizar publicUrl do peer primário.\n', 'utf8');
  fs.writeFileSync(path.join(projMem, 'pitfalls.md'), '# Armadilhas\n- `focus.js` quebrava no iPad via VPN 10.10.10.1.\n', 'utf8');
  fs.writeFileSync(path.join(projMem, 'MEMORY.md'), '# Memória\n- Documento geral sem relação.\n', 'utf8');

  const byFileOnly = searchMemory(wsRoot, { project: 'ai-hud', filePath: 'src/api/routes/focus.js' });
  assert.equal(byFileOnly.total, 2);
  assert.ok(byFileOnly.results[0].file.endsWith('decisions.md'), 'match completo de path deve ranquear primeiro');
  assert.ok(byFileOnly.results.some((h) => h.file.endsWith('pitfalls.md')));

  const byFileAndQuery = searchMemory(wsRoot, { project: 'ai-hud', filePath: 'src/api/routes/focus.js', query: 'VPN' });
  assert.equal(byFileAndQuery.total, 1);
  assert.ok(byFileAndQuery.results[0].file.endsWith('pitfalls.md'));

  fs.rmSync(tmp, { recursive: true, force: true });
});
