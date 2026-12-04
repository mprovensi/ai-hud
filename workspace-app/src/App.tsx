import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  BookOpen,
  Brain,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  FileText,
  FolderGit2,
  FolderKanban,
  FolderPlus,
  GitFork,
  Layers,
  LayoutDashboard,
  Link2,
  MoreVertical,
  Pencil,
  Plug,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Terminal,
  Trash2,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { api, withToken } from './api';
import { evaluateStageAdvance } from './egmAdvance';
import { CommandPalette, type PaletteAction } from './components/CommandPalette';
import { LiveHudPane, type CardExecIntent, type PendingLaunchMeta } from './components/LiveHudPane';
import type { ProjectDrawerMode } from './components/NewProjectDrawer';
import { ProjectIcon } from './components/ProjectIcon';
import { ProjectRunControl } from './components/ProjectRunControl';
import type { QuotaProvider } from './components/QuotaDrawer';
import { WorkspaceHome } from './components/WorkspaceHome';
import { Badge, Button, ModalFrame, StatusDot } from './ui';
import type { Snapshot, WorkspaceEntity, WorkspaceIndex, WorkspaceSyncStatus } from './types';

// Carregamento sob demanda das áreas pesadas (code-splitting do bundle)
const CardEditor = lazy(() => import('./components/CardEditor').then((m) => ({ default: m.CardEditor })));
const FilesAndGit = lazy(() => import('./components/FilesAndGit').then((m) => ({ default: m.FilesAndGit })));
const MemoryPanel = lazy(() => import('./components/MemoryPanel').then((m) => ({ default: m.MemoryPanel })));
const McpPane = lazy(() => import('./components/McpPane').then((m) => ({ default: m.McpPane })));
const SkillsPane = lazy(() => import('./components/SkillsPane').then((m) => ({ default: m.SkillsPane })));
const NewProjectDrawer = lazy(() => import('./components/NewProjectDrawer').then((m) => ({ default: m.NewProjectDrawer })));
const NewSessionDrawer = lazy(() => import('./components/NewSessionDrawer').then((m) => ({ default: m.NewSessionDrawer })));
const NotesAndReports = lazy(() => import('./components/NotesAndReports').then((m) => ({ default: m.NotesAndReports })));
const ProjectDocsPane = lazy(() => import('./components/ProjectDocsPane').then((m) => ({ default: m.ProjectDocsPane })));
const QuotaDrawer = lazy(() => import('./components/QuotaDrawer').then((m) => ({ default: m.QuotaDrawer })));
const TerminalPane = lazy(() => import('./components/TerminalPane').then((m) => ({ default: m.TerminalPane })));

type Selection =
  | { kind: 'entity'; id: string }
  | { kind: 'doc'; area: 'context' | 'knowledge' | 'skills' | 'handoffs'; name: string }
  | { kind: 'mcp' }
  | { kind: 'skills-manager' }
  | null;

type EntityTab = 'step' | 'docs' | 'memory' | 'files' | 'terminal';

function quotaPair(q?: { windows?: Record<string, { used: number }> }): { primary: string; secondary: string | null } | null {
  if (!q?.windows) return null;
  const w = q.windows;
  const p = w.five_hour || w.pro || Object.values(w)[0];
  const s = w.seven_day || w.daily || (w.flash && w.flash !== p ? w.flash : null);
  if (!p || typeof p.used !== 'number') return null;
  return {
    primary: `${Math.round(p.used)}%`,
    secondary: s && typeof s.used === 'number' ? `${Math.round(s.used)}%` : null,
  };
}

function matchesSessionId(trackedId: string, candidateId: string): boolean {
  if (!trackedId || !candidateId) return false;
  if (trackedId === candidateId) return true;
  const tp = trackedId.match(/^(m\d+:)/)?.[1] || '';
  const cp = candidateId.match(/^(m\d+:)/)?.[1] || '';
  if (tp !== cp) return false;
  const tb = trackedId.slice(tp.length);
  const cb = candidateId.slice(cp.length);
  return (!!tb && cb.endsWith('-' + tb)) || (!!cb && tb.endsWith('-' + cb));
}

function inferSpecDocRef(detail: { files?: [string, number][]; lastReply?: string; cwd?: string } | null, bindingCwd = ''): string {
  if (!detail) return '';
  const baseCwd = String(bindingCwd || detail.cwd || '').trim().replace(/^\\\\\?\\/, '').replace(/\\/g, '/').replace(/\/+$/, '');
  const toRel = (raw: string): string => {
    let s = String(raw || '').trim().replace(/^`+|`+$/g, '').replace(/^\\\\\?\\/, '').replace(/\\/g, '/');
    if (baseCwd && s.toLowerCase().startsWith(`${baseCwd.toLowerCase()}/`)) {
      s = s.slice(baseCwd.length + 1);
    }
    s = s.replace(/^\.\//, '').replace(/^\/+/, '');
    if (!s || /^[a-zA-Z]:/.test(s) || s.includes('..') || !/\.md$/i.test(s)) return '';
    return s;
  };
  const files = Array.isArray(detail.files) ? detail.files.map((f) => (Array.isArray(f) ? String(f[0] || '') : String(f || ''))) : [];
  const mdFiles = files.map(toRel).filter(Boolean);
  const preferredFile = mdFiles.find((p) => /^docs\/specs\//i.test(p)) || mdFiles.find((p) => /^docs\//i.test(p)) || mdFiles[0];
  if (preferredFile) return preferredFile;
  const reply = String(detail.lastReply || '');
  const m = /(?:^|[\s`(["'])(docs\/[^\s`)"']+\.md|[^\s`)"']*spec[^\s`)"']*\.md)/i.exec(reply);
  return m ? toRel(m[1]) : '';
}

function readStoredWidth(key: string, fallback: number, min: number, max: number): number {
  try {
    const n = Number(localStorage.getItem(key));
    if (Number.isFinite(n) && n >= min && n <= max) return n;
  } catch {}
  return fallback;
}

function normCwdForEntityMatch(p?: string): string {
  return String(p || '').trim().replace(/^\\\\\?\\/, '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function findEntityForSession(
  entities: WorkspaceEntity[],
  session: { project?: string; cwd?: string; machine?: string },
): WorkspaceEntity | null {
  if (!entities.length) return null;
  const sessCwd = normCwdForEntityMatch(session.cwd);
  const sessMachine = String(session.machine || '').trim().toLowerCase();
  const sessProj = String(session.project || '').trim().toLowerCase();

  const machineMatches = (bMachine?: string) => {
    const bm = String(bMachine || '').trim().toLowerCase();
    return !bm || !sessMachine || bm === sessMachine;
  };
  const exactMachine = (bMachine?: string) => {
    const bm = String(bMachine || '').trim().toLowerCase();
    return Boolean(bm && sessMachine && bm === sessMachine);
  };

  // 1. Match mais preciso: caminho completo (cwd) + máquina
  if (sessCwd) {
    let best: { entity: WorkspaceEntity; score: number } | null = null;
    for (const entity of entities) {
      for (const b of entity.projectBindings || []) {
        if (!machineMatches(b.machine)) continue;
        const bindCwd = normCwdForEntityMatch(b.cwd);
        if (!bindCwd) continue;
        if (sessCwd === bindCwd || sessCwd.startsWith(`${bindCwd}/`)) {
          const score =
            (exactMachine(b.machine) ? 10000 : 0) +
            (!entity.hidden ? 1000 : 0) +
            (sessCwd === bindCwd ? 500 : 0) +
            bindCwd.length;
          if (!best || score > best.score) best = { entity, score };
        }
      }
    }
    if (best) return best.entity;
  }

  if (!sessProj || sessProj === '—') return null;

  // 2. Match pelo nome da pasta do binding + máquina
  let bestFolder: { entity: WorkspaceEntity; score: number } | null = null;
  for (const entity of entities) {
    for (const b of entity.projectBindings || []) {
      if (!machineMatches(b.machine)) continue;
      const folder = String(b.cwd || '').split(/[\\/]/).filter(Boolean).pop()?.toLowerCase() || '';
      if (folder && folder === sessProj) {
        const score = (exactMachine(b.machine) ? 100 : 0) + (!entity.hidden ? 10 : 0);
        if (!bestFolder || score > bestFolder.score) bestFolder = { entity, score };
      }
    }
  }
  if (bestFolder) return bestFolder.entity;

  // 3. Fallback: título exato do projeto (compatível com a máquina da sessão)
  let bestTitle: { entity: WorkspaceEntity; score: number } | null = null;
  for (const entity of entities) {
    if ((entity.title || '').trim().toLowerCase() !== sessProj) continue;
    const bindings = entity.projectBindings || [];
    if (bindings.length > 0 && !bindings.some((b) => machineMatches(b.machine))) continue;
    const score = (bindings.some((b) => exactMachine(b.machine)) ? 100 : 0) + (!entity.hidden ? 10 : 0);
    if (!bestTitle || score > bestTitle.score) bestTitle = { entity, score };
  }
  return bestTitle ? bestTitle.entity : null;
}

export function App() {
  const [ws, setWs] = useState<WorkspaceIndex | null>(null);
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [online, setOnline] = useState(true);
  const [selection, setSelection] = useState<Selection>(null);
  const [entityTab, setEntityTab] = useState<EntityTab>('step');
  const [stepIdx, setStepIdx] = useState(0);
  const [activeProjectDoc, setActiveProjectDoc] = useState('');
  const [boardReloadKey, setBoardReloadKey] = useState(0);
  const [runConfigVersion, setRunConfigVersion] = useState(0);
  const [search, setSearch] = useState('');
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [draftPrompt, setDraftPrompt] = useState('');
  const [pendingCardExec, setPendingCardExec] = useState<CardExecIntent | null>(null);
  const [runningCardExec, setRunningCardExec] = useState<(CardExecIntent & {
    sessionId: string;
    startedAt: number;
    prevEnd: number;
    seenWorking: boolean;
  }) | null>(null);
  const [focusSessionId, setFocusSessionId] = useState('');
  const [activeSessionId, setActiveSessionId] = useState('');
  const [pendingLaunch, setPendingLaunch] = useState<PendingLaunchMeta | null>(null);
  const deepLinkAppliedRef = useRef(false);
  const [syncSt, setSyncSt] = useState<WorkspaceSyncStatus | null>(null);
  const [syncingNow, setSyncingNow] = useState(false);

  // Drag-and-drop para reordenar workspaces e projetos na sidebar (Item 1)
  const [dragSb, setDragSb] = useState<{ kind: 'group'; name: string } | { kind: 'entity'; id: string } | null>(null);
  const [dragOverSb, setDragOverSb] = useState<{ kind: 'group'; name: string } | { kind: 'entity'; id: string } | null>(null);

  // Workspaces iniciam colapsados na sidebar; usuário expande os que desejar ver
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const [handoffsOpen, setHandoffsOpen] = useState(false);
  const [showHidden, setShowHidden] = useState(false);

  // Gaveta lateral direita em altura total para Nova Conversa
  const [newChatOpen, setNewChatOpen] = useState(false);
  const [newChatPrompt, setNewChatPrompt] = useState('');
  const [newChatLocked, setNewChatLocked] = useState(false);
  const newChatCreatedRef = useRef(false);

  // Gaveta lateral direita com detalhes de uso da assinatura de IA
  const [quotaProvider, setQuotaProvider] = useState<QuotaProvider | null>(null);
  const [lastAutoDone, setLastAutoDone] = useState<{ entityId: string; itemId: string; title: string; ts: number } | null>(null);

  // Gaveta lateral esquerda em altura total para Criar / Editar Projeto ou Workspace
  const [projectDrawer, setProjectDrawer] = useState<{
    open: boolean;
    mode: ProjectDrawerMode;
    presetGroup: string;
    editEntity: WorkspaceEntity | null;
    editGroup: string | null;
  }>({
    open: false,
    mode: 'project',
    presetGroup: '',
    editEntity: null,
    editGroup: null,
  });

  // Menuzinho flutuante dos três pontinhos (...) na sidebar
  const [itemMenu, setItemMenu] = useState<
    | { kind: 'entity'; entity: WorkspaceEntity; x: number; y: number }
    | { kind: 'group'; name: string; count: number; x: number; y: number }
    | null
  >(null);

  // Resize das 3 colunas (esquerda | centro flex:1 | direita)
  const [leftW, setLeftW] = useState(() => readStoredWidth('ai_ws_left_w', 260, 180, 480));
  const [rightW, setRightW] = useState(() => readStoredWidth('ai_ws_right_w', 400, 300, 740));
  const [draggingCol, setDraggingCol] = useState<'left' | 'right' | null>(null);

  useEffect(() => {
    if (!draggingCol) return;
    const onMove = (e: MouseEvent) => {
      if (draggingCol === 'left') {
        const next = Math.max(180, Math.min(480, e.clientX));
        setLeftW(next);
        try { localStorage.setItem('ai_ws_left_w', String(next)); } catch {}
      } else {
        const next = Math.max(300, Math.min(740, window.innerWidth - e.clientX));
        setRightW(next);
        try { localStorage.setItem('ai_ws_right_w', String(next)); } catch {}
      }
    };
    const onUp = () => setDraggingCol(null);
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [draggingCol]);

  // Modal de confirmação para apagar projeto ou englobador (workspace)
  const [confirmDelete, setConfirmDelete] = useState<
    | { kind: 'entity'; id: string; title: string; cwd?: string }
    | { kind: 'group'; name: string; count: number }
    | null
  >(null);
  const [deleting, setDeleting] = useState(false);

  // Toast
  const [toast, setToast] = useState<{ msg: string; err?: boolean } | null>(null);
  const toastTimer = useRef<number | null>(null);
  const notify = useCallback((msg: string, err = false) => {
    setToast({ msg, err });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3500);
  }, []);

  // Item 4: Quando a sessão vinculada a um card executado conclui sem erro, avança o card automaticamente para a próxima fase
  const attachCardExecToSession = useCallback((sessionId: string) => {
    const existing = [...(snap?.active || []), ...(snap?.recent || [])].find((x) => matchesSessionId(sessionId, x.id));
    const prevEnd = existing?.end || 0;
    setPendingCardExec((cur) => {
      if (cur && cur.nextStatus && sessionId) {
        setRunningCardExec({
          ...cur,
          sessionId,
          startedAt: Date.now(),
          prevEnd,
          seenWorking: false,
        });
      }
      return null;
    });
  }, [snap]);

  const handleSessionSwitched = useCallback((fromId: string, toId: string) => {
    if (!fromId || !toId) return;
    setRunningCardExec((cur) => (cur && matchesSessionId(cur.sessionId, fromId) ? { ...cur, sessionId: toId } : cur));
  }, []);

  useEffect(() => {
    setPendingCardExec((cur) => (cur && (!selection || selection.kind !== 'entity' || cur.entityId !== selection.id) ? null : cur));
  }, [selection]);

  useEffect(() => {
    if (!runningCardExec || !snap) return;
    const all = [...(snap.active || []), ...(snap.recent || [])];
    const s = all.find((x) => matchesSessionId(runningCardExec.sessionId, x.id));
    if (!s) return;

    if (s.id !== runningCardExec.sessionId) {
      setRunningCardExec((prev) => (prev ? { ...prev, sessionId: s.id } : null));
    }

    if (s.state === 'working') {
      if (!runningCardExec.seenWorking) {
        setRunningCardExec((prev) => (prev ? { ...prev, seenWorking: true } : null));
      }
      return;
    }

    const finishedNewTurn = runningCardExec.prevEnd > 0
      ? (s.end || 0) > runningCardExec.prevEnd
      : (s.end || 0) > runningCardExec.startedAt;
    if ((runningCardExec.seenWorking || finishedNewTurn) && (s.state === 'waiting' || s.state === 'idle')) {
      const exec = runningCardExec;
      const resolvedSessId = s.id;
      setRunningCardExec(null);
      if (!exec.nextStatus) return;

      (async () => {
        try {
          const detail = await api.getSession(resolvedSessId).catch(() => null);
          const b = await api.getProjectBoard(exec.entityId);
          if (!b.content || b.offlineFallback) return;
          const target = b.content.items.find((it) => it.id === exec.itemId);
          if (!target) return;

          const curStatus = (target.status || 'idea');
          const alreadyAdvanced = curStatus === exec.nextStatus;
          if (!alreadyAdvanced && curStatus !== exec.currentStatus) return;

          const ent = (ws?.entities || []).find((x) => x.id === exec.entityId);
          const bnd = ent?.projectBindings?.[0];

          if (!alreadyAdvanced) {
            const gate = evaluateStageAdvance({
              currentStatus: exec.currentStatus,
              nextStatus: exec.nextStatus,
              detail,
              target,
            });
            if (!gate.ok) {
              notify(`"${exec.title}" mantido na etapa atual: ${gate.reason}`);
              return;
            }

            const inferredDocRef = exec.currentStatus === 'idea' && exec.nextStatus === 'spec' && !target.docRef
              ? inferSpecDocRef(detail, bnd?.cwd || '')
              : '';

            const nextCard = {
              ...b.content,
              items: b.content.items.map((it) => (
                it.id === exec.itemId
                  ? {
                      ...it,
                      status: exec.nextStatus!,
                      ...(inferredDocRef ? { docRef: inferredDocRef } : {}),
                      updatedAt: Date.now(),
                    }
                  : it
              )),
            };
            await api.saveProjectBoard({ entityId: exec.entityId, content: nextCard, baseHash: b.hash });
            if (exec.nextStatus === 'done' && target.docRef) {
              await api.syncDocCheckbox({ entityId: exec.entityId, docRef: target.docRef, title: target.title, done: true }).catch(() => {});
            }
          }

          if (exec.nextStatus === 'done') {
            setLastAutoDone({ entityId: exec.entityId, itemId: exec.itemId, title: exec.title, ts: Date.now() });
          }
          if (exec.nextStatus === 'review' && bnd?.cwd) {
            api.getRunConfig(bnd.cwd, bnd.machine || '')
              .then(async (cfg) => {
                if (cfg.source === 'saved') return;
                notify('Sem Play configurado — configurando .ai-workspace/run.json via IA e validando boot…');
                const r = await api.autoConfigureRun({ cwd: bnd.cwd, machine: bnd.machine || '', project: ent?.title });
                if (r.configured) setRunConfigVersion((v) => v + 1);
                if (r.bootOk) {
                  notify('Play configurado via IA e validado: projeto subiu sem erros!');
                } else {
                  notify(`Play salvo, mas houve erro ao validar boot: ${r.bootError || 'verifique os logs'}`, true);
                }
              })
              .catch((err) => {
                notify(`Não foi possível configurar Play automaticamente: ${(err as Error).message}`, true);
              });
          }
          setBoardReloadKey((k) => k + 1);
          notify(`"${exec.title}" movido automaticamente para ${exec.nextLabel}.`);
        } catch (err) {
          notify(`Falha ao avançar card "${exec.title}": ${(err as Error).message}`, true);
        }
      })();
    }
  }, [runningCardExec, snap, ws, notify]);

  const loadWorkspace = useCallback(async () => {
    try {
      const idx = await api.getWorkspaceIndex();
      setWs(idx);
    } catch (e) {
      notify((e as Error).message, true);
    }
  }, [notify]);

  const loadSyncStatus = useCallback(async () => {
    try {
      setSyncSt(await api.getWorkspaceSync());
    } catch {}
  }, []);

  const triggerSync = useCallback(async () => {
    if (syncingNow) return;
    let init = false;
    let remote = '';
    if (syncSt && !syncSt.isRepo) {
      if (!window.confirm('Inicializar repositório Git em data/workspace/ para sincronizar entre máquinas?')) return;
      init = true;
      remote = window.prompt('URL do repositório Git remoto (opcional — pode configurar depois):', '') || '';
    }
    setSyncingNow(true);
    try {
      const r = await api.runWorkspaceSync({ init, remote: remote.trim() || undefined });
      setSyncSt(r.status);
      notify(r.pushed ? 'Workspace sincronizado com o remoto.' : r.committed ? 'Alterações salvas no Git local.' : 'Workspace já está atualizado.');
      loadWorkspace();
    } catch (e) {
      notify((e as Error).message, true);
      loadSyncStatus();
    } finally {
      setSyncingNow(false);
    }
  }, [syncingNow, syncSt, notify, loadWorkspace, loadSyncStatus]);

  useEffect(() => {
    loadWorkspace();
    loadSyncStatus();
    const id = window.setInterval(loadSyncStatus, 60000);
    return () => window.clearInterval(id);
  }, [loadWorkspace, loadSyncStatus]);

  // Aplica deep link inicial (?project=<id>&session=<sid>&tab=<tab>) ao abrir por link direto ou "Abrir no PC"
  useEffect(() => {
    if (deepLinkAppliedRef.current || !ws) return;
    deepLinkAppliedRef.current = true;
    try {
      const sp = new URLSearchParams(window.location.search);
      const projParam = (sp.get('project') || '').trim();
      const sessParam = (sp.get('session') || '').trim();
      const tabParam = (sp.get('tab') || '').trim() as EntityTab;
      if (projParam) {
        const found = (ws.entities || []).find((e) => e.id === projParam);
        if (found) {
          setSelection({ kind: 'entity', id: found.id });
          setExpandedGroups((prev) => ({ ...prev, [found.group || '__ungrouped']: true }));
          if (['step', 'docs', 'memory', 'files', 'terminal'].includes(tabParam)) {
            setEntityTab(tabParam);
          } else {
            setEntityTab('step');
          }
          setStepIdx(0);
        }
      }
      if (sessParam) {
        setFocusSessionId(sessParam);
      }
    } catch {}
  }, [ws]);

  // Mantém a URL sincronizada com o projeto/sessão atuais (sem perder ?t= se presente)
  useEffect(() => {
    if (!deepLinkAppliedRef.current) return;
    try {
      const url = new URL(window.location.href);
      const projId = selection?.kind === 'entity' ? selection.id : '';
      if (projId) url.searchParams.set('project', projId);
      else url.searchParams.delete('project');
      if (activeSessionId) url.searchParams.set('session', activeSessionId);
      else url.searchParams.delete('session');
      url.searchParams.delete('tab');
      const next = `${url.pathname}${url.search}${url.hash}`;
      if (next !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
        window.history.replaceState(null, '', next);
      }
    } catch {}
  }, [selection, activeSessionId]);

  const handleSessionOpened = useCallback((sess: { id: string; project?: string; cwd?: string; machine?: string }): boolean => {
    const matched = findEntityForSession(ws?.entities || [], sess);
    if (!matched) return false;
    if (selection?.kind === 'entity' && selection.id === matched.id) return false;
    setSelection({ kind: 'entity', id: matched.id });
    setEntityTab('step');
    setStepIdx(0);
    setExpandedGroups((prev) => ({ ...prev, [matched.group || '__ungrouped']: true }));
    return true;
  }, [ws, selection]);

  const copyWorkspaceLink = useCallback(async (projId?: string, sessId?: string) => {
    const params = new URLSearchParams();
    if (projId) params.set('project', projId);
    if (sessId) params.set('session', sessId);
    const qs = params.toString();
    const link = `${window.location.origin}/workspace${qs ? `?${qs}` : ''}`;
    try {
      await navigator.clipboard.writeText(link);
      notify(projId && sessId ? 'Link do projeto + sessão copiado!' : projId ? 'Link do projeto copiado!' : 'Link copiado!');
    } catch {
      window.prompt('Copie o link:', link);
    }
  }, [notify]);

  // Atualiza o skeleton inicial com progresso real até workspaces e sessões estarem prontos
  useEffect(() => {
    if (ws && snap) {
      window.__wsBootDone?.();
      return;
    }
    if (!online) {
      window.__wsBootDone?.();
      return;
    }
    if (ws && !snap) {
      window.__wsBootProgress?.(92, 'Conectando sessões e cotas ao vivo…', 3);
      const t = window.setTimeout(() => window.__wsBootDone?.(), 950);
      return () => window.clearTimeout(t);
    }
    if (!ws && snap) {
      window.__wsBootProgress?.(88, 'Carregando estrutura de workspaces…', 3);
      return;
    }
    window.__wsBootProgress?.(84, 'Carregando workspaces e projetos…', 3);
  }, [ws, snap, online]);

  // Long-polling do snapshot ao vivo do AI HUD
  const versionRef = useRef<string | undefined>(undefined);
  const pollNowRef = useRef<() => void>(() => {});
  const triggerPollNow = useCallback(() => { pollNowRef.current(); }, []);
  const consumeFocusSession = useCallback(() => { setFocusSessionId(''); }, []);
  const consumePendingLaunch = useCallback((matchedId?: string) => {
    setPendingLaunch(null);
    if (matchedId) attachCardExecToSession(matchedId);
  }, []);
  useEffect(() => {
    let alive = true;
    let retryTimer: number | null = null;
    let quickInFlight = false;
    async function loop(immediate = false) {
      if (!alive) return;
      try {
        const s = await api.getSnapshot(immediate ? undefined : versionRef.current);
        if (!alive) return;
        setSnap(s);
        setOnline(true);
        versionRef.current = s.version;
        loop(false);
      } catch {
        if (!alive) return;
        setOnline(false);
        versionRef.current = undefined;
        retryTimer = window.setTimeout(() => loop(true), 4000);
      }
    }
    pollNowRef.current = () => {
      if (!alive || quickInFlight) return;
      quickInFlight = true;
      api.getSnapshot(undefined)
        .then((s) => {
          if (!alive) return;
          setSnap(s);
          setOnline(true);
          versionRef.current = s.version;
        })
        .catch(() => {})
        .finally(() => { quickInFlight = false; });
    };
    loop(true);
    return () => {
      alive = false;
      if (retryTimer) window.clearTimeout(retryTimer);
    };
  }, []);

  // Atalho global Ctrl+K para paleta de comandos
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const openNewModal = useCallback((presetGroup = '') => {
    setProjectDrawer({ open: true, mode: 'project', presetGroup, editEntity: null, editGroup: null });
  }, []);

  const openNewGroup = useCallback(() => {
    setProjectDrawer({ open: true, mode: 'group', presetGroup: '', editEntity: null, editGroup: null });
  }, []);

  const openEditEntity = useCallback((entity: WorkspaceEntity) => {
    setProjectDrawer({ open: true, mode: 'project', presetGroup: entity.group || '', editEntity: entity, editGroup: null });
  }, []);

  const openEditGroup = useCallback((groupName: string) => {
    setProjectDrawer({ open: true, mode: 'group', presetGroup: '', editEntity: null, editGroup: groupName });
  }, []);

  useEffect(() => {
    if (!itemMenu) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setItemMenu(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [itemMenu]);

  async function executeConfirmDelete() {
    if (!confirmDelete || deleting) return;
    setDeleting(true);
    try {
      if (confirmDelete.kind === 'entity') {
        await api.deleteEntity(confirmDelete.id);
        if (selection?.kind === 'entity' && selection.id === confirmDelete.id) {
          setSelection(null);
        }
        await loadWorkspace();
        notify(`Projeto "${confirmDelete.title}" removido do Workspace.`);
      } else {
        await api.saveGroup({ name: confirmDelete.name, remove: true });
        await loadWorkspace();
        notify(`Workspace "${confirmDelete.name}" removido.`);
      }
      setConfirmDelete(null);
    } catch (e) {
      notify((e as Error).message, true);
    } finally {
      setDeleting(false);
    }
  }

  async function createGlobalDoc(area: 'context' | 'knowledge' | 'skills') {
    const raw = window.prompt(`Nome do novo arquivo em ${area}/ (ex.: regras.md):`);
    if (!raw || !raw.trim()) return;
    const name = raw.trim().endsWith('.md') ? raw.trim() : `${raw.trim()}.md`;
    try {
      await api.saveGlobalDoc({ area, name, content: `# ${name.replace(/\.md$/i, '')}\n\n` });
      await loadWorkspace();
      setSelection({ kind: 'doc', area, name });
      notify(`Criado ${area}/${name}.`);
    } catch (e) {
      notify((e as Error).message, true);
    }
  }

  const selectedEntity: WorkspaceEntity | null =
    selection?.kind === 'entity' && ws ? ws.entities.find((e) => e.id === selection.id) || null : null;
  const activeBinding = selectedEntity?.projectBindings?.[0] || null;
  const activeStep = selectedEntity?.steps?.[stepIdx] || selectedEntity?.steps?.[0] || null;

  const filteredEntities = useMemo(() => {
    if (!ws) return [];
    const gm = ws.groupMeta || {};
    const q = search.trim().toLowerCase();
    return ws.entities.filter((e) => {
      const isHid = !!(e.hidden || (e.group && gm[e.group]?.hidden));
      if (isHid && !showHidden) return false;
      if (!q) return true;
      return `${e.title} ${e.description || ''} ${e.group || ''} ${e.category || ''}`.toLowerCase().includes(q);
    });
  }, [ws, search, showHidden]);

  const hiddenCount = useMemo(() => {
    if (!ws) return 0;
    const gm = ws.groupMeta || {};
    const hidGroups = Object.values(gm).filter((m) => m && m.hidden).length;
    const hidEntities = ws.entities.filter((e) => e.hidden && !(e.group && gm[e.group]?.hidden)).length;
    return hidGroups + hidEntities;
  }, [ws]);

  async function toggleHideEntity(entity: WorkspaceEntity) {
    const nextHidden = !entity.hidden;
    try {
      await api.updateEntity({ id: entity.id, hidden: nextHidden });
      if (nextHidden && !showHidden && selection?.kind === 'entity' && selection.id === entity.id) {
        setSelection(null);
      }
      await loadWorkspace();
      notify(nextHidden ? `Projeto "${entity.title}" ocultado (Dreaming pausado).` : `Projeto "${entity.title}" reexibido.`);
    } catch (e) {
      notify((e as Error).message, true);
    }
  }

  async function toggleHideGroup(groupName: string) {
    const curHidden = !!ws?.groupMeta?.[groupName]?.hidden;
    const nextHidden = !curHidden;
    try {
      await api.saveGroup({ name: groupName, hidden: nextHidden });
      if (nextHidden && !showHidden && selectedEntity?.group === groupName) {
        setSelection(null);
      }
      await loadWorkspace();
      notify(nextHidden ? `Workspace "${groupName}" ocultado (Dreaming pausado).` : `Workspace "${groupName}" reexibido.`);
    } catch (e) {
      notify((e as Error).message, true);
    }
  }

  const allGroups = useMemo(() => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const g of ws?.groups || []) {
      const clean = g.trim();
      if (clean && !seen.has(clean)) { seen.add(clean); out.push(clean); }
    }
    for (const e of ws?.entities || []) {
      const clean = (e.group || '').trim();
      if (clean && !seen.has(clean)) { seen.add(clean); out.push(clean); }
    }
    return out;
  }, [ws]);

  async function reorderGroups(fromName: string, toName: string) {
    if (!ws || !fromName || !toName || fromName === toName) return;
    const cur = allGroups.slice();
    const fromIdx = cur.indexOf(fromName);
    const toIdx = cur.indexOf(toName);
    if (fromIdx < 0 || toIdx < 0) return;
    const [moved] = cur.splice(fromIdx, 1);
    cur.splice(toIdx, 0, moved);
    setWs({ ...ws, groups: cur });
    try {
      const r = await api.reorderWorkspace({ groups: cur });
      setWs((prev) => (prev ? { ...prev, groups: r.groups, entities: r.entities } : prev));
    } catch (e) {
      notify((e as Error).message, true);
      loadWorkspace();
    }
  }

  async function reorderOrMoveEntity(dragId: string, targetGroup: string, beforeId?: string) {
    if (!ws || !dragId || dragId === beforeId) return;
    const cur = ws.entities.slice();
    const fromIdx = cur.findIndex((e) => e.id === dragId);
    if (fromIdx < 0) return;
    const [moved] = cur.splice(fromIdx, 1);
    const updated = { ...moved, ...(targetGroup ? { group: targetGroup } : {}) };
    if (!targetGroup) delete updated.group;

    if (beforeId) {
      const toIdx = cur.findIndex((e) => e.id === beforeId);
      if (toIdx >= 0) cur.splice(toIdx, 0, updated);
      else cur.push(updated);
    } else {
      // Solto no cabeçalho do workspace: coloca no início da lista desse workspace
      const firstInGroup = cur.findIndex((e) => (e.group || '') === targetGroup);
      if (firstInGroup >= 0) cur.splice(firstInGroup, 0, updated);
      else cur.unshift(updated);
    }

    const nextIds = cur.map((e) => e.id);
    const prevWs = ws;
    setWs({ ...ws, entities: cur });
    try {
      const r = await api.reorderWorkspace({
        entityIds: nextIds,
        moveEntity: { id: dragId, group: targetGroup },
      });
      setWs((prev) => (prev ? { ...prev, groups: r.groups, entities: r.entities } : prev));
    } catch (e) {
      setWs(prevWs);
      notify((e as Error).message, true);
    }
  }

  // Detecta atividade/mudança recente por projeto (sessão trabalhando, esperando/permissão, sessão nos últimos 30 min ou atualizado hoje)
  const projectActivityMap = useMemo(() => {
    const map = new Map<string, { kind: 'working' | 'attention' | 'recent'; tip: string }>();
    const todayStr = new Date().toISOString().slice(0, 10);
    const nowMs = snap?.now || Date.now();
    const recentWindowMs = 30 * 60e3;
    const allSess = [...(snap?.active || []), ...(snap?.recent || []).slice(0, 20)];

    for (const e of ws?.entities || []) {
      const binding = e.projectBindings?.[0];
      const folder = binding?.cwd ? binding.cwd.split(/[\\/]/).filter(Boolean).pop()?.toLowerCase() : '';
      const title = (e.title || '').toLowerCase();
      let kind: 'working' | 'attention' | 'recent' | null = null;
      let tip = '';

      for (const s of allSess) {
        if (binding?.machine && s.machine && binding.machine !== s.machine) continue;
        const p = (s.project || '').toLowerCase();
        const match = folder ? (p === folder || p.includes(folder)) : (!!p && title.includes(p));
        if (!match) continue;
        if (s.state === 'working') {
          kind = 'working';
          tip = `IA trabalhando (${s.tool})`;
          break;
        }
        if (s.state === 'permission' || s.state === 'waiting') {
          kind = 'attention';
          tip = s.state === 'permission' ? `Aguardando permissão (${s.tool})` : `Nova resposta (${s.tool})`;
        } else if (!kind && s.end && nowMs - s.end <= recentWindowMs) {
          kind = 'recent';
          tip = `Alterado recentemente (${s.tool})`;
        }
      }

      if (!kind && e.updated === todayStr) {
        kind = 'recent';
        tip = 'Projeto alterado hoje';
      }
      if (kind) map.set(e.id, { kind, tip });
    }
    return map;
  }, [ws?.entities, snap]);

  // Agrupa projetos filtrados por workspace (mantendo workspaces vazios quando sem busca e ocultando os marcados como hidden)
  const groupedSections = useMemo(() => {
    const gm = ws?.groupMeta || {};
    const map = new Map<string, WorkspaceEntity[]>();
    if (!search.trim()) {
      for (const g of allGroups) {
        if (gm[g]?.hidden && !showHidden) continue;
        map.set(g, []);
      }
    }
    const ungrouped: WorkspaceEntity[] = [];
    for (const e of filteredEntities) {
      const g = (e.group || '').trim();
      if (g) {
        if (!map.has(g)) map.set(g, []);
        map.get(g)!.push(e);
      } else {
        ungrouped.push(e);
      }
    }
    const sections: { name: string; label: string; hidden: boolean; items: WorkspaceEntity[] }[] = [];
    for (const [name, items] of map.entries()) {
      sections.push({ name, label: name, hidden: !!gm[name]?.hidden, items });
    }
    if (ungrouped.length || sections.length === 0) {
      sections.push({ name: '', label: sections.length ? 'Geral (sem workspace)' : 'Projetos', hidden: false, items: ungrouped });
    }
    return sections;
  }, [allGroups, filteredEntities, search, ws?.groupMeta, showHidden]);

  const paletteActions: PaletteAction[] = useMemo(() => {
    const acts: PaletteAction[] = [
      { id: 'act-home', group: 'Navegação', label: 'Voltar para Início (Dashboard do Workspace)', run: () => setSelection(null) },
      { id: 'act-chat', group: 'Ação', label: 'Nova conversa com IA (escolher pasta e IA)', run: () => { setNewChatPrompt(''); setNewChatLocked(false); setNewChatOpen(true); } },
      { id: 'act-new', group: 'Ação', label: 'Criar novo projeto no Workspace', run: () => openNewModal('') },
      { id: 'act-grp', group: 'Ação', label: 'Criar workspace (ex.: TRT, Jogos)', run: openNewGroup },
      { id: 'act-mcp', group: 'Navegação', label: 'MCPs Compartilhados (Claude · Codex · Antigravity)', run: () => setSelection({ kind: 'mcp' }) },
      { id: 'act-skills', group: 'Navegação', label: 'Skills & Plugins Compartilhados (TRT18 · Claude · Codex · Antigravity)', run: () => setSelection({ kind: 'skills-manager' }) },
      { id: 'act-hud', group: 'Navegação', label: 'Abrir AI HUD Clássico (/)', run: () => { window.location.href = withToken('/'); } },
    ];
    for (const e of ws?.entities || []) {
      acts.push({
        id: `ent-${e.id}`,
        group: e.group || 'Projeto',
        label: e.title,
        hint: e.projectBindings?.[0]?.cwd,
        run: () => { setSelection({ kind: 'entity', id: e.id }); setEntityTab('step'); setStepIdx(0); },
      });
      acts.push({
        id: `mem-${e.id}`,
        group: 'Memória',
        label: `Memória & Dreaming — ${e.title}`,
        run: () => { setSelection({ kind: 'entity', id: e.id }); setEntityTab('memory'); },
      });
    }
    for (const area of ['context', 'knowledge', 'skills', 'handoffs'] as const) {
      for (const f of ws?.[area] || []) {
        acts.push({
          id: `doc-${area}-${f.name}`,
          group: area,
          label: f.name,
          run: () => setSelection({ kind: 'doc', area, name: f.name }),
        });
      }
    }
    return acts;
  }, [ws, openNewModal, openNewGroup]);

  const cQ = quotaPair(snap?.quotas?.claude);
  const xQ = quotaPair(snap?.quotas?.codex);
  const gQ = quotaPair(snap?.quotas?.gemini);

  return (
    <div className="ws-shell">
      <header className="topbar">
        <button className="brand" onClick={() => setSelection(null)} title="Voltar para a tela inicial do AI Workspace">
          <img src="/workspace/favicon.png" alt="" width={20} height={20} style={{ borderRadius: 5, flexShrink: 0 }} />
          AI Workspace
        </button>
        <a className="pill-link" href={withToken('/')}>
          <LayoutDashboard size={13} /> HUD Clássico
        </a>
        <button className="cmd-trigger" onClick={() => setPaletteOpen(true)}>
          <Search size={13} /> Buscar ou ir para… <span className="kbd">Ctrl+K</span>
        </button>

        {/* Item 5: Indicadores de uso 5h (negrito) • semanal (normal) — clicáveis para abrir detalhes */}
        <div className="quota-strip">
          {cQ && (
            <button
              className="qchip"
              onClick={() => setQuotaProvider('claude')}
              title="Claude: 5h (negrito) • semanal (normal) — clique para ver detalhes"
            >
              <span className="qdot" style={{ background: 'var(--claude)' }} />
              Claude <b>{cQ.primary}</b>
              {cQ.secondary && <><span className="q-sep">•</span><span className="q-sec">{cQ.secondary}</span></>}
            </button>
          )}
          {xQ && (
            <button
              className="qchip"
              onClick={() => setQuotaProvider('codex')}
              title="Codex: 5h (negrito) • semanal (normal) — clique para ver detalhes"
            >
              <span className="qdot" style={{ background: 'var(--codex)' }} />
              Codex <b>{xQ.primary}</b>
              {xQ.secondary && <><span className="q-sep">•</span><span className="q-sec">{xQ.secondary}</span></>}
            </button>
          )}
          {gQ && (
            <button
              className="qchip"
              onClick={() => setQuotaProvider('gemini')}
              title="Gemini: 5h/pro (negrito) • diária/semanal (normal) — clique para ver detalhes"
            >
              <span className="qdot" style={{ background: 'var(--gemini)' }} />
              Gemini <b>{gQ.primary}</b>
              {gQ.secondary && <><span className="q-sep">•</span><span className="q-sec">{gQ.secondary}</span></>}
            </button>
          )}
          {syncSt && (
            <button
              className={`pill-link ${syncSt.conflicts.length ? 'danger' : ''}`}
              onClick={triggerSync}
              disabled={syncingNow}
              title={syncSt.isRepo
                ? `Git Sync (${syncSt.branch})${syncSt.remote ? ` · ${syncSt.remote}` : ' · somente local'}${syncSt.lastError ? ` · Erro: ${syncSt.lastError}` : ''}`
                : 'Inicializar Git Sync do Workspace'}
              style={{
                borderColor: syncSt.conflicts.length ? 'var(--danger)' : (syncSt.dirty || syncSt.ahead || syncSt.behind) ? 'var(--warn)' : undefined,
                color: syncSt.conflicts.length ? 'var(--danger)' : undefined,
              }}
            >
              <RefreshCw size={12} className={syncingNow ? 'spin' : ''} />
              {syncingNow
                ? 'Sincronizando…'
                : !syncSt.isRepo
                  ? 'Git Sync'
                  : syncSt.conflicts.length
                    ? `Conflito (${syncSt.conflicts.length})`
                    : (syncSt.dirty || syncSt.ahead || syncSt.behind)
                      ? `Sync${syncSt.dirty ? ` ${syncSt.dirty}Δ` : ''}${syncSt.ahead ? ` ↑${syncSt.ahead}` : ''}${syncSt.behind ? ` ↓${syncSt.behind}` : ''}`
                      : 'Sync OK'}
            </button>
          )}
          <span className={`status-pill ${online ? '' : 'off'}`}>
            {online ? <Wifi size={13} /> : <WifiOff size={13} />}
            {online ? 'ao vivo' : 'reconectando…'}
          </span>
        </div>
      </header>

      <div className="ws-body">
        {/* Left Sidebar (Resizable) */}
        <nav className="sidebar" style={{ width: leftW }}>
          <div className="sb-head">
            <input
              className="sb-search"
              placeholder="Filtrar projetos…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <button className="btn btn-sm btn-icon" title="Novo workspace (ex.: TRT, Jogos)" onClick={openNewGroup}>
              <FolderPlus size={14} />
            </button>
            <button className="btn btn-primary btn-sm btn-icon" title="Novo projeto" onClick={() => openNewModal('')}>
              <Plus size={15} />
            </button>
          </div>

          <div className="sb-scroll">
            {/* Workspaces e projetos com drag-and-drop para reordenar e destaque de mudanças recentes */}
            {groupedSections.map((sec) => {
              const secKey = sec.name || '__ungrouped';
              const isCol = !search.trim() && !expandedGroups[secKey];
              const isGroupDragOver = dragOverSb?.kind === 'group' && dragOverSb.name === sec.name;
              const isGroupDragging = dragSb?.kind === 'group' && dragSb.name === sec.name;
              return (
                <div
                  key={sec.name || '__ungrouped'}
                  className={`ws-group ${sec.hidden ? 'sb-hidden' : ''} ${isGroupDragOver ? 'sb-drag-over' : ''} ${isGroupDragging ? 'sb-dragging' : ''}`}
                  onDragOver={(ev) => {
                    if (!dragSb) return;
                    if (dragSb.kind === 'group' && (!sec.name || dragSb.name === sec.name)) return;
                    ev.preventDefault();
                    ev.dataTransfer.dropEffect = 'move';
                    setDragOverSb({ kind: 'group', name: sec.name });
                  }}
                  onDragLeave={(ev) => {
                    if (!ev.currentTarget.contains(ev.relatedTarget as Node | null)) {
                      setDragOverSb((cur) => (cur?.kind === 'group' && cur.name === sec.name ? null : cur));
                    }
                  }}
                  onDrop={(ev) => {
                    ev.preventDefault();
                    const curDrag = dragSb;
                    setDragSb(null);
                    setDragOverSb(null);
                    if (!curDrag) return;
                    if (curDrag.kind === 'group' && sec.name) {
                      reorderGroups(curDrag.name, sec.name);
                    } else if (curDrag.kind === 'entity') {
                      reorderOrMoveEntity(curDrag.id, sec.name);
                    }
                  }}
                >
                  <div
                    className="ws-group-head"
                    draggable={!!sec.name}
                    onDragStart={(ev) => {
                      if (!sec.name) return;
                      setDragSb({ kind: 'group', name: sec.name });
                      ev.dataTransfer.setData('text/plain', `group:${sec.name}`);
                      ev.dataTransfer.effectAllowed = 'move';
                    }}
                    onDragEnd={() => { setDragSb(null); setDragOverSb(null); }}
                    title={sec.name ? 'Arraste para reordenar este workspace' : undefined}
                  >
                    <button
                      style={{ display: 'flex', alignItems: 'center', gap: 5, flex: 1, minWidth: 0, textAlign: 'left', color: 'inherit' }}
                      onClick={() => setExpandedGroups((prev) => ({ ...prev, [secKey]: !prev[secKey] }))}
                    >
                      {isCol ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                      <Layers size={12} color="var(--accent)" style={{ flexShrink: 0 }} />
                      <span className="ell">{sec.label}</span>
                      {sec.hidden && <span className="badge" style={{ fontSize: 9.5, padding: '1px 5px' }}>oculto</span>}
                      <span style={{ fontSize: 10.5, color: 'var(--muted)', marginLeft: 3 }}>({sec.items.length})</span>
                    </button>
                    {sec.name && (
                      <button
                        className={`sb-more ${itemMenu?.kind === 'group' && itemMenu.name === sec.name ? 'open' : ''}`}
                        title={`Opções do workspace "${sec.name}"`}
                        aria-label={`Opções do workspace ${sec.name}`}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          const rect = ev.currentTarget.getBoundingClientRect();
                          setItemMenu({
                            kind: 'group',
                            name: sec.name,
                            count: sec.items.length,
                            x: Math.min(rect.left, window.innerWidth - 170),
                            y: Math.min(rect.bottom + 4, window.innerHeight - 96),
                          });
                        }}
                      >
                        <MoreVertical size={14} />
                      </button>
                    )}
                    <button
                      className="btn btn-sm btn-icon"
                      style={{ padding: 2, border: 0, background: 'transparent' }}
                      title={`Novo projeto em ${sec.label}`}
                      onClick={() => openNewModal(sec.name)}
                    >
                      <Plus size={13} color="var(--muted)" />
                    </button>
                  </div>

                  {!isCol && (
                    <div className="ws-group-body">
                      {sec.items.length === 0 ? (
                        <div style={{ fontSize: 11.5, color: 'var(--muted)', padding: '3px 8px 6px' }}>
                          Nenhum projeto aqui ainda.
                        </div>
                      ) : (
                        sec.items.map((e) => {
                          const active = selection?.kind === 'entity' && selection.id === e.id;
                          const act = projectActivityMap.get(e.id);
                          const isEntDragging = dragSb?.kind === 'entity' && dragSb.id === e.id;
                          const isEntOver = dragOverSb?.kind === 'entity' && dragOverSb.id === e.id;
                          return (
                            <div
                              key={e.id}
                              className={`sb-row ${e.hidden ? 'sb-hidden' : ''} ${isEntDragging ? 'sb-dragging' : ''} ${isEntOver ? 'sb-drag-over' : ''}`}
                              draggable
                              onDragStart={(ev) => {
                                ev.stopPropagation();
                                setDragSb({ kind: 'entity', id: e.id });
                                ev.dataTransfer.setData('text/plain', `entity:${e.id}`);
                                ev.dataTransfer.effectAllowed = 'move';
                              }}
                              onDragOver={(ev) => {
                                if (dragSb?.kind !== 'entity' || dragSb.id === e.id) return;
                                ev.preventDefault();
                                ev.stopPropagation();
                                ev.dataTransfer.dropEffect = 'move';
                                setDragOverSb({ kind: 'entity', id: e.id });
                              }}
                              onDragLeave={() => {
                                setDragOverSb((cur) => (cur?.kind === 'entity' && cur.id === e.id ? null : cur));
                              }}
                              onDrop={(ev) => {
                                if (dragSb?.kind !== 'entity') return;
                                ev.preventDefault();
                                ev.stopPropagation();
                                const dragId = dragSb.id;
                                setDragSb(null);
                                setDragOverSb(null);
                                if (dragId !== e.id) reorderOrMoveEntity(dragId, sec.name, e.id);
                              }}
                              onDragEnd={() => { setDragSb(null); setDragOverSb(null); }}
                            >
                              <button
                                className={`sb-item ${active ? 'active' : ''}`}
                                title={act ? `${e.title} · ${act.tip}` : `${e.title} (arraste para reordenar)`}
                                onClick={() => { setSelection({ kind: 'entity', id: e.id }); setEntityTab('step'); setStepIdx(0); }}
                              >
                                <ProjectIcon
                                  cwd={e.projectBindings?.[0]?.cwd}
                                  machine={e.projectBindings?.[0]?.machine}
                                  size={13}
                                  active={active}
                                />
                                <span className="ell">{e.title}</span>
                                {e.hidden && <Badge compact>oculto</Badge>}
                                {act && <StatusDot kind={act.kind} title={act.tip} />}
                                {e.projectBindings?.[0] && (
                                  <span className="meta">{e.projectBindings[0].machine}</span>
                                )}
                              </button>
                              <button
                                className={`sb-more ${itemMenu?.kind === 'entity' && itemMenu.entity.id === e.id ? 'open' : ''}`}
                                title={`Opções de "${e.title}"`}
                                aria-label={`Opções do projeto ${e.title}`}
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  const rect = ev.currentTarget.getBoundingClientRect();
                                  setItemMenu({
                                    kind: 'entity',
                                    entity: e,
                                    x: Math.min(rect.left, window.innerWidth - 170),
                                    y: Math.min(rect.bottom + 4, window.innerHeight - 96),
                                  });
                                }}
                              >
                                <MoreVertical size={14} />
                              </button>
                            </div>
                          );
                        })
                      )}
                    </div>
                  )}
                </div>
              );
            })}

            <div className="sb-sec"><span>Integrações</span></div>
            <button
              className={`sb-item ${selection?.kind === 'mcp' ? 'active' : ''}`}
              onClick={() => setSelection({ kind: 'mcp' })}
            >
              <Plug size={13} color={selection?.kind === 'mcp' ? 'var(--accent)' : 'var(--muted)'} style={{ flexShrink: 0 }} />
              <span className="ell">MCPs Compartilhados</span>
            </button>
            <button
              className={`sb-item ${selection?.kind === 'skills-manager' ? 'active' : ''}`}
              onClick={() => setSelection({ kind: 'skills-manager' })}
            >
              <Sparkles size={13} color={selection?.kind === 'skills-manager' ? 'var(--accent)' : 'var(--muted)'} style={{ flexShrink: 0 }} />
              <span className="ell">Skills & Plugins</span>
            </button>

            {/* Contexto Global (Perfil Pessoal profile.md + regras transversais) */}
            <div>
              <div className="sb-sec">
                <span>Contexto Global</span>
                <button className="btn btn-sm btn-icon" style={{ padding: 2 }} title="Novo arquivo em context/ (ex.: profile.md)" onClick={() => createGlobalDoc('context')}>
                  <Plus size={12} />
                </button>
              </div>
              {(ws?.context || []).map((f) => (
                <button
                  key={f.name}
                  className={`sb-item ${selection?.kind === 'doc' && selection.area === 'context' && selection.name === f.name ? 'active' : ''}`}
                  onClick={() => setSelection({ kind: 'doc', area: 'context', name: f.name })}
                  title={f.name === 'profile.md' ? 'Perfil pessoal transversal aplicado como fallback abaixo das regras do projeto' : f.name}
                >
                  <BookOpen size={13} color={selection?.kind === 'doc' && selection.area === 'context' && selection.name === f.name ? 'var(--accent)' : 'var(--muted)'} style={{ flexShrink: 0 }} />
                  <span className="ell">{f.name === 'profile.md' ? 'Perfil Pessoal (profile.md)' : f.name}</span>
                </button>
              ))}
            </div>

            {/* Conhecimento: só aparece se houver documentos criados (evita seção vazia na sidebar) */}
            {(ws?.knowledge?.length || 0) > 0 && (
              <div>
                <div className="sb-sec">
                  <span>Conhecimento</span>
                  <button className="btn btn-sm btn-icon" style={{ padding: 2 }} title="Novo arquivo em knowledge/" onClick={() => createGlobalDoc('knowledge')}>
                    <Plus size={12} />
                  </button>
                </div>
                {(ws?.knowledge || []).map((f) => (
                  <button
                    key={f.name}
                    className={`sb-item ${selection?.kind === 'doc' && selection.area === 'knowledge' && selection.name === f.name ? 'active' : ''}`}
                    onClick={() => setSelection({ kind: 'doc', area: 'knowledge', name: f.name })}
                  >
                    <FileText size={13} color="var(--muted)" style={{ flexShrink: 0 }} />
                    <span className="ell">{f.name}</span>
                  </button>
                ))}
              </div>
            )}

            {/* Handoffs: recolhido por padrão para não poluir a sidebar (acessível em 1 clique quando existir) */}
            {(ws?.handoffs?.length || 0) > 0 && (
              <div>
                <button
                  type="button"
                  className="sb-sec"
                  style={{ width: '100%', cursor: 'pointer', textAlign: 'left' }}
                  onClick={() => setHandoffsOpen((v) => !v)}
                  title="Expandir ou recolher histórico técnico de handoffs"
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    {handoffsOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                    Handoffs ({ws?.handoffs?.length || 0})
                  </span>
                </button>
                {handoffsOpen && (ws?.handoffs || []).slice(0, 10).map((f) => (
                  <button
                    key={f.name}
                    className={`sb-item ${selection?.kind === 'doc' && selection.area === 'handoffs' && selection.name === f.name ? 'active' : ''}`}
                    onClick={() => setSelection({ kind: 'doc', area: 'handoffs', name: f.name })}
                  >
                    <GitFork size={13} color="var(--muted)" style={{ flexShrink: 0 }} />
                    <span className="ell">{f.name}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {hiddenCount > 0 && (
            <div className="sb-foot">
              <button
                className={`btn btn-sm ${showHidden ? 'btn-primary' : ''}`}
                style={{ width: '100%', justifyContent: 'center', fontSize: 11.5 }}
                onClick={() => setShowHidden((v) => !v)}
                title="Mostrar ou esconder workspaces e projetos ocultos"
              >
                {showHidden ? <EyeOff size={12} /> : <Eye size={12} />}
                {showHidden ? `Esconder ocultos (${hiddenCount})` : `Mostrar ocultos (${hiddenCount})`}
              </button>
            </div>
          )}
        </nav>

        {/* Item 6: Left ↔ Center Resizer */}
        <div
          className={`col-resizer ${draggingCol === 'left' ? 'dragging' : ''}`}
          onMouseDown={() => setDraggingCol('left')}
          title="Arraste para redimensionar a lista de projetos"
        />

        {/* Center Stage */}
        <main className="center">
          {selectedEntity ? (
            <>
              <div className="stage-head">
                <div className="stage-title-row">
                  <button className="btn btn-sm btn-icon" onClick={() => setSelection(null)} aria-label="Voltar" title="Voltar">
                    <ArrowLeft size={14} />
                  </button>
                  <ProjectIcon
                    cwd={activeBinding?.cwd}
                    machine={activeBinding?.machine}
                    size={32}
                    accent
                  />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <h1 className="stage-title ell">{selectedEntity.title}</h1>
                    {selectedEntity.description && <p className="stage-desc ell">{selectedEntity.description}</p>}
                  </div>
                  {activeBinding && (
                    <span className="badge mono">{activeBinding.machine}: {activeBinding.cwd}</span>
                  )}
                  {activeBinding && (
                    <ProjectRunControl
                      cwd={activeBinding.cwd}
                      machine={activeBinding.machine}
                      projectTitle={selectedEntity.title}
                      refreshKey={runConfigVersion}
                      onNotify={notify}
                    />
                  )}
                  <button
                    className="btn btn-sm btn-icon"
                    onClick={() => copyWorkspaceLink(selectedEntity.id, activeSessionId || undefined)}
                    title={activeSessionId ? 'Copiar link direto (projeto + sessão atual)' : 'Copiar link direto deste projeto'}
                  >
                    <Link2 size={13} />
                  </button>
                  <button
                    className="btn btn-sm btn-primary"
                    onClick={() => { setNewChatPrompt(''); setNewChatLocked(true); setNewChatOpen(true); }}
                    title="Abrir nova conversa neste projeto"
                  >
                    <Plus size={13} /> Nova conversa
                  </button>
                </div>

                <div className="tabs">
                  {selectedEntity.steps.map((st, idx) => {
                    // Em projetos com pasta vinculada, substitui a aba genérica "Notas" (notes.md) por "Docs & Specs"
                    if (activeBinding && st.path === 'notes.md') return null;
                    return (
                      <button
                        key={st.path}
                        className={`tab ${entityTab === 'step' && stepIdx === idx ? 'active' : ''}`}
                        onClick={() => { setEntityTab('step'); setStepIdx(idx); }}
                      >
                        <FileText size={14} /> {st.name}
                      </button>
                    );
                  })}
                  {activeBinding && (
                    <button
                      className={`tab ${entityTab === 'docs' ? 'active' : ''}`}
                      onClick={() => setEntityTab('docs')}
                    >
                      <BookOpen size={14} /> Docs & Specs
                    </button>
                  )}
                  <button
                    className={`tab ${entityTab === 'memory' ? 'active' : ''}`}
                    onClick={() => setEntityTab('memory')}
                  >
                    <Brain size={14} /> Memória & Dreaming
                  </button>
                  {activeBinding && (
                    <>
                      <button
                        className={`tab ${entityTab === 'files' ? 'active' : ''}`}
                        onClick={() => setEntityTab('files')}
                      >
                        <FolderGit2 size={14} /> Arquivos & Git
                      </button>
                      <button
                        className={`tab ${entityTab === 'terminal' ? 'active' : ''}`}
                        onClick={() => setEntityTab('terminal')}
                      >
                        <Terminal size={14} /> Terminal
                      </button>
                    </>
                  )}
                </div>
              </div>

              <div className={`stage-content ${entityTab === 'step' && activeStep && (activeStep.viewer === 'card' || activeStep.path.endsWith('.card.json')) ? 'stage-board' : ''}`}>
                <Suspense fallback={<div className="empty">Carregando módulo…</div>}>
                  {entityTab === 'step' && activeStep ? (
                    activeStep.viewer === 'card' || activeStep.path.endsWith('.card.json') ? (
                      <CardEditor
                        key={`${selectedEntity.id}:${activeStep.path}`}
                        entityId={selectedEntity.id}
                        filePath={activeStep.path}
                        hasProjectCwd={!!activeBinding}
                        projectCwd={activeBinding?.cwd}
                        projectMachine={activeBinding?.machine}
                        projectTitle={selectedEntity.title}
                        lastAutoDone={lastAutoDone}
                        reloadKey={boardReloadKey}
                        snapshotVersion={snap?.version}
                        onNotify={notify}
                        onSendPrompt={(p) => { setPendingCardExec(null); setDraftPrompt(p); }}
                        onExecuteItem={(intent) => { setPendingCardExec(intent); setDraftPrompt(intent.prompt); }}
                        onOpenDoc={(p) => { setActiveProjectDoc(p); setEntityTab('docs'); }}
                        onRunConfigUpdated={() => setRunConfigVersion((v) => v + 1)}
                      />
                    ) : (
                      <NotesAndReports
                        mode="entity"
                        entityId={selectedEntity.id}
                        filePath={activeStep.path}
                        viewer={activeStep.viewer === 'html' || activeStep.path.endsWith('.html') ? 'html' : 'markdown'}
                        onNotify={notify}
                      />
                    )
                  ) : entityTab === 'docs' && activeBinding ? (
                    <ProjectDocsPane
                      entityId={selectedEntity.id}
                      initialDocPath={activeProjectDoc}
                      onNotify={notify}
                      onSendPrompt={(p) => setDraftPrompt(p)}
                      onBoardChanged={() => setBoardReloadKey((k) => k + 1)}
                    />
                  ) : entityTab === 'memory' ? (
                    <MemoryPanel
                      project={selectedEntity.id}
                      cwd={activeBinding?.cwd}
                      machine={activeBinding?.machine}
                      onNotify={notify}
                    />
                  ) : entityTab === 'files' && activeBinding ? (
                    <FilesAndGit
                      cwd={activeBinding.cwd}
                      machine={activeBinding.machine}
                      onNotify={notify}
                    />
                  ) : entityTab === 'terminal' && activeBinding ? (
                    <TerminalPane
                      cwd={activeBinding.cwd}
                      machine={activeBinding.machine}
                      onNotify={notify}
                    />
                  ) : null}
                </Suspense>
              </div>
            </>
          ) : selection?.kind === 'mcp' ? (
            <>
              <div className="stage-head">
                <div className="stage-title-row">
                  <button className="btn btn-sm btn-icon" onClick={() => setSelection(null)} aria-label="Voltar" title="Voltar">
                    <ArrowLeft size={14} />
                  </button>
                  <Plug size={22} color="var(--accent)" />
                  <div>
                    <h1 className="stage-title">MCPs Compartilhados</h1>
                    <p className="stage-desc">Catálogo único sincronizado para Claude Code, Codex CLI e Antigravity</p>
                  </div>
                </div>
              </div>
              <div className="stage-content">
                <Suspense fallback={<div className="empty">Carregando catálogo MCP…</div>}>
                  <McpPane snap={snap} onNotify={notify} />
                </Suspense>
              </div>
            </>
          ) : selection?.kind === 'skills-manager' ? (
            <>
              <div className="stage-head">
                <div className="stage-title-row">
                  <button className="btn btn-sm btn-icon" onClick={() => setSelection(null)} aria-label="Voltar" title="Voltar">
                    <ArrowLeft size={14} />
                  </button>
                  <Sparkles size={22} color="var(--accent)" />
                  <div>
                    <h1 className="stage-title">Skills & Plugins</h1>
                    <p className="stage-desc">Compartilhe skills e plugins entre Claude Code, Codex CLI e Antigravity via link</p>
                  </div>
                </div>
              </div>
              <div className="stage-content">
                <Suspense fallback={<div className="empty">Carregando catálogo de skills e plugins…</div>}>
                  <SkillsPane snap={snap} onNotify={notify} />
                </Suspense>
              </div>
            </>
          ) : selection?.kind === 'doc' ? (
            <>
              <div className="stage-head">
                <div className="stage-title-row">
                  <button className="btn btn-sm btn-icon" onClick={() => setSelection(null)} aria-label="Voltar" title="Voltar">
                    <ArrowLeft size={14} />
                  </button>
                  <div>
                    <h1 className="stage-title">{selection.name}</h1>
                    <p className="stage-desc">Base global · {selection.area}/</p>
                  </div>
                </div>
              </div>
              <div className="stage-content">
                <Suspense fallback={<div className="empty">Carregando documento…</div>}>
                  <NotesAndReports mode="global" area={selection.area} docName={selection.name} onNotify={notify} />
                </Suspense>
              </div>
            </>
          ) : (
            <div className="stage-content">
              <WorkspaceHome
                ws={ws}
                snap={snap}
                groupsCount={allGroups.length}
                onOpenEntity={(id, tab = 'step') => {
                  setSelection({ kind: 'entity', id });
                  setEntityTab(tab);
                  setStepIdx(0);
                }}
                onNewProject={(g = '') => openNewModal(g)}
                onNewGroup={openNewGroup}
                onNewConversation={() => { setNewChatPrompt(''); setNewChatLocked(false); setNewChatOpen(true); }}
              />
            </div>
          )}
        </main>

        {/* Item 6: Center ↔ Right Resizer */}
        <div
          className={`col-resizer ${draggingCol === 'right' ? 'dragging' : ''}`}
          onMouseDown={() => setDraggingCol('right')}
          title="Arraste para redimensionar a lista de sessões"
        />

        {/* Right Live AI HUD Panel (Resizable) */}
        <LiveHudPane
          snapshot={snap}
          projectId={selectedEntity?.id}
          projectTitle={selectedEntity?.title}
          binding={activeBinding}
          focusSessionId={focusSessionId}
          onFocusSessionConsumed={consumeFocusSession}
          onSelectedSessionChange={setActiveSessionId}
          onSessionOpened={handleSessionOpened}
          pendingLaunch={pendingLaunch}
          onPendingLaunchConsumed={consumePendingLaunch}
          draftPrompt={draftPrompt}
          onDraftConsumed={() => setDraftPrompt('')}
          pendingCardExec={pendingCardExec}
          onCancelCardExec={() => setPendingCardExec(null)}
          onCardExecAttached={attachCardExecToSession}
          onSessionSwitched={handleSessionSwitched}
          onOpenNewSession={(initial, lockToProject) => {
            newChatCreatedRef.current = false;
            setNewChatPrompt(initial || '');
            setNewChatLocked(Boolean(lockToProject && selectedEntity && activeBinding));
            setNewChatOpen(true);
          }}
          onNotify={notify}
          onPollNow={triggerPollNow}
          width={rightW}
        />
      </div>

      {/* Gaveta lateral esquerda: Criar / Editar Projeto ou Workspace */}
      {projectDrawer.open && (
        <Suspense fallback={null}>
          <NewProjectDrawer
            open={projectDrawer.open}
            initialMode={projectDrawer.mode}
            presetGroup={projectDrawer.presetGroup}
            editEntity={projectDrawer.editEntity}
            editGroup={projectDrawer.editGroup}
            groups={allGroups}
            groupMeta={ws?.groupMeta || {}}
            entities={ws?.entities || []}
            onClose={() => setProjectDrawer((prev) => ({ ...prev, open: false, editEntity: null, editGroup: null }))}
            onProjectSaved={async (entity, isEdit) => {
              await loadWorkspace();
              if (!isEdit) {
                setExpandedGroups((prev) => ({ ...prev, [entity.group || '__ungrouped']: true }));
                setSelection({ kind: 'entity', id: entity.id });
                setEntityTab('step');
                setStepIdx(0);
              }
              notify(isEdit ? `Projeto "${entity.title}" atualizado.` : `Projeto "${entity.title}" criado.`);
            }}
            onGroupSaved={async (name, renamedFrom) => {
              await loadWorkspace();
              notify(renamedFrom ? `Workspace renomeado para "${name}".` : `Workspace "${name}" criado.`);
            }}
            onNotify={notify}
          />
        </Suspense>
      )}

      {/* Menuzinho (...) da sidebar para Editar / Excluir Projeto ou Workspace */}
      {itemMenu && (
        <div className="ctx-menu-bg" onClick={() => setItemMenu(null)}>
          <div
            className="ctx-menu"
            style={{ left: itemMenu.x, top: itemMenu.y }}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              className="ctx-menu-item"
              onClick={() => {
                const cur = itemMenu;
                setItemMenu(null);
                if (cur.kind === 'entity') openEditEntity(cur.entity);
                else openEditGroup(cur.name);
              }}
            >
              <Pencil size={13} /> Editar
            </button>
            <button
              className="ctx-menu-item"
              onClick={() => {
                const cur = itemMenu;
                setItemMenu(null);
                if (cur.kind === 'entity') toggleHideEntity(cur.entity);
                else toggleHideGroup(cur.name);
              }}
            >
              {((itemMenu.kind === 'entity' && itemMenu.entity.hidden) || (itemMenu.kind === 'group' && ws?.groupMeta?.[itemMenu.name]?.hidden))
                ? <><Eye size={13} /> Reexibir</>
                : <><EyeOff size={13} /> Ocultar</>}
            </button>
            <button
              className="ctx-menu-item danger"
              onClick={() => {
                const cur = itemMenu;
                setItemMenu(null);
                if (cur.kind === 'entity') {
                  setConfirmDelete({
                    kind: 'entity',
                    id: cur.entity.id,
                    title: cur.entity.title,
                    cwd: cur.entity.projectBindings?.[0]?.cwd,
                  });
                } else {
                  setConfirmDelete({ kind: 'group', name: cur.name, count: cur.count });
                }
              }}
            >
              <Trash2 size={13} /> Excluir
            </button>
          </div>
        </div>
      )}

      {/* Gaveta lateral direita: Nova Conversa com IA */}
      {newChatOpen && (
        <Suspense fallback={null}>
          <NewSessionDrawer
            open={newChatOpen}
            onClose={() => {
              setNewChatOpen(false);
              if (!newChatCreatedRef.current) setPendingCardExec(null);
            }}
            defaultBinding={activeBinding}
            lockedProject={
              newChatLocked && selectedEntity
                ? {
                    title: selectedEntity.title,
                    machine: activeBinding?.machine || '',
                    cwd: activeBinding?.cwd || '',
                  }
                : null
            }
            entities={ws?.entities || []}
            snapshot={snap}
            initialPrompt={newChatPrompt}
            onCreated={(newSessionId, meta) => {
              newChatCreatedRef.current = true;
              if (newSessionId) {
                setPendingLaunch(null);
                setFocusSessionId(newSessionId);
                attachCardExecToSession(newSessionId);
              } else if (meta) {
                const beforeIds = [...(snap?.active || []), ...(snap?.recent || [])].map((s) => s.id);
                setPendingLaunch({ ...meta, beforeIds, startedAt: Date.now() });
              }
              triggerPollNow();
            }}
            onNotify={notify}
          />
        </Suspense>
      )}

      {/* Gaveta lateral direita: Detalhes de uso da assinatura de IA */}
      {quotaProvider && (
        <Suspense fallback={null}>
          <QuotaDrawer
            provider={quotaProvider}
            snapshot={snap}
            onChangeProvider={setQuotaProvider}
            onClose={() => setQuotaProvider(null)}
            onPollNow={() => pollNowRef.current()}
            onNotify={notify}
          />
        </Suspense>
      )}

      <CommandPalette open={paletteOpen} actions={paletteActions} onClose={() => setPaletteOpen(false)} />

      {/* Modal de confirmação de exclusão (Projeto ou Workspace) */}
      <ModalFrame
        open={!!confirmDelete}
        onClose={() => !deleting && setConfirmDelete(null)}
        closeDisabled={deleting}
        closeOnBackdrop
        maxWidth={440}
        title={
          <span className="ds-row ds-text-danger">
            <Trash2 size={17} />
            {confirmDelete?.kind === 'entity' ? 'Apagar projeto?' : 'Apagar workspace?'}
          </span>
        }
        footer={
          <>
            <div className="ds-flex-1" />
            <Button disabled={deleting} onClick={() => setConfirmDelete(null)}>Cancelar</Button>
            <Button variant="danger" disabled={deleting} onClick={executeConfirmDelete}>
              <Trash2 size={13} /> {deleting ? 'Apagando…' : 'Confirmar exclusão'}
            </Button>
          </>
        }
      >
        {confirmDelete?.kind === 'entity' ? (
          <p className="ds-m0" style={{ fontSize: 13.5, lineHeight: 1.5, color: 'var(--ds-text-soft)' }}>
            Tem certeza que deseja remover o projeto <b>{confirmDelete.title}</b> do AI Workspace?
            <br />
            <span className="ds-text-muted" style={{ fontSize: 12 }}>
              Os cards e notas serão movidos para backup interno (<code>.ai-workspace/backups/deleted/</code>).
              {confirmDelete.cwd ? <> A pasta de código (<code className="mono">{confirmDelete.cwd}</code>) <b>não</b> será apagada.</> : null}
            </span>
          </p>
        ) : confirmDelete ? (
          <p className="ds-m0" style={{ fontSize: 13.5, lineHeight: 1.5, color: 'var(--ds-text-soft)' }}>
            Tem certeza que deseja apagar o workspace <b>{confirmDelete.name}</b>?
            <br />
            <span className="ds-text-muted" style={{ fontSize: 12 }}>
              {confirmDelete.count > 0
                ? `Os ${confirmDelete.count} projeto(s) dentro dele não serão apagados — passarão para "Geral (sem workspace)".`
                : 'Este workspace está vazio e será removido da lista.'}
            </span>
          </p>
        ) : null}
      </ModalFrame>

      {toast && <div className={`toast ${toast.err ? 'err' : ''}`}>{toast.msg}</div>}
    </div>
  );
}
