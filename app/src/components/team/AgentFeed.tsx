// Everything one agent did: the lead's prompt, its words, each tool call with timing
// and result. Loads incrementally while the agent works and follows the bottom.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { X, ChevronRight } from 'lucide-react';
import { api, type AgentFeed as Feed, type FeedEvent, type SubAgentInfo } from '../../lib/api';
import { fmtTokens } from '../../lib/format';
import { CAT, roleClass, dur, hhmmss } from './parts';
import { agentLabel } from '../../lib/teamLabels.ts';

function Step({ e, live, focused }: { e: FeedEvent; live: boolean; focused: boolean }) {
  const [open, setOpen] = useState(!!e.error);
  useEffect(() => { if (focused) setOpen(true); }, [focused]);
  if (e.kind === 'prompt') {
    return (
      <details className="af-prompt" id={`ev-${e.i}`}>
        <summary>Задача от тимлида</summary>
        <pre>{e.label}</pre>
      </details>
    );
  }
  if (e.kind === 'text' && e.name === 'handback') {
    return (
      <div className={`af-handback${focused ? ' focus' : ''}`} id={`ev-${e.i}`}>
        <div className="af-handback-title">Итог для тимлида · {hhmmss(e.at)}</div>
        <div className="af-text">{e.label}</div>
      </div>
    );
  }
  if (e.kind === 'text') return <div className={`af-text${focused ? ' focus' : ''}`} id={`ev-${e.i}`}>{e.label}</div>;
  const cat = CAT[e.cat ?? 'other'];
  const pending = e.end == null;
  return (
    <div className={`af-step${e.error ? ' err' : ''}${focused ? ' focus' : ''}`} id={`ev-${e.i}`}>
      <button className="af-step-row" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="af-time">{hhmmss(e.at)}</span>
        <i className="af-cat" style={{ background: e.error ? 'var(--err)' : cat.color }} title={cat.label} />
        <span className="af-label">{e.label}</span>
        <span className="af-dur">{e.error ? '✗ ' : ''}{pending ? (live ? '…' : '') : dur((e.end ?? e.at) - e.at)}</span>
        {e.result ? <ChevronRight size={12} className={`af-chev${open ? ' open' : ''}`} /> : null}
      </button>
      {open && e.result ? <pre className="af-result">{e.result}</pre> : null}
    </div>
  );
}

export function AgentFeed({ tabId, agent, focus, onClose }: { tabId: string; agent: SubAgentInfo; focus: number | null; onClose: () => void }) {
  const [events, setEvents] = useState<FeedEvent[]>([]);
  const next = useRef(0);
  const list = useRef<HTMLDivElement>(null);
  const stick = useRef(true); // follow the bottom while the user is there

  useEffect(() => {
    setEvents([]); next.current = 0; stick.current = true;
    let live = true;
    const load = async () => {
      const f = (await api.team.feed(tabId, agent.id, next.current)) as Feed | null;
      if (!live || !f) return;
      if (f.events.length) {
        setEvents((prev) => {
          // Re-sent events (a tool got its result) replace the old copy.
          const byI = new Map(prev.map((e) => [e.i, e]));
          for (const e of f.events) byI.set(e.i, e);
          return [...byI.values()].sort((a, b) => a.i - b.i);
        });
      }
      // Ask again from the last unfinished tool so its result arrives.
      const firstOpen = f.events.find((e) => e.kind === 'tool' && e.end == null);
      next.current = firstOpen ? firstOpen.i : f.next;
    };
    load();
    const t = setInterval(load, 1500);
    return () => { live = false; clearInterval(t); };
  }, [tabId, agent.id]);

  useLayoutEffect(() => {
    const el = list.current;
    if (el && stick.current && focus == null) el.scrollTop = el.scrollHeight;
  }, [events, focus]);
  useEffect(() => {
    if (focus == null) return;
    document.getElementById(`ev-${focus}`)?.scrollIntoView({ block: 'center' });
  }, [focus, events.length]);

  const label = agentLabel(agent);
  const live = agent.status === 'running';
  return (
    <div className="af">
      <div className="af-head">
        <span className={`tm-role ${roleClass(agent.role)}`} title={label}>{label}</span>
        {agent.mode === 'discussion' ? <span className="tm-mode">Обсуждение</span> : null}
        {agent.task ? <span className="tm-task-id">{agent.task}</span> : null}
        <span className="af-title" title={agent.description}>{agent.description || 'без описания'}</span>
        <button className="icon-btn" title="Закрыть ленту" onClick={onClose}><X size={14} /></button>
      </div>
      <div className="af-meta">
        <span>{live ? <><span className="dot working" /> работает</> : agent.status === 'done' ? '✓ готово' : 'остановлен'}</span>
        <span>{dur((live ? Date.now() : agent.endedAt ?? agent.startedAt) - agent.startedAt)}</span>
        {agent.model ? <span>{agent.model.replace(/^claude-/, '')}</span> : null}
        <span>{fmtTokens(agent.tokens)} ток.</span>
        <span>{agent.toolCalls} инстр.</span>
      </div>
      <div className="af-list" ref={list} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}>
        {events.map((e) => <Step key={e.i} e={e} live={live} focused={focus === e.i} />)}
        {!events.length ? <p className="ch-empty">Загружаю шаги…</p> : null}
        {live ? <div className="af-live"><span className="dot working" /> агент работает{agent.lastTool ? `: ${agent.lastTool}` : ''}</div> : null}
      </div>
    </div>
  );
}
