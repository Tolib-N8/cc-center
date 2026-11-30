import { useEffect, useMemo, useRef, useState } from 'react';
import { Play, FolderOpen, RefreshCw } from 'lucide-react';
import { api, type SessionMeta, type SearchHit, type TranscriptItem } from '../lib/api';
import { useUi, openTab, run } from '../lib/store';
import { fmtAgo, fmtTokens, baseName, shortPath } from '../lib/format';

const short = (m: string) => m.replace(/^claude-/, '').replace(/-\d{8}$/, '');
const mainModel = (s: SessionMeta) => Object.entries(s.models).sort((a, b) => b[1] - a[1])[0]?.[0];

function highlight(text: string, q: string) {
  if (!q) return text;
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return text;
  return <>{text.slice(0, i)}<mark>{text.slice(i, i + q.length)}</mark>{text.slice(i + q.length)}</>;
}

export function SessionsView() {
  const app = useUi((s) => s.app);
  const accounts = useUi((s) => s.accounts);
  const [all, setAll] = useState<SessionMeta[] | null>(null);
  const [q, setQ] = useState('');
  const [project, setProject] = useState('');
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [sel, setSel] = useState<string | null>(null);
  const [items, setItems] = useState<TranscriptItem[] | null>(null);
  const [presetId, setPresetId] = useState('');
  const searchSeq = useRef(0);

  const load = () => run(api.sessions.list() as Promise<SessionMeta[]>).then((r) => r && setAll(r));
  useEffect(() => { load(); }, []);

  // Full-text search across transcripts, debounced.
  useEffect(() => {
    if (q.trim().length < 2) { setHits(null); return; }
    const seq = ++searchSeq.current;
    const t = setTimeout(async () => {
      setSearching(true);
      const r = (await run(api.sessions.search(q.trim()) as Promise<SearchHit[]>)) ?? [];
      if (seq === searchSeq.current) { setHits(r); setSearching(false); }
    }, 300);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    setItems(null);
    if (sel) api.sessions.transcript(sel).then((r: any) => setItems(r));
  }, [sel]);

  const projects = useMemo(() => [...new Set((all ?? []).map((s) => s.project).filter(Boolean))].sort(), [all]);
  const list = useMemo(() => {
    let l = all ?? [];
    if (project) l = l.filter((s) => s.project === project);
    if (hits) {
      const order = new Map(hits.map((h, i) => [h.sessionId, i]));
      const titleHits = l.filter((s) => !order.has(s.sessionId) && s.title.toLowerCase().includes(q.toLowerCase()));
      l = [...l.filter((s) => order.has(s.sessionId)), ...titleHits];
    }
    return l.slice(0, 400);
  }, [all, project, hits, q]);
  const snip = useMemo(() => new Map((hits ?? []).map((h) => [h.sessionId, h.snippet])), [hits]);
  const cur = all?.find((s) => s.sessionId === sel) ?? null;
  const accountOf = (uuid: string | null) => accounts?.accounts.find((a) => a.uuid === uuid)?.name ?? null;

  return (
    <div className="split">
      <div className="list-pane">
        <div className="list-tools">
          <input className="input" placeholder="Поиск по тексту всех сессий" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
          <div style={{ display: 'flex', gap: 8 }}>
            <select style={{ flex: 1, minWidth: 0 }} value={project} onChange={(e) => setProject(e.target.value)}>
              <option value="">Все проекты</option>
              {projects.map((p) => <option key={p} value={p}>{baseName(p)} ({shortPath(p)})</option>)}
            </select>
            <button className="btn" title="Перечитать сессии" onClick={load}><RefreshCw size={13} /></button>
          </div>
          <div className="muted" style={{ fontSize: 12 }}>
            {all == null ? 'Читаю сессии…' : searching ? 'Ищу…' : `Найдено: ${list.length}${all.length > list.length ? ` из ${all.length}` : ''}`}
          </div>
        </div>
        <div className="list">
          {list.map((s) => (
            <div key={s.sessionId} className={`sess${s.sessionId === sel ? ' on' : ''}`} onClick={() => setSel(s.sessionId)}>
              <div className="s-title">{highlight(s.title, q)}</div>
              <div className="s-meta">
                <span>{baseName(s.project)}</span>
                {s.gitBranch ? <span>⑂ {s.gitBranch}</span> : null}
                <span>{fmtAgo(s.updatedAt)}</span>
                {mainModel(s) ? <span>{short(mainModel(s)!)}</span> : null}
                <span>{s.userMessages} сообщ.</span>
              </div>
              {snip.get(s.sessionId) ? <div className="s-snip">{highlight(snip.get(s.sessionId)!, q)}</div> : null}
            </div>
          ))}
          {all && !list.length ? <div className="empty"><p>Ничего не найдено. Попробуй другие слова или сбрось фильтр проекта.</p></div> : null}
        </div>
      </div>

      <div className="detail">
        {cur ? (
          <>
            <div className="detail-head">
              <h2>{cur.title}</h2>
              <div className="meta">
                <span title={cur.project}>{shortPath(cur.project)}</span>
                {cur.gitBranch ? <span>⑂ {cur.gitBranch}</span> : null}
                <span>{new Date(cur.startedAt).toLocaleString('ru-RU')}</span>
                <span>{Object.keys(cur.models).map(short).join(', ')}</span>
                <span>{fmtTokens(cur.tokens.input + cur.tokens.output + cur.tokens.cacheWrite)} токенов, ещё {fmtTokens(cur.tokens.cacheRead)} из кэша</span>
                {accountOf(cur.accountUuid) ? <span>аккаунт «{accountOf(cur.accountUuid)}»</span> : null}
              </div>
              <div className="actions">
                <select value={presetId || app?.settings.defaultPresetId} onChange={(e) => setPresetId(e.target.value)} title="Пресет для продолжения">
                  {app?.presets.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
                <button className="btn primary" onClick={() => openTab({ cwd: cur.project, resumeSessionId: cur.sessionId, presetId: presetId || undefined, title: baseName(cur.project) })}>
                  <Play size={13} /> Продолжить во вкладке
                </button>
                <button className="btn ghost" onClick={() => api.reveal(cur.file)}><FolderOpen size={13} /> Файл сессии</button>
              </div>
            </div>
            <div className="transcript">
              {items == null ? <p className="muted">Загружаю…</p> : items.map((m, i) => (
                m.role === 'tool'
                  ? <div key={i} className="msg tool">↳ {m.text}</div>
                  : <div key={i} className={`msg ${m.role}`}>
                      <div className="who">{m.role === 'user' ? 'Ты' : 'Claude'}{m.at ? `, ${new Date(m.at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}` : ''}</div>
                      <div className="body">{m.text.length > 6000 ? m.text.slice(0, 6000) + '…' : m.text}</div>
                    </div>
              ))}
            </div>
          </>
        ) : (
          <div className="empty"><div className="empty-inner"><h1>Выбери сессию</h1><p>Здесь видна вся переписка. Любую сессию можно продолжить в новой вкладке с другим пресетом или моделью.</p></div></div>
        )}
      </div>
    </div>
  );
}
