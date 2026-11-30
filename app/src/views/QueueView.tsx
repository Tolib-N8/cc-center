import { Play, Trash2, Plus, SquareTerminal } from 'lucide-react';
import { useUi, set, run } from '../lib/store';
import { api, type QueueItem } from '../lib/api';
import { shortPath } from '../lib/format';

const whenText = (q: QueueItem) => {
  if (q.when === 'free') return 'когда у аккаунта будет запас';
  const d = new Date(q.when);
  const sameDay = d.toDateString() === new Date().toDateString();
  return `${sameDay ? 'сегодня' : d.toLocaleDateString('ru-RU', { weekday: 'short', day: 'numeric', month: 'short' })} в ${d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`;
};

function Row({ q }: { q: QueueItem }) {
  const tabs = useUi((s) => s.tabs);
  const tab = q.tabId ? tabs.find((t) => t.id === q.tabId) : null;
  return (
    <div className={`q-row ${q.status}`}>
      <div className="q-main">
        <div className="q-prompt">{q.prompt}</div>
        <div className="q-meta">
          <span title={q.cwd}>{q.title} · {shortPath(q.cwd)}</span>
          {q.status === 'waiting' ? <span>запуск: {whenText(q)}</span> : null}
          {q.status === 'started' ? <span>запущена {new Date(q.startedAt!).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}</span> : null}
          {q.status === 'failed' ? <span className="q-err">не запустилась: {q.error}</span> : null}
        </div>
      </div>
      <div className="q-actions">
        {q.status === 'waiting' ? <button className="btn" onClick={() => run(api.queue.runNow(q.id), 'Запущено')}><Play size={13} /> Запустить сейчас</button> : null}
        {tab ? <button className="btn ghost" onClick={() => set({ view: 'agents', activeTab: tab.id })}><SquareTerminal size={13} /> Открыть вкладку</button> : null}
        <button className="btn ghost" aria-label="Убрать из очереди" title={q.status === 'waiting' ? 'Убрать из очереди' : 'Убрать из списка'} onClick={() => run(api.queue.remove(q.id))}><Trash2 size={13} /></button>
      </div>
    </div>
  );
}

export function QueueView() {
  const queue = useUi((s) => s.queue);
  const parallel = useUi((s) => s.app?.settings.queueParallel ?? 1);
  const waiting = queue.filter((q) => q.status === 'waiting');
  const done = queue.filter((q) => q.status !== 'waiting').sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0));
  return (
    <div className="page">
      <h1>Очередь задач</h1>
      <p className="sub">
        Задачи запускаются новыми вкладками сами: когда у аккаунта появится запас или в заданное время. Одновременно работают до {parallel},
        пока задачи ждут, Mac не уснёт.
      </p>
      <button className="btn primary" onClick={() => set({ newTabOpen: true, newTabCwd: null })}><Plus size={14} /> Добавить задачу</button>

      <h2>Ждут запуска</h2>
      {waiting.length ? waiting.map((q) => <Row key={q.id} q={q} />) : (
        <p className="hint">Пусто. В окне новой вкладки напиши задачу и выбери «Когда будет лимит» или время, например ночью.</p>
      )}

      {done.length ? (
        <>
          <h2>Запущенные</h2>
          {done.slice(0, 30).map((q) => <Row key={q.id} q={q} />)}
        </>
      ) : null}
    </div>
  );
}
