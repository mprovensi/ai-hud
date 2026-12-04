const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { extractStdioFrames, searchMemory, readMemoryFile, addBoardItem, listWorkspace } = require('../../integrations/mcp/memory-server');
const newSessionRoutes = require('../../src/api/routes/new-session');

test('P1-2: extractStdioFrames preserva framing Content-Length com acentos UTF-8 multibyte', () => {
  const msg1 = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'memory_search', arguments: { query: 'revisão autenticação decisão ação' } } });
  const msg2 = JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' });
  const b1 = Buffer.from(msg1, 'utf8');
  const b2 = Buffer.from(msg2, 'utf8');
  // Confirma que bytes > chars (multibyte UTF-8)
  assert.ok(b1.length > msg1.length);
  const stream = Buffer.concat([
    Buffer.from(`Content-Length: ${b1.length}\r\n\r\n`, 'ascii'),
    b1,
    Buffer.from(`Content-Length: ${b2.length}\r\n\r\n`, 'ascii'),
    b2,
  ]);
  const { frames, rest } = extractStdioFrames(stream);
  assert.equal(rest.length, 0);
  assert.equal(frames.length, 2);
  assert.deepEqual(JSON.parse(frames[0]).params.arguments.query, 'revisão autenticação decisão ação');
  assert.equal(JSON.parse(frames[1]).id, 2);
});

test('P1-3: MCP memory-server normaliza slug com acentos/_, lê memória in-repo, mascara segredos e valida docRef em board_add_item', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-hud-mcp-p1-'));
  try {
    const wsRoot = path.join(tmp, 'workspace');
    const repoDir = path.join(tmp, 'gestao_app');
    fs.mkdirSync(wsRoot, { recursive: true });
    fs.mkdirSync(path.join(repoDir, '.ai-memory'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, '.ai-memory', 'MEMORY.md'), '# Memória\nToken vazado sk-1234567890abcdefghijklmnop e regra de negócio.\n');
    fs.writeFileSync(path.join(wsRoot, 'workspace.json'), JSON.stringify({
      format: 'ai-workspace',
      version: 1,
      entities: [{
        id: 'gestao-app',
        title: 'Gestão App',
        folder: 'entities/gestao-app',
        steps: [],
        projectBindings: [{ machine: 'Local', cwd: repoDir }],
      }],
    }));

    // Slug com acento e underscore deve localizar a memória in-repo e mascarar segredos
    const readRes = readMemoryFile(wsRoot, { project: 'Gestão_App', file: 'MEMORY.md' });
    assert.equal(readRes.mode, 'in-repo');
    assert.match(readRes.content, /regra de negócio/);
    assert.doesNotMatch(readRes.content, /sk-1234567890/);

    const searchRes = searchMemory(wsRoot, { project: 'Gestão_App', query: 'negócio' });
    assert.equal(searchRes.total, 1);

    const listRes = listWorkspace(wsRoot);
    assert.ok(listRes.memoryProjects.includes('gestao-app'));

    // board_add_item deve rejeitar docRef com traversal
    const bad = addBoardItem({ cwd: repoDir, title: 'Tarefa', docRef: '../../etc/passwd' });
    assert.ok(bad.error);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('P1-4: POST /api/new bloqueia pastas sensíveis e detecta acesso remoto atrás de Tailscale Serve (x-forwarded-host)', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-hud-new-p1-'));
  try {
    let launched = false;
    let status = 0;
    let bodyText = '';
    const [route] = newSessionRoutes({
      launch: async () => { launched = true; return { status: 200, body: { ok: true } }; },
      peers: { list: [] },
      collector: { current: () => ({ sessions: [] }), poke: () => {} },
      machineName: 'VPS-Oracle',
      dataDir: tmp,
      config: { strictRemoteCwd: true, allowedRoots: [] },
      json: (_res, b, st = 200) => { status = st; bodyText = JSON.stringify(b); },
      text: (_res, st, t) => { status = st; bodyText = t; },
    });

    // Loopback com header de proxy Tailscale Serve deve ser tratado como remoto e aplicar strictRemoteCwd
    await route.handler({
      req: { socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-forwarded-host': 'ai-hud-vps.tail2a765a.ts.net' } },
      res: {},
      url: new URL('http://127.0.0.1:8787/api/new'),
      body: { tool: 'Claude Code', cwd: path.join(os.tmpdir(), 'nao-autorizada') },
    });
    assert.equal(launched, false);
    assert.equal(status, 403);

    // Pasta sensível .ssh bloqueada mesmo em acesso local
    status = 0;
    await route.handler({
      req: { socket: { remoteAddress: '127.0.0.1' }, headers: {} },
      res: {},
      url: new URL('http://127.0.0.1:8787/api/new'),
      body: { tool: 'Claude Code', cwd: path.join(os.homedir(), '.ssh') },
    });
    assert.equal(launched, false);
    assert.equal(status, 403);
    assert.match(bodyText, /sensível/i);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
