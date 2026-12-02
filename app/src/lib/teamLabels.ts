// Pure labels of the team screen (no api/window/JSX), so node:test can import it.
import type { SubAgentInfo, TeamBoard, TeamReview, TeamRole, TeamRunSummary } from '../../electron/shared.ts';

export const ROLE_LABEL: Record<TeamRole, string> = {
  architect: 'Архитектор', designer: 'Дизайнер', developer: 'Разработчик', qa: 'QA', reviewer: 'Ревьюер', security: 'Безопасность',
};

type AgentLike = Pick<SubAgentInfo, 'role' | 'type' | 'profile' | 'level'>;

// "Разработчик · frontend · senior": the profile is dropped when it repeats the role, missing parts are skipped.
export function agentLabel(a: AgentLike): string {
  const base = a.role ? ROLE_LABEL[a.role] : ((a.type ?? '').split(':').pop() || 'агент');
  const profile = a.profile?.trim();
  const same = !profile || profile.toLowerCase() === base.toLowerCase() || (a.role != null && profile.toLowerCase() === a.role);
  return [base, same ? null : profile, a.level].filter(Boolean).join(' · ');
}

export const phaseShort = (name: string) => (name === 'Согласование плана' ? 'Согласование' : name);

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n).trimEnd()}…` : s);

type RunLike = Pick<TeamRunSummary, 'slug' | 'title' | 'phase' | 'done' | 'cancelled' | 'running'>;

export function runOptionLabel(r: RunLike): string {
  const title = r.title?.trim() ? clip(r.title.trim(), 40) : `/team${r.slug ? ` · ${r.slug}` : ''}`;
  if (r.cancelled) return `${title} — отменено`;
  if (r.done) return `${title} — готово`;
  const phase = r.phase ? phaseShort(r.phase) : '';
  if (r.running > 0) return `● ${title}${phase ? ` — ${phase}` : ''}`;
  return phase ? `${title} — ${phase}` : title;
}

type BoardLike = Pick<TeamBoard, 'phase' | 'dir' | 'hasPlan' | 'hasReport' | 'designFile'>;

export function checkpointAction(b: BoardLike): { label: string; file: string } | null {
  if (b.phase === 3 && b.hasPlan) return { label: 'Открыть план', file: `${b.dir}/plan.md` };
  if (b.phase === 4 && b.designFile) return { label: 'Открыть дизайн', file: b.designFile };
  if (b.phase === 8 && b.hasReport) return { label: 'Открыть отчёт', file: `${b.dir}/report.md` };
  return null;
}

export function reviewLabel(r: Pick<TeamReview, 'role' | 'label'>): string {
  const m = /^reviewer-(.+)$/.exec(r.label);
  if (m) return `Ревью · ${m[1]}`;
  if (r.label === 'qa') return 'Тесты';
  if (r.label === 'security') return 'Безопасность';
  if (r.label === 'designer') return 'Дизайн';
  return r.label;
}
