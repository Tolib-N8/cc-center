// Flow of the run: lead → columns of agents started together → … Each arrow is labelled
// with what was handed over; the arrow into a running column is animated.
import { Crown } from 'lucide-react';
import type { SubAgentInfo, TeamTimeline } from '../../lib/api';
import { roleClass, dur } from './parts';
import { agentLabel } from '../../lib/teamLabels.ts';

function handoff(col: SubAgentInfo[], next: SubAgentInfo[] | undefined): string {
  if (!next) return '';
  const discussion = (c: SubAgentInfo[]) => c.some((a) => a.mode === 'discussion');
  if (discussion(col)) return 'discussion/*.md';
  if (col.some((a) => a.role === 'architect') && discussion(next)) return 'plan.md → обсуждение';
  if (col.some((a) => a.role === 'designer' && a.mode === 'design')) return 'design.md';
  const roles = new Set(col.map((a) => a.role));
  if (roles.has('architect')) {
    const ids = next.map((a) => a.task).filter(Boolean);
    return ids.length ? `plan.md · ${ids.join(', ')}` : 'plan.md';
  }
  if (roles.has('developer') && next.some((a) => a.role === 'developer' && a.task?.startsWith('F'))) return 'исправления';
  if (roles.has('developer')) return 'merge';
  if (roles.has('reviewer') || roles.has('qa') || roles.has('security')) return next.some((a) => a.role === 'developer') ? 'находки' : 'итоги';
  return '';
}

function Node({ a, selected, onSelect }: { a: SubAgentInfo; selected: boolean; onSelect: (id: string) => void }) {
  const label = agentLabel(a);
  const end = a.status === 'running' ? Date.now() : a.endedAt ?? a.startedAt;
  return (
    <button className={`fm-node ${a.status}${selected ? ' sel' : ''}`} onClick={() => onSelect(a.id)} title={a.description}>
      <span className="fm-node-top">
        <span className={`tm-role ${roleClass(a.role)}`} title={label}>{label}</span>
        {a.mode === 'discussion' ? <span className="tm-mode">Обсуждение</span> : null}
        {a.task ? <span className="tm-task-id">{a.task}</span> : null}
        <span className="fm-state" aria-label={a.status === 'running' ? 'работает' : a.status === 'done' ? 'готово' : 'остановлен'}>
          {a.status === 'running' ? <span className="dot working" /> : a.status === 'done' ? '✓' : '⏸'}
        </span>
      </span>
      <span className="fm-desc">{a.description || 'без описания'}</span>
      <span className="fm-time">{dur(end - a.startedAt)}</span>
    </button>
  );
}

export function FlowMap({ timeline, agents, selected, onSelect }: { timeline: TeamTimeline; agents: SubAgentInfo[]; selected: string | null; onSelect: (id: string) => void }) {
  const byId = new Map(agents.map((a) => [a.id, a]));
  const cols = timeline.columns.map((c) => c.map((id) => byId.get(id)).filter(Boolean) as SubAgentInfo[]).filter((c) => c.length);
  const leadBusy = cols.length > 0 && cols.every((c) => c.every((a) => a.status !== 'running'));
  return (
    <div className="fm" role="list" aria-label="Схема работы команды">
      <div className="fm-col">
        <div className={`fm-node lead${!leadBusy ? '' : ' idle'}`}>
          <span className="fm-node-top"><span className="tm-role r-lead"><Crown size={11} /> Тимлид</span></span>
          <span className="fm-desc">{timeline.run ?? 'основная сессия'}</span>
        </div>
      </div>
      {cols.map((col, i) => {
        const prevLabel = i === 0 ? 'запуск' : handoff(cols[i - 1], col);
        const live = col.some((a) => a.status === 'running');
        return (
          <div key={col.map((a) => a.id).join()} className="fm-step" role="listitem">
            <div className={`fm-arrow${live ? ' live' : ''}`}>
              <span className="fm-arrow-label">{prevLabel}</span>
              <span className="fm-arrow-line" />
            </div>
            <div className="fm-col">
              {col.length > 1 ? <div className="fm-par">параллельно · {col.length}</div> : null}
              {col.map((a) => <Node key={a.id} a={a} selected={a.id === selected} onSelect={onSelect} />)}
            </div>
          </div>
        );
      })}
      {!cols.length ? <div className="fm-empty">Агенты ещё не запускались.</div> : null}
    </div>
  );
}
