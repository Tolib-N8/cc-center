// Shared pieces of the team screen: roles, phases, tasks, review rows.
import { api, type TeamBoard, type TeamTask, type TeamReview, type TeamRole, type ToolCat } from '../../lib/api';

export const ROLE: Record<TeamRole, { label: string; short: string; cls: string }> = {
  architect: { label: 'Архитектор', short: 'Арх', cls: 'r-architect' },
  developer: { label: 'Разработчик', short: 'Dev', cls: 'r-developer' },
  designer: { label: 'Дизайнер', short: 'Диз', cls: 'r-designer' },
  qa: { label: 'QA', short: 'QA', cls: 'r-qa' },
  reviewer: { label: 'Ревьюер', short: 'Ревью', cls: 'r-reviewer' },
  security: { label: 'Безопасность', short: 'Sec', cls: 'r-security' },
};

export function roleOfType(type: string | null | undefined): TeamRole | null {
  const t = (type ?? '').split(':').pop() ?? '';
  const r = t.match(/^team-(\w+)$/)?.[1] as TeamRole | undefined;
  return r && ROLE[r] ? r : null;
}
export const roleLabel = (type: string | null | undefined) => {
  const r = roleOfType(type);
  return r ? ROLE[r].label : (type ?? '').split(':').pop() || 'агент';
};
export const roleClass = (role: TeamRole | null) => (role ? ROLE[role].cls : 'r-other');

// Tool categories: colour comes from the chart series tokens, always with a label/legend.
// Validated (dataviz validate_palette, all pairs, dark + light): teal / blue / orange.
// Web calls are rare and fold into the neutral "other" (orange vs amber failed the check).
export const CAT: Record<ToolCat, { label: string; color: string }> = {
  read: { label: 'чтение', color: 'var(--s3)' },
  edit: { label: 'правка', color: 'var(--s1)' },
  run: { label: 'команда', color: 'var(--s2)' },
  web: { label: 'сеть', color: 'var(--s-other)' },
  other: { label: 'прочее', color: 'var(--s-other)' },
};
export const LEGEND_CATS: ToolCat[] = ['read', 'edit', 'run', 'other'];

export const dur = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} с`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} мин ${s % 60 ? `${s % 60} с` : ''}`.trim() : `${Math.floor(m / 60)} ч ${m % 60} мин`;
};
export const hhmmss = (t: number) => new Date(t).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export function Phases({ b }: { b: TeamBoard }) {
  return (
    <ol className="tm-phases" aria-label="Фазы работы команды">
      {b.phases.map((p, i) => {
        // Steps the flow skipped: no architect (size S) or no fix rounds.
        const skipped = i < b.phase && ((i === 0 && !b.hasPlan) || (i === 4 && !b.tasks.some((t) => t.kind === 'fix')));
        const cls = skipped ? 'skip' : i < b.phase ? 'past' : i === b.phase ? 'now' : '';
        return <li key={p} className={cls} title={skipped ? 'пропущено' : undefined} aria-current={i === b.phase ? 'step' : undefined}>{p}</li>;
      })}
    </ol>
  );
}

const TASK_STATUS: Record<TeamTask['status'], string> = { todo: 'ждёт', running: 'в работе', done: 'сделана', merged: 'влита' };

export function Tasks({ tasks }: { tasks: TeamTask[] }) {
  const waves = new Map<string, TeamTask[]>();
  for (const t of tasks) {
    const key = t.kind === 'fix' ? 'Исправления' : t.wave != null ? `Волна ${t.wave}` : 'Задачи';
    waves.set(key, [...(waves.get(key) ?? []), t]);
  }
  return (
    <>
      {[...waves].map(([wave, list]) => (
        <div key={wave} className="tm-wave">
          <div className="tm-wave-title">{wave}{list.length > 1 && wave.startsWith('Волна') ? ' · параллельно' : ''}</div>
          {list.map((t) => (
            <div key={t.id} className={`tm-row ${t.status}`} title={t.depends ? `Зависит от: ${t.depends}` : undefined}>
              <span className="tm-task-id">{t.id}</span>
              <span className="tm-row-title">{t.title}</span>
              <span className={`tm-pill ${t.status}`}>{TASK_STATUS[t.status]}</span>
            </div>
          ))}
        </div>
      ))}
    </>
  );
}

const REVIEW_LABEL: Record<TeamReview['role'], string> = { reviewer: 'Ревью', qa: 'Тесты', security: 'Безопасность', designer: 'Дизайн' };

export function Reviews({ reviews }: { reviews: TeamReview[] }) {
  return (
    <>
      {reviews.map((r) => (
        <button key={r.role} className="tm-review" onClick={() => api.open(r.file)} title="Открыть находки">
          <span className="tm-review-role">{REVIEW_LABEL[r.role]}</span>
          <span className="muted">раунд {r.round}</span>
          <span className={`sev b${r.blocker ? ' on' : ''}`}>{r.blocker} blocker</span>
          <span className={`sev m${r.major ? ' on' : ''}`}>{r.major} major</span>
          <span className="sev n">{r.minor} minor</span>
        </button>
      ))}
    </>
  );
}
