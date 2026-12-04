# AI HUD: contrato da API

Usada pelos aparelhos e pelos outros PCs (peers). Autenticação: `?t=<token>` ou cookie `hud`.
**Regra:** só acrescentar campos. Renomear ou remover quebra aparelhos com a página antiga em cache e PCs
com versão anterior do HUD.

## GET /api/snapshot

| Parâmetro | Efeito |
|---|---|
| `desde=<versão>` | segura a resposta até a versão mudar (long-polling) |
| `espera=<s>` | prazo da espera, máx. 25 s (padrão 25) |

Sem `desde`, responde na hora. Uma versão de outro processo do servidor também responde na hora.

```
{
  now, tz,                 hora do PC (ms) e fuso (min): os aparelhos mostram horários pelo relógio do PC
  version,                 muda quando o conteúdo muda (desde 2026-10)
  appVersion,              versão do app web: diferente da do aparelho = mostrar "Atualizar app"
  remoteMode, ideListen,   modo remoto e escuta de sessões na IDE (Antigravity/VS Code)
  voiceStt,                indica se STT local/remoto está disponível
  quotas: { claude, codex, gemini: { plan, at, error, windows: { five_hour, seven_day, pro, flash, daily: { used, resetsAt, pace } } } },
  hours[24], days[7]:      { t, 'Claude Code', Codex, Gemini }   tokens novos por hora/dia
  today:                   { 'Claude Code'|Codex|Gemini: { fresh, cacheRead } }
  sessionsToday:           { 'Claude Code', Codex, Gemini, Antigravity, Ollama }
  costs:                   { usdToBrl, fxSource, fxUpdatedAt, today, week, month }  estimativa USD/BRL
  burn:                    { claude, codex, gemini: { start, end, used, window, points, projected, runsOutIn } }
  active[], recent[]:      cartões (abaixo); active ordenado com permissões primeiro
  machines[]:              { name, ok, error }          (hub)
  ollamas[]:               estado do Ollama de cada PC  (hub; o PC sozinho manda "ollama")
}
```

Cartão: `tool, id, where, model?, cwd?, project, title, start, end, state (working|waiting|idle|closed|permission),
lastTool, completedAt, tokens, prompts, lastPrompt, lastReply, lastReplyAt, context, contextWindow, key,
listening, queued, permission, canStop?, testFailed?, sharedSessionId?, handoffChain?, machine, pinned?,
alias?, group?`. Ids de sessões de outro PC: `m<n>:<id>`.

## GET /api/session?id=

Detalhe da sessão: os campos do cartão mais `cwd, models, input, output, cacheRead, cacheWrite, toolCalls,
tools, files, testRun, subagents, subTokens, where, canFocus, canStop, turns, history (todas as IAs, com
costura de handoffs), question, suggestions, sharedSession ({ id, rev, status, goal, summary, driver, tools,
nativesCount, decisions, pending, files, links, timeline, createdAt, updatedAt }), handoffChain,
quotaSuggestion, ollamaGeneration`.

## Ações (POST, corpo JSON)

| Rota | Corpo | Resposta |
|---|---|---|
| `/api/reply` | `{ id, key, tool, text }` | `{ queued, listening }` (Claude), `{ sent }` (Codex/Ollama) |
| `/api/permission` | `{ id, decision: allow\|deny, session }` | `{}`; 410 se já respondido |
| `/api/focus` | `{ id }` | `{ ok, message }` |
| `/api/remote` | `{ on }` | `{ remoteMode }` (repassado a todos os PCs) |
| `/api/ide-listen` | `{ on }` | `{ ideListen }` (ativa/desativa escuta contínua do hook Stop na IDE) |
| `/api/refresh` | — | snapshot; 429 se pedido há menos de 30 s |
| `/api/close` | `{ id }` | `{ ok, message }` (encerra/arquiva a sessão) |
| `/api/stop` | `{ id }` | `{ ok, message }` (interrompe só o turno em execução sem encerrar a sessão) |
| `/api/new` | `{ machine?, tool, model?, cwd?, prompt }` | `{ ok, id, tool, machine }` (403 se `strictRemoteCwd` bloquear pasta remota) |
| `/api/projects/pin` | `{ machine?, cwd, pinned }` | `{ ok, pinned[] }` (fixa/desfixa pasta favorita) |
| `/api/handoff` | `{ id, targetTool?, targetModel?, note? }` | `{ ok, id, tool, machine, handoffFile, fromId, fromTool }` |
| `/api/session-meta` | `{ id, pinned?, alias?, group? }` | `{ ok, id, meta: { pinned, alias, group } }` (fixa, renomeia ou agrupa sessão no Hub) |
| `/api/upload` | `{ id?, fileName, base64Data }` | `{ ok, path, relPath, name, size }` (anexa PNG/JPG/WEBP/GIF ≤ 10 MB em `inbox/attachments/`; repassa ao peer se `id` for `m<n>:...`) |

## Outras consultas (GET)

| Rota | Resposta |
|---|---|
| `GET /api/capabilities` | `{ machines: [{ name, online, local?, platform, home, pinned[], strictRemoteCwd, cwds[], tools }] }` |
| `GET /api/skills?cwd=&machine=&tool=` | `{ skills: [{ cmd, name, description, source }] }` (comandos `/` do projeto autorizado, AI Workspace, IAs locais e builtins) |
| `GET /api/skills/catalog?machine=` | Catálogo unificado de skills e plugins Claude/Codex/Antigravity/Workspace (com proxy multi-máquina) |
| `POST /api/skills/share`, `POST /api/skills/batch-share`, `POST /api/skills/plugin-update` | Compartilha skills entre CLIs via link/cópia ou atualiza cache de plugins |
| `GET /api/mcp/status?machine=`, `POST /api/mcp/import`, `POST /api/mcp/server`, `POST /api/mcp/delete`, `POST /api/mcp/sync`, `POST /api/mcp/install-preset` | Catálogo compartilhado de servidores MCP entre Claude Code, Codex e Antigravity (com segredos isolados em `${VAR}` e proxy multi-máquina) |
| `GET /api/fs/preview?id=&path=&mode=diff\|content` | `{ ok, path, mode, content, truncated, binary, redacted, fallback? }` (restrito ao `cwd` da sessão ou autorizado) |
| `GET /api/fs/image?id=&cwd=&machine=&path=&download=1` | Serve imagem binária (PNG/JPG/WEBP/GIF/SVG/BMP/ICO, até 15 MB) contida na pasta da sessão/projeto, com proxy multi-máquina e cabeçalho `Content-Disposition` opcional |
| `GET /api/fs/project-icon?cwd=&machine=` | Detecta automaticamente e serve o ícone do projeto (`project.godot`, `manifest.json`, `icon.*`, `favicon.*`, `logo.*`), retornando `204` se inexistente (com proxy multi-máquina) |
| `GET /api/fs/list?cwd=&path=&machine=` | `{ ok, dir, entries: [{ name, path, type, size }], truncated }` (pastas autorizadas) |
| `POST /api/fs/mkdir` | `{ cwd, name, machine? }` → `{ ok, path, relPath }` (cria subpasta segura dentro de pasta autorizada, com proxy multi-máquina) |
| `GET /api/fs/git?cwd=&machine=` | `{ ok, isRepo, branch, modified[], commits[] }` (pastas autorizadas) |
| `POST /api/fs/git-commit` | `{ cwd, machine?, message, push? }` → `{ ok, committed, nothingToCommit?, branch, hash, pushed, pushError? }` (`git add -A && git commit` seguro no projeto, com proxy multi-máquina) |
| `POST /api/fs/exec` | `{ cwd, machine?, command, timeoutMs? }` → `{ ok, code, timedOut, truncated, redacted, durationMs, stdout, stderr }` (terminal integrado em pastas autorizadas; desativável via `config.disableTerminal`) |
| `GET /api/pty/status` | `{ ok, available, backend, active }` (status do PTY nativo — `win32-conpty` no Windows ou `unix-pty` no Linux/macOS) |
| `WS /ws/pty` | WebSocket RFC 6455 nativo (`?cwd=&machine=&mode=resume\|cli\|shell&tool=&sessionId=&cols=&rows=&key=`) para terminal `xterm.js` interativo real (com proxy multi-máquina) |
| `POST /api/fs/pick-folder` | `{ machine?, initialDir? }` → `{ ok, path, canceled }` (abre o seletor nativo de pastas do sistema operacional na máquina escolhida) |
| `POST /api/fs/open-vscode` | `{ cwd, machine? }` → `{ ok, launched, message }` (abre a pasta autorizada no VS Code da máquina alvo) |
| `GET / PUT /api/run/config` | Lê (com auto-detecção 0-token de Godot, Front+Back, Node, Python, Docker, Rust, Go) ou salva `<cwd>/.ai-workspace/run.json` (proxy multi-máquina) |
| `POST /api/run/auto-configure` | Gera e valida `.ai-workspace/run.json` via IA quando o projeto ainda não tem perfil salvo |
| `GET /api/run/status` | `{ ok, running, profileId, profileName, kind, processes: [{ id, name, pid, status, exitCode, detectedUrls[], logs[] }] }` |
| `POST /api/run/start`, `POST /api/run/stop` | Inicia ou encerra a árvore de processos de um perfil do projeto (`{ cwd, machine?, profileId? / processId? }`, com suporte a GUI e compostos) |

## AI Workspace & Memória Compartilhada (`/api/workspace/*`, `/api/memory/*`)

| Rota | Efeito |
|---|---|
| `GET /api/workspace/index` | Índice `workspace.json` (`groups`, `groupMeta`, `entities`) + arquivos em `context/`, `knowledge/`, `skills/`, `inbox/handoffs/` |
| `POST /api/workspace/entity` | Cria entidade/projeto (`overview.card.json` + `notes.md` + pasta `media/`, com `group?`; valida subpasta se o workspace tiver `rootCwd`) |
| `PUT /api/workspace/entity` | Atualiza metadados de entidade/projeto (`title`, `description`, `group`, `pinned`, `projectBindings`) |
| `POST /api/workspace/entity/delete` | Remove entidade/projeto do `workspace.json` movendo sua pasta interna para `.ai-workspace/backups/deleted/` (nunca apaga a pasta de código do usuário) |
| `POST /api/workspace/group` | Cria, renomeia ou remove workspace (`{ name, renameFrom?, remove?, machine?, rootCwd? }`) |
| `POST /api/workspace/reorder` | Reordena workspaces (`groups[]`) e projetos (`entityIds[]`) ou move projeto para outro workspace (`moveEntity: { id, group }`, respeitando `rootCwd`) |
| `GET / PUT /api/workspace/entity/file` | Lê ou grava card (`.card.json`) / Markdown com verificação `baseHash` (`409 Conflict` em edição concorrente) + backup |
| `GET /api/workspace/entity/asset?id=&path=` | Serve `media/*` e `report.html` isolados (CSP restrita em HTML) |
| `POST /api/workspace/entity/media` | Upload seguro de imagem (PNG/JPG/WEBP/GIF, até 10 MB) para `media/` da entidade |
| `GET / PUT /api/workspace/doc` | Lê (`context/`, `knowledge/`, `skills/` ou `handoffs/`) ou grava (`context/`, `knowledge/`, `skills/`) documento global com proteção `409` |
| `GET / POST /api/workspace/sync` | Status e sincronização Git segura de `data/workspace/` (`add` → `commit` → `pull --rebase` → `push`, abortando rebase sem perda em caso de conflito `409`) |
| `GET/POST /api/workspace/peer-sync*` | Sincronização automática bidirecional VPS ↔ Local (`peer-sync`, `peer-sync/status`, `peer-sync/manifest`, `peer-sync/file`, `peer-sync/session-meta`) |
| `GET /api/workspace/project/docs` | Lista documentos Markdown reais do projeto (`docs/`, `README.md`, `.ai-workspace/reviews/`) classificados (`plan`, `spec`, `doc`, `review`) + status portátil (0 tokens) |
| `GET / PUT /api/workspace/project/doc` | Lê ou grava documento Markdown do projeto com proteção `409 Conflict` (`baseHash`) e federação multi-máquina |
| `POST /api/workspace/project/spec` | Cria especificação enxuta EGM Lite em `docs/specs/<slug>.md` (0 tokens) |
| `GET / PUT /api/workspace/project/board` | Lê ou grava o Quadro portátil em `<cwd>/.ai-workspace/board.card.json` (com `.git/info/exclude`, migração automática, cache offline no Hub e federação) |
| `POST /api/workspace/project/import-docs` | Extrai checklists (`- [ ]`/`- [x]`) e seções de `docs/` para o Quadro sem usar LLM (0 tokens) |
| `POST /api/workspace/project/board-undo` | Restaura o backup imediatamente anterior de `.ai-workspace/board.card.json` (desfazer importação ou última gravação) |
| `POST /api/workspace/project/sync-checkbox` | Sync reverso Quadro → Markdown: marca/desmarca `- [x]` / `- [ ]` no `docRef` ao concluir/reabrir card |
| `POST /api/workspace/project/review` | Revisão Goldfish (EGM Lite, 1 chamada contexto zero; `dryRun: true` retorna estimativa de tokens antes; salva parecer em `.ai-workspace/reviews/` e loga tokens) |
| `POST /api/workspace/project/structure-ai` | Estruturação opcional de docs em texto corrido via IA (`dryRun: true` para ver estimativa; retorna prévia sem sobrescrever) |
| `GET /api/workspace/usage` | Resumo e histórico de gasto de tokens do workflow EGM Lite (`data/workspace/workflow-usage.jsonl`) |
| `GET /api/memory?project=&cwd=&machine=` | Sem filtro: lista todos os projetos e pendências de Dreaming; com projeto: lê `MEMORY.md`, `current-state.md`, `pinned.md`, `decisions.md`, `pitfalls.md`, `dream-log.md`, `episodic[]` e `profile` (com encaminhamento ao peer dono e fallback `workspace-hub` offline) |
| `PUT /api/memory/file` | Edita arquivo de memória (ex.: `pinned.md`) com proteção `409`, backup e encaminhamento `machine?` |
| `POST /api/memory/dream` | Dispara consolidação (Dreaming) manual cota-aware (`{ project, cwd?, machine?, engine?, dryRun?, force?, ignoreQuota? }`) |
| `POST /api/memory/refresh-state` | Atualiza `current-state.md` de forma determinística com **0 tokens / 0 chamadas de LLM** (Git + Quadro + sessões recentes) |
| `POST /api/memory/undo` | Restaura o backup imediatamente anterior ao último Dreaming do projeto (suporta `machine?`) |
| `POST /api/memory/bridges` | Instala/atualiza pontes finas (`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`) preservando conteúdo existente (suporta `machine?`) |

## Web Push nativo (VAPID, `/api/push/*`)

| Rota | Efeito |
|---|---|
| `GET /api/push/public-key` | Retorna `{ enabled, publicKey, count }` para assinar Web Push no navegador/PWA |
| `POST /api/push/subscribe` | Registra assinatura `{ endpoint, keys: { p256dh, auth }, label? }` em `data/push-subscriptions.json` |
| `POST /api/push/unsubscribe` | Remove assinatura `{ endpoint }` |
| `POST /api/push/test` | Envia uma notificação de teste para todas as assinaturas ativas |

## Voz Local (`/api/voice/*`, STT Whisper + TTS)

| Rota | Efeito |
|---|---|
| `GET /api/voice/status` | Retorna `{ ok, stt, tts, configured, remoteOnline, engine: { stt, tts } }` (no Hub consulta peers online se local não tiver voz) |
| `POST /api/voice/transcribe` | Transcreve `{ audioBase64, mimeType?, language? }` via serviço local `voiceUrl` (`integrations/voice-server/server.py`) |
| `POST /api/voice/speak` | Sintetiza `{ text, voice? }` em `audio/wav` (ou JSON base64 com `?format=json`) usando `voiceUrl` ou Windows SAPI PT-BR nativo |

## Hooks (mesmo PC)

| Rota | Quem chama |
|---|---|
| `POST /hook/listen`, `POST /hook/unlisten`, `GET /hook/next?session=` | `integrations/claude/hook-stop.js` |
| `POST /hook/permission`, `GET /hook/permission?id=`, `POST /hook/permission-expire` | `integrations/claude/hook-permission.js` |
