import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, X, ExternalLink, Undo2, GitMerge, Trash2, GitPullRequest, GitBranch } from 'lucide-react';
import { api, type GitChanges, type GitFile, type TabInfo } from '../lib/api';
import { run, set, toast } from '../lib/store';
import { focusTerm } from '../lib/terminals';
import { Diff } from './Diff';

const STATUS_MARK: Record<GitFile['status'], { t: string; label: string }> = {
  modified: { t: 'M', label: 'изменён' },
  added: { t: 'A', label: 'добавлен' },
  new: { t: 'N', label: 'новый, не в git' },
  deleted: { t: 'D', label: 'удалён' },
  renamed: { t: 'R', label: 'переименован' },
};

const split = (p: string) => { const i = p.lastIndexOf('/'); return i < 0 ? ['', p] : [p.slice(0, i + 1), p.slice(i + 1)]; };

export function setChangesCount(tabId: string, n: number) {
  set((s) => (s.changesCount[tabId] === n ? {} : { changesCount: { ...s.changesCount, [tabId]: n } }));
}

export function ChangesPanel({ tab }: { tab: TabInfo }) {
  const [data, setData] = useState<GitChanges | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [diff, setDiff] = useState<string | null>(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const d = (await api.git.changes(tab.cwd)) as GitChanges;
      setData(d);
      setChangesCount(tab.id, d.files.length);
    } catch (e: any) { toast(String(e?.message ?? e), true); }
  }, [tab.cwd, tab.id]);

  // Refresh when the agent changes state and every few seconds while open.
  useEffect(() => { load(); }, [load, tab.status]);
  useEffect(() => { const t = setInterval(load, 4000); return () => clearInterval(t); }, [load]);

  const file = data?.files.find((f) => f.path === sel) ?? null;
  const fileKey = file ? `${file.path}|${file.xy}|${file.added}|${file.removed}` : '';
  useEffect(() => {
    if (!file || !data?.root) { setDiff(null); return; }
    let live = true;
    (api.git.diff(data.root, file) as Promise<string>).then((t) => { if (live) setDiff(t); }).catch((e) => live && setDiff(`Не получилось показать дифф: ${e.message}`));
    return () => { live = false; };
  }, [fileKey, data?.root]);
  useEffect(() => { if (sel && data && !data.files.some((f) => f.path === sel)) setSel(null); }, [data, sel]);

  const act = async (p: Promise<unknown>, ok?: string) => {
    setBusy(true);
    const r = await run(p);
    setBusy(false);
    if (typeof r === 'string' && r) toast(r);
    else if (ok && r !== undefined && r !== null && r !== false) toast(ok);
    await load();
    return r;
  };

  const close = () => { set({ changesOpen: false }); focusTerm(tab.id); };
  const totals = data?.files.reduce((s, f) => [s[0] + f.added, s[1] + f.removed], [0, 0]) ?? [0, 0];
  const wt = data?.worktree;

  return (
    <aside className="changes" aria-label="Изменения">
      <div className="ch-head">
        <GitBranch size={13} />
        <span className="ch-branch" title={data?.root ?? ''}>{data?.branch ?? (data?.isRepo === false ? 'не git' : '…')}</span>
        {data?.files.length ? <span className="ch-sum"><b className="plus">+{totals[0]}</b> <b className="minus">−{totals[1]}</b></span> : null}
        <button className="icon-btn" title="Обновить" onClick={load}><RefreshCw size={13} /></button>
        <button className="icon-btn" title="Закрыть панель (⌘⇧D)" onClick={close}><X size={14} /></button>
      </div>

      {wt ? (
        <div className="ch-wt">
          <div className="muted">Отдельный worktree. Ветка «{wt.branch}» от «{wt.baseBranch ?? 'main'}».</div>
          <div className="ch-wt-actions">
            <button className="btn" disabled={busy} onClick={() => act(api.git.merge(data!.root))}><GitMerge size={13} /> Влить в {wt.baseBranch ?? 'main'}</button>
            <button className="btn ghost" disabled={busy} onClick={() => {
              api.tabs.paste(tab.id, `Запушь ветку ${wt.branch} и открой pull request в ${wt.baseBranch ?? 'main'} с понятным описанием изменений.`);
              focusTerm(tab.id);
            }} title="Вставит просьбу в промпт агента, отправишь сам"><GitPullRequest size={13} /> Попросить PR</button>
            <button className="btn ghost danger" disabled={busy} onClick={() => act(api.git.removeWorktree(tab.id, data!.root), 'Worktree удалён')}><Trash2 size={13} /> Удалить worktree</button>
          </div>
        </div>
      ) : null}

      {data && !data.isRepo ? (
        <div className="ch-empty">Эта папка не под git, поэтому изменения агента здесь не видны.</div>
      ) : data && !data.files.length ? (
        <div className="ch-empty">Незакоммиченных изменений нет.</div>
      ) : (
        <div className="ch-files" role="listbox" aria-label="Изменённые файлы">
          {data?.files.map((f) => {
            const [dir, name] = split(f.path);
            const m = STATUS_MARK[f.status];
            return (
              <div key={f.path} role="option" aria-selected={f.path === sel} className={`ch-file${f.path === sel ? ' on' : ''}`}
                onClick={() => setSel(f.path === sel ? null : f.path)} title={`${f.path} — ${m.label}${f.from ? ` (было ${f.from})` : ''}`}>
                <span className={`ch-st ${f.status}`}>{m.t}</span>
                <span className="ch-name"><span className="ch-dir">{dir}</span>{name}</span>
                <span className="ch-n">{f.added ? <b className="plus">+{f.added}</b> : null}{f.removed ? <b className="minus"> −{f.removed}</b> : null}</span>
                <span className="ch-acts">
                  {f.status !== 'deleted' ? (
                    <button className="icon-btn" title="Открыть файл" onClick={(e) => { e.stopPropagation(); run(api.open(`${data.root}/${f.path}`)); }}><ExternalLink size={12} /></button>
                  ) : null}
                  <button className="icon-btn" title="Откатить файл" disabled={busy} onClick={(e) => { e.stopPropagation(); act(api.git.revert(data.root, f)); }}><Undo2 size={12} /></button>
                </span>
              </div>
            );
          })}
        </div>
      )}

      {file ? <div className="ch-diff">{diff == null ? <div className="diff-empty">Загружаю…</div> : <Diff text={diff} />}</div> : null}

      {data?.files.length ? (
        <form className="ch-commit" onSubmit={async (e) => {
          e.preventDefault();
          const r = await act(api.git.commit(data.root, msg), 'Закоммичено');
          if (r !== undefined) setMsg('');
        }}>
          <input className="input" placeholder="Сообщение коммита" value={msg} onChange={(e) => setMsg(e.target.value)} />
          <button className="btn primary" disabled={busy || !msg.trim()}>Закоммитить всё</button>
        </form>
      ) : null}
    </aside>
  );
}
