import { useState } from 'react';
import { ShieldCheck, ShieldAlert, ShieldX, Loader2, X, Play, Wrench, Trash2, ExternalLink, AlertTriangle } from 'lucide-react';
import { api, type Review, type ReviewVerdict, type TabInfo } from '../lib/api';
import { run, set, toast, useUi } from '../lib/store';
import { focusTerm } from '../lib/terminals';

export const VERDICT: Record<ReviewVerdict, { text: string; cls: string }> = {
  ok: { text: 'Проблем не найдено', cls: 'ok' },
  warn: { text: 'Есть замечания', cls: 'warn' },
  block: { text: 'Найдено критичное', cls: 'block' },
};
const SEVERITY = { critical: 'критично', major: 'важно', minor: 'мелочь' } as const;

/** The latest review of a tab, for the tab dot and the toolbar button. */
export function latestReview(reviews: Review[], tabId: string): Review | null {
  return reviews.find((r) => r.tabId === tabId) ?? null;
}
export function reviewClass(r: Review | null): string {
  if (!r) return '';
  if (r.status === 'running') return 'running';
  if (r.verdict) return VERDICT[r.verdict].cls;
  return r.status === 'error' ? 'error' : '';
}

export function VerdictIcon({ r, size = 14 }: { r: Review | null; size?: number }) {
  if (!r) return <ShieldCheck size={size} />;
  if (r.status === 'running') return <Loader2 size={size} className="spin" />;
  if (r.status === 'error' && !r.verdict) return <AlertTriangle size={size} />;
  return r.verdict === 'block' ? <ShieldX size={size} /> : r.verdict === 'warn' ? <ShieldAlert size={size} /> : <ShieldCheck size={size} />;
}

const ago = (t: number) => {
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return 'только что';
  if (s < 3600) return `${Math.round(s / 60)} мин назад`;
  if (s < 86400) return `${Math.round(s / 3600)} ч назад`;
  return new Date(t).toLocaleDateString('ru-RU');
};

function ReviewCard({ r, tab, first }: { r: Review; tab: TabInfo; first: boolean }) {
  const [open, setOpen] = useState(first);
  const busy = tab.status === 'working' || tab.status === 'waiting';
  const fix = async () => {
    const err = (await run(api.review.fix(r.id))) as string | null | undefined;
    if (err) toast(err, true);
    else if (err === null) { toast('Находки отправлены агенту'); focusTerm(tab.id); }
  };
  const cls = reviewClass(r);
  return (
    <div className={`rv-card ${cls}`}>
      <div className="rv-card-head" onClick={() => setOpen(!open)}>
        <span className={`rv-icon ${cls}`}><VerdictIcon r={r} /></span>
        <span className="rv-title">
          {r.status === 'running' ? 'Проверяю изменения…' : r.status === 'error' ? (r.verdict ? `${VERDICT[r.verdict].text} (ревьюер не ответил)` : 'Проверка не удалась') : VERDICT[r.verdict!].text}
          {r.findings.length ? <span className="badge">{r.findings.length}</span> : null}
        </span>
        <span className="muted rv-when">{r.trigger === 'manual' ? 'вручную · ' : ''}{ago(r.startedAt)}</span>
      </div>
      {open ? (
        <div className="rv-body">
          {r.summary ? <p className="rv-summary">{r.summary}</p> : null}
          {r.error ? <p className="rv-error">Ревьюер: {r.error}{r.findings.length ? '. Ниже только то, что нашла защита прода без ИИ.' : ''}</p> : null}
          {r.findings.map((f, i) => (
            <div key={i} className={`rv-finding ${f.severity}`}>
              <div className="rv-f-head">
                <span className={`rv-sev ${f.severity}`}>{SEVERITY[f.severity]}</span>
                <b>{f.title}</b>
              </div>
              <div className="rv-f-detail">{f.detail}</div>
              {f.file ? (
                <button className="rv-f-file" title="Открыть файл" onClick={() => run(api.open(`${r.root}/${f.file}`))}>
                  {f.file}{f.line ? `:${f.line}` : ''} <ExternalLink size={11} />
                </button>
              ) : null}
            </div>
          ))}
          <div className="rv-meta muted">
            {r.files.length} файл(ов): {r.files.slice(0, 4).join(', ')}{r.files.length > 4 ? '…' : ''}
            {r.costUsd != null ? ` · $${r.costUsd.toFixed(2)}` : ''}
            {r.finishedAt ? ` · ${Math.max(1, Math.round((r.finishedAt - r.startedAt) / 1000))} с` : ''}
          </div>
          <div className="rv-actions">
            {r.findings.length && r.status !== 'running' ? (
              <button className="btn primary" disabled={busy || r.sentToAgent} onClick={fix}
                title={busy ? 'Агент сейчас работает. Отправь, когда закончит' : 'Отправить находки агенту этой вкладки как следующую задачу'}>
                <Wrench size={13} /> {r.sentToAgent ? 'Отправлено агенту' : 'Исправить'}
              </button>
            ) : null}
            <button className="btn ghost" title="Убрать из списка" onClick={() => run(api.review.dismiss(r.id))}><Trash2 size={13} /></button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function ReviewPanel({ tab }: { tab: TabInfo }) {
  const reviews = useUi((s) => s.reviews).filter((r) => r.tabId === tab.id);
  const autoReview = useUi((s) => s.app?.settings.autoReview ?? true);
  const running = reviews.some((r) => r.status === 'running');
  const close = () => { set({ reviewOpen: false }); focusTerm(tab.id); };
  const runNow = async () => {
    const reason = (await run(api.review.run(tab.id))) as string | null | undefined;
    if (reason) toast(reason);
  };
  return (
    <aside className="changes review" aria-label="Автопроверка">
      <div className="ch-head">
        <ShieldCheck size={13} />
        <span className="ch-branch">Автопроверка</span>
        <button className="btn ghost rv-run" disabled={running} onClick={runNow} title="Проверить изменения, которые ещё не проверены"><Play size={12} /> Проверить</button>
        <button className="icon-btn" title="Закрыть панель" onClick={close}><X size={14} /></button>
      </div>
      {!autoReview ? (
        <div className="rv-note">Автопроверка выключена в настройках. Можно запустить проверку вручную.</div>
      ) : null}
      {reviews.length ? (
        <div className="rv-list">
          {reviews.map((r, i) => <ReviewCard key={r.id} r={r} tab={tab} first={i === 0} />)}
        </div>
      ) : (
        <div className="ch-empty">
          Когда агент закончит задачу и что-то изменит, отдельный агент-ревьюер проверит изменения: что может сломаться, дыры в доступе, деньги, данные.
          Он только читает код и ничего не меняет. Одна проверка стоит примерно $0,05–0,10.
        </div>
      )}
    </aside>
  );
}
