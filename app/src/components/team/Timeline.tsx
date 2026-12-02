// Swimlanes over time: the lead's markers on top, one lane per agent with a tick per
// tool call (colour = category, ✗ = error). Hover shows the step, click opens it.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { SubAgentInfo, TeamTimeline, ToolCat } from '../../lib/api';
import { CAT, LEGEND_CATS, ROLE, roleOfType, hhmmss, dur } from './parts';
import { agentLabel } from '../../lib/teamLabels.ts';

const LABEL = 168, ROW = 30, AXIS = 24, BAR = 14, PAD_R = 18;
const STEPS = [5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200].map((s) => s * 1000);

const short = (s: string) => (s.length > 25 ? `${s.slice(0, 24)}…` : s);

interface Tip { x: number; y: number; title: string; body?: string }

export function Timeline({ timeline, agents, selected, onSelect }: {
  timeline: TeamTimeline; agents: SubAgentInfo[]; selected: string | null; onSelect: (id: string, eventIndex?: number) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(800);
  const [tip, setTip] = useState<Tip | null>(null);
  useEffect(() => {
    if (!box.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(420, e.contentRect.width)));
    ro.observe(box.current);
    return () => ro.disconnect();
  }, []);

  const byId = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);
  const lanes = timeline.lanes;
  const running = lanes.some((l) => l.end == null);
  const ends = [...lanes.map((l) => l.end ?? timeline.now), ...timeline.lead.map((m) => m.end ?? m.at), ...lanes.flatMap((l) => l.ticks.map((t) => t[0]))];
  const t0 = timeline.start;
  const t1 = Math.max(t0 + 60_000, running ? timeline.now : Math.max(...ends, t0));
  const span = t1 - t0;
  const x = (t: number) => LABEL + ((t - t0) / span) * (w - LABEL - PAD_R);
  const step = STEPS.find((s) => span / s <= 8) ?? 3_600_000;
  const axis: number[] = [];
  for (let t = Math.ceil(t0 / step) * step; t <= t1; t += step) axis.push(t);
  const fmt = (t: number) => new Date(t).toLocaleTimeString('ru-RU', step < 60_000 ? { hour: '2-digit', minute: '2-digit', second: '2-digit' } : { hour: '2-digit', minute: '2-digit' });
  const h = AXIS + (lanes.length + 1) * ROW + 6;
  const rowY = (i: number) => AXIS + i * ROW + ROW / 2; // 0 = lead
  const show = (e: React.MouseEvent, title: string, body?: string) => {
    const r = box.current!.getBoundingClientRect();
    setTip({ x: e.clientX - r.left, y: e.clientY - r.top, title, body });
  };

  return (
    <div className="tl" ref={box} onMouseLeave={() => setTip(null)}>
      <svg width={w} height={h} role="img" aria-label="Таймлайн работы агентов">
        {axis.map((t) => (
          <g key={t}>
            <line x1={x(t)} x2={x(t)} y1={AXIS - 4} y2={h} className="tl-grid" />
            <text x={x(t)} y={AXIS - 9} className="tl-axis" textAnchor="middle">{fmt(t)}</text>
          </g>
        ))}

        {/* lead */}
        <text x={10} y={rowY(0) + 4} className="tl-label strong">Тимлид</text>
        <line x1={LABEL} x2={w - PAD_R} y1={rowY(0)} y2={rowY(0)} className="tl-base" />
        {timeline.lead.map((m, i) => {
          const cx = x(m.at), cy = rowY(0);
          if (m.kind === 'run') return <rect key={i} x={cx - 1} y={cy - 9} width={2} height={18} className="tl-run" onMouseMove={(e) => show(e, `Запуск /team · ${hhmmss(m.at)}`, m.label)} />;
          if (m.kind === 'spawn') {
            const role = roleOfType(m.agentType);
            return <circle key={i} cx={cx} cy={cy} r={4.5} className={`tl-spawn ${role ? ROLE[role].cls : 'r-other'}`} onMouseMove={(e) => show(e, `Запустил: ${role ? ROLE[role].label : m.agentType ?? 'агента'} · ${hhmmss(m.at)}`, m.label)} />;
          }
          if (m.kind === 'question') return (
            <g key={i} onMouseMove={(e) => show(e, `Вопрос тебе · ${hhmmss(m.at)}${m.end ? `, ответ через ${dur(m.end - m.at)}` : ''}`, `${m.label}${m.answer ? `\n→ ${m.answer}` : ''}`)}>
              {m.end ? <line x1={cx} x2={x(m.end)} y1={cy} y2={cy} className="tl-wait" /> : null}
              <rect x={cx - 5} y={cy - 5} width={10} height={10} transform={`rotate(45 ${cx} ${cy})`} className="tl-question" />
              <text x={cx} y={cy + 3.5} textAnchor="middle" className="tl-qmark">?</text>
            </g>
          );
          return <text key={i} x={cx} y={cy + 5} textAnchor="middle" className={`tl-merge${m.error ? ' err' : ''}`} onMouseMove={(e) => show(e, `${m.error ? 'Слияние не удалось' : 'Слияние'} · ${hhmmss(m.at)}`, m.label)}>⑂</text>;
        })}

        {/* agents */}
        {lanes.map((l, i) => {
          const a = byId.get(l.agentId);
          const cy = rowY(i + 1);
          const role = a?.role ?? null;
          const x1 = x(l.start), x2 = Math.max(x1 + 3, x(l.end ?? timeline.now));
          const name = a ? `${agentLabel(a)}${a.mode === 'discussion' ? ' · обсуждение' : ''}` : 'агент';
          return (
            <g key={l.agentId} className={`tl-lane${selected === l.agentId ? ' sel' : ''}`}>
              <text x={10} y={cy + 4} className="tl-label" onClick={() => onSelect(l.agentId)}>
                <tspan className={`tl-role ${role ? ROLE[role].cls : 'r-other'}`}>●</tspan> {short(name + (a?.task ? ` ${a.task}` : ''))}
              </text>
              <rect x={x1} y={cy - BAR / 2} width={x2 - x1} height={BAR} rx={4} className={`tl-bar ${role ? ROLE[role].cls : 'r-other'}${l.end == null ? ' live' : ''}`}
                onClick={() => onSelect(l.agentId)}
                onMouseMove={(e) => show(e, `${name}${a?.task ? ` ${a.task}` : ''} · ${l.end == null ? 'работает' : 'готово'} · ${dur((l.end ?? timeline.now) - l.start)}`, a?.description)} />
              {l.ticks.map(([t, cat, err, idx, label]) => (
                <g key={idx} onClick={(e) => { e.stopPropagation(); onSelect(l.agentId, idx); }}
                  onMouseMove={(e) => show(e, `${err ? '✗ ' : ''}${CAT[cat as ToolCat].label} · ${hhmmss(t)}`, label)}>
                  <rect x={x(t) - 1.25} y={cy - BAR / 2 + 1} width={2.5} height={BAR - 2} className="tl-tick" style={{ fill: err ? 'var(--err)' : CAT[cat as ToolCat].color }} />
                  {err ? <text x={x(t)} y={cy - BAR / 2 - 2} textAnchor="middle" className="tl-err">✗</text> : null}
                  <rect x={x(t) - 4} y={cy - BAR / 2 - 2} width={8} height={BAR + 4} fill="transparent" />
                </g>
              ))}
              {l.end != null && a?.status === 'done' ? <text x={x2 + 6} y={cy + 4} className="tl-done">✓</text> : null}
            </g>
          );
        })}

        {running ? <line x1={x(timeline.now)} x2={x(timeline.now)} y1={AXIS - 4} y2={h} className="tl-now" /> : null}
      </svg>
      <div className="tl-legend" aria-label="Легенда">
        {LEGEND_CATS.map((c) => <span key={c}><i style={{ background: CAT[c].color }} />{c === 'other' ? 'сеть и прочее' : CAT[c].label}</span>)}
        <span><b className="tl-err-mark">✗</b> ошибка</span>
        <span><b className="tl-q-mark">?</b> вопрос тебе</span>
        <span><b>⑂</b> слияние</span>
      </div>
      {tip ? (
        <div className="tl-tip" style={{ left: Math.min(tip.x + 12, w - 300), top: tip.y + 14 }}>
          <b>{tip.title}</b>
          {tip.body ? <span>{tip.body}</span> : null}
        </div>
      ) : null}
    </div>
  );
}
