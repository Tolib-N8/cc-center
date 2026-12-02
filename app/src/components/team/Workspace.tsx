// Workspace strip "Рабочие файлы": staffing, discussion notes, design mock-ups and run files.
import { useEffect, useRef, useState } from 'react';
import { ChevronRight, ExternalLink, FileText } from 'lucide-react';
import { api, type TeamBoard, type TeamRole, type TeamStaffRow } from '../../lib/api';
import { ROLE_LABEL } from '../../lib/teamLabels.ts';
import { ROLE } from './parts';

type Cached = string | null | 'loading'; // data URL | failed | requested

const plural = (n: number, one: string, few: string, many: string) => {
  const m10 = n % 10, m100 = n % 100;
  return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many;
};

const ROLE_WORDS: [RegExp, TeamRole][] = [
  [/architect|архитектор/, 'architect'], [/designer|дизайнер/, 'designer'], [/developer|разработчик/, 'developer'],
  [/\bqa\b|тестиров/, 'qa'], [/reviewer|ревьюер|ревью/, 'reviewer'], [/security|безопасност/, 'security'],
];
// The first role word in the free-form text decides the chip.
export function staffRole(text: string): TeamRole | null {
  const t = text.toLowerCase();
  let best: { at: number; role: TeamRole } | null = null;
  for (const [re, role] of ROLE_WORDS) {
    const at = t.search(re);
    if (at >= 0 && (!best || at < best.at)) best = { at, role };
  }
  return best?.role ?? null;
}
const RoleChip = ({ role, text }: { role: TeamRole | null; text?: string }) => (
  <span className={`tm-role ${role ? ROLE[role].cls : 'r-other'}`}>{role ? ROLE_LABEL[role] : text || 'роль'}</span>
);

const noteRole = (t: string) => { const r = staffRole(t); return r ? ROLE_LABEL[r] : t; };
const countOf = (c: string) => { const n = parseInt(c, 10); return Number.isFinite(n) && n > 0 ? n : 1; };

function summaryOf(b: TeamBoard): string {
  const parts: string[] = [];
  if (b.staffing.length) parts.push(`Состав: ${b.staffing.reduce((s, r) => s + countOf(r.count), 0)}`);
  if (b.discussion.length || b.discussionLog) {
    const n = b.discussion.length;
    let s = `Обсуждение: ${n} ${plural(n, 'участник', 'участника', 'участников')}`;
    const d = b.discussionLog;
    if (d) s += `, принято ${d.accepted} / отклонено ${d.rejected}${d.open > 0 ? ` / открыто ${d.open}` : ''}`;
    parts.push(s);
  }
  if (b.designImages.length) parts.push(`Дизайн: ${b.designImages.length} ${plural(b.designImages.length, 'макет', 'макета', 'макетов')}`);
  else if (b.designFile) parts.push('Дизайн: design.md');
  return parts.join(' · ');
}

function Sec({ title, count, children }: { title: string; count?: number; children: React.ReactNode }) {
  return (
    <details className="ws-sec" open>
      <summary className="ws-sec-head"><ChevronRight size={12} className="ws-chev" aria-hidden />{title}{count ? ` · ${count}` : ''}</summary>
      {children}
    </details>
  );
}

const FileLink = ({ label, path }: { label: string; path: string }) => (
  <button className="ws-file" onClick={() => api.open(path)}><FileText size={12} aria-hidden /> {label}</button>
);

function StaffRow({ r }: { r: TeamStaffRow }) {
  const role = staffRole(r.role);
  const profile = r.profile && r.profile.toLowerCase() !== r.role.toLowerCase() && r.profile.toLowerCase() !== role ? r.profile : '';
  const label = [profile, r.level].filter(Boolean).join(' · ');
  const n = countOf(r.count);
  return (
    <div className="ws-row">
      <div className="ws-line">
        <RoleChip role={role} text={r.role} />
        {label ? <span className="ws-main">{label}</span> : null}
        {n > 1 ? <span className="ws-count">×{n}</span> : null}
        {r.task ? <span className="tm-task-id ws-task">{r.task}</span> : null}
      </div>
      {r.why ? <div className="ws-why">{r.why}</div> : null}
    </div>
  );
}

export function Workspace({ tabId, board }: { tabId: string; board: TeamBoard }) {
  const slug = board.slug;
  const key = `${tabId}/${slug}`;
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const open = toggled[key] ?? board.phase <= 4;

  // Design images: data URLs cached outside the polled state, one request at a time.
  const cache = useRef<Map<string, Cached>>(new Map());
  const gen = useRef(0);
  const busy = useRef(false);
  const namesRef = useRef<string[]>([]);
  const [, bump] = useState(0);
  const names = open ? board.designImages : [];
  const namesKey = names.join('\n');

  // Run switch (or unmount): drop the cache, invalidate in-flight loops.
  useEffect(() => {
    return () => { cache.current = new Map(); gen.current++; busy.current = false; };
  }, [tabId, slug]);

  useEffect(() => {
    // The loop reads the latest wanted names, so images that appear mid-load are fetched afterwards.
    namesRef.current = names;
    if (busy.current) return;
    const g = gen.current;
    const todo = () => namesRef.current.find((n) => !cache.current.has(`${slug}/${n}`));
    if (todo() === undefined) return;
    busy.current = true;
    (async () => {
      let n: string | undefined;
      while (g === gen.current && (n = todo()) !== undefined) {
        const k = `${slug}/${n}`;
        cache.current.set(k, 'loading'); bump((c) => c + 1);
        let v: string | null = null;
        try { const r = await api.team.image(tabId, slug, n); v = typeof r === 'string' && r.startsWith('data:image/') ? r : null; } catch { v = null; }
        if (g !== gen.current) return;
        cache.current.set(k, v); bump((c) => c + 1);
      }
      if (g === gen.current) busy.current = false;
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId, slug, namesKey]);

  const files = [
    board.stateFile ? { label: 'state.md', path: board.stateFile } : null,
    board.staffingFile ? { label: 'staffing.md', path: board.staffingFile } : null,
    board.profileFile ? { label: 'project-profile.md', path: board.profileFile } : null,
  ].filter((f): f is { label: string; path: string } => f != null);
  const hasDesign = board.designFile != null || board.designImages.length > 0;
  const hasDiscussion = board.discussion.length > 0 || board.discussionLog != null;
  if (!board.staffing.length && !hasDiscussion && !hasDesign && !files.length) return null;

  const sum = summaryOf(board);
  const d = board.discussionLog;
  return (
    <section className="ws" aria-label="Рабочие файлы">
      <button className="ws-toggle" aria-expanded={open} onClick={() => setToggled((t) => ({ ...t, [key]: !open }))}>
        <ChevronRight size={12} className={`ws-chev${open ? ' open' : ''}`} aria-hidden />
        <span className="ws-title">Рабочие файлы</span>
        {sum ? <span className={`ws-sum${open ? ' open' : ''}`} title={sum}>{sum}</span> : null}
      </button>
      {open ? (
        <div className="ws-grid">
          {board.staffing.length ? (
            <Sec title="Состав команды" count={board.staffing.length}>
              {board.staffing.map((r, i) => <StaffRow key={i} r={r} />)}
            </Sec>
          ) : null}
          {hasDiscussion ? (
            <Sec title="Обсуждение" count={board.discussion.length}>
              {board.discussion.map((n) => (
                <button key={n.file} className="ws-row ws-link" onClick={() => api.open(n.file)} aria-label={`Открыть заметки: ${noteRole(n.role)}`}>
                  <span className="ws-line">
                    <RoleChip role={staffRole(n.role)} text={n.role} />
                    <span className="ws-main">{n.points} {plural(n.points, 'замечание', 'замечания', 'замечаний')}</span>
                    <ExternalLink size={12} className="ws-ext" aria-hidden />
                  </span>
                </button>
              ))}
              {d ? <div className="ws-foot">Итог: принято {d.accepted} · отклонено {d.rejected}{d.open > 0 ? ` · открыто ${d.open}` : ''}</div> : null}
            </Sec>
          ) : null}
          {hasDesign ? (
            <Sec title="Дизайн" count={board.designImages.length}>
              {board.designFile ? <FileLink label="design.md" path={board.designFile} /> : null}
              {board.designImages.length ? (
                <div className="ws-thumbs">
                  {board.designImages.map((name) => {
                    const v = cache.current.get(`${slug}/${name}`);
                    return (
                      <div key={name} className="ws-thumbcell">
                        <button className="ws-thumb" aria-label={`Открыть макет ${name}`} onClick={() => api.team.openImage(tabId, slug, name)}>
                          {typeof v === 'string' && v !== 'loading' ? <img src={v} alt={name} />
                            : v === null ? <span className="ws-thumb-note">не удалось загрузить</span>
                            : <span className="ws-thumb-note">загрузка…</span>}
                        </button>
                        <div className="ws-cap" title={name}>{name}</div>
                      </div>
                    );
                  })}
                </div>
              ) : null}
            </Sec>
          ) : null}
          {files.length ? (
            <Sec title="Файлы">
              {files.map((f) => <FileLink key={f.label} label={f.label} path={f.path} />)}
            </Sec>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
