const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCwdAuthorizer } = require('../../src/api/cwd-auth');
const { resolveProjectMemoryDir } = require('../../src/collect/memory');

test('createCwdAuthorizer autoriza caminhos cross-OS registrados em workspace.json e bloqueia caminhos desconhecidos', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-hud-cross-os-'));
  try {
    const wsDir = path.join(tmp, 'workspace');
    fs.mkdirSync(wsDir, { recursive: true });
    fs.writeFileSync(path.join(wsDir, 'workspace.json'), JSON.stringify({
      format: 'ai-workspace',
      version: 1,
      entities: [
        {
          id: 'proj-linux',
          title: 'Proj Linux',
          folder: 'entities/proj-linux',
          steps: [],
          projectBindings: [{ machine: 'VPS-Oracle', cwd: '/home/ubuntu/meu-app' }],
        },
        {
          id: 'proj-win',
          title: 'Vulnerabilidades TRT18',
          folder: 'entities/vulnerabilidades-trt18',
          steps: [],
          projectBindings: [{ machine: 'MateusNote', cwd: 'D:\\Projetos TRT18\\vulnerabilidades' }],
        },
      ],
    }));

    const check = createCwdAuthorizer({
      dataDir: tmp,
      config: { strictRemoteCwd: true },
      collector: { current: () => ({ sessions: [] }) },
    });

    // Caminho de outro SO registrado em workspace.json deve ser autorizado
    const crossOk = check(process.platform === 'win32' ? '/home/ubuntu/meu-app' : 'D:\\Projetos TRT18\\vulnerabilidades');
    assert.equal(crossOk.ok, true);

    // Subpasta de outro SO dentro de uma raiz registrada deve ser autorizada
    const crossSub = check(process.platform === 'win32' ? '/home/ubuntu/meu-app/src' : 'D:\\Projetos TRT18\\vulnerabilidades\\docs');
    assert.equal(crossSub.ok, true);

    // Caminho de outro SO fora da allowlist deve continuar bloqueado
    const crossDeny = check(process.platform === 'win32' ? '/etc/passwd' : 'C:\\Windows\\System32');
    assert.equal(crossDeny.ok, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('resolveProjectMemoryDir usa workspace-hub quando cwd pertence a outro SO', () => {
  const crossCwd = process.platform === 'win32' ? '/home/ubuntu/meu-app' : 'D:\\Projetos TRT18\\vulnerabilidades';
  const res = resolveProjectMemoryDir({
    workspaceRoot: path.join(os.tmpdir(), 'ws-hub'),
    project: 'Vulnerabilidades TRT18',
    cwd: crossCwd,
    mode: 'in-repo',
  });
  assert.equal(res.mode, 'workspace-hub');
  assert.equal(res.slug, 'vulnerabilidades-trt18');
});
