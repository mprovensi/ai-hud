// POST /api/new: inicia uma nova sessão de IA nesta máquina ou repassa à máquina escolhida (peer)
const { isLoopback } = require('../auth');
const { createCwdAuthorizer } = require('../cwd-auth');
const { isSecretPath } = require('../../core/path-guard');

function isRemoteRequest(req, body) {
  if (body && body.remote === true) return true;
  const addr = req && req.socket && req.socket.remoteAddress;
  if (!isLoopback(addr)) return true;
  // Sob proxy reverso local (ex.: Tailscale Serve em 127.0.0.1:8787), headers forwarded indicam cliente externo
  const headers = (req && req.headers) || {};
  if (headers['x-forwarded-for'] || headers['x-forwarded-host'] || headers['tailscale-user-login']) return true;
  return false;
}

module.exports = ({ launch, peers, collector, machineName, dataDir, config, json, text }) => {
  const checkAuthorizedCwd = createCwdAuthorizer({ dataDir, config, collector });
  return [
    { method: 'POST', path: '/api/new', json: true, handler: async ({ req, res, url, body }) => {
      const isRemote = isRemoteRequest(req, body);
      const target = String(body.machine || '').trim();
      if (url.searchParams.get('local') !== '1' && target && target !== machineName) {
        const peer = peers.list.find((p) => p.name === target);
        if (!peer) return text(res, 404, `máquina "${target}" não encontrada`);
        try {
          const r = await peers.forward(peer, 'POST', '/api/new?local=1', {
            tool: body.tool, model: body.model, cwd: body.cwd, prompt: body.prompt, remote: isRemote,
          });
          if (r.status !== 200 || !r.json) return text(res, r.status || 502, r.text || `${peer.name} não respondeu`);
          collector.poke();
          if (typeof peers.poll === 'function') peers.poll(peer).then((changed) => { if (changed) collector.poke(); }).catch(() => {});
          const prefixed = r.json.id ? `m${peer.i}:${r.json.id}` : null;
          return json(res, { ...r.json, id: prefixed, machine: peer.name });
        } catch {
          return text(res, 502, `${peer.name} não respondeu`);
        }
      }
      const cleanCwd = String(body.cwd || '').trim();
      if (body.tool !== 'Ollama' && cleanCwd) {
        if (isSecretPath(cleanCwd)) {
          return text(res, 403, 'Pasta sensível bloqueada pela política de segurança.');
        }
        if (config && config.strictRemoteCwd && isRemote) {
          const check = checkAuthorizedCwd(cleanCwd);
          if (!check.ok) return text(res, 403, check.reason);
        }
      }
      const r = await launch({ tool: body.tool, model: body.model, cwd: body.cwd, prompt: body.prompt });
      if (r.status === 200) collector.poke();
      return typeof r.body === 'string'
        ? text(res, r.status, r.body)
        : json(res, { ...r.body, machine: machineName }, r.status);
    } },
  ];
};
