// Shared pieces of the team screen: roles, phases, tasks, review rows.
import { Flag } from 'lucide-react';
import { api, type TeamBoard, type TeamTask, type TeamReview, type TeamRole, type ToolCat } from '../../lib/api';
import { ROLE_LABEL, phaseShort, reviewLabel } from '../../lib/teamLabels.ts';

export const ROLE: Record<TeamRole, { label: string; short: string; cls: string }> = {
  architect: { label: ROLE_LABEL.architect, short: 'Арх', cls: 'r-architect' },
  developer: { label: ROLE_LABEL.developer, short: 'Dev', cls: 'r-developer' },
  designer: { label: ROLE_LABEL.designer, short: 'Диз', cls: 'r-designer' },
  qa: { label: ROLE_LABEL.qa, short: 'QA', cls: 'r-qa' },
  reviewer: { label: ROLE_LABEL.reviewer, short: 'Ревью', cls: 'r-reviewer' },
  security: { label: ROLE_LABEL.security, short: 'Sec', cls: 'r-security' },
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

// `asking`: the decision banner is shown, so a current checkpoint step gets the attention style.
export function Phases({ b, asking = false }: { b: TeamBoard; asking?: boolean }) {
  return (
    <ol className={`tm-phases${b.cancelled ? ' cancelled' : ''}`} aria-label="Фазы работы команды">
      {b.phases.map((p, i) => {
        const checkpoint = b.checkpoints.includes(i);
        const skipped = i < b.phase && b.skipped.includes(i);
        const now = i === b.phase;
        const ask = asking && now && checkpoint;
        const cls = [skipped ? 'skip' : i < b.phase ? 'past' : now ? 'now' : '', ask ? 'ask' : ''].filter(Boolean).join(' ');
        const state = skipped ? 'пропущено' : now ? 'сейчас' : i < b.phase ? 'пройдено' : '';
        const aria = [state, checkpoint ? 'контрольная точка' : '', ask ? 'ждёт твоего решения' : ''].filter(Boolean).join(', ');
        return (
          <li key={p} className={cls || undefined} title={p} aria-label={aria ? `${p} — ${aria}` : p} aria-current={now ? 'step' : undefined}>
            {checkpoint ? <Flag className="ph-flag" size={11} strokeWidth={2} aria-hidden fill={ask ? 'currentColor' : 'none'} /> : null}
            <span className="ph-name">{phaseShort(p)}</span>
            {checkpoint ? <span className="sr-only">контрольная точка: решение за тобой</span> : null}
            {skipped ? <span className="sr-only">пропущено</span> : null}
            {ask ? <span className="sr-only">ждёт твоего решения</span> : null}
          </li>
        );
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

export function Reviews({ reviews }: { reviews: TeamReview[] }) {
  return (
    <>
      {reviews.map((r) => (
        <button key={r.label} className="tm-review" onClick={() => api.open(r.file)} title="Открыть находки">
          <span className="tm-review-role">{reviewLabel(r)}</span>
          <span className="muted">раунд {r.round}</span>
          <span className={`sev b${r.blocker ? ' on' : ''}`}>{r.blocker} blocker</span>
          <span className={`sev m${r.major ? ' on' : ''}`}>{r.major} major</span>
          <span className="sev n">{r.minor} minor</span>
        </button>
      ))}
    </>
  );
}
