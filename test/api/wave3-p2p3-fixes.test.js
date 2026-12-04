const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildDreamPrompt } = require('../../src/core/memory');
const { detectPathPlatform } = require('../../src/core/path-guard');
const { readGlobalDoc } = require('../../src/collect/workspace');
const skillsRoutes = require('../../src/api/routes/skills');
const workspaceRoutes = require('../../src/api/routes/workspace');

test('P2-2: buildDreamPrompt mascara segredos em pinned.md e gitLog antes de enviar ao LLM', () => {
  const prompt = buildDreamPrompt({
    project: 'ai-hud',
    existing: { pinnedMd: 'Chave secreta: sk-1234567890abcdefghijklmnop' },
    gitLog: 'commit abc: token ghp_1234567890abcdefghijklmnopqrstuvwx',
    digest: 'ok',
  });
  assert.doesNotMatch(prompt, /sk-1234567890/);
  assert.doesNotMatch(prompt, /ghp_1234567890/);
});

test('P2-4: detectPathPlatform preserva darwin para caminhos POSIX no macOS', () => {
  assert.equal(detectPathPlatform('/Users/dev/app', 'darwin'), 'darwin');
  assert.equal(detectPathPlatform('/home/ubuntu/app', 'linux'), 'linux');
  assert.equal(detectPathPlatform('/home/ubuntu/app', 'win32'), 'linux');
  assert.equal(detectPathPlatform('D:\\Projetos\\ai-hud', 'darwin'), 'win32');
});

test('P2-1: readGlobalDoc rejeita contrabarra no nome de arquivo', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-hud-gdoc-'));
  try {
    fs.mkdirSync(path.join(tmp, 'context', 'sub'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'context', 'sub', 'a.md'), 'hi');
    const r = readGlobalDoc(tmp, 'context', 'sub\\a.md');
    assert.equal(r.status, 400);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('P3-2: GET /api/skills valida cwd via createCwdAuthorizer', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-hud-skills-cwd-'));
  try {
    let status = 0;
    const routes = skillsRoutes({
      dataDir: tmp,
      config: { strictRemoteCwd: true, allowedRoots: [] },
      collector: { current: () => ({ sessions: [] }) },
      skills: null,
      peers: { list: [] },
      machineName: 'Local',
      relay: () => {},
      json: () => { status = 200; },
      text: (_res, st) => { status = st; },
    });
    const getSkills = routes.find((r) => r.path === '/api/skills');
    await getSkills.handler({
      res: {},
      url: new URL(`http://localhost/api/skills?cwd=${encodeURIComponent(path.join(os.tmpdir(), 'nao-autorizada'))}`),
    });
    assert.equal(status, 403);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('P2-5: GET /api/workspace/project/board propaga 422 de board corrompido sem sobrescrever via espelho', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-hud-board-422-'));
  try {
    const wsDir = path.join(tmp, 'workspace');
    const projDir = path.join(tmp, 'proj');
    fs.mkdirSync(path.join(wsDir, 'entities', 'proj'), { recursive: true });
    fs.mkdirSync(path.join(projDir, '.ai-workspace'), { recursive: true });
    fs.writeFileSync(path.join(wsDir, 'workspace.json'), JSON.stringify({
      format: 'ai-workspace',
      version: 1,
      entities: [{
        id: 'proj',
        title: 'Proj',
        folder: 'entities/proj',
        steps: [],
        projectBindings: [{ machine: 'Local', cwd: projDir }],
      }],
    }));
    fs.writeFileSync(path.join(wsDir, 'entities', 'proj', 'overview.card.json'), JSON.stringify({
      format: 'ai-card', version: 1, template: 'board', title: 'Hub', items: [],
    }));
    fs.writeFileSync(path.join(projDir, '.ai-workspace', 'board.card.json'), '{ JSON QUEBRADO');

    let status = 0;
    const routes = workspaceRoutes({
      dataDir: tmp,
      config: {},
      collector: { current: () => ({ sessions: [] }) },
      peers: { list: [] },
      machineName: 'Local',
      workspace: {},
      workspaceSync: {},
      workflow: {},
      json: (_res, _body, st = 200) => { status = st; },
      text: (_res, st) => { status = st; },
      send: () => {},
    });
    const getBoard = routes.find((r) => r.method === 'GET' && r.path === '/api/workspace/project/board');
    await getBoard.handler({
      res: {},
      url: new URL('http://localhost/api/workspace/project/board?entityId=proj'),
    });
    assert.equal(status, 422);
    // Garante que o arquivo corrompido NÃO foi sobrescrito silenciosamente
    assert.equal(fs.readFileSync(path.join(projDir, '.ai-workspace', 'board.card.json'), 'utf8'), '{ JSON QUEBRADO');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
