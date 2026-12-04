const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const fsRoutes = require('../../src/api/routes/fs');
const memoryRoutes = require('../../src/api/routes/memory');
const { buildSnapshot } = require('../../src/views/snapshot');
const { sessionMatchesProject } = require('../../src/core/memory');
const { createMemoryActions } = require('../../src/actions/memory');
const { readProjectMemory } = require('../../src/collect/memory');

test('P0-1: GET /api/fs/image adiciona CSP sandbox ao encaminhar .svg de peer remoto', async () => {
  let sent = null;
  const routes = fsRoutes({
    filePreview: () => ({ status: 200, body: {} }),
    fileList: () => ({ status: 200, body: {} }),
    projectGit: async () => ({ status: 200, body: {} }),
    peers: {
      list: [{ name: 'PC-Peer' }],
      byId: (id) => (id === 'm0:s1' ? { peer: { name: 'PC-Peer' }, rid: 's1' } : null),
      forward: async () => ({ status: 200, contentType: 'image/svg+xml', buffer: Buffer.from('<svg><script>alert(1)</script></svg>') }),
    },
    collector: { current: () => ({ sessions: [] }), find: () => null },
    dataDir: '',
    config: {},
    machineName: 'VPS-Oracle',
    relay: () => {},
    send: (_res, status, ct, body, headers) => { sent = { status, ct, body, headers }; },
    json: () => {},
    text: () => {},
  });

  const route = routes.find((r) => r.path === '/api/fs/image');
  await route.handler({
    res: {},
    url: new URL('http://localhost/api/fs/image?id=m0:s1&path=diagram.svg'),
  });
  assert.equal(sent.status, 200);
  assert.equal(sent.ct, 'image/svg+xml');
  assert.match(sent.headers['Content-Security-Policy'] || '', /sandbox/);
});

test('P0-2: saveMemoryFile e readProjectMemory bloqueiam leitura/exfiltração 409 via symlink fora da raiz', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-hud-mem-sym-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-hud-outside-'));
  try {
    const secretFile = path.join(outside, 'secret.txt');
    fs.writeFileSync(secretFile, 'SUPER_SECRET_CONTENT');
    const repoDir = path.join(tmp, 'repo');
    const memDir = path.join(repoDir, '.ai-memory');
    fs.mkdirSync(memDir, { recursive: true });
    const linkPath = path.join(memDir, 'MEMORY.md');
    let linked = false;
    try {
      fs.symlinkSync(secretFile, linkPath, 'file');
      linked = true;
    } catch {}
    if (!linked) return; // Windows sem Developer Mode pode recusar symlink de arquivo

    const readRes = readProjectMemory({ workspaceRoot: path.join(tmp, 'ws'), project: 'repo', cwd: repoDir, mode: 'in-repo', sessions: [] });
    assert.equal(readRes.files['MEMORY.md'], '');

    const actions = createMemoryActions({
      dataDir: tmp,
      config: {},
      collector: { current: () => ({ sessions: [] }) },
      quotas: { view: () => ({}) },
      peers: { list: [] },
      log: () => {},
    });
    const saveRes = actions.saveMemoryFile({
      project: 'repo',
      cwd: repoDir,
      mode: 'in-repo',
      file: 'MEMORY.md',
      content: 'novo',
      baseHash: 'hash-diferente-forca-409',
    });
    assert.equal(saveRes.status, 403);
    assert.equal(typeof saveRes.body === 'object' && saveRes.body.currentContent, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('P0-3: /api/memory encaminha para peer dono com fallback hub offline, e snapshot inclui cwd', async () => {
  const snap = buildSnapshot({
    sessions: [{
      id: 's1',
      tool: 'Claude Code',
      project: 'vulnerabilidades',
      cwd: 'D:\\Projetos TRT18\\vulnerabilidades',
      start: new Date().toISOString(),
      end: new Date().toISOString(),
      input: 10,
      output: 20,
      cacheWrite: 0,
      prompts: 1,
      events: [],
    }],
    now: Date.now(),
    quotas: { view: () => ({}), burn: () => null },
    pendingInfo: () => ({}),
    ollamaState: () => null,
    remoteMode: false,
  });
  assert.equal(snap.active[0].cwd, 'D:\\Projetos TRT18\\vulnerabilidades');
  assert.equal(
    sessionMatchesProject(
      { cwd: 'd:/projetos trt18/vulnerabilidades', project: 'vulnerabilidades' },
      { project: 'vulnerabilidades-trt18', cwd: 'D:\\Projetos TRT18\\vulnerabilidades' },
    ),
    true,
  );

  let forwarded = null;
  let out = null;
  const routes = memoryRoutes({
    dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ai-hud-mem-fwd-')),
    config: {},
    collector: { current: () => ({ sessions: [] }) },
    memory: {},
    peers: {
      list: [{ name: 'MateusNote' }],
      forward: async (peer, method, route) => {
        forwarded = { peer: peer.name, method, route };
        return { status: 200, json: { project: 'vulnerabilidades-trt18', mode: 'in-repo', files: { 'MEMORY.md': 'ok' }, hashes: {} } };
      },
    },
    machineName: 'VPS-Oracle',
    relay: () => {},
    json: (_res, body) => { out = body; },
    text: () => {},
  });
  const getRoute = routes.find((r) => r.method === 'GET' && r.path === '/api/memory');
  await getRoute.handler({
    res: {},
    url: new URL('http://localhost/api/memory?project=vulnerabilidades-trt18&cwd=D%3A%5CProjetos&machine=MateusNote'),
  });
  assert.equal(forwarded.peer, 'MateusNote');
  assert.match(forwarded.route, /^\/api\/memory\?local=1/);
  assert.equal(out.mode, 'in-repo');
  assert.equal(out.machine, 'MateusNote');
});
