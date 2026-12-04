// Regras puras da Base de Memória Compartilhada entre IAs por projeto e do Dreaming (camada core: sem I/O).
const { detectPathPlatform, normalizePath, samePath } = require('./path-guard');
const { redactSecrets } = require('./redact');

const MEMORY_MAX_LINES = 150;
const PROFILE_MAX_LINES = 50;
const PROFILE_REL_PATH = 'context/profile.md';
const MEMORY_FILES = Object.freeze(['MEMORY.md', 'current-state.md', 'pinned.md', 'decisions.md', 'pitfalls.md', 'dream-log.md']);
const EDITABLE_MEMORY_FILES = Object.freeze(['MEMORY.md', 'current-state.md', 'pinned.md', 'decisions.md', 'pitfalls.md']);
const DEFAULT_DREAM_ENGINES = Object.freeze(['Ollama', 'Gemini', 'Codex', 'Claude Code']);

function projectSlug(projectOrCwd) {
  const raw = String(projectOrCwd || '').trim().replace(/^\\\\\?\\/, '').replace(/[\\/]+$/, '');
  const base = raw.includes('/') || raw.includes('\\') ? raw.split(/[\\/]/).filter(Boolean).pop() : raw;
  return String(base || 'geral')
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64) || 'geral';
}

function enforceLineCap(markdown, maxLines = MEMORY_MAX_LINES) {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').trimEnd().split('\n');
  if (lines.length <= maxLines) return lines.join('\n') + '\n';
  const kept = lines.slice(0, Math.max(10, maxLines - 2));
  kept.push('');
  kept.push(`*(resumido ao limite de ${maxLines} linhas — detalhes em decisions.md, pitfalls.md e sessions/)*`);
  return kept.join('\n') + '\n';
}

function sessionMatchesProject(s, { project = '', cwd = '' } = {}) {
  if (!s || s.subagent) return false;
  if (cwd && s.cwd && samePath(s.cwd, cwd, detectPathPlatform(cwd || s.cwd))) return true;
  if (project) {
    const targetSlug = projectSlug(project);
    if (s.project && projectSlug(s.project) === targetSlug) return true;
    if (s.cwd && projectSlug(s.cwd) === targetSlug) return true;
  }
  return false;
}

function selectDeltaSessions(sessions, dreamState, { project = '', cwd = '', force = false } = {}) {
  const prevMap = (dreamState && dreamState.sessions) || {};
  const out = [];
  for (const s of sessions || []) {
    if (!sessionMatchesProject(s, { project, cwd })) continue;
    const endMs = Date.parse(s.end) || 0;
    const turns = Array.isArray(s.history) ? s.history.length : (s.prompts || 0);
    const hasContent = !!(turns || s.lastPrompt || s.lastReply || (s.files && Object.keys(s.files).length));
    if (!hasContent) continue;
    const prev = prevMap[s.id];
    if (force || !prev || endMs > (prev.endMs || 0) || turns > (prev.turns || 0)) {
      out.push(s);
    }
  }
  out.sort((a, b) => (Date.parse(a.end) || 0) - (Date.parse(b.end) || 0));
  return out;
}

function clip(text, max) {
  const s = String(text || '').trim();
  if (s.length <= max) return s;
  return s.slice(0, max - 1).trimEnd() + '…';
}

const DREAM_BATCH_SIZE = 12;

function selectDreamBatch(sessions, maxSessions = DREAM_BATCH_SIZE) {
  const list = Array.isArray(sessions) ? sessions : [];
  const limit = Math.max(1, Number(maxSessions) || DREAM_BATCH_SIZE);
  // Processa em ordem cronológica (mais antigas primeiro) para nunca descartar sessões acima do lote (R11)
  return list.slice(0, limit);
}

function buildSessionDigest(sessions, { maxSessions = DREAM_BATCH_SIZE, maxTurnsPerSession = 8 } = {}) {
  const picked = selectDreamBatch(sessions, maxSessions);
  const blocks = [];
  for (const s of picked) {
    const day = (s.end || s.start || '').slice(0, 10) || 'sem-data';
    const header = `### [${s.tool} · ${day}] id=${s.id}${s.machine ? ` (${s.machine})` : ''}`;
    const parts = [header];
    if (s.title || s.firstPrompt) parts.push(`Objetivo: ${clip(s.title || s.firstPrompt, 240)}`);
    const files = Object.keys(s.files || {}).slice(-15);
    if (files.length) parts.push(`Arquivos modificados: ${files.join(', ')}`);
    if (s.testRun) parts.push(`Testes: ${s.testRun.ok ? 'PASSOU' : 'FALHOU'} (${clip(s.testRun.command || '', 120)})`);
    const hist = Array.isArray(s.history) && s.history.length
      ? s.history.filter((m) => m && (m.role === 'user' || m.role === 'assistant')).slice(-maxTurnsPerSession)
      : [];
    if (hist.length) {
      for (const m of hist) {
        parts.push(`${m.role === 'user' ? 'User' : s.tool}: ${clip(m.content, m.role === 'user' ? 350 : 650)}`);
      }
    } else {
      if (s.lastPrompt) parts.push(`User: ${clip(s.lastPrompt, 350)}`);
      if (s.lastReply) parts.push(`${s.tool}: ${clip(s.lastReply, 650)}`);
    }
    blocks.push(parts.join('\n'));
  }
  return redactSecrets(blocks.join('\n\n')).text;
}

function buildDreamPrompt({ project, existing = {}, digest = '', gitLog = '', now = Date.now() }) {
  const day = new Date(now).toISOString().slice(0, 10);
  return redactSecrets([
    `Você é o consolidador de memória ("Dreaming") do projeto "${project}" (${day}).`,
    'Sua tarefa é consolidar o que várias IAs (Claude, Codex, Gemini/Antigravity, Ollama) fizeram nas sessões recentes em uma base de memória compartilhada, limpa, objetiva e sem segredos.',
    '',
    'REGRAS OBRIGATÓRIAS:',
    `1. Responda APENAS com um objeto JSON válido (sem texto antes ou depois).`,
    `2. "memoryMd": resumo vivo COMPACTO do projeto em Markdown, NO MÁXIMO ${MEMORY_MAX_LINES} linhas. Deve conter arquitetura essencial, convenções críticas, comandos úteis e pontos ativos.`,
    '3. "currentStateMd": estado atual enxuto (branch, o que está em andamento, pendências abertas). REMOVA itens já concluídos/commitados no git log abaixo (esquecimento ativo!).',
    '4. "decisionsAppend": apenas NOVAS decisões arquiteturais relevantes (Markdown com bullet points e origem ex. `[Claude 2026-11-23]`), ou "" se não houver novidade.',
    '5. "pitfallsAppend": apenas NOVAS armadilhas/bugs/peculiaridades do ambiente com causa e solução, ou "" se não houver novidade.',
    '6. "sessionNoteMd": resumo episódico curto do que foi feito neste ciclo para arquivo histórico.',
    '7. "summary": resumo de 1 linha das mudanças desta consolidação (ex.: "+2 decisões, -3 pendências concluídas").',
    '8. NUNCA inclua senhas, API keys, tokens ou segredos. Respeite as regras fixadas em pinned.md (que são imutáveis).',
    '',
    'Esquema JSON exato:',
    '{"memoryMd":"...","currentStateMd":"...","decisionsAppend":"...","pitfallsAppend":"...","sessionNoteMd":"...","summary":"..."}',
    '',
    '--- PINNED (IMUTÁVEL) ---',
    clip(existing.pinnedMd || '(vazio)', 2500),
    '--- MEMORY.md ATUAL ---',
    clip(existing.memoryMd || '(vazio)', 4500),
    '--- current-state.md ATUAL ---',
    clip(existing.currentStateMd || '(vazio)', 2500),
    '--- decisions.md ATUAL (trecho recente) ---',
    clip(existing.decisionsMd || '(vazio)', 2500),
    '--- pitfalls.md ATUAL (trecho recente) ---',
    clip(existing.pitfallsMd || '(vazio)', 2500),
    '--- GIT LOG RECENTE ---',
    clip(gitLog || '(indisponível)', 1500),
    '--- SESSÕES NOVAS (DELTA) ---',
    clip(digest || '(sem sessões)', 12000),
  ].join('\n')).text;
}

function tryJson(str) {
  try {
    const obj = JSON.parse(str);
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : null;
  } catch { return null; }
}

function extractTextFromCliStream(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const whole = tryJson(s);
  if (whole) {
    if (whole.memoryMd !== undefined) return s;
    if (typeof whole.response === 'string') return whole.response;
    if (typeof whole.result === 'string') return whole.result;
  }
  // Tenta extrair de JSONL (Codex `--json`, Antigravity `--output-format json|stream-json` ou Claude `--output-format json`)
  const lines = s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const chunks = [];
  let jsonLines = 0;
  for (const line of lines) {
    if (!line.startsWith('{')) continue;
    const obj = tryJson(line);
    if (!obj) continue;
    jsonLines++;
    if (obj.memoryMd !== undefined) return line;
    if (typeof obj.response === 'string') chunks.push(obj.response);
    else if (typeof obj.result === 'string') chunks.push(obj.result);
    else if (typeof obj.text === 'string') chunks.push(obj.text);
    else if (obj.item && typeof obj.item.text === 'string') chunks.push(obj.item.text);
    else if (obj.message && typeof obj.message.content === 'string') chunks.push(obj.message.content);
  }
  return jsonLines > 0 && chunks.length ? chunks.join('\n') : s;
}

function parseDreamResponse(raw) {
  const text = extractTextFromCliStream(raw);
  let obj = tryJson(text);
  if (!obj) {
    const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
    if (fenced) obj = tryJson(fenced[1].trim());
  }
  if (!obj) {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) obj = tryJson(text.slice(start, end + 1));
  }
  if (!obj || typeof obj.memoryMd !== 'string' || !obj.memoryMd.trim()) {
    throw Object.assign(new Error('O modelo de Dreaming não retornou um JSON estruturado válido.'), { status: 502 });
  }
  const clean = (v) => redactSecrets(String(v || '').trim()).text;
  return {
    memoryMd: enforceLineCap(clean(obj.memoryMd), MEMORY_MAX_LINES),
    currentStateMd: clean(obj.currentStateMd || '# Estado atual\n\n(sem pendências abertas)') + '\n',
    decisionsAppend: clean(obj.decisionsAppend || ''),
    pitfallsAppend: clean(obj.pitfallsAppend || ''),
    sessionNoteMd: clean(obj.sessionNoteMd || ''),
    summary: clip(clean(obj.summary || 'Memória consolidada.'), 200),
  };
}

function numOrZero(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0;
}

// Extrai contagem real de tokens retornada por Ollama, Claude (--output-format json), Codex (--json) ou Gemini (stream-json).
// Quando a CLI não expõe telemetria de uso, estima por caracteres (~4 chars/token) e marca estimated: true.
function extractDreamUsage(raw, { prompt = '', outputText = '' } = {}) {
  const promptChars = String(prompt || '').length;
  const outputChars = String(outputText || '').length;
  const text = String(raw || '').trim();

  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let costUsd = null;
  let found = false;

  const inspectObj = (obj) => {
    if (!obj || typeof obj !== 'object') return;
    // Ollama /api/chat
    if (typeof obj.prompt_eval_count === 'number' || typeof obj.eval_count === 'number') {
      inputTokens = numOrZero(obj.prompt_eval_count);
      outputTokens = numOrZero(obj.eval_count);
      found = true;
    }
    // Claude Code (--output-format json) ou Codex (turn.completed -> usage) ou stream-json genérico
    const u = obj.usage || obj.usageMetadata || (obj.response && obj.response.usageMetadata) || (obj.message && obj.message.usage);
    if (u && typeof u === 'object') {
      const inp = numOrZero(u.input_tokens ?? u.promptTokenCount ?? u.prompt_tokens);
      const out = numOrZero(u.output_tokens ?? u.candidatesTokenCount ?? u.completion_tokens);
      const cache = numOrZero(u.cache_read_input_tokens ?? u.cache_read_tokens ?? u.cached_input_tokens ?? u.cachedContentTokenCount ?? u.cache_creation_input_tokens);
      if (inp > 0 || out > 0 || cache > 0) {
        inputTokens = inp;
        outputTokens = out;
        cacheReadTokens = cache;
        found = true;
      }
    }
    if (typeof obj.total_cost_usd === 'number' && Number.isFinite(obj.total_cost_usd)) {
      costUsd = Math.round(obj.total_cost_usd * 1e6) / 1e6;
    }
  };

  if (text) {
    const whole = tryJson(text);
    if (whole) inspectObj(whole);
    else {
      for (const line of text.split(/\r?\n/)) {
        const t = line.trim();
        if (!t.startsWith('{')) continue;
        inspectObj(tryJson(t));
      }
    }
  }

  const estimated = !found;
  if (estimated) {
    inputTokens = promptChars ? Math.ceil(promptChars / 4) : 0;
    outputTokens = outputChars ? Math.ceil(outputChars / 4) : 0;
  }
  const totalTokens = inputTokens + outputTokens;
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    totalTokens,
    costUsd,
    estimated,
    promptChars,
    outputChars,
  };
}

function fmtTok(n) {
  const v = numOrZero(n);
  if (v >= 1000) return `${(v / 1000).toFixed(1)}k`;
  return String(Math.round(v));
}

function formatDreamUsageCompact(u) {
  if (!u || typeof u !== 'object') return '0 tok';
  const cachePart = u.cacheReadTokens > 0 ? ` / cache ${fmtTok(u.cacheReadTokens)}` : '';
  const tag = u.estimated ? 'est.' : 'real';
  const costPart = typeof u.costUsd === 'number' && u.costUsd > 0 ? `, $${u.costUsd.toFixed(4)}` : '';
  return `${fmtTok(u.totalTokens)} tok (in ${fmtTok(u.inputTokens)} / out ${fmtTok(u.outputTokens)}${cachePart}, ${tag}${costPart})`;
}

function maxQuotaUsedPct(tool, quotas) {
  if (!quotas || typeof quotas !== 'object') return null;
  const key = tool === 'Claude Code' ? 'claude' : tool === 'Codex' ? 'codex' : tool === 'Gemini' ? 'gemini' : null;
  if (!key || !quotas[key] || !quotas[key].windows) return null;
  const wins = Object.values(quotas[key].windows).filter((w) => w && typeof w.used === 'number');
  if (!wins.length) return null;
  return Math.max(...wins.map((w) => w.used));
}

function selectDreamEngine({
  engines = DEFAULT_DREAM_ENGINES,
  quotas = null,
  availableTools = {},
  preferredModels = {},
  maxQuotaPct = 60,
  ignoreQuota = false,
} = {}) {
  const skipped = [];
  for (const engine of engines) {
    const info = availableTools[engine];
    if (!info || !info.available) {
      skipped.push(`${engine}: indisponível`);
      continue;
    }
    if (engine === 'Ollama') {
      const model = preferredModels.Ollama || info.defaultModel || '';
      if (!model) { skipped.push('Ollama: sem modelo instalado'); continue; }
      return { engine: 'Ollama', model, reason: 'Ollama local (custo zero de cota)' };
    }
    const used = maxQuotaUsedPct(engine, quotas);
    if (!ignoreQuota && used !== null && used >= maxQuotaPct) {
      skipped.push(`${engine}: cota em ${Math.round(used)}% (teto ${maxQuotaPct}%)`);
      continue;
    }
    const model = preferredModels[engine] || info.defaultModel || '';
    const note = used !== null ? `cota em ${Math.round(used)}%` : 'cota não reportada';
    return { engine, model, reason: `${engine} (${note})` };
  }
  return { engine: null, model: '', reason: skipped.length ? skipped.join('; ') : 'nenhum motor configurado' };
}

function normalizeUserProfile(markdown, maxLines = PROFILE_MAX_LINES) {
  const raw = String(markdown || '').trim();
  if (!raw) return '';
  const safe = redactSecrets(raw).text;
  const lines = safe.replace(/\r\n/g, '\n').trimEnd().split('\n');
  if (lines.length <= maxLines) return lines.join('\n') + '\n';
  const kept = lines.slice(0, Math.max(8, maxLines - 1));
  kept.push(`*(perfil resumido ao limite de ${maxLines} linhas)*`);
  return kept.join('\n') + '\n';
}

// Extrai itens/seções mais relevantes de um arquivo Markdown em formato de índice compacto de 1 linha (camada L1).
function extractOneLineSummary(markdown, { maxItems = 5, maxCharsPerItem = 140, preferTail = false } = {}) {
  const safe = redactSecrets(String(markdown || '')).text.replace(/\r\n/g, '\n');
  const lines = safe.split('\n');
  const picked = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || /^<!--/.test(line) || /^---+$/.test(line)) continue;
    if (/^#\s+/.test(line)) continue; // ignora H1 genérico do arquivo
    if (/^[-*+]\s+/.test(line)) {
      const text = line.replace(/^[-*+]\s+/, '').replace(/\s+/g, ' ').trim();
      if (text) picked.push(clip(text, maxCharsPerItem));
      continue;
    }
    if (/^#{2,3}\s+/.test(line)) {
      const heading = line.replace(/^#{2,3}\s+/, '').replace(/\s+/g, ' ').trim();
      if (heading) picked.push(clip(heading, maxCharsPerItem));
    }
  }
  if (!picked.length) {
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || /^#/.test(line) || /^>/.test(line)) continue;
      picked.push(clip(line.replace(/\s+/g, ' '), maxCharsPerItem));
      if (picked.length >= maxItems) break;
    }
  }
  const unique = [];
  const seen = new Set();
  for (const item of picked) {
    const key = item.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }
  if (unique.length <= maxItems) return unique;
  return preferTail ? unique.slice(-maxItems) : unique.slice(0, maxItems);
}

// Monta briefing em camadas L0 / L1 / L2 (Progressive Disclosure) com orçamento rígido de caracteres:
// - L0: `pinned.md` (sempre preservado intacto primeiro) + perfil pessoal transversal (fallback abaixo das regras do repo/projeto)
// - L1: índice compacto de 1 linha de `current-state.md`, `MEMORY.md`, `decisions.md` e `pitfalls.md` no saldo restante
// - L2: ponteiro curto para leitura completa sob demanda via MCP (`memory_read` / `memory_search`)
function buildTieredMemoryBrief({
  pinnedMd = '',
  profileMd = '',
  memoryMd = '',
  currentStateMd = '',
  decisionsMd = '',
  pitfallsMd = '',
  project = '',
  maxChars = 3000,
} = {}) {
  const budget = Math.max(400, Number(maxChars) || 3000);
  const sections = [];
  let used = 0;

  const tryPush = (block, { mustInclude = false } = {}) => {
    const clean = String(block || '').trim();
    if (!clean) return false;
    const sep = sections.length ? 2 : 0;
    if (used + sep + clean.length <= budget) {
      sections.push(clean);
      used += sep + clean.length;
      return true;
    }
    if (mustInclude) {
      const avail = Math.max(0, budget - used - sep);
      if (avail > 40) {
        const clipped = clip(clean, avail);
        sections.push(clipped);
        used += sep + clipped.length;
        return true;
      }
    }
    return false;
  };

  // L2 footer reservado (~130 chars) para garantir ponteiro sob demanda se houver conteúdo L1/L2
  const hasL2Files = !!(String(memoryMd || '').trim() || String(decisionsMd || '').trim() || String(pitfallsMd || '').trim() || String(currentStateMd || '').trim());
  const l2Footer = hasL2Files
    ? `_Detalhes completos (L2): use MCP \`memory_read\` / \`memory_search\`${project ? ` (project="${projectSlug(project)}")` : ''} apenas quando precisar._`
    : '';
  const reserveFooter = l2Footer ? l2Footer.length + 2 : 0;

  // ---- L0: Regras fixadas do projeto (nunca descartadas por arquivos longos) ----
  const safePinned = redactSecrets(String(pinnedMd || '').trim()).text;
  if (safePinned) {
    tryPush(`### Regras Fixadas (L0 · pinned.md)\n${safePinned}`, { mustInclude: true });
  }

  // ---- L0 fallback: Perfil pessoal transversal (sempre abaixo de regras do repo e do projeto) ----
  const normProfile = normalizeUserProfile(profileMd, PROFILE_MAX_LINES).trim();
  if (normProfile) {
    const profileMax = Math.max(240, Math.min(900, Math.floor((budget - used - reserveFooter) * 0.45)));
    if (budget - used - reserveFooter > 120) {
      const profileBody = normProfile.length <= profileMax ? normProfile : clip(normProfile, profileMax);
      tryPush(`### Perfil Pessoal (L0 fallback · abaixo das regras do repo/projeto)\n${profileBody}`);
    }
  }

  // ---- L1: Índices enxutos de 1 linha no orçamento restante ----
  const l1Sources = [
    { label: 'Estado atual (`current-state.md`)', text: currentStateMd, maxItems: 5, preferTail: false },
    { label: 'Resumo do projeto (`MEMORY.md`)', text: memoryMd, maxItems: 5, preferTail: false },
    { label: 'Decisões recentes (`decisions.md`)', text: decisionsMd, maxItems: 4, preferTail: true },
    { label: 'Armadilhas (`pitfalls.md`)', text: pitfallsMd, maxItems: 4, preferTail: true },
  ];

  const l1Lines = [];
  for (const src of l1Sources) {
    const items = extractOneLineSummary(src.text, { maxItems: src.maxItems, maxCharsPerItem: 120, preferTail: src.preferTail });
    if (!items.length) continue;
    l1Lines.push(`- **${src.label}:** ${items.join(' · ')}`);
  }

  if (l1Lines.length) {
    const availForL1 = budget - used - reserveFooter - (sections.length ? 2 : 0);
    const header = '### Índice de Memória (L1)';
    if (availForL1 > header.length + 30) {
      let acc = header;
      for (const line of l1Lines) {
        if (acc.length + 1 + line.length <= availForL1) {
          acc += `\n${line}`;
        } else {
          const rem = availForL1 - acc.length - 1;
          if (rem > 36) acc += `\n${clip(line, rem)}`;
          break;
        }
      }
      if (acc.length > header.length) tryPush(acc);
    }
  }

  if (l2Footer) tryPush(l2Footer);

  return sections.join('\n\n');
}

function extractManualNotesSection(existingStateMd = '') {
  const raw = String(existingStateMd || '').replace(/\r\n/g, '\n');
  const m = /^##\s+Notas manuais\s*$/im.exec(raw);
  if (!m) return '';
  const after = raw.slice(m.index + m[0].length);
  const nextHeading = /\n##\s+/.exec(after);
  const body = (nextHeading ? after.slice(0, nextHeading.index) : after).trim();
  return body;
}

// Síntese determinística (0 chamadas de LLM, 0 tokens) de `current-state.md` a partir de Git + Board + Sessões recentes.
function buildZeroLlmCurrentState({
  project = '',
  git = null,
  sessions = [],
  boardItems = [],
  existingStateMd = '',
  now = Date.now(),
} = {}) {
  const day = new Date(now).toISOString().slice(0, 10);
  const stamp = new Date(now).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
  const title = String(project || 'Projeto').trim();
  const lines = [
    `# Estado atual — ${title}`,
    '',
    `> Atualizado automaticamente em ${stamp} (0-LLM · 0 tokens)`,
    '',
  ];

  // 1. Estado do Git (branch, alterações pendentes e últimos commits)
  if (git && git.isRepo) {
    lines.push('## Git');
    lines.push(`- **Branch:** \`${git.branch || 'HEAD'}\``);
    const mod = Array.isArray(git.modified) ? git.modified : [];
    if (mod.length) {
      const sample = mod.slice(0, 10).map((m) => `\`${m.code ? `${m.code} ` : ''}${m.path}\``).join(', ');
      lines.push(`- **Alterações não commitadas (${mod.length}):** ${sample}${mod.length > 10 ? ` (+${mod.length - 10})` : ''}`);
    } else {
      lines.push('- **Working tree:** limpo');
    }
    const commits = Array.isArray(git.commits) ? git.commits.slice(0, 5) : [];
    if (commits.length) {
      lines.push('- **Commits recentes:**');
      for (const c of commits) {
        const cDay = c.date ? ` (${String(c.date).slice(0, 10)})` : '';
        lines.push(`  - \`${c.hash}\`${cDay} ${clip(c.message || '', 110)}`);
      }
    }
    lines.push('');
  }

  // 2. Tarefas ativas no Quadro (.ai-workspace/board.card.json)
  const activeCards = (Array.isArray(boardItems) ? boardItems : [])
    .filter((it) => it && !it.archived && ['in-progress', 'review', 'spec'].includes(it.status || 'idea'));
  if (activeCards.length) {
    const order = { 'in-progress': 0, review: 1, spec: 2 };
    activeCards.sort((a, b) => (order[a.status] - order[b.status]) || ((b.updatedAt || 0) - (a.updatedAt || 0)));
    const labelMap = { 'in-progress': 'Em andamento', review: 'Revisão', spec: 'Spec/Plano' };
    lines.push('## Tarefas ativas no Quadro');
    for (const it of activeCards.slice(0, 10)) {
      const docPart = it.docRef ? ` (\`${it.docRef}\`)` : '';
      lines.push(`- [${labelMap[it.status] || it.status}] ${clip(it.title || it.id, 110)}${docPart}`);
    }
    lines.push('');
  }

  // 3. Sessões recentes e último resultado de testes
  const recent = (Array.isArray(sessions) ? sessions : [])
    .filter((s) => s && !s.subagent)
    .slice()
    .sort((a, b) => (Date.parse(b.end || b.start || 0) || 0) - (Date.parse(a.end || a.start || 0) || 0))
    .slice(0, 6);

  if (recent.length) {
    const withTests = recent.find((s) => s.testRun);
    if (withTests && withTests.testRun) {
      lines.push('## Testes');
      lines.push(`- **Última execução:** ${withTests.testRun.ok ? 'PASSOU' : 'FALHOU'}${withTests.testRun.command ? ` (\`${clip(withTests.testRun.command, 90)}\`)` : ''}`);
      if (withTests.testRun.summary) lines.push(`- **Resumo:** ${clip(withTests.testRun.summary, 180)}`);
      lines.push('');
    }

    const touchedFiles = [];
    const seenF = new Set();
    for (const s of recent) {
      for (const f of Object.keys(s.files || {})) {
        if (!seenF.has(f)) { seenF.add(f); touchedFiles.push(f); }
      }
    }
    if (touchedFiles.length) {
      lines.push('## Arquivos tocados recentemente');
      lines.push(`- ${touchedFiles.slice(0, 12).map((f) => `\`${f}\``).join(', ')}${touchedFiles.length > 12 ? ` (+${touchedFiles.length - 12})` : ''}`);
      lines.push('');
    }

    lines.push('## Sessões recentes');
    for (const s of recent.slice(0, 5)) {
      const sDay = String(s.end || s.start || day).slice(0, 10);
      const topic = clip(s.alias || s.title || s.firstPrompt || s.lastPrompt || '(sem título)', 100);
      lines.push(`- [${s.tool || 'IA'} · ${sDay}${s.machine ? ` · ${s.machine}` : ''}] ${topic}`);
    }
    lines.push('');
  }

  if ((!git || !git.isRepo) && !activeCards.length && !recent.length) {
    lines.push('*(nenhuma atividade recente de Git, Quadro ou sessões detectada)*');
    lines.push('');
  }

  // Preserva notas manuais anteriores do usuário, se existirem
  const manual = extractManualNotesSection(existingStateMd);
  if (manual) {
    lines.push('## Notas manuais');
    lines.push(manual);
    lines.push('');
  }

  const safe = redactSecrets(lines.join('\n')).text;
  return enforceLineCap(safe, 120);
}

function buildBridgeSnippet(memoryRelDir = '.ai-memory', { hasProfile = false, profileRef = 'context/profile.md' } = {}) {
  const dir = normalizePath(memoryRelDir, 'linux').replace(/\/+$/, '');
  const lines = [
    '<!-- ai-hud-memory-bridge:start -->',
    '## Memória Compartilhada e Quadro do Projeto (AI HUD)',
    'Ordem de precedência: **1) pedido atual > 2) regras deste repositório > 3) memória do projeto > 4) perfil pessoal global**.',
    `- **L0/L1 (leia primeiro):** consulte \`${dir}/pinned.md\` e \`${dir}/current-state.md\` (e \`${dir}/MEMORY.md\` se precisar de contexto arquitetural).`,
    `- **L2 (sob demanda):** consulte \`${dir}/decisions.md\`, \`${dir}/pitfalls.md\` e \`${dir}/sessions/\` apenas quando relevante, preferindo MCP \`memory_search\` (aceita \`filePath\`) ou \`memory_read\`.`,
  ];
  if (hasProfile) {
    lines.push(`- **Perfil pessoal (fallback):** consulte via MCP \`memory_read(project: "_profile")\` (\`${profileRef}\`) quando o repositório não especificar preferência.`);
  }
  lines.push('- **Quadro portátil:** `.ai-workspace/board.card.json` (`ai-card` v1; status: `idea`, `spec`, `in-progress`, `review`, `done`). Prefira MCP `board_read` / `board_update_status` (sincronizando checkboxes `- [x]` em `docRef`).');
  lines.push('<!-- ai-hud-memory-bridge:end -->');
  return lines.join('\n');
}

function formatMemoryContextBlock({ pinnedMd = '', memoryMd = '', currentStateMd = '', profileMd = '', decisionsMd = '', pitfallsMd = '', maxChars = 0 }) {
  if (maxChars > 0) {
    return buildTieredMemoryBrief({ pinnedMd, profileMd, memoryMd, currentStateMd, decisionsMd, pitfallsMd, maxChars });
  }
  const parts = [];
  if (pinnedMd.trim()) parts.push(`## Regras Fixadas (pinned)\n${pinnedMd.trim()}`);
  if (profileMd && profileMd.trim()) parts.push(`## Perfil Pessoal (fallback)\n${normalizeUserProfile(profileMd).trim()}`);
  if (memoryMd.trim()) parts.push(`## Memória do Projeto\n${memoryMd.trim()}`);
  if (currentStateMd.trim()) parts.push(`## Estado Atual\n${currentStateMd.trim()}`);
  return parts.join('\n\n');
}

module.exports = {
  MEMORY_MAX_LINES,
  PROFILE_MAX_LINES,
  PROFILE_REL_PATH,
  MEMORY_FILES,
  EDITABLE_MEMORY_FILES,
  DEFAULT_DREAM_ENGINES,
  DREAM_BATCH_SIZE,
  projectSlug,
  enforceLineCap,
  normalizeUserProfile,
  extractOneLineSummary,
  buildTieredMemoryBrief,
  buildZeroLlmCurrentState,
  sessionMatchesProject,
  selectDeltaSessions,
  selectDreamBatch,
  buildSessionDigest,
  buildDreamPrompt,
  parseDreamResponse,
  extractDreamUsage,
  formatDreamUsageCompact,
  maxQuotaUsedPct,
  selectDreamEngine,
  buildBridgeSnippet,
  formatMemoryContextBlock,
};
