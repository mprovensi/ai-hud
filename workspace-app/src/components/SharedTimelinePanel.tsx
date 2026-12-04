import { useState } from 'react';
import { CheckCircle2, CircleAlert, FileCode2, GitFork, History, Link2, X } from 'lucide-react';
import { ToolIcon } from '../ui';
import type { SharedSessionInfo, SharedTimelineEvent } from '../types';

interface Props {
  shared: SharedSessionInfo;
  onClose: () => void;
}

const EVENT_META: Record<string, { label: string; color: string }> = {
  create: { label: 'Início', color: '#62c58a' },
  handoff: { label: 'Troca de IA', color: '#5fb8a4' },
  publish: { label: 'Memória', color: '#b08df8' },
  link: { label: 'Vínculo', color: '#e5c063' },
  update: { label: 'Atualização', color: '#8fa1b8' },
};

function fmtEventTime(ts?: number): string {
  if (!ts || !Number.isFinite(ts)) return '';
  const d = new Date(ts);
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (sameDay) return `${hh}:${mm}`;
  const dd = String(d.getDate()).padStart(2, '0');
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  return `${dd}/${mo} ${hh}:${mm}`;
}

function shortTool(tool?: string): string {
  if (!tool) return 'IA';
  return tool === 'Claude Code' ? 'Claude' : tool;
}

export function SharedTimelinePanel({ shared, onClose }: Props) {
  const [showAllFiles, setShowAllFiles] = useState(false);

  const timeline: SharedTimelineEvent[] = Array.isArray(shared.timeline) ? shared.timeline : [];
  const decisions = Array.isArray(shared.decisions) ? shared.decisions : [];
  const pending = Array.isArray(shared.pending) ? shared.pending : [];
  const files = Array.isArray(shared.files) ? shared.files : [];
  const links = Array.isArray(shared.links) ? shared.links : [];
  const visibleFiles = showAllFiles ? files : files.slice(0, 8);

  return (
    <div
      style={{
        padding: '10px 12px',
        borderBottom: '1px solid var(--border)',
        background: '#141820',
        maxHeight: 320,
        overflowY: 'auto',
      }}
    >
      {/* Cabeçalho */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
        <History size={13} color="var(--accent)" />
        <strong style={{ fontSize: 12.5 }}>Linha do tempo compartilhada</strong>
        <span className="badge mono" style={{ fontSize: 10 }}>
          {shared.id} · rev {shared.rev}
        </span>
        {shared.tools && shared.tools.length > 1 && (
          <span className="badge" style={{ fontSize: 10, gap: 4 }}>
            <GitFork size={10} />
            {shared.tools.map(shortTool).join(' → ')}
          </span>
        )}
        <button
          type="button"
          className="btn btn-sm btn-icon"
          style={{ marginLeft: 'auto', border: 0, background: 'transparent' }}
          onClick={onClose}
          title="Fechar linha do tempo"
          aria-label="Fechar linha do tempo"
        >
          <X size={13} />
        </button>
      </div>

      {/* Objetivo / Resumo */}
      {shared.goal && (
        <div style={{ fontSize: 12, color: 'var(--ds-text-soft)', marginBottom: 8, lineHeight: 1.45 }}>
          <span style={{ color: 'var(--muted)', fontSize: 11 }}>Objetivo: </span>
          {shared.goal}
        </div>
      )}
      {shared.summary && (
        <div
          style={{
            fontSize: 11.5,
            color: 'var(--ds-text-soft)',
            background: 'rgba(255,255,255,0.03)',
            border: '1px solid var(--border)',
            borderRadius: 6,
            padding: '6px 8px',
            marginBottom: 8,
            whiteSpace: 'pre-wrap',
            lineHeight: 1.45,
          }}
        >
          {shared.summary}
        </div>
      )}

      {/* Decisões e Pendências */}
      {(decisions.length > 0 || pending.length > 0) && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
          {decisions.length > 0 && (
            <div
              style={{
                flex: '1 1 200px',
                background: 'rgba(98, 197, 138, 0.06)',
                border: '1px solid rgba(98, 197, 138, 0.22)',
                borderRadius: 6,
                padding: '6px 8px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11, fontWeight: 600, color: '#62c58a', marginBottom: 4 }}>
                <CheckCircle2 size={11} /> Decisões ({decisions.length})
              </div>
              <ul style={{ margin: 0, paddingLeft: 16, fontSize: 11.5, color: 'var(--ds-text-soft)', lineHeight: 1.45 }}>
                {decisions.map((item, idx) => (
                  <li key={idx} style={{ marginBottom: 2 }}>{item}</li>
                ))}
              </ul>
            </div>
          )}
          {pending.length > 0 && (
            <div
              style={{
                flex: '1 1 200px',
                background: 'rgba(229, 192, 99, 0.06)',
                border: '1px solid rgba(229, 192, 99, 0.22)',
                borderRadius: 6,
                padding: '6px 8px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11, fontWeight: 600, color: '#e5c063', marginBottom: 4 }}>
                <CircleAlert size={11} /> Pendências ({pending.length})
              </div>
              <ul style={{ margin: 0, paddingLeft: 16, fontSize: 11.5, color: 'var(--ds-text-soft)', lineHeight: 1.45 }}>
                {pending.map((item, idx) => (
                  <li key={idx} style={{ marginBottom: 2 }}>{item}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {/* Linha do tempo cronológica */}
      <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--muted)', marginBottom: 6, textTransform: 'uppercase', letterSpacing: 0.4 }}>
        Eventos ({timeline.length})
      </div>
      {timeline.length === 0 ? (
        <div style={{ fontSize: 11.5, color: 'var(--muted)', marginBottom: 8 }}>
          Nenhum evento registrado ainda.
        </div>
      ) : (
        <div style={{ borderLeft: '2px solid var(--border)', marginLeft: 5, paddingLeft: 12, marginBottom: 8 }}>
          {timeline.map((ev, idx) => {
            const meta = EVENT_META[ev.type] || EVENT_META.update;
            return (
              <div key={`${ev.at}-${idx}`} style={{ position: 'relative', marginBottom: idx === timeline.length - 1 ? 0 : 8 }}>
                <span
                  style={{
                    position: 'absolute',
                    left: -17,
                    top: 4,
                    width: 8,
                    height: 8,
                    borderRadius: '50%',
                    background: meta.color,
                    border: '1.5px solid #141820',
                  }}
                />
                <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 5, fontSize: 11, color: 'var(--muted)', marginBottom: 2 }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, color: 'var(--text)', fontWeight: 600 }}>
                    <ToolIcon tool={ev.tool} size={11} />
                    {shortTool(ev.tool)}
                  </span>
                  <span style={{ color: meta.color, fontWeight: 600 }}>{meta.label}</span>
                  {ev.at > 0 && <span className="mono" style={{ fontSize: 10.5 }}>{fmtEventTime(ev.at)}</span>}
                </div>
                {ev.text && (
                  <div style={{ fontSize: 11.5, color: 'var(--ds-text-soft)', lineHeight: 1.4, wordBreak: 'break-word' }}>
                    {ev.text}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Arquivos registrados */}
      {files.length > 0 && (
        <div style={{ marginTop: 8, paddingTop: 6, borderTop: '1px solid var(--border)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, color: 'var(--muted)', marginBottom: 5 }}>
            <FileCode2 size={11} /> Arquivos registrados ({files.length})
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {visibleFiles.map((f) => (
              <span key={f} className="badge mono" style={{ fontSize: 10.5 }} title={f}>
                {f}
              </span>
            ))}
            {files.length > 8 && (
              <button
                type="button"
                className="btn btn-sm"
                style={{ fontSize: 10.5, padding: '1px 6px' }}
                onClick={() => setShowAllFiles((v) => !v)}
              >
                {showAllFiles ? 'Mostrar menos' : `+${files.length - 8} mais`}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Sessões vinculadas */}
      {links.length > 0 && (
        <div style={{ marginTop: 8, paddingTop: 6, borderTop: '1px solid var(--border)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, color: 'var(--muted)', marginBottom: 4 }}>
            <Link2 size={11} /> Sessões vinculadas ({links.length})
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
            {links.map((lk) => (
              <span key={lk.id} className="badge mono" style={{ fontSize: 10.5 }} title={lk.note || lk.id}>
                {lk.id}{lk.note ? ` · ${lk.note}` : ''}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
