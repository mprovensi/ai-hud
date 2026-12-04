import { useEffect, useState } from 'react';
import { Activity, Brain, Clock, Coins, FolderGit2, FolderKanban, FolderPlus, MessageSquarePlus, Monitor, Plus, Terminal } from 'lucide-react';
import { api } from '../api';
import { ProjectIcon } from './ProjectIcon';
import type { Snapshot, UsageAggregate, UsageLogEntry, WorkspaceEntity, WorkspaceIndex } from '../types';

interface Props {
  ws: WorkspaceIndex | null;
  snap: Snapshot | null;
  groupsCount: number;
  onOpenEntity: (id: string, tab?: 'step' | 'memory' | 'files' | 'terminal') => void;
  onNewProject: (presetGroup?: string) => void;
  onNewGroup: () => void;
  onNewConversation: () => void;
}

interface MemSummaryItem {
  project: string;
  slug: string;
  pendingCount: number;
}

function countProjectSessions(e: WorkspaceEntity, snap: Snapshot | null): { active: number; attention: number } {
  if (!snap) return { active: 0, attention: 0 };
  const binding = e.projectBindings?.[0];
  const folder = binding?.cwd ? binding.cwd.split(/[\\/]/).filter(Boolean).pop()?.toLowerCase() : '';
  const title = (e.title || '').toLowerCase();
  let active = 0;
  let attention = 0;
  for (const s of snap.active || []) {
    if (binding?.machine && s.machine && binding.machine !== s.machine) continue;
    const p = (s.project || '').toLowerCase();
    const match = (folder && (p === folder || p.includes(folder))) || (p && title.includes(p));
    if (!match) continue;
    active += 1;
    if (s.state === 'permission' || s.state === 'waiting') attention += 1;
  }
  return { active, attention };
}

export function WorkspaceHome({
  ws,
  snap,
  groupsCount,
  onOpenEntity,
  onNewProject,
  onNewGroup,
  onNewConversation,
}: Props) {
  const [memPending, setMemPending] = useState<MemSummaryItem[]>([]);
  const [dreamUsage, setDreamUsage] = useState<UsageAggregate | null>(null);
  const [dreamSched, setDreamSched] = useState<{ enabled?: boolean; hour?: number; workspaceOnly?: boolean } | null>(null);
  const [workflowUsage, setWorkflowUsage] = useState<UsageAggregate | null>(null);

  useEffect(() => {
    api.listMemorySummary()
      .then((r) => {
        setMemPending((r.projects || []).filter((p) => p.pendingCount > 0));
        setDreamUsage(r.usage || null);
        setDreamSched(r.schedule || null);
      })
      .catch(() => {});
    api.getWorkflowUsage()
      .then((r) => setWorkflowUsage(r))
      .catch(() => {});
  }, [ws?.entities?.length]);

  const groupMeta = ws?.groupMeta || {};
  const entities = (ws?.entities || []).filter((e) => !e.hidden && !(e.group && groupMeta[e.group]?.hidden));
  const recentProjects = entities
    .slice()
    .sort((a, b) => {
      const da = String(b.updated || b.created || '').localeCompare(String(a.updated || a.created || ''));
      if (da !== 0) return da;
      return Number(!!b.pinned) - Number(!!a.pinned);
    })
    .slice(0, 12);

  const activeSessions = snap?.active || [];
  const workingCount = activeSessions.filter((s) => s.state === 'working').length;
  const permCount = activeSessions.filter((s) => s.state === 'permission').length;
  const machines = snap?.machines || [];
  const onlineMachines = machines.filter((m) => m.ok).length;

  return (
    <div className="home-wrap">
      {/* Cabeçalho sem a palavra "Início" */}
      <div className="home-hero">
        <div style={{ flex: 1, minWidth: 220 }}>
          <h1 style={{ margin: '0 0 4px', fontSize: 22, fontWeight: 700 }}>AI Workspace</h1>
          <p style={{ margin: 0, color: 'var(--muted)', fontSize: 13 }}>
            Seus projetos, workspaces, memória compartilhada e sessões ativas em um só lugar.
          </p>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <button className="btn btn-primary" onClick={() => onNewProject('')}>
            <Plus size={14} /> Novo projeto
          </button>
          <button className="btn" onClick={onNewGroup}>
            <FolderPlus size={14} /> Novo workspace
          </button>
          <button className="btn" onClick={onNewConversation}>
            <MessageSquarePlus size={14} /> Nova conversa
          </button>
        </div>
      </div>

      {/* 4 cards de resumo */}
      <div className="home-kpis">
        <div className="home-kpi">
          <div className="home-kpi-lbl"><FolderKanban size={13} /> Projetos</div>
          <div className="home-kpi-val">{entities.length}</div>
          <div className="home-kpi-sub">{groupsCount ? `${groupsCount} workspace(s)` : 'sem workspaces ainda'}</div>
        </div>
        <div className="home-kpi">
          <div className="home-kpi-lbl"><Activity size={13} /> Sessões ativas</div>
          <div className="home-kpi-val">{activeSessions.length}</div>
          <div className="home-kpi-sub">
            {permCount ? `${permCount} pedindo permissão` : workingCount ? `${workingCount} trabalhando agora` : 'tudo tranquilo'}
          </div>
        </div>
        <div className="home-kpi">
          <div className="home-kpi-lbl"><Brain size={13} /> Dreaming pendente</div>
          <div className="home-kpi-val">{memPending.length}</div>
          <div className="home-kpi-sub">
            {memPending.length ? `${memPending.reduce((a, b) => a + b.pendingCount, 0)} sessões novas` : 'memória em dia'}
          </div>
        </div>
        <div className="home-kpi">
          <div className="home-kpi-lbl"><Monitor size={13} /> Máquinas</div>
          <div className="home-kpi-val">{machines.length ? `${onlineMachines}/${machines.length}` : '1/1'}</div>
          <div className="home-kpi-sub">
            {machines.length ? machines.map((m) => m.name).join(' · ') : 'servidor local'}
          </div>
        </div>
      </div>

      {/* Últimos projetos alterados */}
      <section className="home-sec">
        <div className="home-sec-head">
          <h2><Clock size={14} /> Últimos projetos alterados</h2>
          <button className="btn btn-sm" onClick={() => onNewProject('')}>
            <Plus size={12} /> Novo projeto
          </button>
        </div>

        {recentProjects.length === 0 ? (
          <div className="card-item" style={{ textAlign: 'center', padding: 28 }}>
            <p style={{ margin: '0 0 12px', color: 'var(--muted)' }}>
              Nenhum projeto cadastrado ainda.
            </p>
            <button className="btn btn-primary" onClick={() => onNewProject('')}>
              <Plus size={14} /> Criar primeiro projeto
            </button>
          </div>
        ) : (
          <div className="home-proj-grid">
            {recentProjects.map((e) => {
              const binding = e.projectBindings?.[0];
              const counts = countProjectSessions(e, snap);
              return (
                <div key={e.id} className="home-proj-card">
                  <button className="home-proj-main" onClick={() => onOpenEntity(e.id, 'step')}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                      <ProjectIcon cwd={binding?.cwd} machine={binding?.machine} size={16} accent />
                      <strong className="ell" style={{ flex: 1, fontSize: 14 }}>{e.title}</strong>
                      {e.group && <span className="badge" style={{ fontSize: 10 }}>📁 {e.group}</span>}
                    </div>
                    {e.description && (
                      <div className="ell" style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 6 }}>
                        {e.description}
                      </div>
                    )}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 11, color: 'var(--muted)' }}>
                      {binding && <span className="mono ell" style={{ maxWidth: 210 }}>{binding.machine}: {binding.cwd}</span>}
                      {e.updated && <span style={{ marginLeft: 'auto' }}>{e.updated}</span>}
                    </div>
                  </button>
                  <div className="home-proj-foot">
                    {counts.active > 0 && (
                      <span className={`badge ${counts.attention ? 'waiting' : 'working'}`}>
                        {counts.active} sessão(ões)
                      </span>
                    )}
                    <div style={{ flex: 1 }} />
                    <button className="btn btn-sm" onClick={() => onOpenEntity(e.id, 'memory')} title="Memória & Dreaming">
                      <Brain size={12} /> Memória
                    </button>
                    {binding && (
                      <>
                        <button className="btn btn-sm" onClick={() => onOpenEntity(e.id, 'files')} title="Arquivos & Git">
                          <FolderGit2 size={12} />
                        </button>
                        <button className="btn btn-sm" onClick={() => onOpenEntity(e.id, 'terminal')} title="Terminal PTY">
                          <Terminal size={12} />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Resumo visual de gasto de tokens (Dreaming + Goldfish/EGM) */}
      {(() => {
        const dTok = dreamUsage?.totalTokens || 0;
        const wTok = workflowUsage?.totalTokens || 0;
        const totalTok = dTok + wTok;
        const totalRuns = (dreamUsage?.runs || 0) + (workflowUsage?.runs || 0);
        const totalIn = (dreamUsage?.inputTokens || 0) + (workflowUsage?.inputTokens || 0);
        const totalOut = (dreamUsage?.outputTokens || 0) + (workflowUsage?.outputTokens || 0);
        const totalCache = (dreamUsage?.cacheReadTokens || 0) + (workflowUsage?.cacheReadTokens || 0);
        const totalCost = (dreamUsage?.costUsd || 0) + (workflowUsage?.costUsd || 0);
        const fmt = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n)));

        const combined: (UsageLogEntry & { source: 'dream' | 'workflow' })[] = [
          ...((dreamUsage?.recent || []).map((r) => ({ ...r, source: 'dream' as const }))),
          ...((workflowUsage?.recent || []).map((r) => ({ ...r, source: 'workflow' as const }))),
        ]
          .sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0))
          .slice(0, 8);

        return (
          <section className="home-sec">
            <div className="home-sec-head">
              <h2><Coins size={14} /> Consumo de Tokens (Dreaming & EGM Lite)</h2>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {dreamSched?.enabled && (
                  <span className="badge done">
                    🌙 Dreaming agendado {String(dreamSched.hour ?? 3).padStart(2, '0')}:00
                    {dreamSched.workspaceOnly !== false ? ' (projetos do Workspace)' : ''}
                  </span>
                )}
                <span className="badge">{totalRuns} execução(ões)</span>
                <span className="badge" style={{ color: 'var(--accent)' }}>
                  Total: {fmt(totalTok)} tok
                </span>
                {totalCost > 0 && <span className="badge">${totalCost.toFixed(4)}</span>}
              </div>
            </div>

            <div className="card-item" style={{ padding: 12 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, fontSize: 12, color: 'var(--muted)', marginBottom: combined.length ? 10 : 0 }}>
                <span>🌙 Dreaming: <b style={{ color: 'var(--text)' }}>{fmt(dTok)} tok</b> ({dreamUsage?.runs || 0}x)</span>
                <span>🐟 Goldfish / EGM: <b style={{ color: 'var(--text)' }}>{fmt(wTok)} tok</b> ({workflowUsage?.runs || 0}x)</span>
                <span>Entrada / Saída: <b style={{ color: 'var(--text)' }}>{fmt(totalIn)} / {fmt(totalOut)}</b>{totalCache > 0 ? ` · Cache ${fmt(totalCache)}` : ''}</span>
              </div>

              {combined.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--muted)', paddingTop: 6 }}>
                  Nenhuma execução registrada ainda. O consumo de cada Dreaming noturno/manual e de cada revisão Goldfish aparecerá aqui automaticamente.
                </div>
              ) : (
                <div style={{ overflowX: 'auto' }}>
                  <table className="usage-table">
                    <thead>
                      <tr>
                        <th>Data</th>
                        <th>Tipo</th>
                        <th>Projeto / Doc</th>
                        <th>Motor</th>
                        <th>Tokens</th>
                        <th>Tempo</th>
                      </tr>
                    </thead>
                    <tbody>
                      {combined.map((r, i) => {
                        const kindLabel = r.source === 'dream'
                          ? (r.trigger === 'auto' ? '🌙 Dream auto' : '🌙 Dream')
                          : r.kind === 'structure-from-docs' ? '✨ Estrutura IA' : '🐟 Goldfish';
                        return (
                          <tr key={`${r.at}-${i}`}>
                            <td className="mono" style={{ fontSize: 11, color: 'var(--muted)', whiteSpace: 'nowrap' }}>
                              {new Date(r.at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
                            </td>
                            <td style={{ whiteSpace: 'nowrap' }}>{kindLabel}</td>
                            <td className="ell" style={{ maxWidth: 240 }} title={r.docPath || r.project || ''}>
                              <b>{r.project || '—'}</b>
                              {r.docPath ? <span className="mono" style={{ color: 'var(--muted)', marginLeft: 6, fontSize: 11 }}>{r.docPath}</span> : null}
                            </td>
                            <td className="mono" style={{ fontSize: 11 }}>
                              {r.engine || '—'}{r.model ? `/${r.model}` : ''}
                            </td>
                            <td className="mono" style={{ fontSize: 11, whiteSpace: 'nowrap' }}>
                              <b>{fmt(r.totalTokens)}</b>{' '}
                              <span style={{ color: 'var(--muted)' }}>
                                ({fmt(r.inputTokens)}/{fmt(r.outputTokens)} {r.estimated ? 'est.' : 'real'})
                              </span>
                            </td>
                            <td className="mono" style={{ fontSize: 11, color: 'var(--muted)', whiteSpace: 'nowrap' }}>
                              {typeof r.durationMs === 'number' ? `${(r.durationMs / 1000).toFixed(1)}s` : '—'}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </section>
        );
      })()}
    </div>
  );
}
