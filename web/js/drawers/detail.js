  // ---- Sobreposições: #s=<id> (detalhe) e #recentes ------------------------
  function stat(v, label) { return '<div class="stat"><div class="v">' + v + '</div><div class="k">' + label + '</div></div>'; }
  // Cabeçalho comum das gavetas: título à esquerda, ✕ redondo à direita
  function head(title, sub) {
    return '<div class="dtop row"><div class="grow"><div class="dtitle ell">' + title + '</div>' +
      (sub ? '<div class="dsub ell">' + sub + '</div>' : '') + '</div>' +
      '<button class="close" id="back" aria-label="Fechar">✕</button></div>';
  }
  function sessHead(x) {
    var idx = toolIndex(x.tool);
    var origins = { 'gemini-cli': 'Gemini CLI', antigravity: 'Antigravity', 'antigravity-cli': 'Antigravity CLI' };
    var origin = x.tool === 'Gemini' && origins[x.where] ? ' · ' + origins[x.where] : '';
    var sub = x.alias || x.title || '';
    if (x.group) sub = '[' + x.group + ']' + (sub ? ' · ' + sub : '');
    return head(toolIcon(idx) + (x.pinned ? '★ ' : '') + esc(x.project) + ' <small class="muted">' + esc(x.tool) + origin + machineTag(x) + '</small>',
      sub ? esc(sub) : '');
  }

  // Nome do PC da sessão: só aparece quando o hub junta mais de um PC
  function machineTag(x) {
    return snap && snap.machines && snap.machines.length > 1 && x.machine ? ' · 🖥 ' + esc(x.machine) : '';
  }

  // Gaveta da sessão: abas Conversa | Detalhes
  var moreOpen = store('hud.moreOpen') !== '0';

  function ollamaRuntime(d) {
    var list = snap && snap.ollamas || [];
    for (var i = 0; i < list.length; i++) if (d.machine && list[i].machine === d.machine) return list[i];
    return !d.machine && list.length === 1 ? list[0] : null;
  }
  var detailTab = 'convo', detailSessionId = '', detailFocusedId = '', qState = null;
  var dismissedCtx = {}, dismissedQuota = {}, techDetailsOpen = false;
  var handoffUi = { open: false, tool: '', machine: '', note: '', busy: false };
  var filePrev = { open: false, path: '', mode: 'diff', loading: false, error: '', data: null };
  var memUi = { open: false, loading: false, busy: false, error: '', data: null };

  function renderMemoryBox() {
    if (!memUi.open) return '';
    var m = memUi.data, html = '<div class="fprev" id="memBox">';
    html += '<div class="row fprev-head"><span class="path grow">🧠 Memória compartilhada</span>' +
      '<button type="button" class="fprev-tab on" id="memDream"' + (memUi.busy ? ' disabled' : '') + '>' +
      (memUi.busy ? 'Consolidando…' : '🌙 Dream') + '</button>' +
      '<button type="button" class="fprev-x" id="memClose" aria-label="Fechar memória">✕</button></div>';
    if (memUi.loading) {
      html += '<div class="fprev-msg">Carregando memória do projeto…</div>';
    } else if (memUi.error) {
      html += '<div class="fprev-msg err">' + esc(memUi.error) + '</div>';
    } else if (m) {
      var meta = [];
      meta.push(m.pendingCount ? m.pendingCount + ' sessão(ões) pendente(s)' : 'Tudo consolidado');
      if (m.lastDreamAt) meta.push('último Dream: ' + when(m.lastDreamAt));
      if (m.lastEngine) meta.push(m.lastEngine);
      html += '<div class="fprev-note">' + esc(meta.join(' · ')) + '</div>';
      var body = (m.files && (m.files['MEMORY.md'] || m.files['current-state.md']))
        ? (m.files['pinned.md'] ? '### 📌 Regras fixadas\n' + m.files['pinned.md'] + '\n\n' : '') +
          (m.files['MEMORY.md'] || '') +
          (m.files['current-state.md'] ? '\n\n' + m.files['current-state.md'] : '')
        : 'Nenhuma memória consolidada ainda para este projeto. Toque em "🌙 Dream" para gerar a primeira consolidação.';
      html += '<div class="md" style="padding:10px 11px;max-height:42vh;overflow:auto">' + renderMd(body) + '</div>';
    }
    return html + '</div>';
  }

  function renderDiffHtml(text) {
    var lines = String(text || '').split(/\r?\n/), out = [], i, line, cls;
    for (i = 0; i < lines.length; i++) {
      line = lines[i];
      cls = '';
      if (line.indexOf('+++') === 0 || line.indexOf('---') === 0) cls = 'diff-meta';
      else if (line.indexOf('@@') === 0) cls = 'diff-hunk';
      else if (line.charAt(0) === '+') cls = 'diff-add';
      else if (line.charAt(0) === '-') cls = 'diff-del';
      out.push(cls ? '<span class="' + cls + '">' + esc(line) + '</span>' : esc(line));
    }
    return out.join('\n');
  }

  function renderFilePreviewBox() {
    if (!filePrev.open) return '';
    var d = filePrev.data, isDiff = filePrev.mode === 'diff', html = '<div class="fprev" id="filePreviewBox">';
    html += '<div class="row fprev-head"><span class="path grow" title="' + esc(filePrev.path) + '">📄 ' + esc(filePrev.path) + '</span>' +
      '<button type="button" class="fprev-tab' + (isDiff ? ' on' : '') + '" id="fprevDiff">Diff</button>' +
      '<button type="button" class="fprev-tab' + (!isDiff ? ' on' : '') + '" id="fprevFile">Arquivo</button>' +
      '<button type="button" class="fprev-x" id="fprevClose" aria-label="Fechar prévia">✕</button></div>';
    if (filePrev.loading) {
      html += '<div class="fprev-msg">Carregando…</div>';
    } else if (filePrev.error) {
      html += '<div class="fprev-msg err">' + esc(filePrev.error) + '</div>';
    } else if (d) {
      var notes = [];
      if (d.fallback === 'no-diff') notes.push('Sem diff pendente — exibindo arquivo atual');
      if (d.redacted) notes.push('🔒 Segredos ocultados');
      if (d.truncated) notes.push('Parcial (limite 256 KB)');
      if (notes.length) html += '<div class="fprev-note">' + esc(notes.join(' · ')) + '</div>';
      if (d.binary) {
        html += '<div class="fprev-msg">Arquivo binário (' + (d.size || 0) + ' bytes) — prévia indisponível.</div>';
      } else {
        var body = d.mode === 'diff' ? renderDiffHtml(d.content) : esc(d.content || '(arquivo vazio)');
        html += '<pre class="fprev-pre"><code>' + body + '</code></pre>';
      }
    }
    return html + '</div>';
  }

  function renderSharedTimeline(d) {
    var sh = d && d.sharedSession;
    if (!sh) return '';
    var evLabels = { create: 'Início', handoff: 'Troca de IA', publish: 'Memória', link: 'Vínculo', update: 'Atualização' };
    var chain = sh.tools && sh.tools.length > 1 ? sh.tools.join(' → ') : '';
    var html = '<div class="panel stline-box" id="sharedTimelineBox">' +
      '<div class="row chead"><h2 class="grow">↪ Linha do tempo compartilhada</h2>' +
      '<span class="htime">' + esc(sh.id || '') + (sh.rev ? ' · rev ' + sh.rev : '') + '</span></div>';
    if (chain) {
      html += '<div class="stline-chain">' + esc(chain) + '</div>';
    }
    if (sh.goal) {
      html += '<div class="stline-goal"><b>Objetivo:</b> ' + esc(sh.goal) + '</div>';
    }
    if (sh.decisions && sh.decisions.length) {
      html += '<div class="stline-sub ok">Decisões (' + sh.decisions.length + ')</div><ul class="stline-list">';
      for (var di = 0; di < sh.decisions.length; di++) {
        html += '<li>' + esc(sh.decisions[di]) + '</li>';
      }
      html += '</ul>';
    }
    if (sh.pending && sh.pending.length) {
      html += '<div class="stline-sub warn">Pendências (' + sh.pending.length + ')</div><ul class="stline-list">';
      for (var pi = 0; pi < sh.pending.length; pi++) {
        html += '<li>' + esc(sh.pending[pi]) + '</li>';
      }
      html += '</ul>';
    }
    if (sh.timeline && sh.timeline.length) {
      html += '<div class="stline-sub">Eventos (' + sh.timeline.length + ')</div><div class="stline-rail">';
      for (var ei = 0; ei < sh.timeline.length; ei++) {
        var ev = sh.timeline[ei] || {};
        var lbl = evLabels[ev.type] || 'Atualização';
        var toolNm = ev.tool === 'Claude Code' ? 'Claude' : (ev.tool || 'IA');
        html += '<div class="stline-ev stline-t-' + esc(ev.type || 'update') + '">' +
          '<div class="stline-meta"><b>' + esc(toolNm) + '</b>' +
          '<span class="stline-tag">' + esc(lbl) + '</span>' +
          (ev.at ? '<span class="htime">' + esc(hm(ev.at)) + '</span>' : '') + '</div>' +
          (ev.text ? '<div class="stline-txt">' + esc(ev.text) + '</div>' : '') +
          '</div>';
      }
      html += '</div>';
    }
    if (sh.files && sh.files.length) {
      html += '<div class="stline-files muted">📄 ' + sh.files.length + ' arquivo(s) registrados na sessão</div>';
    }
    return html + '</div>';
  }

  function onlineOtherMachines(srcMachine) {
    var list = (snap && snap.machines) || [], out = [], i;
    for (i = 0; i < list.length; i++) {
      if (list[i] && list[i].ok && list[i].name && list[i].name !== srcMachine) out.push(list[i].name);
    }
    return out;
  }

  function renderHandoffPanel(d) {
    if (!handoffUi.open) return '';
    var tools = ['Claude Code', 'Codex', 'Gemini', 'Ollama'], i;
    var chosen = handoffUi.tool || (d.tool === 'Antigravity' ? 'Gemini' : d.tool) || 'Claude Code';
    var others = onlineOtherMachines(d.machine || '');
    var chosenMach = handoffUi.machine || (d.peerOffline && others.length ? others[0] : '');
    var html = '<div class="panel handoff-box" id="handoffBox">' +
      '<div class="row chead"><h2 class="grow">' + (d.peerOffline ? '↪ Assumir sessão de PC offline' : '↪ Handoff · Resumir e continuar') + '</h2>' +
      '<button type="button" class="fprev-x" id="handoffCancel" aria-label="Fechar">✕</button></div>' +
      '<div class="hsub">' + (d.peerOffline
        ? 'Usa o último contexto salvo de <b>' + esc(d.machine || 'origem') + '</b> + memória compartilhada para continuar em uma máquina online.'
        : 'Salva um documento <code># Handoff</code> sanitizado e abre uma sessão nova (na mesma máquina ou em outro PC online).') + '</div>';
    if (d.peerOffline || others.length) {
      html += '<div class="nlabel">Máquina de destino</div><div class="npick">';
      if (!d.peerOffline) {
        html += '<button type="button" class="npill' + (!chosenMach ? ' on' : '') + '" data-hm="">' + esc(d.machine ? d.machine + ' (mesma)' : 'Mesma máquina') + '</button>';
      }
      for (i = 0; i < others.length; i++) {
        html += '<button type="button" class="npill' + (chosenMach === others[i] ? ' on' : '') + '" data-hm="' + esc(others[i]) + '">🖥 ' + esc(others[i]) + '</button>';
      }
      if (d.peerOffline && !others.length) {
        html += '<span class="muted" style="font-size:.85em">Nenhuma máquina online disponível.</span>';
      }
      html += '</div>';
    }
    html += '<div class="nlabel">Continuar em</div><div class="npick">';
    for (i = 0; i < tools.length; i++) {
      var t = tools[i], on = chosen === t, idx = toolIndex(t);
      html += '<button type="button" class="npill' + (on ? ' on' : '') + '" data-ht="' + esc(t) + '">' +
        toolIcon(idx) + esc(t === 'Claude Code' ? 'Claude' : t) + '</button>';
    }
    var cantGo = handoffUi.busy || (d.peerOffline && !chosenMach);
    html += '</div><textarea id="handoffNote" class="ntext" rows="2" placeholder="Instrução opcional para a nova sessão (ex.: foque nos testes)…">' +
      esc(handoffUi.note || '') + '</textarea>' +
      '<div class="row qactions"><button type="button" class="pbtn allow" id="handoffGo"' + (cantGo ? ' disabled' : '') + '>' +
      (handoffUi.busy ? 'Assumindo…' : (chosenMach ? 'Assumir em ' + esc(chosenMach) : 'Criar Handoff e abrir sessão')) + '</button></div></div>';
    return html;
  }

  // ---- Markdown leve e seguro (ES5 / Safari 9, escapa HTML antes de formatar) ----
  function mdInline(text) {
    var s = esc(text), codes = [];
    s = s.replace(/`([^`\n]+)`/g, function (_, c) {
      codes.push('<code class="md-code">' + c + '</code>');
      return '\x00C' + (codes.length - 1) + '\x00';
    });
    s = s.replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');
    s = s.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,;:!?]|$)/g, '$1<i>$2</i>');
    return s.replace(/\x00C(\d+)\x00/g, function (_, i) { return codes[+i]; });
  }

  function isTableSep(line) { return /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(line) && line.indexOf('-') >= 0; }
  function tableCells(line) {
    var trimmed = line.replace(/^\s*\||\|\s*$/g, '');
    var parts = trimmed.split('|'), out = [];
    for (var i = 0; i < parts.length; i++) out.push(parts[i].replace(/^\s+|\s+$/g, ''));
    return out;
  }

  function renderMdBlock(block) {
    var lines = block.split(/\r?\n/), out = [], i = 0;
    while (i < lines.length) {
      var line = lines[i], trimmed = line.replace(/^\s+|\s+$/g, '');
      if (!trimmed) { i++; continue; }
      if (/^([-*_])\1{2,}$/.test(trimmed)) { out.push('<hr class="md-hr">'); i++; continue; }
      var h = /^(#{1,4})\s+(.+)$/.exec(trimmed);
      if (h) { out.push('<div class="md-h md-h' + h[1].length + '">' + mdInline(h[2]) + '</div>'); i++; continue; }
      if (/^>\s?/.test(trimmed)) {
        var bq = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
          bq.push(mdInline(lines[i].replace(/^\s*>\s?/, '')));
          i++;
        }
        out.push('<div class="md-bq">' + bq.join('<br>') + '</div>');
        continue;
      }
      if (line.indexOf('|') >= 0 && i + 1 < lines.length && isTableSep(lines[i + 1])) {
        var th = tableCells(line), tbl = '<div class="md-tbl"><table><thead><tr>', c;
        for (c = 0; c < th.length; c++) tbl += '<th>' + mdInline(th[c]) + '</th>';
        tbl += '</tr></thead><tbody>';
        i += 2;
        while (i < lines.length && lines[i].indexOf('|') >= 0 && lines[i].replace(/^\s+|\s+$/g, '')) {
          var td = tableCells(lines[i]);
          tbl += '<tr>';
          for (c = 0; c < td.length; c++) tbl += '<td>' + mdInline(td[c]) + '</td>';
          tbl += '</tr>';
          i++;
        }
        out.push(tbl + '</tbody></table></div>');
        continue;
      }
      if (/^\s*[-*•]\s+/.test(line)) {
        var ul = [];
        while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
          ul.push('<li>' + mdInline(lines[i].replace(/^\s*[-*•]\s+/, '')) + '</li>');
          i++;
        }
        out.push('<ul class="md-ul">' + ul.join('') + '</ul>');
        continue;
      }
      if (/^\s*\d+[.)]\s+/.test(line)) {
        var ol = [];
        while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
          ol.push('<li>' + mdInline(lines[i].replace(/^\s*\d+[.)]\s+/, '')) + '</li>');
          i++;
        }
        out.push('<ol class="md-ol">' + ol.join('') + '</ol>');
        continue;
      }
      var para = [];
      while (i < lines.length) {
        var l = lines[i], tr = l.replace(/^\s+|\s+$/g, '');
        if (!tr || /^(#{1,4})\s+/.test(tr) || /^>\s?/.test(tr) || /^([-*_])\1{2,}$/.test(tr) ||
            /^\s*[-*•]\s+/.test(l) || /^\s*\d+[.)]\s+/.test(l) ||
            (l.indexOf('|') >= 0 && i + 1 < lines.length && isTableSep(lines[i + 1]))) break;
        para.push(mdInline(l));
        i++;
      }
      out.push('<p class="md-p">' + para.join('<br>') + '</p>');
    }
    return out.join('');
  }

  function renderMd(raw) {
    var text = String(raw == null ? '' : raw), re = /```([^\n`]*)\n?([\s\S]*?)```/g, out = '', last = 0, m;
    while ((m = re.exec(text)) !== null) {
      if (m.index > last) out += renderMdBlock(text.slice(last, m.index));
      var code = m[2].replace(/\n$/, '');
      out += '<pre class="md-pre"><code>' + esc(code) + '</code></pre>';
      last = m.index + m[0].length;
    }
    if (last < text.length) out += renderMdBlock(text.slice(last));
    return out || '<p class="md-p">' + esc(text) + '</p>';
  }

  function formatToolSummary(tools) {
    if (!tools || !tools.length) return '';
    var uniq = [], seen = {}, i;
    for (i = 0; i < tools.length; i++) {
      if (!seen[tools[i]]) { seen[tools[i]] = true; uniq.push(tools[i]); }
    }
    var n = tools.length;
    return '⚙ ' + n + (n === 1 ? ' ferramenta' : ' ferramentas') + ' · ' + uniq.slice(0, 3).join(', ') + (uniq.length > 3 ? '…' : '');
  }

  // ---- Cartão interativo de múltipla escolha (AskUserQuestion / request_user_input / texto) ----
  function questionCard(d) {
    var q = d.question;
    if (!q || !q.questions || !q.questions.length) return '';
    var ro = q.mode === 'readonly', perm = q.mode === 'permission', i, j;
    var html = '<div class="panel qbox' + (perm ? ' permbox' : '') + '" id="qbox">' +
      '<h2>' + (perm ? '🔐 Pergunta da IA · aguardando resposta' : '❓ Pergunta da IA') + '</h2>';
    for (i = 0; i < q.questions.length; i++) {
      var item = q.questions[i], multi = !!item.multiSelect;
      html += '<div class="qitem" data-qi="' + i + '">' +
        '<div class="qprompt">' + (item.header ? '<span class="qtag">' + esc(item.header) + '</span>' : '') +
        esc(item.question) + '</div>' +
        '<div class="qhint">' + (multi ? 'Pode marcar várias opções' : 'Escolha uma opção') + '</div><div class="qopts">';
      for (j = 0; j < item.options.length; j++) {
        var opt = item.options[j];
        html += '<button type="button" class="qopt' + (ro ? ' qopt-ro' : '') + '" data-qi="' + i + '" data-oi="' + j + '"' +
          (ro ? ' disabled' : ' aria-pressed="false"') + '>' +
          '<span class="qmark' + (multi ? ' sq' : '') + '" aria-hidden="true"></span>' +
          '<span class="qopt-body"><span class="qopt-lbl">' + esc(opt.label) + '</span>' +
          (opt.description ? '<span class="qopt-desc">' + esc(opt.description) + '</span>' : '') +
          '</span></button>';
      }
      html += '</div>';
      if (!ro) {
        html += '<input type="text" class="qother" data-qi="' + i + '" placeholder="Outro ou observação (opcional)…">';
      }
      html += '</div>';
    }
    if (ro) {
      html += '<div class="qro-note">Responda esta pergunta no PC (esta ferramenta não aceita resposta remota pelo HUD).</div>';
    } else {
      html += '<div class="row qactions"><button type="button" class="pbtn allow" id="qSend" disabled>Enviar resposta</button>' +
        (perm ? '<button type="button" class="pbtn deny" id="qDeny">Negar</button>' : '') + '</div>';
    }
    return html + '</div>';
  }

  function buildQuestionPayload(questions, sel, others) {
    var answers = {}, lines = [], i, j;
    for (i = 0; i < questions.length; i++) {
      var q = questions[i], picked = [], map = sel[i] || {};
      for (j = 0; j < q.options.length; j++) if (map[j]) picked.push(q.options[j].label);
      var custom = String(others[i] || '').replace(/^\s+|\s+$/g, '');
      if (custom) picked.push(custom);
      if (!picked.length) continue;
      var val = picked.join(', ');
      answers[q.question] = val;
      lines.push(questions.length > 1 ? (i + 1) + '. ' + q.question + ': ' + val : val);
    }
    return { answers: answers, text: lines.join('\n') };
  }

  function bindQuestion(d) {
    qState = null;
    var box = $('qbox'), q = d.question;
    if (!box || !q || q.mode === 'readonly' || !q.questions || !q.questions.length) return;
    var sel = {}, others = {}, i;
    for (i = 0; i < q.questions.length; i++) { sel[i] = {}; others[i] = ''; }
    qState = { sel: sel, others: others };

    function hasAny() {
      for (var qi = 0; qi < q.questions.length; qi++) {
        if (String(others[qi] || '').replace(/^\s+|\s+$/g, '')) return true;
        for (var k2 in sel[qi]) if (sel[qi][k2]) return true;
      }
      return false;
    }
    function syncUi() {
      var btns = box.getElementsByTagName('button');
      for (var b = 0; b < btns.length; b++) {
        var bqi = btns[b].getAttribute('data-qi'), boi = btns[b].getAttribute('data-oi');
        if (bqi == null || boi == null) continue;
        var on = !!(sel[+bqi] && sel[+bqi][+boi]);
        btns[b].className = 'qopt' + (on ? ' sel' : '');
        btns[b].setAttribute('aria-pressed', on ? 'true' : 'false');
      }
      if ($('qSend')) $('qSend').disabled = !hasAny();
    }

    var btns = box.getElementsByTagName('button');
    for (i = 0; i < btns.length; i++) {
      if (btns[i].getAttribute('data-oi') == null) continue;
      btns[i].onclick = function () {
        var qi = +this.getAttribute('data-qi'), oi = +this.getAttribute('data-oi');
        if (q.questions[qi].multiSelect) {
          sel[qi][oi] = !sel[qi][oi];
        } else {
          var was = !!sel[qi][oi];
          sel[qi] = {};
          if (!was) sel[qi][oi] = true;
        }
        syncUi();
      };
    }
    var inputs = box.getElementsByTagName('input');
    for (i = 0; i < inputs.length; i++) {
      if (inputs[i].getAttribute('data-qi') == null) continue;
      inputs[i].oninput = function () {
        others[+this.getAttribute('data-qi')] = this.value;
        syncUi();
      };
    }
    syncUi();
    if ($('qSend')) $('qSend').onclick = function () {
      var payload = buildQuestionPayload(q.questions, sel, others);
      if (!payload.text) return;
      $('qSend').disabled = true;
      if ($('qDeny')) $('qDeny').disabled = true;
      if (q.mode === 'permission') {
        request('POST', '/api/permission', function (err) {
          if (err) {
            $('qSend').disabled = false;
            if ($('qDeny')) $('qDeny').disabled = false;
            return flash(err.message, false);
          }
          qState = null;
          d.permission = null;
          d.question = null;
          if (d.state === 'permission') d.state = 'working';
          flash('Resposta enviada.');
          renderDetail(d);
        }, { id: q.permissionId, decision: 'answer', answers: payload.answers, text: payload.text, session: d.id });
      } else {
        qState = null;
        d.question = null;
        sendReply(d, payload.text);
      }
    };
    if ($('qDeny')) $('qDeny').onclick = function () {
      $('qSend').disabled = $('qDeny').disabled = true;
      request('POST', '/api/permission', function (err) {
        if (err) flash(err.message, false); else flash('Negado.');
        qState = null;
        d.permission = null;
        d.question = null;
        if (d.state === 'permission') d.state = 'working';
        renderDetail(d);
      }, { id: q.permissionId, decision: 'deny', session: d.id });
    };
  }

  function ollamaMore(d) {
    var terminal = d.where === 'ollama-run', runtime = d.ollama || ollamaRuntime(d);
    var html = '<div class="stats">' + stat(terminal ? 'Terminal' : d.where === 'ollama-api' ? 'API' : d.where === 'ollama-hud' ? 'HUD' : 'App', 'origem') +
      stat(dur(Math.max(0, d.now - d.start)), terminal ? 'aberta há' : 'idade da conversa');
    if (!terminal && d.prompts > 0) html += stat(d.prompts, 'pedidos na conversa');
    if (!terminal && d.history && d.history.length) html += stat(d.history.length, 'mensagens exibidas');
    var tokens = (d.input || 0) + (d.output || 0) + (d.cacheWrite || 0);
    if (tokens > 0) html += stat(k(tokens), 'tokens registrados no HUD');
    var generation = d.ollamaGeneration;
    if (generation) {
      if (generation.outputTokens > 0) html += stat(k(generation.outputTokens), 'tokens da última resposta');
      if (generation.tokensPerSecond > 0) html += stat(Number(generation.tokensPerSecond).toFixed(1), 'tokens/s de geração');
      if (generation.totalMs > 0) html += stat((generation.totalMs / 1000).toFixed(1) + 's', 'tempo total da resposta');
    }
    html += '</div>';
    if (d.lastReply) html += '<h2>Última resposta' + replyTime(d) + '</h2><div class="quote lastreply" style="margin-bottom:12px">' + esc(d.lastReply) + '</div>';
    else if (terminal) html += '<p class="muted" style="margin-bottom:12px">O terminal não grava a última resposta para consulta no HUD.</p>';
    if (!generation) html += '<p class="muted" style="margin-bottom:12px">Tokens/s são registrados nas novas respostas geradas pelo HUD.</p>';
    var row = function (label, value) { return '<div class="dl"><span>' + esc(label) + '</span><span>' + esc(value) + '</span></div>'; };
    html += row('Modelo', d.models.join(', ') || 'Não informado');
    if (d.machine) html += row('PC', d.machine);
    var pid = /(?:^|:)ollama-run-(\d+)$/.exec(d.id);
    if (terminal && pid) html += row('Processo (PID)', pid[1]);
    if (d.start) html += row(terminal ? 'Terminal aberto' : 'Conversa iniciada', when(d.start));
    if (d.end && (!terminal || d.lastPrompt)) html += row(terminal ? 'Último registro no histórico compartilhado' : 'Última atividade', when(d.end));
    if (runtime) {
      html += row('Servidor Ollama', runtime.online ? 'Online' : 'Fora do ar');
      if (runtime.version) html += row('Versão', runtime.version);
      if (runtime.installed != null) html += row('Modelos instalados', runtime.installed);
      var loaded = null, models = runtime.models || [];
      for (var i = 0; i < models.length && !loaded; i++) {
        for (var j = 0; j < d.models.length; j++) {
          if (String(models[i].name).replace(/:latest$/, '') === String(d.models[j]).replace(/:latest$/, '')) loaded = models[i];
        }
      }
      if (runtime.online) html += row('Modelo na memória', loaded ? 'Carregado' : 'Não carregado');
      if (loaded && runtime.online) {
        if (loaded.params) html += row('Parâmetros', loaded.params);
        if (loaded.quant) html += row('Quantização', loaded.quant);
        if (loaded.size > 0) html += row('Memória do modelo', gb(loaded.size));
        if (loaded.vram > 0) html += row('VRAM do modelo', gb(loaded.vram));
        if (loaded.gpuPct != null) html += row('Memória na GPU', loaded.gpuPct + '%');
        if (loaded.expiresAt) html += row('Carregado até', hm(loaded.expiresAt));
      }
      var gpu = runtime.gpu;
      if (gpu) {
        html += row('GPU do PC', gpu.name);
        if (gpu.util != null && gpu.temp != null) html += row('Uso · temperatura da GPU', gpu.util + '% · ' + gpu.temp + '°C');
        if (gpu.memTotal > 0) html += row('VRAM do PC', gb(gpu.memUsed * 1048576) + ' / ' + gb(gpu.memTotal * 1048576));
      }
    }
    return html;
  }

  // Horário da última resposta no título do painel ("às 09:12", "ontem 18:40")
  function replyTime(d) { return d.lastReplyAt ? ' <span class="htime">· ' + when(d.lastReplyAt) + '</span>' : ''; }

  function speakIcon(name) {
    if (typeof icon === 'function') return icon(name);
    var p = name === 'stop'
      ? '<circle cx="12" cy="12" r="9"/><rect x="9" y="9" width="6" height="6" rx="1"/>'
      : name === 'volumeLoad'
        ? '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/>'
        : '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>';
    return '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true">' + p + '</svg>';
  }

  function renderConversation(d) {
    var msgs = d.history && d.history.length ? d.history : null;
    if (!msgs && (d.lastPrompt || d.lastReply)) {
      msgs = [];
      if (d.lastPrompt) msgs.push({ role: 'user', content: d.lastPrompt, at: 0 });
      if (d.lastReply) msgs.push({ role: 'assistant', content: d.lastReply, at: d.lastReplyAt || 0 });
    }
    var hasQ = !!(d.question && d.question.questions && d.question.questions.length);
    var html = '<div class="panel convpanel' + (hasQ ? ' has-q' : '') + '">';
    if (msgs && msgs.length) {
      var title = d.where === 'ollama-run' && !d.lastReply ? 'Últimos comandos no terminal' : 'Conversa';
      var subHtml = d.subagents > 0
        ? '<span class="csub ell" title="' + esc(d.subagents + (d.subagents === 1 ? ' subagente' : ' subagentes') + (d.subTokens ? ' · ' + k(d.subTokens) + ' tokens' : '')) + '">🤖 ' + d.subagents + (d.subagents === 1 ? ' subagente' : ' subagentes') + (d.subTokens ? ' · ' + k(d.subTokens) + ' tokens' : '') + '</span>'
        : '';
      html += '<div class="row chead"><h2>' + title + '</h2>' + subHtml + '<span class="grow"></span>' +
        (d.lastReply ? '<button type="button" class="speak-ico" id="speakLast" aria-pressed="false" aria-label="Ouvir última resposta" title="Ouvir última resposta">' + speakIcon('volume') + '</button>' : '') +
        (d.lastReplyAt ? '<span class="muted ctime">' + when(d.lastReplyAt) + '</span>' : '') + '</div>' +
        '<div class="convo lastreply" id="lastReply" tabindex="-1">';
      for (var i = 0; i < msgs.length; i++) {
        var m = msgs[i];
        if (m.role === 'handoff') {
          html += '<div class="hdiv"><span>↪ ' + esc(m.toTool || 'Outra IA') + ' assumiu a conversa' +
            (m.fromTool ? ' (' + esc(m.fromTool) + ' → ' + esc(m.toTool || '') + ')' : '') +
            (m.at ? ' · ' + when(m.at) : '') + '</span></div>';
          continue;
        }
        var isMe = m.role === 'user';
        if (!isMe && m.tools && m.tools.length) {
          html += '<div class="mtools">' + esc(formatToolSummary(m.tools)) + '</div>';
        }
        var multiAi = !!(d.handoffChain && d.handoffChain.length > 1);
        var aiBadge = (multiAi && !isMe && m.tool) ? '<div class="maitag">' + esc(m.tool) + '</div>' : '';
        html += '<div class="msg ' + (isMe ? 'me' : 'ai') + '">' + aiBadge +
          (isMe ? '<div class="mtxt">' + esc(m.content) + '</div>' : '<div class="md">' + renderMd(m.content) + '</div>') +
          (m.at ? '<div class="mt">' + when(m.at) + '</div>' : '') + '</div>';
      }
      if (d.state === 'working') {
        html += '<div class="mworking"><span class="pulse">●</span> ' + esc(d.lastTool ? 'executando ' + d.lastTool + '…' : 'pensando…') + '</div>';
      }
      html += '</div>';
    } else if (d.where === 'ollama-run') {
      html += '<div class="muted" style="font-size:.85em">Conversa no terminal (ollama run): o Ollama não grava essas conversas, então não dá para ler as respostas nem responder por aqui. Use Abrir no PC.</div>';
    } else {
      html += '<div class="empty">Nenhuma mensagem registrada nesta sessão ainda.</div>';
    }
    return html + '</div>';
  }

  function setConvoFit(on) {
    var ov = $('overlay');
    if (!ov) return;
    var cls = String(ov.className || '').replace(/\bconvo-fit\b/g, '').replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
    ov.className = on ? (cls ? cls + ' convo-fit' : 'convo-fit') : cls;
  }

  function renderDetail(d) {
    if (d.id !== detailSessionId) {
      detailSessionId = d.id;
      detailTab = 'convo';
      handoffUi = { open: false, tool: '', machine: '', note: '', busy: false };
      filePrev = { open: false, path: '', mode: 'diff', loading: false, error: '', data: null };
      memUi = { open: false, loading: false, busy: false, error: '', data: null };
    }
    var now = d.now, html = '';
    var pct = d.contextWindow ? Math.round(d.context / d.contextWindow * 100) : 0;
    var st = d.permission ? '<span class="badge perm">🔐 aguardando permissão</span>'
      : d.state === 'working' ? '<span class="badge working"><span class="pulse">●</span> trabalhando' + (d.lastTool ? ' · ' + esc(d.lastTool) : '') + '</span>'
      : d.state === 'waiting' ? (isSeen(d) ? '<span class="badge idle">visto</span>' : '<span class="badge waiting">sua vez há ' + dur(now - d.end) + '</span>')
      : d.state === 'idle' ? '<span class="badge idle">parada há ' + dur(now - d.end) + '</span>'
      : '<span class="badge closed">encerrada ' + when(d.end) + '</span>';
    html += sessHead(d);
    var places = { vscode: 'VS Code', terminal: 'terminal', 'claude-desktop': 'app Claude', 'codex-desktop': 'app Codex', antigravity: 'Antigravity', 'antigravity-cli': 'terminal', 'gemini-cli': 'terminal', 'ollama-app': 'app Ollama', 'ollama-run': 'terminal' };
    var activeLlm = d.models && d.models.length ? String(d.models[d.models.length - 1] || '') : '';
    var llmChip = activeLlm ? '<span class="llm-chip ell" title="LLM em uso: ' + esc(d.models.join(', ')) + '">' + esc(activeLlm) + '</span>' : '';
    html += '<div class="dstate row">' + st + llmChip + '<span class="muted grow ell dstate-meta">' + (pct ? 'ctx ' + pct + '% · ' : '') + dur(d.end - d.start) + '</span>' +
      '<div class="dstate-acts">' +
      (d.tool === 'Gemini' && d.where === 'antigravity' && !d.peerOffline ? '<button type="button" class="pcmini assume-btn" id="assumeHud" title="Assumir esta conversa no celular/iPad agora via Handoff para o agy CLI">📱 Assumir</button>' : '') +
      (d.peerOffline ? '<button type="button" class="pcmini assume-btn" id="openHandoffTop" title="Assumir esta sessão em outra máquina online">↪ Assumir</button>' : (d.tool !== 'Ollama' ? '<button type="button" class="pcmini" id="openHandoffTop" title="Continuar esta sessão em outra IA ou máquina (ex.: Gemini → Codex)">↪ Trocar IA</button>' : '')) +
      '<button type="button" class="pcmini pcico" id="copySessLink" aria-label="Copiar link" title="Copiar link direto desta sessão no AI Workspace">🔗</button>' +
      (!d.peerOffline && d.canFocus !== false && places[d.where] ? '<button type="button" class="pcmini" id="focusPc" title="Abrir no PC (' + places[d.where] + ' ou AI Workspace)">🖥 PC</button>' : '') + '</div></div>';

    // Pedido de permissão comum (Bash, Edit, etc.) fica sempre visível no topo; AskUserQuestion usa o cartão de opções
    var isPermQuestion = d.permission && d.question && d.question.mode === 'permission';
    if (d.permission && !isPermQuestion) {
      html += '<div class="panel permbox"><h2>🔐 Pedido de permissão · ' + esc(d.permission.tool) + '</h2>' +
        '<div class="permcmd">' + esc(d.permission.summary) + '</div><div class="row">' +
        '<button class="pbtn allow" id="permAllow">Permitir</button><button class="pbtn deny" id="permDeny">Negar</button></div></div>';
    }

    // Abas Conversa | Detalhes
    var onConvo = detailTab !== 'details';
    html += '<div class="dtabs row" role="tablist">' +
      '<button type="button" class="dtab' + (onConvo ? ' active' : '') + '" id="tabConvo" role="tab" aria-selected="' + (onConvo ? 'true' : 'false') + '">Conversa</button>' +
      '<button type="button" class="dtab' + (!onConvo ? ' active' : '') + '" id="tabDetails" role="tab" aria-selected="' + (!onConvo ? 'true' : 'false') + '">Detalhes</button></div>';

    // ---- Aba Conversa ----
    html += '<div class="dtab-pane' + (onConvo ? ' active' : '') + '" id="paneConvo">';
    if (d.peerOffline && !handoffUi.open) {
      html += '<div class="row ctxwarn"><span class="grow">⚠ <b>' + esc(d.machine || 'Máquina') + '</b> está offline — exibindo último estado salvo</span>' +
        '<button type="button" class="pcmini" id="openHandoffOffline">↪ Assumir em outro PC</button></div>';
    }
    if (d.quotaSuggestion && d.quotaSuggestion.suggestedTool && !handoffUi.open && !dismissedQuota[d.id]) {
      var qs = d.quotaSuggestion;
      html += '<div class="row ctxwarn qwarn"><span class="grow">⚠ Cota de <b>' + esc(qs.currentTool) + '</b>' +
        (qs.currentUsed != null ? ' (' + qs.currentUsed + '%)' : ' no limite') +
        ' · <b>' + esc(qs.suggestedTool) + '</b>' +
        (qs.suggestedUsed != null ? ' (' + qs.suggestedUsed + '%)' : '') + ' livre</span>' +
        '<button type="button" class="pcmini" id="quotaAssumeNow" data-qt="' + esc(qs.suggestedTool) + '">↪ Assumir</button>' +
        '<button type="button" class="ctxwarn-x" id="dismissQuotaWarn" aria-label="Fechar aviso" title="Dispensar aviso">✕</button></div>';
    }
    if (pct >= 75 && d.tool !== 'Ollama' && !handoffUi.open && !dismissedCtx[d.id]) {
      html += '<div class="row ctxwarn"><span class="grow">Contexto em <b>' + pct + '%</b> — recomendado fazer Handoff</span>' +
        '<button type="button" class="pcmini" id="openHandoffBanner">↪ Handoff</button>' +
        '<button type="button" class="ctxwarn-x" id="dismissCtxWarn" aria-label="Fechar aviso" title="Dispensar aviso">✕</button></div>';
    }
    if (handoffUi.open && onConvo) html += renderHandoffPanel(d);
    if (d.testRun && !d.testRun.ok) {
      html += '<div class="panel testbox"><h2>✗ Teste falhou' + (d.testRun.at ? ' <span class="htime">· ' + when(d.testRun.at) + '</span>' : '') + '</h2>' +
        '<div class="permcmd">' + esc(d.testRun.command) + '</div>' +
        (d.testRun.summary ? '<div class="quote">' + esc(d.testRun.summary) + '</div>' : '') + '</div>';
    }
    html += renderConversation(d);
    html += questionCard(d);
    // ollama run no terminal, sessões de PC offline e legadas sem UUID: sem resposta direta pelo HUD
    var canReply = !d.peerOffline && d.tool !== 'Antigravity' && d.where !== 'ollama-run' && (d.tool !== 'Gemini' || /(?:^|:)[0-9a-f-]{36}$/.test(String(d.id || '')));
    if (canReply) html += replyBox(d);
    if (d.canStop) {
      html += '<button type="button" class="pcaction stopturn" id="stopTurn" title="Interromper o turno atual sem encerrar a sessão">⏹ Parar execução</button>';
    }
    html += '</div>';

    // ---- Aba Detalhes (enxuta: essencial visível, métricas técnicas recolhidas) ----
    html += '<div class="dtab-pane' + (!onConvo ? ' active' : '') + '" id="paneDetails">';
    html += '<div class="panel">';
    if (d.tool === 'Gemini' && d.where === 'antigravity' && !d.listening && d.state !== 'working') {
      html += '<div class="rnote">Sessão parada na IDE: Enviar entra na fila. Toque em <b>Assumir</b> no topo para responder na hora.</div>';
    }
    if (d.tool === 'Ollama' && d.where !== 'ollama-run') {
      html += '<div class="rnote">A resposta é gerada no Ollama e fica no HUD; não aparece no app do Ollama.</div>';
    }
    if (d.where === 'ollama-run' && !d.lastReply && d.lastPrompt) {
      html += '<h2>Último comando</h2><div class="quote" style="margin-bottom:12px">' + esc(d.lastPrompt) + '</div>';
    }
    if (d.tool === 'Ollama') {
      html += ollamaMore(d);
    } else {
      html += '<div class="stats">' +
        stat(d.context ? k(d.context) + (pct ? ' <small class="muted">' + pct + '%</small>' : '') : '—', 'contexto') +
        stat(k(d.input + d.output + d.cacheWrite), 'tokens novos') +
        stat(d.prompts, 'pedidos') +
        (d.subagents > 0 ? stat(d.subagents + (d.subTokens ? ' <small class="muted">' + k(d.subTokens) + '</small>' : ''), 'subagentes') : stat(d.toolCalls, 'ferramentas usadas')) +
        '</div>' + (pct ? '<div class="ctx" style="margin-bottom:10px"><div class="fill" style="width:' + Math.min(100, pct) + '%;background:' + levelFill(pct) + '"></div></div>' : '');
      var origins = { 'gemini-cli': 'Gemini CLI', antigravity: 'Antigravity', 'antigravity-cli': 'Antigravity CLI' };
      html += '<div class="dl"><span>LLM / Modelo</span><span>' + esc(d.models.join(', ') || '—') + '</span></div>';
      if (origins[d.where]) html += '<div class="dl"><span>Origem</span><span>' + esc(origins[d.where]) + '</span></div>';
      if (d.cwd) html += '<div class="path" style="margin-top:8px">' + esc(d.cwd) + '</div>';
      if (d.files && d.files.length) {
        html += '<h2 style="margin-top:12px">Arquivos modificados · ' + d.files.length + '</h2>';
        for (var f = 0; f < d.files.length; f++) {
          var fp = d.files[f][0], fSel = filePrev.open && filePrev.path === fp;
          html += '<button type="button" class="dl file-row' + (fSel ? ' on' : '') + '" data-fp="' + esc(fp) + '" title="' + esc(fp) + '">' +
            '<span class="path">📄 ' + esc(fp) + '</span><span class="muted">' + d.files[f][1] + '× ›</span></button>';
        }
        html += renderFilePreviewBox();
      }
      if ((d.tools && d.tools.length) || (d.turns && d.turns.length)) {
        html += '<button type="button" class="dtech-btn" id="toggleTechDetails">' + (techDetailsOpen ? '▾ Ocultar detalhes técnicos' : '▸ Detalhes técnicos (cache, ferramentas, chamadas)') + '</button>';
        if (techDetailsOpen) {
          html += '<div class="dtech-body">';
          html += '<div class="dl"><span>Saída / Cache lido / gravado</span><span>' + k(d.output) + ' / ' + k(d.cacheRead) + ' / ' + k(d.cacheWrite) + '</span></div>';
          if (d.tools.length) {
            html += '<h2 style="margin-top:10px">Ferramentas mais usadas</h2>';
            for (var t = 0; t < d.tools.length; t++) {
              html += '<div class="dl" style="border:0;padding-bottom:0"><span>' + esc(d.tools[t][0]) + '</span><span>' + d.tools[t][1] + '</span></div>' +
                '<div class="hbar"><div style="width:' + (d.tools[t][1] / d.tools[0][1] * 100) + '%"></div></div>';
            }
          }
          if (d.turns.length) {
            html += '<h2 style="margin-top:10px">Últimas chamadas</h2>';
            for (var j = 0; j < d.turns.length; j++) {
              html += '<div class="dl"><span>' + hm(d.turns[j].t) + '</span><span>' + k(d.turns[j].fresh) + ' novos · ' + k(d.turns[j].cacheRead) + ' cache</span></div>';
            }
          }
          html += '</div>';
        }
      }
    }
    html += '</div>';
    html += renderSharedTimeline(d);
    // Organizar sessão: fixar no topo, apelido e grupo (salvo no Hub em data/session-meta.json)
    html += '<div class="panel smeta-box"><h2>Organizar sessão</h2>' +
      '<div class="row smeta-row">' +
      '<button type="button" class="pinbtn' + (d.pinned ? ' on' : '') + '" id="sessPinBtn" title="' + (d.pinned ? 'Desfixar sessão' : 'Fixar sessão no topo') + '">' + (d.pinned ? '★' : '☆') + '</button>' +
      '<input type="text" class="nsel grow" id="sessAliasIn" placeholder="Apelido da sessão…" value="' + esc(d.alias || '') + '">' +
      '</div><div class="row smeta-row">' +
      '<input type="text" class="nsel grow" id="sessGroupIn" placeholder="Grupo…" value="' + esc(d.group || '') + '">' +
      '<button type="button" class="pcmini" id="sessMetaSave">Salvar</button></div></div>';
    html += renderMemoryBox();
    if (!memUi.open) {
      html += '<button type="button" class="pcaction" id="openMem">🧠 Memória compartilhada</button>';
    }
    if (handoffUi.open && !onConvo) html += renderHandoffPanel(d);
    if (!handoffUi.open) {
      html += '<button type="button" class="pcaction" id="openHandoff">↪ Handoff / Trocar IA</button>';
    }
    // Encerrar fica na aba Detalhes, longe dos botões de uso frequente (para todas as IAs ativas)
    if (d.state !== 'closed') {
      html += '<button class="pcaction danger" id="closeSess">⏹ Encerrar sessão</button>';
    }
    html += '</div>';

    setOverlay(html);
    setConvoFit(onConvo);
    rememberViewed(d);
    bindQuestion(d);
    bindReply(d);
    var cv = $('lastReply');
    if (cv && cv.className.indexOf('convo') >= 0) cv.scrollTop = cv.scrollHeight; // chat abre no fim
    // Move o foco para a conversa/gaveta ao abrir uma sessão (permite rolar direto sem clicar de novo)
    if (detailFocusedId !== d.id) {
      detailFocusedId = d.id;
      var target = cv || $('overlay');
      if (target && target.focus) {
        try { target.focus({ preventScroll: true }); } catch (e) { try { target.focus(); } catch (e2) {} }
      }
    }
    function switchTab(next) {
      detailTab = next;
      var cOn = next !== 'details';
      setConvoFit(cOn);
      if ($('tabConvo')) { $('tabConvo').className = 'dtab' + (cOn ? ' active' : ''); $('tabConvo').setAttribute('aria-selected', cOn ? 'true' : 'false'); }
      if ($('tabDetails')) { $('tabDetails').className = 'dtab' + (!cOn ? ' active' : ''); $('tabDetails').setAttribute('aria-selected', !cOn ? 'true' : 'false'); }
      if ($('paneConvo')) $('paneConvo').className = 'dtab-pane' + (cOn ? ' active' : '');
      if ($('paneDetails')) $('paneDetails').className = 'dtab-pane' + (!cOn ? ' active' : '');
    }
    if ($('tabConvo')) $('tabConvo').onclick = function () { switchTab('convo'); };
    if ($('tabDetails')) $('tabDetails').onclick = function () { switchTab('details'); };
    if (d.permission && !isPermQuestion && $('permAllow') && $('permDeny')) {
      var decide = function (decision) {
        $('permAllow').disabled = $('permDeny').disabled = true;
        request('POST', '/api/permission', function (err) {
          if (err) { flash(err.message, false); } else { flash(decision === 'allow' ? 'Permitido.' : 'Negado.'); }
          d.permission = null;
          if (d.state === 'permission') d.state = 'working';
          renderDetail(d);
        }, { id: d.permission.id, decision: decision, session: d.id });
      };
      $('permAllow').onclick = function () { decide('allow'); };
      $('permDeny').onclick = function () { decide('deny'); };
    }
    if ($('stopTurn')) $('stopTurn').onclick = function () {
      var b = this;
      b.disabled = true;
      request('POST', '/api/stop', function (err, r) {
        b.disabled = false;
        flash(err ? 'Falhou: ' + err.message : r.message, !err && r.ok);
        if (!err && r.ok) { d.canStop = false; if (d.state === 'working') d.state = 'waiting'; renderDetail(d); }
      }, { id: d.id });
    };
    function setSpeakBtn(b, state) {
      if (!b) return;
      if (state === 'playing') {
        b.className = 'speak-ico playing';
        b.innerHTML = speakIcon('stop');
        b.title = 'Parar leitura';
        b.setAttribute('aria-label', 'Parar leitura');
        b.setAttribute('aria-pressed', 'true');
      } else if (state === 'loading') {
        b.className = 'speak-ico loading';
        b.innerHTML = speakIcon('volumeLoad');
        b.title = 'Carregando áudio…';
        b.setAttribute('aria-label', 'Carregando áudio');
        b.setAttribute('aria-pressed', 'true');
      } else {
        b.className = 'speak-ico';
        b.innerHTML = speakIcon('volume');
        b.title = 'Ouvir última resposta';
        b.setAttribute('aria-label', 'Ouvir última resposta');
        b.setAttribute('aria-pressed', 'false');
      }
    }
    if ($('speakLast')) $('speakLast').onclick = function () {
      var b = this;
      if (window._hudTtsAudio) {
        try { window._hudTtsAudio.pause(); } catch (e) {}
        window._hudTtsAudio = null;
        setSpeakBtn(b, 'idle');
        return;
      }
      if (typeof speechSynthesis !== 'undefined' && speechSynthesis.speaking) {
        try { speechSynthesis.cancel(); } catch (e) {}
        setSpeakBtn(b, 'idle');
        return;
      }
      b.disabled = true;
      setSpeakBtn(b, 'loading');
      request('POST', '/api/voice/speak?format=json', function (err, r) {
        b.disabled = false;
        if (!err && r && r.audioBase64) {
          try {
            var audio = new Audio('data:' + (r.contentType || 'audio/wav') + ';base64,' + r.audioBase64);
            window._hudTtsAudio = audio;
            setSpeakBtn(b, 'playing');
            audio.onended = function () { window._hudTtsAudio = null; setSpeakBtn($('speakLast'), 'idle'); };
            audio.onerror = function () { window._hudTtsAudio = null; setSpeakBtn($('speakLast'), 'idle'); };
            audio.play();
            return;
          } catch (playErr) {}
        }
        if (typeof speechSynthesis !== 'undefined' && typeof SpeechSynthesisUtterance !== 'undefined') {
          var u = new SpeechSynthesisUtterance(String(d.lastReply || '').slice(0, 1200));
          u.lang = 'pt-BR';
          setSpeakBtn(b, 'playing');
          u.onend = function () { setSpeakBtn($('speakLast'), 'idle'); };
          speechSynthesis.speak(u);
          return;
        }
        setSpeakBtn(b, 'idle');
        flash('Leitura em voz indisponível: ' + (err ? err.message : 'sem áudio'), false);
      }, { text: String(d.lastReply || '').slice(0, 1800) });
    };
    if ($('assumeHud')) $('assumeHud').onclick = function () {
      var b = this;
      var typed = $('replyText') ? $('replyText').value.replace(/^\s+|\s+$/g, '') : '';
      var beforeIds = snapshotKnownIds();
      b.disabled = true;
      b.textContent = 'Assumindo…';
      request('POST', '/api/handoff', function (err, r) {
        b.disabled = false;
        b.textContent = '📱 Assumir';
        if (err) return flash('Falhou: ' + err.message, false);
        if ($('replyText')) $('replyText').value = '';
        poll();
        flash('Controle assumido no HUD — abrindo conversa ao vivo.');
        openPendingSessionDrawer({
          id: r && r.id ? r.id : '',
          tool: 'Gemini',
          machine: (r && r.machine) || d.machine || '',
          cwd: d.cwd || '',
          project: d.project || '',
          prompt: typed || 'Assumindo conversa da IDE Antigravity via Handoff…',
          beforeIds: beforeIds,
        });
      }, { id: d.id, targetTool: 'Gemini', note: typed });
    };
    if ($('copySessLink')) $('copySessLink').onclick = function () {
      var origin = location.origin || (location.protocol + '//' + location.host);
      var url = origin + '/workspace?session=' + encodeURIComponent(d.id);
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(function () {
          flash('Link da sessão copiado!', true);
        }, function () {
          window.prompt('Copie o link da sessão:', url);
        });
      } else {
        window.prompt('Copie o link da sessão:', url);
      }
    };
    if ($('focusPc')) $('focusPc').onclick = function () {
      var b = this;
      b.disabled = true;
      request('POST', '/api/focus', function (err, r) {
        b.disabled = false;
        flash(err ? 'Falhou: ' + err.message : r.message, !err && r.ok);
      }, { id: d.id });
    };
    function defaultHandoffTarget(curTool) {
      var norm = curTool === 'Antigravity' ? 'Gemini' : curTool;
      if (norm === 'Gemini') return 'Codex';
      if (norm === 'Codex') return 'Claude Code';
      if (norm === 'Claude Code') return 'Codex';
      return 'Claude Code';
    }
    function openHandoffPanel() {
      handoffUi.open = true;
      if (d.peerOffline) {
        var normCur = d.tool === 'Antigravity' ? 'Gemini' : d.tool;
        handoffUi.tool = handoffUi.tool || (normCur || 'Claude Code');
        var onlineList = onlineOtherMachines(d.machine || '');
        if (!handoffUi.machine && onlineList.length) handoffUi.machine = onlineList[0];
      } else {
        handoffUi.tool = handoffUi.tool || defaultHandoffTarget(d.tool);
      }
      renderDetail(d);
    }
    if ($('dismissCtxWarn')) $('dismissCtxWarn').onclick = function () {
      dismissedCtx[d.id] = true;
      renderDetail(d);
    };
    if ($('dismissQuotaWarn')) $('dismissQuotaWarn').onclick = function () {
      dismissedQuota[d.id] = true;
      renderDetail(d);
    };
    if ($('toggleTechDetails')) $('toggleTechDetails').onclick = function () {
      techDetailsOpen = !techDetailsOpen;
      renderDetail(d);
    };
    if ($('quotaAssumeNow')) $('quotaAssumeNow').onclick = function () {
      var target = this.getAttribute('data-qt') || 'Codex';
      var b = this, beforeIds = snapshotKnownIds();
      b.disabled = true;
      b.textContent = 'Assumindo…';
      request('POST', '/api/handoff', function (err, r) {
        b.disabled = false;
        b.textContent = '↪ Assumir agora';
        if (err) return flash('Falhou: ' + err.message, false);
        poll();
        flash(target + ' assumiu a conversa.');
        openPendingSessionDrawer({
          id: r && r.id ? r.id : '',
          tool: target,
          machine: (r && r.machine) || d.machine || '',
          cwd: d.cwd || '',
          project: d.project || '',
          prompt: 'Assumindo conversa a partir do ponto de parada…',
          beforeIds: beforeIds,
        });
      }, { id: d.id, targetTool: target, note: '' });
    };
    if ($('openHandoffTop')) $('openHandoffTop').onclick = openHandoffPanel;
    if ($('openHandoffOffline')) $('openHandoffOffline').onclick = openHandoffPanel;
    if ($('openHandoffBanner')) $('openHandoffBanner').onclick = openHandoffPanel;
    if ($('openHandoff')) $('openHandoff').onclick = openHandoffPanel;
    if ($('handoffCancel')) $('handoffCancel').onclick = function () {
      handoffUi.open = false;
      handoffUi.busy = false;
      renderDetail(d);
    };
    if ($('handoffNote')) $('handoffNote').oninput = function () { handoffUi.note = this.value; };
    if ($('handoffBox')) {
      var hBtns = $('handoffBox').getElementsByTagName('button'), hb;
      for (hb = 0; hb < hBtns.length; hb++) {
        if (hBtns[hb].getAttribute('data-ht')) {
          hBtns[hb].onclick = function () {
            handoffUi.tool = this.getAttribute('data-ht');
            renderDetail(d);
          };
        } else if (hBtns[hb].getAttribute('data-hm') !== null) {
          hBtns[hb].onclick = function () {
            handoffUi.machine = this.getAttribute('data-hm') || '';
            renderDetail(d);
          };
        }
      }
    }
    if ($('handoffGo')) $('handoffGo').onclick = function () {
      var tool = handoffUi.tool || (d.tool === 'Antigravity' ? 'Gemini' : d.tool) || 'Claude Code';
      var othersList = onlineOtherMachines(d.machine || '');
      var targetMach = handoffUi.machine || (d.peerOffline && othersList.length ? othersList[0] : '');
      var note = $('handoffNote') ? $('handoffNote').value.replace(/^\s+|\s+$/g, '') : handoffUi.note;
      var beforeIds = snapshotKnownIds();
      handoffUi.busy = true;
      this.disabled = true;
      this.textContent = 'Assumindo…';
      var payload = { id: d.id, targetTool: tool, note: note };
      if (targetMach) payload.targetMachine = targetMach;
      request('POST', '/api/handoff', function (err, r) {
        handoffUi.busy = false;
        if (err) {
          flash('Falhou: ' + err.message, false);
          renderDetail(d);
          return;
        }
        handoffUi.open = false;
        handoffUi.note = '';
        handoffUi.machine = '';
        poll();
        flash(targetMach ? ('Sessão assumida em ' + targetMach + '!') : 'Handoff criado — abrindo nova sessão.');
        openPendingSessionDrawer({
          id: r && r.id ? r.id : '',
          tool: tool,
          machine: (r && r.machine) || targetMach || d.machine || '',
          cwd: d.cwd || '',
          project: d.project || '',
          prompt: note || 'Continuação de sessão por Handoff…',
          beforeIds: beforeIds,
        });
      }, payload);
    };
    function loadFilePreview(fp, mode) {
      var sid = d.id;
      filePrev = { open: true, path: fp, mode: mode || 'diff', loading: true, error: '', data: null };
      renderDetail(d);
      var q = '/api/fs/preview?id=' + encodeURIComponent(sid) + '&path=' + encodeURIComponent(fp) + '&mode=' + encodeURIComponent(filePrev.mode);
      request('GET', q, function (err, data) {
        if (view !== 'detail' || detailSessionId !== sid) return;
        if (!filePrev.open || filePrev.path !== fp) return;
        filePrev.loading = false;
        if (err) { filePrev.error = err.message; filePrev.data = null; }
        else { filePrev.error = ''; filePrev.data = data; }
        renderDetail(d);
      });
    }
    var detBtns = $('paneDetails') ? $('paneDetails').getElementsByTagName('button') : [], fb;
    for (fb = 0; fb < detBtns.length; fb++) {
      if (!detBtns[fb].getAttribute('data-fp')) continue;
      detBtns[fb].onclick = function () {
        var fp = this.getAttribute('data-fp');
        if (filePrev.open && filePrev.path === fp) { filePrev.open = false; renderDetail(d); return; }
        loadFilePreview(fp, 'diff');
      };
    }
    if ($('fprevDiff')) $('fprevDiff').onclick = function () { loadFilePreview(filePrev.path, 'diff'); };
    if ($('fprevFile')) $('fprevFile').onclick = function () { loadFilePreview(filePrev.path, 'content'); };
    if ($('fprevClose')) $('fprevClose').onclick = function () { filePrev.open = false; renderDetail(d); };
    function loadProjectMemory() {
      var sid = d.id;
      memUi = { open: true, loading: true, busy: false, error: '', data: null };
      renderDetail(d);
      var q = '/api/memory?project=' + encodeURIComponent(d.project || '') +
        '&cwd=' + encodeURIComponent(d.cwd || '') +
        (d.machine ? '&machine=' + encodeURIComponent(d.machine) : '');
      request('GET', q, function (err, data) {
        if (view !== 'detail' || detailSessionId !== sid) return;
        if (!memUi.open) return;
        memUi.loading = false;
        if (err) { memUi.error = err.message; memUi.data = null; }
        else { memUi.error = ''; memUi.data = data; }
        renderDetail(d);
      });
    }
    if ($('sessPinBtn')) $('sessPinBtn').onclick = function () {
      var b = this, next = !d.pinned;
      b.disabled = true;
      request('POST', '/api/session-meta', function (err) {
        b.disabled = false;
        if (err) return flash('Falhou: ' + err.message, false);
        d.pinned = next;
        flash(next ? 'Sessão fixada no topo.' : 'Sessão desfixada.');
        poll();
        renderDetail(d);
      }, { id: d.id, pinned: next });
    };
    if ($('sessMetaSave')) $('sessMetaSave').onclick = function () {
      var b = this;
      var alias = $('sessAliasIn') ? $('sessAliasIn').value.replace(/^\s+|\s+$/g, '') : '';
      var group = $('sessGroupIn') ? $('sessGroupIn').value.replace(/^\s+|\s+$/g, '') : '';
      b.disabled = true;
      request('POST', '/api/session-meta', function (err) {
        b.disabled = false;
        if (err) return flash('Falhou: ' + err.message, false);
        d.alias = alias;
        d.group = group;
        flash('Organização da sessão salva.');
        poll();
        renderDetail(d);
      }, { id: d.id, alias: alias, group: group });
    };
    if ($('openMem')) $('openMem').onclick = loadProjectMemory;
    if ($('memClose')) $('memClose').onclick = function () { memUi.open = false; renderDetail(d); };
    if ($('memDream')) $('memDream').onclick = function () {
      var sid = d.id;
      memUi.busy = true;
      renderDetail(d);
      request('POST', '/api/memory/dream', function (err, r) {
        memUi.busy = false;
        if (err) {
          flash('Dreaming falhou: ' + err.message, false);
          if (view === 'detail' && detailSessionId === sid) renderDetail(d);
          return;
        }
        if (r && r.skipped) {
          flash(r.reason || 'Nada novo para consolidar.', true);
          if (view === 'detail' && detailSessionId === sid) renderDetail(d);
          return;
        }
        flash('Memória consolidada: ' + ((r && r.summary) || 'OK'));
        if (view === 'detail' && detailSessionId === sid) loadProjectMemory();
      }, { project: d.project || '', cwd: d.cwd || '', machine: d.machine || '', ignoreQuota: true });
    };
    if ($('closeSess')) $('closeSess').onclick = function () {
      var hasProc = d.tool === 'Claude Code' || d.where === 'ollama-run';
      var note = hasProc
        ? 'Se houver processo aberto no PC, ele será finalizado e a sessão irá para Recentes.'
        : 'Se estiver rodando pelo HUD, o processo será interrompido e a sessão irá para Recentes.';
      if (!confirm('Encerrar a sessão "' + (d.title || d.project) + '"?\n\n' + note)) return;
      var b = this;
      b.disabled = true;
      request('POST', '/api/close', function (err, r) {
        b.disabled = false;
        flash(err ? 'Falhou: ' + err.message : r.message, !err && r.ok);
        if (!err && r.ok) { d.state = 'closed'; d.end = Date.now(); renderDetail(d); }
      }, { id: d.id });
    };
  }
