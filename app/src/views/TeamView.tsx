import { useEffect, useRef, useState } from 'react';
import { SquareTerminal, FileText, ClipboardCheck, GitBranch, MessageCircleQuestion, Users } from 'lucide-react';
import { api, type TabInfo, type TeamState, type TeamTimeline } from '../lib/api';
import { set } from '../lib/store';
import { focusTerm } from '../lib/terminals';
import { decisionOf } from '../../electron/decision.ts';
import { checkpointAction, runOptionLabel } from '../lib/teamLabels.ts';
import { FlowMap } from '../components/team/FlowMap';
import { Timeline } from '../components/team/Timeline';
import { AgentFeed } from '../components/team/AgentFeed';
import { Workspace } from '../components/team/Workspace';
import { Phases, Tasks, Reviews } from '../components/team/parts';

const LEAD_ASKED = 'Тимлид задал вопрос. Ответь в терминале';

export function TeamView({ tab }: { tab: TabInfo }) {
  const [st, setSt] = useState<TeamState | null>(null);
  const [tl, setTl] = useState<TeamTimeline | null>(null);
  const [sel, setSel] = useState<{ id: string; focus: number | null } | null>(null);
  const [slug, setSlug] = useState<string | undefined>(undefined); // undefined = the default run
  const seq = useRef(0);

  useEffect(() => {
    let live = true;
    const load = async () => {
      const n = ++seq.current;
      try {
        const [s, t] = await Promise.all([api.team.get(tab.id, slug) as Promise<TeamState | null>, api.team.timeline(tab.id, slug) as Promise<TeamTimeline | null>]);
        if (!live || n !== seq.current) return; // a newer request (or another run) took over
        setSt(s); setTl(t);
      } catch { /* keep the last good state */ }
    };
    load();
    const i = setInterval(load, 1500);
    return () => { live = false; clearInterval(i); };
  }, [tab.id, slug]);

  // The chosen run disappeared (workspace cleaned): fall back to the default one.
  useEffect(() => {
    if (slug !== undefined && st && !st.runs.some((r) => r.slug === slug)) setSlug(undefined);
  }, [st, slug]);

  const pickRun = (v: string) => { setSlug(v || undefined); setSel(null); };

  // Decision banner: stable text so polling does not re-announce it.
  const decision = decisionOf(tab.status, tab.statusText);
  const permissionWait = tab.status === 'waiting' && /^разрешение/.test(tab.statusText ?? '');
  const asked = tl?.lead.filter((m) => m.kind === 'question' && !m.end).at(-1);
  const fallback = !decision && tab.status === 'waiting' && !permissionWait && asked ? (asked.msg || asked.label || LEAD_ASKED) : null;
  const decisionText = decision ? (decision.text || LEAD_ASKED) : fallback;
  const isPlan = decision?.kind === 'plan';

  const back = () => { set({ teamOpen: false }); setTimeout(() => focusTerm(tab.id), 30); };
  const b = st?.board ?? null;
  const agents = st?.agents ?? [];
  const runs = st?.runs ?? [];
  const selected = sel ? agents.find((a) => a.id === sel.id) ?? null : null;
  const select = (id: string, focus?: number) => setSel({ id, focus: focus ?? null });
  const running = agents.filter((a) => a.status === 'running').length;
  const action = b ? checkpointAction(b) : null;
  const title = b ? b.state?.task ?? b.title ?? `/team · ${b.slug}` : 'Агенты сессии';
  const nextStep = b?.state?.nextStep ?? null;

  return (
    <div className="tv">
      <div className="tv-head">
        <div className="tv-headtext">
          <div className="tv-title">
            <b title={title}>{title}</b>
            <span className="muted">{agents.length ? `${running ? `${running} работают · ` : ''}${agents.length} агентов` : 'агентов пока нет'}</span>
            {b?.branch ? <span className="tm-branch"><GitBranch size={12} /> {b.branch}</span> : null}
            {b?.cancelled ? <span className="tm-pill cancelled">Отменено</span> : null}
          </div>
          {nextStep ? <p className="tv-next" title={nextStep}>Дальше: {nextStep}</p> : null}
        </div>
        <div className="tv-actions">
          {runs.length > 1 ? (
            <label className="field tv-run">Запуск команды
              <select aria-label="Запуск команды" value={slug ?? st?.run ?? ''} onChange={(e) => pickRun(e.target.value)}>
                {runs.map((r) => <option key={r.slug ?? ''} value={r.slug ?? ''}>{runOptionLabel(r)}</option>)}
              </select>
            </label>
          ) : null}
          {b?.hasPlan ? <button className="btn ghost" onClick={() => api.open(`${b.dir}/plan.md`)}><FileText size={13} /> План</button> : null}
          {b?.hasReport ? <button className="btn" onClick={() => api.open(`${b.dir}/report.md`)}><ClipboardCheck size={13} /> Отчёт</button> : null}
          <button className="btn ghost" onClick={back} title="Вернуться к терминалу"><SquareTerminal size={13} /> Терминал</button>
        </div>
      </div>
      <div role="status" aria-live="polite">
        {decisionText != null ? (
          <div className="banner warn tv-decision">
            {isPlan ? <ClipboardCheck size={14} className="tv-decision-icon" aria-hidden /> : <MessageCircleQuestion size={14} className="tv-decision-icon" aria-hidden />}
            <span className="grow tv-decision-text" title={decisionText}><b>Ждёт твоего решения</b> · {decisionText}</span>
            <span className="tv-decision-actions">
              {action ? <button className="btn" onClick={() => api.open(action.file)}>{action.label}</button> : null}
              <button className="btn primary" onClick={back}>Ответить в терминале</button>
            </span>
          </div>
        ) : null}
      </div>
      {b ? <div className="tv-phases"><Phases b={b} asking={decisionText != null} /></div> : null}
      {b ? <Workspace tabId={tab.id} board={b} /> : null}

      {tl && agents.length ? (
        <>
          <div className="tv-flow"><FlowMap timeline={tl} agents={agents} selected={sel?.id ?? null} onSelect={(id) => select(id)} /></div>
          <div className="tv-main">
            <div className="tv-timeline">
              <div className="tv-section">Таймлайн</div>
              <Timeline timeline={tl} agents={agents} selected={sel?.id ?? null} onSelect={select} />
            </div>
            <aside className="tv-side">
              {selected ? (
                <AgentFeed key={selected.id} tabId={tab.id} agent={selected} focus={sel?.focus ?? null} onClose={() => setSel(null)} />
              ) : (
                <div className="tv-summary">
                  <p className="tv-hint">Нажми на агента на схеме или на шаг на таймлайне, чтобы увидеть, что он делал.</p>
                  {b?.tasks.length ? (<><div className="tv-section">Задачи</div><Tasks tasks={b.tasks} /></>) : null}
                  {b?.reviews.length ? (<><div className="tv-section">Проверка</div><Reviews reviews={b.reviews} /></>) : null}
                </div>
              )}
            </aside>
          </div>
        </>
      ) : b && !agents.length ? (
        <div className="empty"><div className="empty-inner">
          <Users size={20} className="empty-icon" aria-hidden />
          <h1>Команда собирается</h1>
          <p>Тимлид нанимает специалистов. Схема работы и таймлайн появятся, когда запустится первый агент.</p>
        </div></div>
      ) : !b && !agents.length ? (
        <div className="empty"><div className="empty-inner">
          <h1>Команда ещё не работала</h1>
          <p>Запусти в этой вкладке <code>/team &lt;задача&gt;</code> или любую задачу с сабагентами. Здесь появится схема, кто кому передал работу, и таймлайн всех шагов.</p>
        </div></div>
      ) : null}
    </div>
  );
}
