import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  ArrowLeft,
  ArrowUp,
  Check,
  CheckCheck,
  ChevronDown,
  Clock,
  Copy,
  Download,
  GitFork,
  History,
  Link2,
  MessageSquare,
  Paperclip,
  Plus,
  RotateCcw,
  ShieldAlert,
  Slash,
  Square,
  Star,
  Terminal,
  Volume2,
  WifiOff,
  X,
} from 'lucide-react';
import { api } from '../api';
import { ToolIcon } from '../ui';
import { SharedTimelinePanel } from './SharedTimelinePanel';
import type { CardStatus, MachineCaps, SessionCard, SessionDetail, SessionHistoryMsg, Snapshot, WorkspaceEntity } from '../types';

const XtermPty = lazy(() => import('./XtermPty').then((m) => ({ default: m.XtermPty })));

export interface CardExecIntent {
  entityId: string;
  itemId: string;
  title: string;
  currentStatus: CardStatus;
  nextStatus: CardStatus | null;
  nextLabel: string;
  prompt: string;
}

interface PendingAttach {
  id: string;
  name: string;
  previewUrl: string;
  path?: string;
  uploading: boolean;
  error?: string;
}

interface OutgoingMsg {
  localId: string;
  sessionId: string;
  text: string;
  promptSent: string;
  images: { name: string; path: string; previewUrl: string }[];
  sentAt: number;
  baselineCount: number;
  status: 'sending' | 'sent' | 'failed';
  error?: string;
}

const IMAGE_PATH_RE = /\.(png|jpe?g|webp|gif|svg|bmp|ico)(?:[?#].*)?$/i;
const ATTACHED_IMG_RE = /^\[Imagem anexada:\s*(.+?)\]\s*$/gm;

function parseAttachedImages(raw: string): { text: string; paths: string[] } {
  const paths: string[] = [];
  const text = String(raw || '')
    .replace(ATTACHED_IMG_RE, (_, p) => {
      const clean = String(p || '').trim();
      if (clean) paths.push(clean);
      return '';
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { text, paths };
}

function normMsg(s: string): string {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

function fmtMsgTime(ts?: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

async function blobToPng(blob: Blob): Promise<Blob> {
  if (blob.type === 'image/png') return blob;
  const imgUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Falha ao decodificar imagem'));
      el.src = imgUrl;
    });
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth || img.width;
    canvas.height = img.naturalHeight || img.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas indisponível');
    ctx.drawImage(img, 0, 0);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((out) => (out ? resolve(out) : reject(new Error('Falha ao converter imagem para PNG'))), 'image/png');
    });
  } finally {
    URL.revokeObjectURL(imgUrl);
  }
}

function isLocalImageHref(raw?: string): boolean {
  if (!raw) return false;
  const s = raw.trim();
  if (!s || /^https?:\/\//i.test(s) || /^data:/i.test(s) || /^javascript:/i.test(s)) return false;
  return IMAGE_PATH_RE.test(s);
}

function safeMarkdownUrl(url: string): string {
  const s = String(url || '').trim();
  if (/^(javascript|vbscript|data:text\/html)/i.test(s)) return '';
  return s;
}

function imageFileName(raw: string): string {
  const clean = raw.split(/[?#]/)[0].replace(/\\/g, '/');
  return clean.split('/').filter(Boolean).pop() || 'imagem.png';
}

function isCanonicalAlias(requestedId: string, resolvedId: string): boolean {
  if (!requestedId || !resolvedId || requestedId === resolvedId) return false;
  const reqPrefix = requestedId.match(/^(m\d+:)/)?.[1] || '';
  const resPrefix = resolvedId.match(/^(m\d+:)/)?.[1] || '';
  if (reqPrefix !== resPrefix) return false;
  const reqBare = requestedId.slice(reqPrefix.length);
  const resBare = resolvedId.slice(resPrefix.length);
  return !!reqBare && resBare.endsWith('-' + reqBare);
}

export interface PendingLaunchMeta {
  tool: string;
  machine: string;
  cwd: string;
  beforeIds: string[];
  startedAt: number;
}

interface Props {
  snapshot: Snapshot | null;
  entities?: WorkspaceEntity[];
  projectId?: string;
  projectTitle?: string;
  binding?: { machine: string; cwd: string } | null;
  focusSessionId?: string;
  onFocusSessionConsumed?: () => void;
  onSelectedSessionChange?: (sessionId: string) => void;
  onSessionOpened?: (session: { id: string; project?: string; cwd?: string; machine?: string }) => boolean | void;
  pendingLaunch?: PendingLaunchMeta | null;
  onPendingLaunchConsumed?: (sessionId?: string) => void;
  draftPrompt?: string;
  onDraftConsumed: () => void;
  pendingCardExec?: CardExecIntent | null;
  onCancelCardExec?: () => void;
  onCardExecAttached?: (sessionId: string) => void;
  onSessionSwitched?: (fromId: string, toId: string) => void;
  onOpenNewSession: (initialPrompt?: string, lockToProject?: boolean) => void;
  onNotify: (msg: string, err?: boolean) => void;
  onPollNow: () => void;
  width?: number;
}

function normCwdForMatch(p?: string): string {
  return String(p || '').trim().replace(/^\\\\\?\\/, '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function projectMatch(s: SessionCard | SessionDetail, binding?: { machine: string; cwd: string } | null, title?: string): boolean {
  if (!binding && !title) return true;
  if (binding?.machine && s.machine && s.machine !== binding.machine) return false;
  const bindCwd = normCwdForMatch(binding?.cwd);
  const sessCwd = normCwdForMatch('cwd' in s ? s.cwd : '');
  if (bindCwd && sessCwd) {
    if (sessCwd === bindCwd || sessCwd.startsWith(`${bindCwd}/`)) return true;
    return false;
  }
  const folder = binding?.cwd ? binding.cwd.split(/[\\/]/).filter(Boolean).pop()?.toLowerCase() : '';
  const proj = (s.project || '').toLowerCase();
  if (folder) return proj === folder || proj.includes(folder);
  if (title && proj && title.toLowerCase().includes(proj)) return true;
  return false;
}

function isWinPath(p?: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(String(p || '').trim()) || /^\\\\/.test(String(p || '').trim());
}

function resolveCwdForTargetMachine(
  targetMachine: string,
  source: { cwd?: string; project?: string; machine?: string } | null,
  entities: WorkspaceEntity[],
  capsList: MachineCaps[] | null,
): string {
  if (!targetMachine) return '';
  const tgtLower = targetMachine.trim().toLowerCase();
  const srcCwd = normCwdForMatch(source?.cwd);
  const srcProj = String(source?.project || '').trim().toLowerCase();
  const srcMach = String(source?.machine || '').trim().toLowerCase();

  // 1. Procura nos projetos cadastrados do AI Workspace um binding para a máquina de destino
  let best: { cwd: string; score: number } | null = null;
  for (const ent of entities) {
    const bindings = ent.projectBindings || [];
    const tgtBind = bindings.find((b) => String(b.machine || '').trim().toLowerCase() === tgtLower && b.cwd);
    if (!tgtBind) continue;
    let score = 0;
    if (srcCwd) {
      for (const b of bindings) {
        const bc = normCwdForMatch(b.cwd);
        if (!bc) continue;
        if (srcCwd === bc || srcCwd.startsWith(`${bc}/`)) {
          const sameSrc = srcMach && String(b.machine || '').trim().toLowerCase() === srcMach;
          score = Math.max(score, (sameSrc ? 1000 : 500) + (srcCwd === bc ? 200 : 0) + bc.length);
        }
      }
    }
    if (!score && srcProj && srcProj !== '—') {
      const title = String(ent.title || '').trim().toLowerCase();
      const id = String(ent.id || '').trim().toLowerCase();
      if (title === srcProj || id === srcProj) score = 200;
      else {
        for (const b of bindings) {
          const seg = normCwdForMatch(b.cwd).split('/').pop() || '';
          if (seg === srcProj) score = Math.max(score, 150);
        }
      }
    }
    if (score > 0 && (!best || score > best.score)) {
      best = { cwd: tgtBind.cwd, score };
    }
  }
  if (best) return best.cwd;

  // 2. Procura nas pastas conhecidas (pinned/cwds) da máquina de destino pelo mesmo nome da pasta/projeto
  const targetCaps = (capsList || []).find((m) => m.name.toLowerCase() === tgtLower);
  if (targetCaps) {
    const knownCwds = [...(targetCaps.pinned || []), ...(targetCaps.cwds || [])];
    const srcFolder = (srcCwd ? srcCwd.split('/').pop() : '') || (srcProj !== '—' ? srcProj : '');
    if (srcFolder) {
      const folderHit = knownCwds.find((c) => normCwdForMatch(c).split('/').pop() === srcFolder);
      if (folderHit) return folderHit;
    }
    // 3. Se mesma plataforma (Windows <-> Windows ou Linux <-> Linux), reaproveita o cwd original como sugestão
    if (source?.cwd) {
      const srcIsWin = isWinPath(source.cwd);
      const tgtIsWin = targetCaps.platform === 'win32';
      if ((srcIsWin && tgtIsWin) || (!srcIsWin && targetCaps.platform && !tgtIsWin)) {
        return source.cwd;
      }
    }
  }
  return '';
}

export function LiveHudPane({
  snapshot,
  entities = [],
  projectId,
  projectTitle,
  binding,
  focusSessionId,
  onFocusSessionConsumed,
  onSelectedSessionChange,
  onSessionOpened,
  pendingLaunch = null,
  onPendingLaunchConsumed,
  draftPrompt,
  onDraftConsumed,
  pendingCardExec = null,
  onCancelCardExec,
  onCardExecAttached,
  onSessionSwitched,
  onOpenNewSession,
  onNotify,
  onPollNow,
  width,
}: Props) {
  const [filter, setFilter] = useState<'project' | 'all'>(binding || projectTitle ? 'project' : 'all');
  const [selectedId, setSelectedId] = useState<string>('');
  const [viewMode, setViewMode] = useState<'conversation' | 'terminal'>('conversation');
  const [detail, setDetail] = useState<SessionDetail | null>(null);
  const [detailError, setDetailError] = useState<string>('');
  const [replyText, setReplyText] = useState('');
  const [sending, setSending] = useState(false);
  const [lightboxImg, setLightboxImg] = useState<{ src: string; download: string; name: string } | null>(null);
  const [copiedSrc, setCopiedSrc] = useState('');
  const [pendingImgs, setPendingImgs] = useState<PendingAttach[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [outgoing, setOutgoing] = useState<OutgoingMsg[]>([]);

  // Handoff inline e troca transparente de IA / máquina no composer
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [timelineOpen, setTimelineOpen] = useState(false);
  const [handoffTool, setHandoffTool] = useState('Claude Code');
  const [handoffModel, setHandoffModel] = useState('');
  const [handoffMachine, setHandoffMachine] = useState('');
  const [handoffCwd, setHandoffCwd] = useState('');
  const [handoffNote, setHandoffNote] = useState('');
  const [aiPickerOpen, setAiPickerOpen] = useState(false);
  const [pendingSwitch, setPendingSwitch] = useState<{ tool: string; model: string } | null>(null);
  const [caps, setCaps] = useState<MachineCaps[] | null>(null);
  const [dismissedQuotaFor, setDismissedQuotaFor] = useState('');
  const [skills, setSkills] = useState<{ cmd: string; name: string; description: string; prompt?: string; source: string }[]>([]);

  // Modo do PTY quando em aba Terminal: CLI nativa da sessão (resume) ou Shell na pasta
  const [ptySubMode, setPtySubMode] = useState<'resume' | 'shell'>('resume');

  // Auto-scroll ref (Conversation) & guarda contra respostas atrasadas de sessão anterior (R08)
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const aiPickerRef = useRef<HTMLDivElement | null>(null);
  const stickBottomRef = useRef(true);
  const prevMsgCountRef = useRef(0);
  const prevProjectIdRef = useRef<string | undefined>(projectId);
  const selectedIdRef = useRef<string>(selectedId);
  const selectionGenRef = useRef<number>(0);
  const preserveOnProjectChangeRef = useRef<string>('');
  const pendingProjectResolveRef = useRef<string>('');
  const skillsFetchedForRef = useRef<string>('');

  // Atualiza identidade/geração da seleção e limpa detail obsoleto ao trocar de sessão
  if (selectedIdRef.current !== selectedId) {
    selectedIdRef.current = selectedId;
    selectionGenRef.current += 1;
  }

  function openSessionFromList(s: SessionCard) {
    pendingProjectResolveRef.current = s.id;
    setSelectedId(s.id);
    const switchedProject = Boolean(onSessionOpened && onSessionOpened({ id: s.id, project: s.project, machine: s.machine }));
    preserveOnProjectChangeRef.current = switchedProject ? s.id : '';
  }

  const activeDetail = detail && detail.id === selectedId ? detail : null;

  function fetchSessionDetail(targetId: string, expectedGen?: number, { reportNotFound = false } = {}) {
    if (!targetId) return Promise.resolve();
    const gen = expectedGen ?? selectionGenRef.current;
    return api.getSession(targetId)
      .then((d) => {
        if (selectedIdRef.current !== targetId || selectionGenRef.current !== gen) return;
        setDetailError('');
        const resolvedId = (d && d.id) || targetId;
        const shouldNotifyProject =
          Boolean(pendingProjectResolveRef.current) &&
          (pendingProjectResolveRef.current === targetId || pendingProjectResolveRef.current === resolvedId);
        if (d && d.id && d.id !== targetId) {
          // Redirecionamento transparente (outra IA assumiu) OU resolução canônica de ID (ex.: Codex UUID -> rollout-...-UUID)
          if (d.sharedSession || isCanonicalAlias(targetId, d.id)) {
            if (preserveOnProjectChangeRef.current === targetId) {
              preserveOnProjectChangeRef.current = d.id;
            }
            selectedIdRef.current = d.id;
            setSelectedId(d.id);
            setDetail(d);
            if (shouldNotifyProject) {
              pendingProjectResolveRef.current = '';
              if (d.cwd && onSessionOpened) {
                const switched = Boolean(onSessionOpened({ id: d.id, project: d.project, cwd: d.cwd, machine: d.machine }));
                if (switched) preserveOnProjectChangeRef.current = d.id;
              }
            }
            return;
          }
          return;
        }
        setDetail(d);
        if (shouldNotifyProject) {
          pendingProjectResolveRef.current = '';
          if (d && d.cwd && onSessionOpened) {
            const switched = Boolean(onSessionOpened({ id: resolvedId, project: d.project, cwd: d.cwd, machine: d.machine }));
            if (switched) preserveOnProjectChangeRef.current = resolvedId;
          }
        }
      })
      .catch((err) => {
        if (selectedIdRef.current !== targetId || selectionGenRef.current !== gen) return;
        const msg = String((err && err.message) || 'Não foi possível carregar os detalhes da sessão.');
        const isNotFound = /não encontrada|not found|404/i.test(msg);
        if (!isNotFound || reportNotFound) {
          setDetailError(msg);
        }
      });
  }

  function ensureCapsLoaded() {
    if (caps !== null) return;
    api.getCapabilities()
      .then((r) => setCaps(r.machines || []))
      .catch(() => {});
  }

  const sessionMachineCaps = useMemo(() => {
    if (!caps || !caps.length) return null;
    const mName = activeDetail?.machine || binding?.machine || '';
    return (mName && caps.find((m) => m.name === mName)) || caps.find((m) => m.online) || caps[0] || null;
  }, [caps, activeDetail?.machine, binding?.machine]);

  const onlineMachines = useMemo(() => {
    if (caps && caps.length) {
      return caps.filter((m) => m.online).map((m) => m.name);
    }
    if (snapshot?.machines && snapshot.machines.length) {
      return snapshot.machines.filter((m) => m.ok).map((m) => m.name);
    }
    return [];
  }, [caps, snapshot?.machines]);

  const handoffMachineCaps = useMemo(() => {
    if (!caps || !caps.length) return null;
    const mName = handoffMachine || activeDetail?.machine || binding?.machine || '';
    return (mName && caps.find((m) => m.name === mName)) || caps.find((m) => m.online) || caps[0] || null;
  }, [caps, handoffMachine, activeDetail?.machine, binding?.machine]);

  // Carrega capabilities automaticamente quando a sessão aberta é de um PC offline
  useEffect(() => {
    if (activeDetail?.peerOffline) ensureCapsLoaded();
  }, [activeDetail?.peerOffline, activeDetail?.id]);

  function openHandoffDrawer(forceOtherMachine = false) {
    ensureCapsLoaded();
    if (!activeDetail) return;
    const cur = activeDetail.tool === 'Antigravity' ? 'Gemini' : activeDetail.tool;
    const preferOffline = Boolean(activeDetail.peerOffline || forceOtherMachine);
    const nextTool = preferOffline
      ? (['Claude Code', 'Codex', 'Gemini', 'Ollama'].includes(cur) ? cur : 'Claude Code')
      : (quotaAlert?.suggestedTool || (cur === 'Gemini' ? 'Codex' : cur === 'Codex' ? 'Claude Code' : 'Codex'));
    setHandoffTool(nextTool);
    setHandoffModel('');
    if (preferOffline) {
      const otherOnline = onlineMachines.filter((m) => m !== activeDetail.machine);
      // Prefere máquina online que já tenha binding para este projeto
      const bestMachine =
        otherOnline.find((m) => Boolean(resolveCwdForTargetMachine(m, activeDetail, entities, caps))) ||
        otherOnline[0] ||
        '';
      setHandoffMachine(bestMachine);
      setHandoffCwd(bestMachine ? resolveCwdForTargetMachine(bestMachine, activeDetail, entities, caps) : '');
    } else {
      setHandoffMachine('');
      setHandoffCwd('');
    }
    setTimelineOpen(false);
    setHandoffOpen(true);
  }

  // Se o drawer de handoff está aberto em modo offline e `caps` acabou de carregar, preenche pasta sugerida se ainda estiver vazia
  useEffect(() => {
    if (!handoffOpen || !handoffMachine || handoffCwd || !activeDetail) return;
    const suggested = resolveCwdForTargetMachine(handoffMachine, activeDetail, entities, caps);
    if (suggested) setHandoffCwd(suggested);
  }, [handoffOpen, handoffMachine, handoffCwd, activeDetail, entities, caps]);

  function toolQuotaPct(toolName: string): number | null {
    const key = toolName === 'Claude Code' ? 'claude' : toolName === 'Codex' ? 'codex' : (toolName === 'Gemini' || toolName === 'Antigravity') ? 'gemini' : '';
    if (!key || !snapshot?.quotas) return null;
    const q = snapshot.quotas[key];
    if (!q?.windows) return null;
    const vals = Object.values(q.windows)
      .map((w) => (w && typeof w.used === 'number' ? w.used : null))
      .filter((v): v is number => v !== null);
    return vals.length ? Math.round(Math.max(...vals)) : null;
  }

  // Detecta cota esgotada no backend OU localmente pelo snapshot mais recente
  const quotaAlert = useMemo(() => {
    if (!activeDetail || activeDetail.id === dismissedQuotaFor) return null;
    if (activeDetail.quotaSuggestion && activeDetail.quotaSuggestion.suggestedTool) {
      return activeDetail.quotaSuggestion;
    }
    const curNorm = activeDetail.tool === 'Antigravity' ? 'Gemini' : activeDetail.tool;
    const curPct = toolQuotaPct(curNorm);
    if (curPct === null || curPct < 98) return null;
    const alts = ['Claude Code', 'Codex', 'Gemini', 'Ollama']
      .filter((t) => t !== curNorm)
      .map((t) => ({ tool: t, used: toolQuotaPct(t) }))
      .filter((x) => x.used === null || x.used < 95)
      .sort((a, b) => {
        const ao = a.tool === 'Ollama' ? 1 : 0;
        const bo = b.tool === 'Ollama' ? 1 : 0;
        if (ao !== bo) return ao - bo;
        return (a.used ?? 50) - (b.used ?? 50);
      });
    if (!alts.length) return null;
    return {
      reason: 'quota-full' as const,
      currentTool: curNorm,
      currentUsed: curPct,
      suggestedTool: alts[0].tool,
      suggestedUsed: alts[0].used,
      alternatives: alts,
    };
  }, [activeDetail, snapshot?.quotas, dismissedQuotaFor]);

  // Item 4: Ao clicar em um projeto na barra esquerda, já alterna a lista de sessões para as do projeto;
  // ao voltar para a tela inicial (sem projeto), volta para "Todas".
  useEffect(() => {
    if (projectId === prevProjectIdRef.current) return;
    prevProjectIdRef.current = projectId;
    if (projectId) {
      const keepCurrent =
        Boolean(focusSessionId) ||
        (Boolean(preserveOnProjectChangeRef.current) &&
          preserveOnProjectChangeRef.current === selectedIdRef.current);
      preserveOnProjectChangeRef.current = '';
      if (!keepCurrent) {
        setSelectedId('');
        setDetail(null);
      }
      setFilter(binding || projectTitle ? 'project' : 'all');
    } else {
      preserveOnProjectChangeRef.current = '';
      setFilter('all');
    }
  }, [projectId, binding, projectTitle, focusSessionId]);

  useEffect(() => {
    if (!focusSessionId) return;
    setSelectedId(focusSessionId);
    setViewMode('conversation');
    if (onFocusSessionConsumed) onFocusSessionConsumed();
  }, [focusSessionId, onFocusSessionConsumed]);

  // Recebe prompt enviado a partir de um card ou documento do projeto.
  // Só reaproveita a sessão aberta se ela realmente pertencer à mesma máquina e pasta/projeto;
  // caso contrário (ex.: sessão de outro projeto ou da VPS-Oracle aberta no painel), abre nova sessão fixada no projeto atual.
  useEffect(() => {
    if (!draftPrompt) return;
    let canReuseSelected = false;
    if (selectedId) {
      const cardMatch = [...(snapshot?.active || []), ...(snapshot?.recent || [])].find((s) => s.id === selectedId) || null;
      const targetSess = activeDetail || cardMatch;
      if (targetSess) {
        canReuseSelected = projectMatch(targetSess, binding, projectTitle);
      }
    }
    if (canReuseSelected) {
      setViewMode('conversation');
      setReplyText(draftPrompt);
    } else {
      onOpenNewSession(draftPrompt, !!(binding || projectTitle));
    }
    onDraftConsumed();
  }, [draftPrompt, selectedId, activeDetail, snapshot, binding, projectTitle, onDraftConsumed, onOpenNewSession]);

  // Fecha o popover de troca de IA ao clicar fora
  useEffect(() => {
    if (!aiPickerOpen) return;
    const onDown = (e: MouseEvent) => {
      if (aiPickerRef.current && !aiPickerRef.current.contains(e.target as Node)) {
        setAiPickerOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [aiPickerOpen]);

  // Notifica App.tsx quando a sessão aberta muda (para sincronizar deep link na URL)
  useEffect(() => {
    setTimelineOpen(false);
    if (onSelectedSessionChange) onSelectedSessionChange(selectedId);
  }, [selectedId, onSelectedSessionChange]);

  // Carrega detalhes quando o usuário seleciona outra sessão (reseta erro e volta scroll ao fim)
  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      setDetailError('');
      prevMsgCountRef.current = 0;
      return;
    }
    setDetailError('');
    setDetail((prev) => (prev && prev.id === selectedId ? prev : null));
    stickBottomRef.current = true;
    const gen = selectionGenRef.current;
    fetchSessionDetail(selectedId, gen);
  }, [selectedId]);

  // Acompanha atualizações do snapshot para a sessão aberta sem resetar erro nem sequestrar o scroll
  useEffect(() => {
    if (!selectedId || detailError || !snapshot?.version) return;
    fetchSessionDetail(selectedId, selectionGenRef.current);
  }, [snapshot?.version]);

  // Se a sessão recém-criada ainda não gravou o .jsonl na primeira tentativa (404), reconsulta automaticamente até aparecer
  useEffect(() => {
    if (!selectedId || activeDetail || detailError) return;
    const gen = selectionGenRef.current;
    let tries = 0;
    const timer = window.setInterval(() => {
      if (selectedIdRef.current !== selectedId || selectionGenRef.current !== gen) {
        window.clearInterval(timer);
        return;
      }
      tries += 1;
      if (tries >= 6) {
        window.clearInterval(timer);
        fetchSessionDetail(selectedId, gen, { reportNotFound: true });
        return;
      }
      fetchSessionDetail(selectedId, gen);
      if (tries % 2 === 0) onPollNow();
    }, 1500);
    return () => window.clearInterval(timer);
  }, [selectedId, activeDetail, detailError, onPollNow]);

  // Promove alias canônico (ex.: UUID do Codex -> rollout-...-UUID) assim que aparecer no snapshot
  useEffect(() => {
    if (!selectedId || !snapshot) return;
    const list = [...(snapshot.active || []), ...(snapshot.recent || [])];
    const match = list.find((s) => isCanonicalAlias(selectedId, s.id));
    if (match && match.id !== selectedId) {
      selectedIdRef.current = match.id;
      setSelectedId(match.id);
    }
  }, [selectedId, snapshot]);

  // Fallback: se uma nova sessão levou >8s e retornou sem UUID, abre automaticamente assim que surgir no snapshot
  useEffect(() => {
    if (!pendingLaunch) return;
    const expired = Date.now() - pendingLaunch.startedAt > 45000;
    if (expired) {
      if (onPendingLaunchConsumed) onPendingLaunchConsumed();
      return;
    }
    const list = [...(snapshot?.active || []), ...(snapshot?.recent || [])];
    const beforeSet = new Set(pendingLaunch.beforeIds);
    const folder = pendingLaunch.cwd ? pendingLaunch.cwd.split(/[\\/]/).filter(Boolean).pop()?.toLowerCase() : '';
    const normTool = pendingLaunch.tool === 'Antigravity' ? 'Gemini' : pendingLaunch.tool;
    const match = list.find((s) => {
      if (beforeSet.has(s.id)) return false;
      const st = s.tool === 'Antigravity' ? 'Gemini' : s.tool;
      if (normTool && st !== normTool) return false;
      if (pendingLaunch.machine && s.machine && s.machine !== pendingLaunch.machine) return false;
      if (folder && s.project && s.project.toLowerCase() !== folder && !s.project.toLowerCase().includes(folder)) return false;
      return true;
    });
    if (match) {
      setSelectedId(match.id);
      setViewMode('conversation');
      if (onPendingLaunchConsumed) onPendingLaunchConsumed(match.id);
      return;
    }
    const t = window.setTimeout(() => onPollNow(), 1500);
    return () => window.clearTimeout(t);
  }, [pendingLaunch, snapshot, onPendingLaunchConsumed, onPollNow]);

  const messages = useMemo<SessionHistoryMsg[]>(() => {
    if (!activeDetail) return [];
    if (activeDetail.history && activeDetail.history.length) return activeDetail.history;
    const out: SessionHistoryMsg[] = [];
    if (activeDetail.lastPrompt) out.push({ role: 'user', content: activeDetail.lastPrompt });
    if (activeDetail.lastReply) out.push({ role: 'assistant', content: activeDetail.lastReply });
    return out;
  }, [activeDetail]);

  const sessionOutgoing = useMemo(
    () => outgoing.filter((m) => m.sessionId === selectedId),
    [outgoing, selectedId],
  );

  // Reconcilia mensagens otimistas assim que aparecem no histórico real da sessão (transição sutil para entregue)
  useEffect(() => {
    if (!selectedId || !sessionOutgoing.length) return;
    setOutgoing((prev) =>
      prev.filter((m) => {
        if (m.sessionId !== selectedId || m.status === 'failed' || m.status === 'sending') return true;
        const targetFull = normMsg(m.promptSent);
        const targetText = normMsg(m.text);
        for (let i = Math.max(0, m.baselineCount); i < messages.length; i++) {
          const sm = messages[i];
          if (sm.role === 'user') {
            const c = normMsg(sm.content);
            if (c === targetFull || (targetText && c.includes(targetText))) return false;
          }
        }
        // Fallback: se chegou uma nova resposta da IA após o envio e o histórico cresceu
        if (messages.length > m.baselineCount + 1 && messages[messages.length - 1]?.role === 'assistant') {
          return false;
        }
        return true;
      }),
    );
  }, [selectedId, messages, sessionOutgoing.length]);

  // Poll rápido enquanto há mensagem aguardando confirmação de entrega ou IA trabalhando
  const hasAwaitingDelivery = sessionOutgoing.some((m) => m.status === 'sent');
  useEffect(() => {
    if (!selectedId || viewMode !== 'conversation') return;
    if (!hasAwaitingDelivery && activeDetail?.state !== 'working') return;
    const gen = selectionGenRef.current;
    const timer = window.setInterval(() => {
      fetchSessionDetail(selectedId, gen);
    }, 1800);
    return () => window.clearInterval(timer);
  }, [selectedId, viewMode, hasAwaitingDelivery, activeDetail?.state]);

  // Limpa anexos, cache de skills e estado de troca ao trocar de sessão
  useEffect(() => {
    setPendingImgs([]);
    setDragOver(false);
    setSkills([]);
    setPendingSwitch(null);
    setAiPickerOpen(false);
  }, [selectedId]);

  // Rola automaticamente para a mensagem mais recente ao abrir sessão, enviar ou receber novas mensagens
  useEffect(() => {
    if (!selectedId || viewMode !== 'conversation') return;
    const el = chatScrollRef.current;
    if (!el) return;
    const count = messages.length + sessionOutgoing.length + (detail?.state === 'working' ? 1 : 0);
    const shouldScroll = stickBottomRef.current || prevMsgCountRef.current === 0 || count > prevMsgCountRef.current;
    prevMsgCountRef.current = count;
    if (shouldScroll) {
      window.requestAnimationFrame(() => {
        if (chatScrollRef.current) chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
      });
    }
  }, [selectedId, viewMode, messages.length, sessionOutgoing.length, detail?.state, detail?.lastReply]);

  const allSessions = useMemo(() => [...(snapshot?.active || []), ...(snapshot?.recent || []).slice(0, 15)], [snapshot]);
  const projectSessions = useMemo(
    () => allSessions.filter((s) => projectMatch(s, binding, projectTitle)),
    [allSessions, binding, projectTitle],
  );
  const visible = filter === 'project' && (binding || projectTitle) ? projectSessions : allSessions;

  async function copyImageToClipboard(src: string) {
    if (!src) return;
    try {
      if (!navigator.clipboard || typeof ClipboardItem === 'undefined') {
        throw new Error('Copiar imagem exige HTTPS ou localhost neste navegador.');
      }
      const res = await fetch(src);
      if (!res.ok) throw new Error('Não foi possível ler a imagem.');
      const blob = await res.blob();
      const png = await blobToPng(blob);
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
      setCopiedSrc(src);
      onNotify('Imagem copiada para a área de transferência.');
      window.setTimeout(() => {
        setCopiedSrc((cur) => (cur === src ? '' : cur));
      }, 1800);
    } catch (e) {
      onNotify((e as Error).message || 'Falha ao copiar imagem.', true);
    }
  }

  function attachImageFiles(fileList: File[]) {
    if (!activeDetail || !fileList.length) return;
    const imgs = fileList.filter((f) => f && (f.type.startsWith('image/') || IMAGE_PATH_RE.test(f.name)));
    if (!imgs.length) return;
    const sessionId = activeDetail.id;
    const gen = selectionGenRef.current;
    imgs.slice(0, 8).forEach((file, idx) => {
      const attId = `att-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`;
      const fallbackName = file.name && file.name !== 'image.png'
        ? file.name
        : `colada-${new Date().toISOString().slice(11, 19).replace(/:/g, '')}.png`;
      const rd = new FileReader();
      rd.onload = async () => {
        if (selectedIdRef.current !== sessionId || selectionGenRef.current !== gen) return;
        const dataUrl = String(rd.result || '');
        setPendingImgs((prev) => [...prev, { id: attId, name: fallbackName, previewUrl: dataUrl, uploading: true }]);
        try {
          const r = await api.uploadAttachment({
            id: sessionId,
            fileName: fallbackName,
            base64Data: dataUrl,
          });
          if (selectedIdRef.current !== sessionId || selectionGenRef.current !== gen) return;
          setPendingImgs((prev) =>
            prev.map((item) => (item.id === attId ? { ...item, name: r.name, path: r.path, uploading: false } : item)),
          );
        } catch (err) {
          if (selectedIdRef.current !== sessionId || selectionGenRef.current !== gen) return;
          const msg = (err as Error).message || 'Falha no upload';
          setPendingImgs((prev) =>
            prev.map((item) => (item.id === attId ? { ...item, uploading: false, error: msg } : item)),
          );
          onNotify(msg, true);
        }
      };
      rd.readAsDataURL(file);
    });
  }

  const readyImgs = pendingImgs.filter((p) => !p.uploading && !p.error && p.path);
  const uploadingImgs = pendingImgs.some((p) => p.uploading);

  async function dispatchOutgoing(entry: OutgoingMsg) {
    if (!activeDetail || activeDetail.id !== entry.sessionId) return;
    const gen = selectionGenRef.current;
    const targetKey = activeDetail.key || '';
    const targetTool = activeDetail.tool;
    setSending(true);
    stickBottomRef.current = true;
    try {
      await api.replySession({ id: entry.sessionId, key: targetKey, tool: targetTool, text: entry.promptSent });
      if (pendingCardExec && onCardExecAttached) {
        onCardExecAttached(entry.sessionId);
      }
      setOutgoing((prev) =>
        prev.map((m) => (m.localId === entry.localId ? { ...m, status: 'sent', error: undefined } : m)),
      );
      onPollNow();
      fetchSessionDetail(entry.sessionId, gen);
      window.setTimeout(() => {
        fetchSessionDetail(entry.sessionId, gen);
      }, 750);
    } catch (e) {
      const msg = (e as Error).message || 'Falha ao enviar';
      setOutgoing((prev) =>
        prev.map((m) => (m.localId === entry.localId ? { ...m, status: 'failed', error: msg } : m)),
      );
      onNotify(msg, true);
    } finally {
      setSending(false);
    }
  }

  async function executeTransparentSwitch({
    targetTool,
    targetModel = '',
    targetMachine = '',
    targetCwd = '',
    note = '',
  }: {
    targetTool: string;
    targetModel?: string;
    targetMachine?: string;
    targetCwd?: string;
    note?: string;
  }): Promise<boolean> {
    if (!activeDetail || sending) return false;
    const targetId = activeDetail.id;
    const isCrossMachine = Boolean(targetMachine && targetMachine !== activeDetail.machine);
    if (activeDetail.peerOffline && !isCrossMachine) {
      onNotify('Escolha uma máquina online para assumir esta sessão.', true);
      return false;
    }
    setSending(true);
    stickBottomRef.current = true;
    try {
      const r = await api.handoff({
        id: targetId,
        targetTool,
        targetModel: targetModel || undefined,
        targetMachine: isCrossMachine ? targetMachine : undefined,
        targetCwd: isCrossMachine && targetTool !== 'Ollama' && targetCwd.trim() ? targetCwd.trim() : undefined,
        note: note || undefined,
        cardTitle: pendingCardExec?.title || undefined,
      });
      setHandoffOpen(false);
      setHandoffNote('');
      setHandoffMachine('');
      setHandoffCwd('');
      setPendingSwitch(null);
      setAiPickerOpen(false);
      const nextId = r.id || '';
      if (nextId && pendingCardExec && onCardExecAttached) {
        onCardExecAttached(nextId);
      } else if (nextId && onSessionSwitched) {
        onSessionSwitched(targetId, nextId);
      }
      onNotify(
        isCrossMachine && r.machine
          ? `${r.tool} assumiu a sessão em ${r.machine}!`
          : `${r.tool} assumiu a conversa!`,
      );
      onPollNow();
      // Se o usuário já mudou para outra sessão durante o await do handoff, não sobrescreve a sessão atual
      if (selectedIdRef.current !== targetId) return true;
      if (nextId) {
        // Transição suave na mesma janela: preserva o histórico atual enquanto o novo driver carrega
        setDetail((prev) =>
          prev && prev.id === targetId
            ? {
                ...prev,
                id: nextId,
                tool: r.tool,
                machine: r.machine || prev.machine,
                cwd: isCrossMachine && targetCwd.trim() ? targetCwd.trim() : prev.cwd,
                state: 'working',
                peerOffline: false,
                offlineReason: undefined,
              }
            : prev,
        );
        selectedIdRef.current = nextId;
        selectionGenRef.current += 1;
        setSelectedId(nextId);
        const gen = selectionGenRef.current;
        [700, 2000, 4200].forEach((delay) => {
          window.setTimeout(() => {
            if (selectedIdRef.current === nextId && selectionGenRef.current === gen) {
              fetchSessionDetail(nextId, gen);
              onPollNow();
            }
          }, delay);
        });
      } else if (isCrossMachine) {
        // Takeover em outra máquina sem UUID imediato (CLI lenta): volta à lista e faz poll para aparecer a nova sessão
        setSelectedId('');
        setDetail(null);
        [1500, 3500, 6500].forEach((delay) => window.setTimeout(() => onPollNow(), delay));
      } else {
        // CLI lenta (>15s) ainda não emitiu UUID: mantém conversa aberta e acompanha redirecionamento transparente
        setDetail((prev) => (prev && prev.id === targetId ? { ...prev, tool: r.tool, state: 'working' } : prev));
        const gen = selectionGenRef.current;
        let attempts = 0;
        const followTimer = window.setInterval(() => {
          attempts += 1;
          if (selectedIdRef.current !== targetId || selectionGenRef.current !== gen || attempts > 18) {
            window.clearInterval(followTimer);
            return;
          }
          fetchSessionDetail(targetId, gen);
          if (attempts % 2 === 0) onPollNow();
        }, 1500);
      }
      return true;
    } catch (e) {
      onNotify((e as Error).message, true);
      return false;
    } finally {
      setSending(false);
    }
  }

  async function sendReply() {
    if (!activeDetail || sending || uploadingImgs) return;
    const cleanText = replyText.trim();
    if (!cleanText) return;
    const imgLines = readyImgs.map((img) => `[Imagem anexada: ${img.path}]`);
    const promptSent = [...imgLines, cleanText].join('\n');

    // Troca transparente (lazy switch): preserva texto e anexos caso o handoff falhe
    if (pendingSwitch && pendingSwitch.tool && pendingSwitch.tool !== activeDetail.tool) {
      const ok = await executeTransparentSwitch({
        targetTool: pendingSwitch.tool,
        targetModel: pendingSwitch.model,
        note: promptSent,
      });
      if (ok) {
        setReplyText('');
        setPendingImgs([]);
      }
      return;
    }

    const entry: OutgoingMsg = {
      localId: `out-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      sessionId: activeDetail.id,
      text: cleanText,
      promptSent,
      images: readyImgs.map((img) => ({ name: img.name, path: img.path!, previewUrl: img.previewUrl })),
      sentAt: Date.now(),
      baselineCount: messages.length,
      status: 'sending',
    };
    setReplyText('');
    setPendingImgs([]);
    setOutgoing((prev) => [...prev, entry]);
    await dispatchOutgoing(entry);
  }

  async function retryOutgoing(entry: OutgoingMsg) {
    if (!activeDetail || activeDetail.id !== entry.sessionId) return;
    setOutgoing((prev) =>
      prev.map((m) => (m.localId === entry.localId ? { ...m, status: 'sending', error: undefined, sentAt: Date.now() } : m)),
    );
    await dispatchOutgoing(entry);
  }

  async function doHandoff() {
    await executeTransparentSwitch({
      targetTool: handoffTool,
      targetModel: handoffModel,
      targetMachine: handoffMachine,
      targetCwd: handoffCwd,
      note: handoffNote,
    });
  }

  return (
    <aside className="hud-pane" style={width ? { width } : undefined}>
      {/* Top Header of Right Pane */}
      <div className="hud-head">
        {selectedId ? (
          <>
            <button className="btn btn-sm btn-icon" onClick={() => setSelectedId('')} title="Voltar à lista de sessões">
              <ArrowLeft size={14} />
            </button>
            <strong className="ell" style={{ flex: 1, fontSize: 13 }}>
              {detail?.pinned ? '★ ' : ''}{detail?.alias || detail?.project || 'Sessão'}
            </strong>
            {/* Item 7: Switcher Mr. Mak style Conversation | Terminal */}
            <div className="seg" role="tablist" aria-label="Modo da sessão">
              <button
                className={viewMode === 'conversation' ? 'on' : ''}
                onClick={() => setViewMode('conversation')}
                title="Visualização de conversa estruturada"
                style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
              >
                <MessageSquare size={11} /> Conversa
              </button>
              <button
                className={viewMode === 'terminal' ? 'on' : ''}
                onClick={() => setViewMode('terminal')}
                title="Visualização de terminal da sessão"
                style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
              >
                <Terminal size={11} /> Terminal
              </button>
            </div>
          </>
        ) : (
          <>
            <strong style={{ fontSize: 13 }}>Sessões</strong>
            <div className="seg" style={{ marginLeft: 4 }}>
              <button
                className={filter === 'project' ? 'on' : ''}
                disabled={!binding && !projectTitle}
                onClick={() => setFilter('project')}
                title={projectTitle ? `Sessões de ${projectTitle}` : 'Selecione um projeto'}
              >
                Projeto{binding || projectTitle ? ` (${projectSessions.length})` : ''}
              </button>
              <button className={filter === 'all' ? 'on' : ''} onClick={() => setFilter('all')}>
                Todas ({allSessions.length})
              </button>
            </div>
            <div style={{ flex: 1 }} />
            <button className="btn btn-sm btn-primary" onClick={() => onOpenNewSession(undefined, filter === 'project' && !!(binding || projectTitle))} title="Abrir gaveta lateral para nova conversa">
              <Plus size={13} /> Nova
            </button>
          </>
        )}
      </div>

      {/* Body: Session List OR Active Session (Conversation | Terminal) */}
      {!selectedId ? (
        <div className="hud-scroll">
          {filter === 'project' && projectTitle && (
            <div style={{ fontSize: 11.5, color: 'var(--muted)', padding: '2px 2px 8px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span className="ell">Filtrado por <b style={{ color: 'var(--text)' }}>{projectTitle}</b></span>
              {visible.length === 0 && (
                <button className="btn btn-sm" onClick={() => onOpenNewSession(undefined, true)}>
                  <Plus size={11} /> Iniciar aqui
                </button>
              )}
            </div>
          )}
          {visible.length === 0 ? (
            <div className="empty">
              Nenhuma sessão {filter === 'project' ? 'neste projeto' : 'ativa'}.
              <div style={{ marginTop: 10 }}>
                <button className="btn btn-primary btn-sm" onClick={() => onOpenNewSession(undefined, filter === 'project' && !!(binding || projectTitle))}>
                  <Plus size={13} /> Nova conversa
                </button>
              </div>
            </div>
          ) : (
            visible.map((s) => (
              <button key={s.id} className={`sess-card ${selectedId === s.id ? 'active' : ''}`} onClick={() => openSessionFromList(s)}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                  <strong className="ell" style={{ flex: 1, fontSize: 13 }}>
                    {s.pinned ? '★ ' : ''}{s.alias || s.project}
                  </strong>
                  {s.group && <span className="badge" style={{ fontSize: 10 }}>{s.group}</span>}
                  <span className={`badge ${s.state}`}>{s.state}</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: 'var(--muted)', marginBottom: 4 }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <ToolIcon tool={s.tool} size={12} />
                    {s.tool}
                  </span>
                  {s.handoffChain && s.handoffChain.length > 1 && (
                    <span className="badge" style={{ fontSize: 10, padding: '1px 5px' }} title={`Conversa contínua: ${s.handoffChain.join(' → ')}`}>
                      {s.handoffChain.map((t) => (t === 'Claude Code' ? 'Claude' : t)).join(' → ')}
                    </span>
                  )}
                  {s.machine && <span>· {s.machine}</span>}
                  {!!s.contextWindow && s.contextWindow > 0 && <span>· ctx {Math.round(((s.context || 0) / s.contextWindow) * 100)}%</span>}
                </div>
                {(s.lastReply || s.title) && (
                  <div className="ell" style={{ fontSize: 12, color: 'var(--ds-text-soft)' }}>{s.lastReply || s.title}</div>
                )}
              </button>
            ))
          )}
        </div>
      ) : !activeDetail ? (
        detailError ? (() => {
          const cached = allSessions.find((s) => s.id === selectedId) || null;
          return (
            <div className="empty" style={{ padding: 20 }}>
              {cached && (
                <div style={{ marginBottom: 10 }}>
                  <div style={{ fontWeight: 600, fontSize: 13.5, color: 'var(--text)', marginBottom: 4 }}>
                    {cached.alias || cached.project}
                  </div>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: 'var(--muted)' }}>
                    <ToolIcon tool={cached.tool} size={12} /> {cached.tool}
                    {cached.machine && <span>· {cached.machine}</span>}
                  </div>
                  {cached.lastReply && (
                    <div style={{ marginTop: 8, fontSize: 12, color: 'var(--ds-text-soft)', textAlign: 'left', background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border)', borderRadius: 6, padding: '8px 10px' }}>
                      {cached.lastReply}
                    </div>
                  )}
                </div>
              )}
              <div style={{ color: 'var(--danger, #e57373)', fontSize: 12.5, marginBottom: 12 }}>
                {detailError}
              </div>
              <div style={{ display: 'inline-flex', gap: 8 }}>
                <button
                  className="btn btn-sm"
                  onClick={() => {
                    setDetailError('');
                    fetchSessionDetail(selectedId, selectionGenRef.current, { reportNotFound: true });
                  }}
                >
                  <RotateCcw size={12} /> Tentar novamente
                </button>
                <button className="btn btn-sm" onClick={() => setSelectedId('')}>
                  Voltar à lista
                </button>
              </div>
            </div>
          );
        })() : (
          <div className="empty">Carregando sessão…</div>
        )
      ) : (
        <div className="hud-chat-wrap">
          {/* Action / metadata sub-bar */}
          <div className="hud-chat-bar">
            <span className={`badge ${activeDetail.state}`}>{activeDetail.state}</span>
            <span className="badge" style={{ gap: 5 }}><ToolIcon tool={activeDetail.tool} size={11} /> {activeDetail.tool}</span>
            {activeDetail.sharedSession && (() => {
              const chain = activeDetail.handoffChain && activeDetail.handoffChain.length > 1 ? activeDetail.handoffChain : null;
              const evCount = activeDetail.sharedSession.timeline?.length || 0;
              return (
                <button
                  type="button"
                  className={`btn btn-sm ${timelineOpen ? 'btn-primary' : ''}`}
                  style={{ fontSize: 10.5, padding: '2px 7px', gap: 4 }}
                  onClick={() => {
                    setTimelineOpen((v) => !v);
                    if (!timelineOpen) setHandoffOpen(false);
                  }}
                  title="Ver linha do tempo da sessão compartilhada (trocas de IA, decisões, pendências e arquivos)"
                >
                  <History size={11} />
                  {chain ? chain.map((t) => (t === 'Claude Code' ? 'Claude' : t)).join(' → ') : 'Linha do tempo'}
                  {evCount > 0 && <span style={{ opacity: 0.8 }}>({evCount})</span>}
                </button>
              );
            })()}
            {activeDetail.machine && (
              <span
                className="badge"
                style={activeDetail.peerOffline ? { borderColor: 'rgba(240, 184, 110, .45)', color: '#f0b86e' } : undefined}
                title={activeDetail.peerOffline ? (activeDetail.offlineReason || `${activeDetail.machine} offline`) : undefined}
              >
                {activeDetail.peerOffline && <WifiOff size={10} />}
                {activeDetail.machine}
                {activeDetail.peerOffline ? ' · offline' : ''}
              </span>
            )}
            {!!activeDetail.contextWindow && activeDetail.contextWindow > 0 && (
              <span className="badge">ctx {Math.round(((activeDetail.context || 0) / activeDetail.contextWindow) * 100)}%</span>
            )}
            <div style={{ flex: 1 }} />
            {activeDetail.canStop && (
              <button
                className="btn btn-sm btn-danger"
                onClick={async () => {
                  const targetId = activeDetail.id;
                  if (selectedIdRef.current !== targetId) return;
                  try { const r = await api.stopTurn(targetId); onNotify(r.message, !r.ok); onPollNow(); }
                  catch (e) { onNotify((e as Error).message, true); }
                }}
              >
                <Square size={11} /> Parar
              </button>
            )}
            <button
              className="btn btn-sm btn-icon"
              title={activeDetail.pinned ? 'Desfixar sessão' : 'Fixar sessão no topo'}
              onClick={async () => {
                const targetId = activeDetail.id;
                if (selectedIdRef.current !== targetId) return;
                try {
                  const next = !activeDetail.pinned;
                  await api.setSessionMeta({ id: targetId, pinned: next });
                  setDetail((cur) => (cur && cur.id === targetId ? { ...cur, pinned: next } : cur));
                  onPollNow();
                  onNotify(next ? 'Sessão fixada.' : 'Sessão desfixada.');
                } catch (e) { onNotify((e as Error).message, true); }
              }}
            >
              <Star size={12} fill={activeDetail.pinned ? '#e5c063' : 'none'} color={activeDetail.pinned ? '#e5c063' : 'currentColor'} />
            </button>
            <button
              className="btn btn-sm btn-icon"
              title={projectId ? 'Copiar link direto (projeto + sessão)' : 'Copiar link direto desta sessão'}
              onClick={async () => {
                const params = new URLSearchParams();
                if (projectId) params.set('project', projectId);
                params.set('session', activeDetail.id);
                const link = `${window.location.origin}/workspace?${params.toString()}`;
                try {
                  await navigator.clipboard.writeText(link);
                  onNotify('Link da sessão copiado!');
                } catch {
                  window.prompt('Copie o link da sessão:', link);
                }
              }}
            >
              <Link2 size={12} />
            </button>
            <button
              className={`btn btn-sm ${activeDetail.peerOffline ? 'btn-primary' : ''}`}
              onClick={() => {
                if (!handoffOpen) {
                  openHandoffDrawer(Boolean(activeDetail.peerOffline));
                } else {
                  setHandoffOpen(false);
                }
              }}
              title={
                activeDetail.peerOffline
                  ? 'Assumir esta sessão em outra máquina online preservando o contexto'
                  : 'Trocar IA ou transferir sessão para outra máquina mantendo o contexto'
              }
            >
              <GitFork size={12} /> {activeDetail.peerOffline ? 'Assumir em outro PC' : 'Trocar IA'}
            </button>
            {activeDetail.lastReply && (
              <button
                className="btn btn-sm btn-icon"
                title="Ouvir última resposta (TTS local)"
                onClick={async () => {
                  try {
                    const r = await api.speakText(activeDetail.lastReply || '');
                    const audio = new Audio(`data:${r.contentType || 'audio/wav'};base64,${r.audioBase64}`);
                    await audio.play();
                  } catch (e) {
                    onNotify((e as Error).message, true);
                  }
                }}
              >
                <Volume2 size={12} />
              </button>
            )}
          </div>

          {/* Banner de máquina offline com ação rápida para assumir em outro PC */}
          {activeDetail.peerOffline && (
            <div
              style={{
                padding: '9px 12px',
                borderBottom: '1px solid rgba(240, 184, 110, .3)',
                background: 'rgba(240, 184, 110, .09)',
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                flexWrap: 'wrap',
                fontSize: 12,
              }}
            >
              <WifiOff size={15} color="#f0b86e" style={{ flexShrink: 0 }} />
              <div style={{ flex: 1, minWidth: 160, lineHeight: 1.4 }}>
                <b style={{ color: '#f0b86e' }}>{activeDetail.machine || 'Máquina'} está offline</b>
                <span style={{ color: 'var(--ds-text-soft)' }}>
                  {' '}— exibindo último estado salvo em cache.
                  {activeDetail.cachedAt ? ` (${fmtMsgTime(activeDetail.cachedAt)})` : ''}
                </span>
              </div>
              {!handoffOpen && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => openHandoffDrawer(true)}
                >
                  <GitFork size={12} /> Assumir em outra máquina
                </button>
              )}
            </div>
          )}

          {/* Linha do tempo da sessão compartilhada */}
          {timelineOpen && activeDetail.sharedSession && (
            <SharedTimelinePanel
              shared={activeDetail.sharedSession}
              onClose={() => setTimelineOpen(false)}
            />
          )}

          {/* Handoff / Takeover inline drawer */}
          {handoffOpen && (() => {
            const isCrossMachine = Boolean(handoffMachine && handoffMachine !== activeDetail.machine);
            const targetModels = handoffMachineCaps?.tools?.[handoffTool]?.models || [];
            const availableMachines = activeDetail.peerOffline
              ? onlineMachines.filter((m) => m !== activeDetail.machine)
              : onlineMachines;
            const suggestedCwds = Array.from(
              new Set([
                ...(handoffMachineCaps?.pinned || []),
                ...(handoffMachineCaps?.cwds || []),
              ]),
            ).slice(0, 20);
            const needsTargetMachine = Boolean(activeDetail.peerOffline) && !isCrossMachine;
            return (
              <div style={{ padding: 10, borderBottom: '1px solid var(--border)', background: '#161a22' }}>
                <div style={{ fontSize: 11.5, color: 'var(--ds-muted)', marginBottom: 8, lineHeight: 1.45 }}>
                  {activeDetail.peerOffline
                    ? `Gera um # Handoff com o último histórico salvo de ${activeDetail.machine || 'origem'} + memória compartilhada e continua a sessão na máquina online escolhida.`
                    : isCrossMachine
                      ? `Transfere esta sessão para ${handoffMachine} levando o resumo # Handoff, histórico recente e memória compartilhada.`
                      : 'Mantém esta mesma conversa na tela, salva o resumo de contexto e troca a IA que responde a partir do ponto de parada.'}
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
                  {(activeDetail.peerOffline || availableMachines.length > 1) && (
                    <div className="field" style={{ flex: 1, minWidth: 140, marginBottom: 0 }}>
                      <label>Máquina de destino</label>
                      <select
                        className="sel"
                        value={handoffMachine}
                        onChange={(e) => {
                          const nextM = e.target.value;
                          setHandoffMachine(nextM);
                          setHandoffModel('');
                          setHandoffCwd(
                            nextM && nextM !== activeDetail.machine
                              ? resolveCwdForTargetMachine(nextM, activeDetail, entities, caps)
                              : '',
                          );
                        }}
                      >
                        {!activeDetail.peerOffline && (
                          <option value="">{activeDetail.machine ? `${activeDetail.machine} (mesma máquina)` : 'Mesma máquina'}</option>
                        )}
                        {activeDetail.peerOffline && availableMachines.length === 0 && (
                          <option value="">Nenhuma máquina online</option>
                        )}
                        {availableMachines
                          .filter((m) => activeDetail.peerOffline || m !== activeDetail.machine)
                          .map((m) => (
                            <option key={m} value={m}>{m}</option>
                          ))}
                      </select>
                    </div>
                  )}
                  <div className="field" style={{ flex: 1, minWidth: 130, marginBottom: 0 }}>
                    <label>{activeDetail.peerOffline ? 'IA para assumir' : 'Nova IA'}</label>
                    <select className="sel" value={handoffTool} onChange={(e) => { setHandoffTool(e.target.value); setHandoffModel(''); }}>
                      {['Claude Code', 'Codex', 'Gemini', 'Ollama'].map((t) => {
                        const pct = toolQuotaPct(t);
                        return <option key={t} value={t}>{t}{pct !== null ? ` (${pct}%)` : ''}</option>;
                      })}
                    </select>
                  </div>
                  {targetModels.length > 0 && (
                    <div className="field" style={{ flex: 1, minWidth: 140, marginBottom: 0 }}>
                      <label>Modelo (opcional)</label>
                      <select className="sel" value={handoffModel} onChange={(e) => setHandoffModel(e.target.value)}>
                        <option value="">Padrão da CLI</option>
                        {targetModels.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                      </select>
                    </div>
                  )}
                </div>
                {isCrossMachine && handoffTool !== 'Ollama' && (
                  <div className="field" style={{ marginBottom: 8 }}>
                    <label>Pasta do projeto em {handoffMachine}</label>
                    <input
                      className="in mono"
                      list="takeover-cwds-list"
                      value={handoffCwd}
                      onChange={(e) => setHandoffCwd(e.target.value)}
                      placeholder="Ex.: D:\Projetos\meu-app ou /home/ubuntu/meu-app"
                      style={{ fontSize: 11.5 }}
                    />
                    {suggestedCwds.length > 0 && (
                      <datalist id="takeover-cwds-list">
                        {suggestedCwds.map((c) => <option key={c} value={c} />)}
                      </datalist>
                    )}
                    {!handoffCwd.trim() && (
                      <div style={{ fontSize: 11, color: '#f0b86e', marginTop: 3 }}>
                        Informe o caminho do projeto em {handoffMachine} (ou selecione uma pasta sugerida).
                      </div>
                    )}
                  </div>
                )}
                <textarea className="ta" rows={2} value={handoffNote} onChange={(e) => setHandoffNote(e.target.value)} placeholder="Instrução opcional (vazio = continuar exatamente de onde parou)…" />
                <div className="card-actions">
                  <button
                    className="btn btn-sm btn-primary"
                    disabled={sending || needsTargetMachine || (isCrossMachine && handoffTool !== 'Ollama' && !handoffCwd.trim())}
                    onClick={doHandoff}
                  >
                    {sending
                      ? 'Assumindo…'
                      : isCrossMachine
                        ? `Assumir em ${handoffMachine} (${handoffTool})`
                        : `Assumir agora com ${handoffTool}`}
                  </button>
                  {!activeDetail.peerOffline && !isCrossMachine && (
                    <button
                      className="btn btn-sm"
                      disabled={sending}
                      onClick={() => {
                        setPendingSwitch({ tool: handoffTool, model: handoffModel });
                        setHandoffOpen(false);
                      }}
                      title="Não gasta turno extra: a troca acontece quando você enviar a próxima mensagem"
                    >
                      Trocar na próxima msg
                    </button>
                  )}
                  <button className="btn btn-sm" onClick={() => setHandoffOpen(false)}>Cancelar</button>
                </div>
              </div>
            );
          })()}

          {/* MODE 1: CONVERSATION (Traditional AI Chat with fixed bottom input & auto-scroll) */}
          {viewMode === 'conversation' ? (
            <>
              <div
                className="hud-chat-scroll"
                ref={chatScrollRef}
                onScroll={(e) => {
                  const el = e.currentTarget;
                  stickBottomRef.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 40;
                }}
              >
                {activeDetail.permission && (
                  <div className="conflict-box" style={{ marginBottom: 10 }}>
                    <h4 style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <ShieldAlert size={14} /> Permissão · {activeDetail.permission.tool}
                    </h4>
                    {activeDetail.permission.summary && (
                      <pre className="mono" style={{ fontSize: 11.5, margin: '6px 0 8px', whiteSpace: 'pre-wrap' }}>
                        {activeDetail.permission.summary}
                      </pre>
                    )}
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        className="btn btn-sm btn-primary"
                        onClick={async () => {
                          const targetId = activeDetail.id;
                          const permId = activeDetail.permission?.id;
                          if (!permId || selectedIdRef.current !== targetId) return;
                          try {
                            await api.decidePermission({ id: permId, decision: 'allow', session: targetId });
                            onNotify('Permissão concedida.');
                            onPollNow();
                          } catch (e) { onNotify((e as Error).message, true); }
                        }}
                      >
                        <Check size={12} /> Permitir
                      </button>
                      <button
                        className="btn btn-sm btn-danger"
                        onClick={async () => {
                          const targetId = activeDetail.id;
                          const permId = activeDetail.permission?.id;
                          if (!permId || selectedIdRef.current !== targetId) return;
                          try {
                            await api.decidePermission({ id: permId, decision: 'deny', session: targetId });
                            onNotify('Permissão negada.');
                            onPollNow();
                          } catch (e) { onNotify((e as Error).message, true); }
                        }}
                      >
                        <X size={12} /> Negar
                      </button>
                    </div>
                  </div>
                )}

                <div className="convo-msgs">
                  {messages.length === 0 && sessionOutgoing.length === 0 ? (
                    <div className="empty">Sem mensagens registradas ainda.</div>
                  ) : (
                    <>
                      {messages.map((m, i) => {
                        if (m.role === 'handoff') {
                          return (
                            <div key={`ho-${i}`} className="handoff-divider" role="separator">
                              <span className="handoff-divider-pill">
                                <GitFork size={11} />
                                <span>{m.toTool || 'Outra IA'} assumiu a conversa</span>
                                {m.fromTool && <span style={{ opacity: 0.7 }}>({m.fromTool} → {m.toTool})</span>}
                                {m.at ? <span style={{ opacity: 0.65 }}>· {fmtMsgTime(m.at)}</span> : null}
                              </span>
                            </div>
                          );
                        }
                        const userParsed = m.role === 'user' ? parseAttachedImages(m.content) : null;
                        const multiAi = !!(activeDetail.sharedSession && activeDetail.sharedSession.tools.length > 1);
                        const prevAssistantTool = (() => {
                          for (let k = i - 1; k >= 0; k--) {
                            if (messages[k].role === 'assistant') return messages[k].tool || '';
                            if (messages[k].role === 'handoff') return '';
                          }
                          return '';
                        })();
                        const showAiTag = multiAi && m.role === 'assistant' && m.tool && m.tool !== prevAssistantTool;
                        return (
                          <div key={i} className={`msg ${m.role === 'user' ? 'me' : 'ai'}`}>
                            {showAiTag && m.tool && (
                              <div className="msg-ai-tag">
                                <ToolIcon tool={m.tool} size={11} /> {m.tool}
                              </div>
                            )}
                            {m.role === 'assistant' && m.tools && m.tools.length > 0 && (
                              <div className="tool-pills">
                                {m.tools.slice(0, 8).map((t, ti) => (
                                  <span key={ti} className="tool-pill">{t}</span>
                                ))}
                                {m.tools.length > 8 && <span className="tool-pill">+{m.tools.length - 8}</span>}
                              </div>
                            )}
                            {m.role === 'user' && userParsed ? (
                              <>
                                {userParsed.paths.length > 0 && (
                                  <div className="msg-user-imgs">
                                    {userParsed.paths.map((imgPath, pi) => {
                                      const imgSrc = api.sessionImageUrl(activeDetail.id, imgPath, false);
                                      const dlSrc = api.sessionImageUrl(activeDetail.id, imgPath, true);
                                      const name = imageFileName(imgPath);
                                      return (
                                        <div key={`${pi}-${imgPath}`} className="msg-user-img-wrap">
                                          <img
                                            src={imgSrc}
                                            alt={name}
                                            onClick={() => setLightboxImg({ src: imgSrc, download: dlSrc, name })}
                                          />
                                          <div className="msg-user-img-actions">
                                            <button
                                              type="button"
                                              className="msg-user-img-btn"
                                              title="Copiar imagem"
                                              onClick={() => copyImageToClipboard(imgSrc)}
                                            >
                                              {copiedSrc === imgSrc ? <Check size={12} /> : <Copy size={12} />}
                                            </button>
                                            <a
                                              href={dlSrc}
                                              download={name}
                                              className="msg-user-img-btn"
                                              title="Baixar imagem"
                                              style={{ textDecoration: 'none' }}
                                            >
                                              <Download size={12} />
                                            </a>
                                          </div>
                                        </div>
                                      );
                                    })}
                                  </div>
                                )}
                                {userParsed.text && <div style={{ whiteSpace: 'pre-wrap' }}>{userParsed.text}</div>}
                                <div className="msg-meta" title="Entregue à sessão">
                                  {m.at ? <span>{fmtMsgTime(m.at)}</span> : null}
                                  <CheckCheck size={12} className="msg-meta-delivered" />
                                </div>
                              </>
                            ) : (
                              <>
                                <div className="md">
                                  <ReactMarkdown
                                    remarkPlugins={[remarkGfm]}
                                    urlTransform={safeMarkdownUrl}
                                    components={{
                                      img: ({ src, alt }) => {
                                        const raw = String(src || '');
                                        const isLocal = isLocalImageHref(raw);
                                        const resolvedSrc = isLocal ? api.sessionImageUrl(activeDetail.id, raw, false) : raw;
                                        const dlSrc = isLocal ? api.sessionImageUrl(activeDetail.id, raw, true) : raw;
                                        const name = imageFileName(raw);
                                        return (
                                          <span className="chat-img-card">
                                            <img
                                              src={resolvedSrc}
                                              alt={alt || name}
                                              onClick={() => setLightboxImg({ src: resolvedSrc, download: dlSrc, name })}
                                            />
                                            <span className="chat-img-foot">
                                              <span className="mono ell" style={{ flex: 1 }}>{name}</span>
                                              <button
                                                type="button"
                                                className="btn btn-sm"
                                                title="Copiar imagem"
                                                onClick={() => copyImageToClipboard(resolvedSrc)}
                                              >
                                                {copiedSrc === resolvedSrc ? <Check size={11} /> : <Copy size={11} />}
                                                {copiedSrc === resolvedSrc ? 'Copiada' : 'Copiar'}
                                              </button>
                                              <a href={dlSrc} download={name} className="btn btn-sm" style={{ textDecoration: 'none' }}>
                                                <Download size={11} /> Baixar
                                              </a>
                                            </span>
                                          </span>
                                        );
                                      },
                                      a: ({ href, children }) => {
                                        const raw = String(href || '');
                                        if (isLocalImageHref(raw)) {
                                          const imgSrc = api.sessionImageUrl(activeDetail.id, raw, false);
                                          const dlSrc = api.sessionImageUrl(activeDetail.id, raw, true);
                                          const name = imageFileName(raw);
                                          return (
                                            <span className="chat-img-card">
                                              <img
                                                src={imgSrc}
                                                alt={name}
                                                onClick={() => setLightboxImg({ src: imgSrc, download: dlSrc, name })}
                                              />
                                              <span className="chat-img-foot">
                                                <span className="mono ell" style={{ flex: 1 }}>{name}</span>
                                                <button
                                                  type="button"
                                                  className="btn btn-sm"
                                                  title="Copiar imagem"
                                                  onClick={() => copyImageToClipboard(imgSrc)}
                                                >
                                                  {copiedSrc === imgSrc ? <Check size={11} /> : <Copy size={11} />}
                                                  {copiedSrc === imgSrc ? 'Copiada' : 'Copiar'}
                                                </button>
                                                <a href={dlSrc} download={name} className="btn btn-sm" style={{ textDecoration: 'none' }}>
                                                  <Download size={11} /> {children || 'Baixar'}
                                                </a>
                                              </span>
                                            </span>
                                          );
                                        }
                                        if (/^https?:\/\//i.test(raw)) {
                                          return <a href={raw} target="_blank" rel="noreferrer">{children}</a>;
                                        }
                                        return <code className="mono">{children}</code>;
                                      },
                                    }}
                                  >
                                    {m.content}
                                  </ReactMarkdown>
                                </div>
                                {m.at ? (
                                  <div className="msg-meta" style={{ color: 'var(--ds-muted)' }}>
                                    <span>{fmtMsgTime(m.at)}</span>
                                  </div>
                                ) : null}
                              </>
                            )}
                          </div>
                        );
                      })}

                      {sessionOutgoing.map((om) => (
                        <div
                          key={om.localId}
                          className={`msg me ${om.status === 'sending' ? 'msg-sending' : om.status === 'failed' ? 'msg-failed' : 'msg-sent'}`}
                        >
                          {om.images.length > 0 && (
                            <div className="msg-user-imgs">
                              {om.images.map((img, idx) => (
                                <div key={`${om.localId}-${idx}`} className="msg-user-img-wrap">
                                  <img
                                    src={img.previewUrl}
                                    alt={img.name}
                                    onClick={() => setLightboxImg({ src: img.previewUrl, download: img.previewUrl, name: img.name })}
                                  />
                                  <div className="msg-user-img-actions">
                                    <button
                                      type="button"
                                      className="msg-user-img-btn"
                                      title="Copiar imagem"
                                      onClick={() => copyImageToClipboard(img.previewUrl)}
                                    >
                                      {copiedSrc === img.previewUrl ? <Check size={12} /> : <Copy size={12} />}
                                    </button>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                          {om.text && <div style={{ whiteSpace: 'pre-wrap' }}>{om.text}</div>}
                          <div
                            className={`msg-meta ${om.status === 'failed' ? 'msg-meta-failed' : ''}`}
                            title={
                              om.status === 'sending'
                                ? 'Enviando…'
                                : om.status === 'sent'
                                  ? 'Enviada, aguardando confirmação na sessão'
                                  : om.error || 'Falha ao enviar'
                            }
                          >
                            <span>{fmtMsgTime(om.sentAt)}</span>
                            {om.status === 'sending' && <Clock size={11} />}
                            {om.status === 'sent' && <Check size={12} />}
                            {om.status === 'failed' && <span>falhou</span>}
                          </div>
                          {om.status === 'failed' && (
                            <div className="msg-fail-bar">
                              <span className="ell" style={{ flex: 1 }}>{om.error || 'Erro ao enviar'}</span>
                              <button type="button" className="btn btn-sm" onClick={() => retryOutgoing(om)}>
                                <RotateCcw size={11} /> Reenviar
                              </button>
                              <button
                                type="button"
                                className="btn btn-sm btn-icon"
                                title="Descartar"
                                onClick={() => setOutgoing((prev) => prev.filter((x) => x.localId !== om.localId))}
                              >
                                <X size={11} />
                              </button>
                            </div>
                          )}
                        </div>
                      ))}
                    </>
                  )}
                  {(activeDetail.state === 'working' || hasAwaitingDelivery) && (
                    <div className="msg ai msg-typing">
                      <span className="typing-dots" aria-hidden="true"><span /><span /><span /></span>
                      <span>
                        {activeDetail.state === 'working'
                          ? (activeDetail.lastTool ? `executando ${activeDetail.lastTool}…` : 'pensando…')
                          : 'entregando à sessão…'}
                      </span>
                    </div>
                  )}
                </div>
              </div>

              {/* Fixed Bottom Reply Composer (ou ação de takeover quando PC está offline) */}
              {activeDetail.peerOffline ? (
                <div
                  className="hud-chat-footer"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    padding: '10px 12px',
                    fontSize: 12,
                    color: 'var(--muted)',
                  }}
                >
                  <span>
                    <b style={{ color: '#f0b86e' }}>{activeDetail.machine || 'Este PC'}</b> está offline. Assuma a sessão em uma máquina online para continuar respondendo.
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    style={{ flexShrink: 0 }}
                    onClick={() => openHandoffDrawer(true)}
                  >
                    <GitFork size={12} /> Assumir
                  </button>
                </div>
              ) : (
              <div
                className={`hud-chat-footer ${dragOver ? 'drag-over' : ''}`}
                onDragOver={(e) => {
                  if (Array.from(e.dataTransfer?.types || []).includes('Files')) {
                    e.preventDefault();
                    if (!dragOver) setDragOver(true);
                  }
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOver(false);
                  const files = Array.from(e.dataTransfer?.files || []);
                  if (files.length) attachImageFiles(files);
                }}
              >
                {quotaAlert && !pendingSwitch && (
                  <div className="quota-switch-bar">
                    <span className="ell" style={{ flex: 1 }}>
                      ⚠️ Cota de <b>{quotaAlert.currentTool}</b>{quotaAlert.currentUsed !== null ? ` (${quotaAlert.currentUsed}%)` : ' atingiu o limite'}
                      {' · '}<b>{quotaAlert.suggestedTool}</b>{quotaAlert.suggestedUsed !== null ? ` (${quotaAlert.suggestedUsed}%)` : ''} livre
                    </span>
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      style={{ padding: '2px 8px', fontSize: 11 }}
                      disabled={sending}
                      onClick={() => executeTransparentSwitch({ targetTool: quotaAlert.suggestedTool })}
                    >
                      Assumir agora
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      style={{ padding: '2px 7px', fontSize: 11 }}
                      disabled={sending}
                      onClick={() => setPendingSwitch({ tool: quotaAlert.suggestedTool, model: '' })}
                    >
                      Próx. msg
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-icon"
                      style={{ padding: 2, border: 0, background: 'transparent' }}
                      title="Dispensar aviso"
                      onClick={() => setDismissedQuotaFor(activeDetail.id)}
                    >
                      <X size={12} />
                    </button>
                  </div>
                )}
                {pendingSwitch && (
                  <div className="lazy-switch-bar">
                    <GitFork size={12} color="var(--accent)" />
                    <span className="ell" style={{ flex: 1 }}>
                      Próxima mensagem assumida por <b>{pendingSwitch.tool}</b>
                      {pendingSwitch.model ? <span className="mono" style={{ opacity: 0.8 }}> ({pendingSwitch.model})</span> : null}
                    </span>
                    <button
                      type="button"
                      className="btn btn-sm"
                      style={{ padding: '2px 7px', fontSize: 11 }}
                      disabled={sending}
                      onClick={() => executeTransparentSwitch({ targetTool: pendingSwitch.tool, targetModel: pendingSwitch.model })}
                      title="Retomar imediatamente do ponto de parada sem escrever nova mensagem"
                    >
                      Continuar agora
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-icon"
                      style={{ padding: 2, border: 0, background: 'transparent' }}
                      title="Cancelar troca de IA"
                      onClick={() => setPendingSwitch(null)}
                    >
                      <X size={12} />
                    </button>
                  </div>
                )}
                {pendingCardExec && pendingCardExec.nextStatus && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, padding: '5px 8px', borderRadius: 7, background: 'rgba(95, 184, 164, .10)', border: '1px solid rgba(95, 184, 164, .35)', marginBottom: 4 }}>
                    <span className="ell" style={{ flex: 1 }}>
                      🎯 Card <b>{pendingCardExec.title}</b> → avançará p/ <b>{pendingCardExec.nextLabel}</b> ao concluir
                    </span>
                    <button className="btn btn-sm btn-icon" style={{ padding: 2, border: 0, background: 'transparent' }} title="Não avançar automaticamente" onClick={onCancelCardExec}>
                      <X size={12} />
                    </button>
                  </div>
                )}
                {replyText.startsWith('/') && skills.length > 0 && (
                  <div className="chat-slash-pop">
                    {skills
                      .filter((sk) => sk.cmd.toLowerCase().startsWith(replyText.trim().toLowerCase()))
                      .slice(0, 6)
                      .map((sk) => (
                        <button
                          key={sk.cmd}
                          className="sb-item"
                          style={{ margin: 0, borderRadius: 0 }}
                          onClick={() => setReplyText(sk.prompt || `${sk.cmd} `)}
                        >
                          <strong className="mono">{sk.cmd}</strong>
                          <span className="ell" style={{ fontSize: 11.5, color: 'var(--muted)' }}>{sk.description}</span>
                        </button>
                      ))}
                  </div>
                )}

                <div className="chat-composer">
                  {pendingImgs.length > 0 && (
                    <div className="chat-attach-strip">
                      {pendingImgs.map((img) => (
                        <div
                          key={img.id}
                          className={`chat-attach-chip ${img.error ? 'err' : ''}`}
                          title={img.error ? `${img.name}: ${img.error}` : img.name}
                        >
                          <img src={img.previewUrl} alt={img.name} />
                          {img.uploading && <div className="chat-attach-busy">…</div>}
                          <button
                            type="button"
                            className="chat-attach-rm"
                            title="Remover imagem"
                            onClick={() => setPendingImgs((prev) => prev.filter((x) => x.id !== img.id))}
                          >
                            <X size={10} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  <textarea
                    className="chat-composer-ta"
                    rows={1}
                    value={replyText}
                    onChange={(e) => {
                      const v = e.target.value;
                      setReplyText(v);
                      e.target.style.height = 'auto';
                      e.target.style.height = `${Math.min(180, Math.max(36, e.target.scrollHeight))}px`;
                      if (v.startsWith('/') && skillsFetchedForRef.current !== activeDetail.id) {
                        const targetId = activeDetail.id;
                        skillsFetchedForRef.current = targetId;
                        api.getSkills(activeDetail.cwd || '', activeDetail.machine || '', activeDetail.tool || '')
                          .then((r) => {
                            if (selectedIdRef.current === targetId) setSkills(r.skills || []);
                          })
                          .catch(() => {
                            if (skillsFetchedForRef.current === targetId) skillsFetchedForRef.current = '';
                          });
                      }
                    }}
                    onPaste={(e) => {
                      const items = Array.from(e.clipboardData?.items || []);
                      const imgFiles: File[] = [];
                      for (const item of items) {
                        if (item.kind === 'file' && item.type.startsWith('image/')) {
                          const f = item.getAsFile();
                          if (f) imgFiles.push(f);
                        }
                      }
                      if (!imgFiles.length) {
                        for (const f of Array.from(e.clipboardData?.files || [])) {
                          if (f.type.startsWith('image/')) imgFiles.push(f);
                        }
                      }
                      if (imgFiles.length) {
                        const plainText = e.clipboardData?.getData('text/plain') || '';
                        if (!plainText) e.preventDefault();
                        attachImageFiles(imgFiles);
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        sendReply();
                      }
                    }}
                    placeholder="Responder… (Enter envia · Ctrl+V cola imagem · / skills)"
                  />
                  <div className="chat-composer-bar">
                    <div className="chat-composer-tools" style={{ position: 'relative' }} ref={aiPickerRef}>
                      <button
                        type="button"
                        className={`chat-ai-pill ${pendingSwitch ? 'switching' : ''}`}
                        onClick={() => {
                          ensureCapsLoaded();
                          setAiPickerOpen((v) => !v);
                        }}
                        title="Trocar IA nesta mesma conversa (próxima mensagem ou imediato)"
                      >
                        <ToolIcon tool={pendingSwitch?.tool || activeDetail.tool} size={12} />
                        <span>{(pendingSwitch?.tool || activeDetail.tool) === 'Claude Code' ? 'Claude' : (pendingSwitch?.tool || activeDetail.tool)}</span>
                        <ChevronDown size={11} />
                      </button>
                      {aiPickerOpen && (() => {
                        const selectedTool = pendingSwitch?.tool || activeDetail.tool;
                        const selCap = sessionMachineCaps?.tools?.[selectedTool];
                        const selModels = selCap?.models || [];
                        const selAuthWarn = selCap?.auth && selCap.auth.ok === false ? selCap.auth : null;
                        return (
                          <div className="chat-ai-popover">
                            <div className="chat-ai-pop-head">Trocar IA nesta conversa</div>
                            {['Claude Code', 'Codex', 'Gemini', 'Ollama'].map((t) => {
                              const pct = toolQuotaPct(t);
                              const isCur = activeDetail.tool === t;
                              const isPicked = selectedTool === t;
                              const tCap = sessionMachineCaps?.tools?.[t];
                              const avail = !sessionMachineCaps || !!tCap;
                              const loggedOut = !!(tCap?.auth && tCap.auth.ok === false);
                              return (
                                <button
                                  key={t}
                                  type="button"
                                  className={`chat-ai-opt ${isPicked ? 'active' : ''}`}
                                  disabled={!avail}
                                  title={
                                    loggedOut
                                      ? `${t} deslogado em ${sessionMachineCaps?.name || 'esta máquina'} (${tCap?.auth?.reason || 'login necessário'}). Execute: ${tCap?.auth?.loginCmd || 'login'}`
                                      : undefined
                                  }
                                  onClick={() => {
                                    if (isCur) {
                                      setPendingSwitch(null);
                                      setAiPickerOpen(false);
                                    } else {
                                      setPendingSwitch({ tool: t, model: '' });
                                    }
                                  }}
                                >
                                  <ToolIcon tool={t} size={12} />
                                  <span style={{ flex: 1, textAlign: 'left' }}>
                                    {t}{isCur ? ' (atual)' : ''}
                                  </span>
                                  {loggedOut ? (
                                    <span className="badge perm" style={{ fontSize: 9.5, padding: '1px 5px' }}>
                                      Deslogado
                                    </span>
                                  ) : pct !== null ? (
                                    <span className={`badge ${pct >= 98 ? 'perm' : ''}`} style={{ fontSize: 10, padding: '1px 5px' }}>
                                      {pct}%
                                    </span>
                                  ) : null}
                                </button>
                              );
                            })}
                            {selAuthWarn && (
                              <div style={{ padding: '6px 9px', borderTop: '1px solid var(--border)', fontSize: 11, color: '#f0b86e', background: 'rgba(229, 192, 99, .08)', lineHeight: 1.4 }}>
                                ⚠ <b>{selectedTool}</b> está deslogado em <b>{sessionMachineCaps?.name || 'esta máquina'}</b>.
                                {selAuthWarn.loginCmd && (
                                  <> Execute <code className="mono">{selAuthWarn.loginCmd}</code> no terminal antes de continuar.</>
                                )}
                              </div>
                            )}
                            {pendingSwitch && selModels.length > 0 && (
                              <div style={{ padding: '6px 8px', borderTop: '1px solid var(--border)' }}>
                                <select
                                  className="sel"
                                  style={{ fontSize: 11.5, padding: '4px 6px' }}
                                  value={pendingSwitch.model}
                                  onChange={(e) => setPendingSwitch({ ...pendingSwitch, model: e.target.value })}
                                >
                                  <option value="">Modelo padrão ({pendingSwitch.tool})</option>
                                  {selModels.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                                </select>
                              </div>
                            )}
                            {pendingSwitch && (
                              <div style={{ display: 'flex', gap: 6, padding: '6px 8px', borderTop: '1px solid var(--border)' }}>
                                <button
                                  type="button"
                                  className="btn btn-sm btn-primary"
                                  style={{ flex: 1, fontSize: 11 }}
                                  disabled={sending}
                                  onClick={() => executeTransparentSwitch({ targetTool: pendingSwitch.tool, targetModel: pendingSwitch.model })}
                                >
                                  Continuar agora
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  style={{ fontSize: 11 }}
                                  onClick={() => setAiPickerOpen(false)}
                                >
                                  Próx. msg
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })()}
                      <label className="chat-tool-btn" title="Anexar ou colar imagem (Ctrl+V)">
                        <Paperclip size={15} />
                        <input
                          type="file"
                          accept="image/*"
                          multiple
                          style={{ display: 'none' }}
                          disabled={uploadingImgs}
                          onChange={(e) => {
                            const files = Array.from(e.target.files || []);
                            e.target.value = '';
                            if (files.length) attachImageFiles(files);
                          }}
                        />
                      </label>
                      <button
                        type="button"
                        className="chat-tool-btn"
                        title="Comandos e skills (/)"
                        onClick={() => {
                          if (!replyText.startsWith('/')) setReplyText('/');
                          if (!skills.length) {
                            api.getSkills(activeDetail.cwd || '', activeDetail.machine || '', activeDetail.tool || '')
                              .then((r) => setSkills(r.skills || []))
                              .catch(() => {});
                          }
                        }}
                      >
                        <Slash size={14} />
                      </button>
                    </div>
                    <button
                      type="button"
                      className="chat-send-btn"
                      disabled={sending || uploadingImgs || !replyText.trim()}
                      onClick={sendReply}
                      title={uploadingImgs ? 'Aguarde o envio da imagem…' : !replyText.trim() ? 'Escreva uma mensagem para enviar' : 'Enviar resposta (Enter)'}
                      aria-label="Enviar resposta"
                    >
                      <ArrowUp size={16} strokeWidth={2.4} />
                    </button>
                  </div>
                </div>
              </div>
              )}
            </>
          ) : activeDetail.peerOffline ? (
            <div className="empty" style={{ padding: 24 }}>
              <div style={{ marginBottom: 8, color: '#f0b86e', fontWeight: 600 }}>
                {activeDetail.machine || 'Máquina'} está offline
              </div>
              <div style={{ marginBottom: 14, fontSize: 12.5, color: 'var(--muted)' }}>
                Não é possível abrir o terminal PTY de um PC desligado. Assuma a sessão em uma máquina online para continuar.
              </div>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => {
                  setViewMode('conversation');
                  openHandoffDrawer(true);
                }}
              >
                <GitFork size={12} /> Assumir em outra máquina
              </button>
            </div>
          ) : (
            /* MODE 2: TERMINAL INTERATIVO REAL (xterm.js + Win32 ConPTY / Unix PTY estilo Mr. Mak) */
            <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
              <div style={{ padding: '6px 10px', borderBottom: '1px solid var(--border)', background: '#101217', display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                <div className="seg">
                  <button className={ptySubMode === 'resume' ? 'on' : ''} onClick={() => setPtySubMode('resume')}>
                    CLI {activeDetail.tool}
                  </button>
                  <button className={ptySubMode === 'shell' ? 'on' : ''} onClick={() => setPtySubMode('shell')}>
                    Shell
                  </button>
                </div>
                <span className="mono ell" style={{ fontSize: 11, color: 'var(--muted)', flex: 1 }}>
                  {activeDetail.cwd || binding?.cwd || '(sem cwd)'}
                </span>
              </div>
              {activeDetail.cwd || binding?.cwd ? (
                <Suspense fallback={<div className="empty">Carregando terminal PTY…</div>}>
                  <XtermPty
                    ptyKey={`sess:${activeDetail.id}:${ptySubMode}`}
                    cwd={activeDetail.cwd || binding?.cwd || ''}
                    machine={activeDetail.machine || binding?.machine}
                    mode={ptySubMode}
                    tool={activeDetail.tool}
                    sessionId={activeDetail.id}
                    model={activeDetail.models?.[0] || ''}
                    minHeight={260}
                  />
                </Suspense>
              ) : (
                <div className="empty">Esta sessão não possui pasta (cwd) registrada para abrir o terminal PTY.</div>
              )}
            </div>
          )}
        </div>
      )}

      {lightboxImg && (
        <div className="img-lightbox" onClick={() => setLightboxImg(null)}>
          <img src={lightboxImg.src} alt={lightboxImg.name} onClick={(e) => e.stopPropagation()} />
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }} onClick={(e) => e.stopPropagation()}>
            <span className="mono" style={{ fontSize: 12, color: '#d8dee9' }}>{lightboxImg.name}</span>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => copyImageToClipboard(lightboxImg.src)}
            >
              {copiedSrc === lightboxImg.src ? <Check size={13} /> : <Copy size={13} />}
              {copiedSrc === lightboxImg.src ? 'Copiada!' : 'Copiar imagem'}
            </button>
            <a href={lightboxImg.download} download={lightboxImg.name} className="btn btn-sm btn-primary" style={{ textDecoration: 'none' }}>
              <Download size={13} /> Baixar imagem
            </a>
            <button className="btn btn-sm" onClick={() => setLightboxImg(null)}>Fechar</button>
          </div>
        </div>
      )}
    </aside>
  );
}
