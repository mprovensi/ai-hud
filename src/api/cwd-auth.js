// Política unificada de autorização de pastas (`cwd`) para rotas de arquivos, workspace, memória e runner (camada api/).
// Não confia na query `?local=1` como privilégio; valida tanto o caminho normalizado quanto o caminho físico (symlinks/junctions).
const fs = require('fs');
const os = require('os');
const { detectPathPlatform, isCwdAllowed, isWithinRoot, isSecretPath, normalizePath } = require('../core/path-guard');
const { resolveWorkspaceRoot, resolveNearestRealPath } = require('../infra/workspace-paths');
const { recentCwds } = require('../collect/capabilities');
const { readWorkspaceJson } = require('../collect/workspace');

function safeReal(p) {
  if (!p) return '';
  try { return fs.realpathSync(p); } catch { return resolveNearestRealPath(p); }
}

function createCwdAuthorizer({ dataDir, config, collector }) {
  return function checkAuthorizedCwd(cwd, { allowHomeSubdirs = false } = {}) {
    const raw = String(cwd || '').trim();
    if (!raw) return { ok: false, reason: 'Informe a pasta do projeto.' };
    const targetPlatform = detectPathPlatform(raw, process.platform);
    const sameOs = targetPlatform === process.platform;
    const norm = normalizePath(raw, targetPlatform);
    if (!norm) return { ok: false, reason: 'Caminho de pasta inválido.' };
    if (isSecretPath(norm)) return { ok: false, reason: 'Pasta sensível bloqueada pela política de segurança.' };

    const home = sameOs ? os.homedir() : '';
    const realCwd = sameOs ? safeReal(norm) : norm;
    if (isSecretPath(realCwd)) return { ok: false, reason: 'Pasta sensível bloqueada pela política de segurança.' };
    const realHome = sameOs && home ? safeReal(home) : '';

    if (sameOs && allowHomeSubdirs && !(config && config.strictRemoteCwd) && home) {
      if (isWithinRoot(home, norm, targetPlatform) && (!realHome || isWithinRoot(realHome, realCwd, targetPlatform))) {
        return { ok: true };
      }
    }

    const sessions = (collector && typeof collector.current === 'function' && collector.current().sessions) || [];
    const knownCwds = recentCwds(sessions, (config && config.pinnedProjects) || []);
    const wsRoots = [];
    if (dataDir) {
      try {
        const ws = readWorkspaceJson(resolveWorkspaceRoot(dataDir, config));
        for (const m of Object.values(ws.groupMeta || {})) {
          if (m && m.rootCwd) wsRoots.push(m.rootCwd);
        }
        for (const e of (ws.entities || [])) {
          for (const b of (e.projectBindings || [])) {
            if (b && b.cwd) wsRoots.push(b.cwd);
          }
        }
      } catch {}
    }

    const allowedRoots = [...((config && config.allowedRoots) || []), ...wsRoots];
    const lexical = isCwdAllowed(norm, { allowedRoots, knownCwds, home, strict: true, platform: targetPlatform });
    if (!lexical.ok) return lexical;

    // Quando o caminho pertence a outro SO (ex.: VPS Linux autorizando projeto Windows do Workspace),
    // não há caminho físico local para resolver via realpathSync; a validação lexical acima já garante a allowlist.
    if (!sameOs) return { ok: true };

    // Também garante que o caminho físico (após resolver symlinks/junctions) continua dentro das raízes físicas autorizadas.
    const realAllowedRoots = allowedRoots.filter((r) => detectPathPlatform(r, process.platform) === process.platform).map(safeReal).filter(Boolean);
    const realKnownCwds = knownCwds.filter((r) => detectPathPlatform(r, process.platform) === process.platform).map(safeReal).filter(Boolean);
    const physical = isCwdAllowed(realCwd, {
      allowedRoots: realAllowedRoots,
      knownCwds: realKnownCwds,
      home: realHome,
      strict: true,
      platform: targetPlatform,
    });
    if (!physical.ok) {
      return { ok: false, reason: 'Caminho físico (symlink/junction) fora da lista de pastas autorizadas.' };
    }
    return { ok: true };
  };
}

module.exports = { createCwdAuthorizer };
