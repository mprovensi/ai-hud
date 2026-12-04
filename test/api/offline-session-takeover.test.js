const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createPeerSessionCache } = require('../../src/federation/session-cache');
const { Peers } = require('../../src/federation/peers');
const { createHandoff } = require('../../src/actions/handoff');
const { createSessionMeta } = require('../../src/actions/session-meta');
const sessionRoute = require('../../src/api/routes/session');
const handoffRoute = require('../../src/api/routes/handoff');

test('GET /api/session grava cache do peer online e devolve fallback peerOffline:true quando o PC desliga', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-hud-off-sess-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const cacheFile = path.join(tmp, 'peer-sessions-cache.json');
  const peerSessionCache = createPeerSessionCache(cacheFile);
  t.after(() => peerSessionCache.stop());

  const peers = new Peers([{ name: 'PC-Desktop', url: 'http://127.0.0.1:1', token: 'tok' }]);
  let peerOnline = true;
  peers.forward = async (_peer, _method, _route) => {
    if (!peerOnline) throw new Error('ECONNREFUSED');
    return {
      status: 200,
      json: {
        id: 'desk-1',
        tool: 'Claude Code',
        project: 'ai-hud',
        cwd: 'D:\\Projetos\\ai-hud',
        title: 'Refatorar takeover offline',
        lastPrompt: 'Implemente o cache de sessão',
        lastReply: 'Cache implementado com sucesso.',
        files: [['src/api/routes/session.js', 2]],
        history: [
          { role: 'user', content: 'Implemente o cache de sessão', at: 1000, tool: 'Claude Code' },
          { role: 'assistant', content: 'Cache implementado com sucesso.', at: 2000, tool: 'Claude Code' },
        ],
        sharedSession: {
          id: 'ss-abc123',
          rev: 2,
          goal: 'Assumir sessão offline',
          decisions: ['Persistir cache em peer-sessions-cache.json'],
          pending: ['Testar takeover entre máquinas'],
          tools: ['Claude Code'],
          nativesCount: 1,
        },
      },
    };
  };

  let lastJson = null;
  let lastText = null;
  const routes = sessionRoute({
    collector: { find: () => null },
    peers,
    peerSessionCache,
    detail: () => ({}),
    sessionMeta: createSessionMeta(tmp),
    running: { lastError: () => null },
    machineName: 'VPS-Oracle',
    json: (_res, val) => { lastJson = val; },
    text: (_res, status, msg) => { lastText = { status, msg }; },
    send: (_res, status, _ct, body) => { lastText = { status, msg: body }; },
  });
  const getSession = routes[0].handler;

  // 1. Peer online → retorna 200 e popula cache em disco
  await getSession({ res: {}, url: new URL('http://localhost/api/session?id=m0:desk-1') });
  assert.equal(lastText, null);
  assert.equal(lastJson.id, 'm0:desk-1');
  assert.equal(lastJson.machine, 'PC-Desktop');
  assert.equal(lastJson.history.length, 2);

  // 2. Peer desliga → retorna 200 com peerOffline: true e histórico preservado
  peerOnline = false;
  lastJson = null;
  await getSession({ res: {}, url: new URL('http://localhost/api/session?id=m0:desk-1') });
  assert.equal(lastText, null);
  assert.equal(lastJson.peerOffline, true);
  assert.match(lastJson.offlineReason, /PC-Desktop não respondeu/);
  assert.equal(lastJson.machine, 'PC-Desktop');
  assert.equal(lastJson.state, 'closed');
  assert.equal(lastJson.canFocus, false);
  assert.equal(lastJson.history.length, 2);
  assert.equal(lastJson.sharedSession.id, 'ss-abc123');
});

test('GET /api/session usa cartão de snapshot em cache quando a sessão nunca foi aberta online', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-hud-off-card-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const peers = new Peers([{ name: 'PC-Desktop', url: 'http://127.0.0.1:1', token: 'tok' }]);
  peers.list[0].snap = {
    now: Date.now() - 120e3,
    recent: [{
      id: 'never-opened',
      tool: 'Codex',
      project: 'meu-app',
      cwd: 'D:\\Projetos\\meu-app',
      title: 'Corrigir login',
      lastPrompt: 'Verifique o middleware JWT',
      lastReply: 'Encontrei o bug no exp do token.',
      end: Date.now() - 120e3,
      start: Date.now() - 240e3,
    }],
  };
  peers.forward = async () => { throw new Error('ETIMEDOUT'); };

  let lastJson = null;
  const routes = sessionRoute({
    collector: { find: () => null },
    peers,
    peerSessionCache: createPeerSessionCache(null),
    detail: () => ({}),
    sessionMeta: createSessionMeta(tmp),
    running: { lastError: () => null },
    machineName: 'VPS-Oracle',
    json: (_res, val) => { lastJson = val; },
    text: () => { throw new Error('não deveria falhar quando existe cartão em cache'); },
    send: () => { throw new Error('não deveria falhar'); },
  });

  await routes[0].handler({ res: {}, url: new URL('http://localhost/api/session?id=m0:never-opened') });
  assert.equal(lastJson.peerOffline, true);
  assert.equal(lastJson.tool, 'Codex');
  assert.equal(lastJson.cwd, 'D:\\Projetos\\meu-app');
  assert.equal(lastJson.history.length, 2);
  assert.equal(lastJson.history[0].content, 'Verifique o middleware JWT');
  assert.equal(lastJson.history[1].content, 'Encontrei o bug no exp do token.');
});

test('POST /api/handoff assume sessão de PC offline no Hub com auto-resolução de cwd do Workspace e herança de meta', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-hud-takeover-hub-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const targetDir = path.join(tmp, 'ai-hud-local');
  fs.mkdirSync(targetDir, { recursive: true });

  const peerSessionCache = createPeerSessionCache(path.join(tmp, 'peer-sessions-cache.json'));
  t.after(() => peerSessionCache.stop());
  peerSessionCache.remember('m0:desk-9', {
    id: 'm0:desk-9',
    tool: 'Claude Code',
    machine: 'PC-Desktop',
    project: 'ai-hud',
    cwd: 'D:\\Projetos\\ai-hud',
    title: 'Implementar takeover',
    lastPrompt: 'Crie o endpoint',
    lastReply: 'Falta conectar na UI.',
    files: [['src/api/routes/handoff.js', 3]],
    history: [
      { role: 'user', content: 'Crie o endpoint', at: 1000 },
      { role: 'assistant', content: 'Falta conectar na UI.', at: 2000 },
    ],
    sharedSession: {
      id: 'ss-1',
      goal: 'Assumir sessão offline',
      decisions: ['Usar POST /api/handoff com targetMachine'],
      pending: ['Validar no iPad'],
    },
  });

  const sessionMeta = createSessionMeta(tmp);
  sessionMeta.set({ id: 'm0:desk-9', pinned: true, alias: 'Takeover Offline', group: 'Core' });

  const peers = new Peers([{ name: 'PC-Desktop', url: 'http://127.0.0.1:1', token: 'tok' }]);
  peers.list[0].error = 'ECONNREFUSED';
  peers.list[0].at = 0;

  let launchedArgs = null;
  const handoff = createHandoff({
    dataDir: tmp,
    sessionMeta,
    readGit: async () => ({ branch: 'main', status: 'M src/api/routes/handoff.js' }),
    launch: async (args) => {
      launchedArgs = args;
      return { status: 200, body: { ok: true, id: 'hub-new-1', tool: args.tool } };
    },
  });

  let response = null;
  const routes = handoffRoute({
    handoff,
    peers,
    peerSessionCache,
    collector: { current: () => ({ sessions: [] }), find: () => null, poke: () => {} },
    workspace: {
      getIndex: () => ({
        entities: [{
          id: 'ai-hud',
          title: 'AI HUD',
          projectBindings: [
            { machine: 'PC-Desktop', cwd: 'D:\\Projetos\\ai-hud' },
            { machine: 'VPS-Oracle', cwd: targetDir },
          ],
        }],
      }),
    },
    sessionMeta,
    machineName: 'VPS-Oracle',
    dataDir: tmp,
    config: {},
    json: (_res, val, status = 200) => { response = { status, body: val }; },
    text: (_res, status, msg) => { response = { status, text: msg }; },
  });

  await routes[0].handler({
    req: { socket: { remoteAddress: '127.0.0.1' }, headers: {} },
    res: {},
    url: new URL('http://localhost/api/handoff'),
    body: {
      id: 'm0:desk-9',
      targetMachine: 'VPS-Oracle',
      targetTool: 'Codex',
      note: 'Continue a partir da UI',
    },
  });

  assert.equal(response.status, 200);
  assert.equal(response.body.id, 'hub-new-1');
  assert.equal(response.body.machine, 'VPS-Oracle');
  assert.equal(response.body.takenOverFrom, 'PC-Desktop');
  assert.equal(launchedArgs.tool, 'Codex');
  assert.equal(launchedArgs.cwd, targetDir, 'deve resolver targetCwd pelo binding do Workspace');
  assert.match(launchedArgs.prompt, /assumida de PC-Desktop \[offline\]/);

  // Verifica conteúdo do arquivo # Handoff gerado no destino
  const md = fs.readFileSync(response.body.handoffFile, 'utf8');
  assert.match(md, /Máquina de origem:\*\* PC-Desktop \(offline — assumida em outra máquina\)/);
  assert.match(md, /Falta conectar na UI\./);
  assert.match(md, /Validar no iPad/);

  // Metadados (pin/alias/grupo) herdados automaticamente
  const inherited = sessionMeta.get('hub-new-1');
  assert.equal(inherited.pinned, true);
  assert.equal(inherited.alias, 'Takeover Offline');
  assert.equal(inherited.group, 'Core');
});

test('POST /api/handoff encaminha takeover de PC offline para outro peer online e bloqueia pasta sensível', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-hud-takeover-peer-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const peers = new Peers([
    { name: 'PC-Desktop', url: 'http://127.0.0.1:1', token: 'tok1' },
    { name: 'MateusNote', url: 'http://127.0.0.1:2', token: 'tok2' },
  ]);
  peers.list[0].error = 'offline';
  peers.list[0].snap = {
    now: Date.now() - 120e3,
    recent: [{ id: 'desk-2', tool: 'Gemini', project: 'ai-hud', cwd: 'D:\\Projetos\\ai-hud', title: 'Tarefa X', lastReply: 'Passo 2 feito.' }],
  };
  peers.list[1].at = Date.now();

  let forwarded = null;
  peers.forward = async (peer, method, route, body) => {
    forwarded = { peer: peer.name, method, route, body };
    return { status: 200, json: { ok: true, id: 'note-77', tool: body.targetTool } };
  };
  peers.poll = async () => false;

  const sessionMeta = createSessionMeta(tmp);
  sessionMeta.set({ id: 'm0:desk-2', pinned: true, alias: 'Sessão Desktop', group: 'Work' });

  let response = null;
  const routes = handoffRoute({
    handoff: async () => ({ status: 200, body: {} }),
    peers,
    peerSessionCache: createPeerSessionCache(null),
    collector: { current: () => ({ sessions: [] }), find: () => null, poke: () => {} },
    workspace: null,
    sessionMeta,
    machineName: 'VPS-Oracle',
    dataDir: tmp,
    config: { strictRemoteCwd: true },
    json: (_res, val, status = 200) => { response = { status, body: val }; },
    text: (_res, status, msg) => { response = { status, text: msg }; },
  });

  // 1. Encaminhamento de PC-Desktop (offline) -> MateusNote (online)
  await routes[0].handler({
    req: { socket: { remoteAddress: '127.0.0.1' }, headers: {} },
    res: {},
    url: new URL('http://localhost/api/handoff'),
    body: {
      id: 'm0:desk-2',
      targetMachine: 'MateusNote',
      targetCwd: 'D:\\Projetos\\ai-hud',
      targetTool: 'Claude Code',
      note: 'Continue daqui',
    },
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.id, 'm1:note-77');
  assert.equal(response.body.machine, 'MateusNote');
  assert.equal(response.body.takenOverFrom, 'PC-Desktop');
  assert.equal(forwarded.peer, 'MateusNote');
  assert.equal(forwarded.route, '/api/handoff?local=1');
  assert.equal(forwarded.body.sourceSession.sourceMachine, 'PC-Desktop');
  assert.equal(forwarded.body.sourceSession.peerOffline, true);
  assert.equal(sessionMeta.get('m1:note-77').alias, 'Sessão Desktop');

  // 2. Segurança: bloqueia pasta sensível (.ssh) em execução local de takeover
  response = null;
  await routes[0].handler({
    req: { socket: { remoteAddress: '127.0.0.1' }, headers: {} },
    res: {},
    url: new URL('http://localhost/api/handoff?local=1'),
    body: {
      sourceSession: { id: 'm0:desk-2', tool: 'Claude Code', project: 'x' },
      targetTool: 'Claude Code',
      targetCwd: path.join(os.homedir(), '.ssh'),
    },
  });
  assert.equal(response.status, 403);
});
