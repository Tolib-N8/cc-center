// Reads the /team workflow's shared workspace (.team/<slug>/) into a board:
// tasks with waves and status, review rounds with severity counts, and the phase.
// Pure apart from reading files, so it is unit-tested directly. Every read goes through the
// hardened helpers of teamFiles.ts: the workspace is written by agents and is untrusted.
import path from 'node:path';
import {
  CAPS, countPoints, isSlug, listDesignImages, listFiles, parseDiscussionLog, parseStaffing, parseState,
  phaseFromState, readCapped, safeDir, safeFile,
} from './teamFiles.ts';
import type { SubAgentInfo, TeamBoard, TeamDiscussionNote, TeamReview, TeamRole, TeamTask } from '../shared';

// The 10 steps of the /team workflow (SKILL phases 0+1 → Найм, 2 → План, …, 9 → Результат).
export const PHASES = ['Найм', 'План', 'Обсуждение', 'Согласование плана', 'Дизайн', 'Разработка', 'Проверка', 'Исправления', 'Результат', 'Готово'];
// Phase indexes where the run waits for the user: plan, design, result.
export const CHECKPOINTS = [3, 4, 8];

const ROLES: TeamRole[] = ['architect', 'designer', 'developer', 'qa', 'reviewer', 'security'];

// "team-developer", "myplugin:team-developer" → developer
export function roleOf(agentType: string | null | undefined): TeamRole | null {
  const t = (agentType ?? '').split(':').pop() ?? '';
  const m = t.match(/^team-(\w+)$/);
  return m && (ROLES as string[]).includes(m[1]) ? (m[1] as TeamRole) : null;
}

// Task id from a developer prompt (the pasted card starts with "# T2: …") or a description.
export function taskIdFrom(...texts: (string | null | undefined)[]): string | null {
  for (const t of texts) {
    const m = t?.match(/^#\s*((?:T|F)\d+)\s*:/m);
    if (m) return m[1];
  }
  for (const t of texts) {
    const m = t?.match(/\b((?:T|F)\d+)\b/);
    if (m) return m[1];
  }
  return null;
}

// The workspace slug mentioned in prompts: ".../.team/<slug>/...", "mkdir -p .team/<slug>".
// Same rule as transcriptTail.ts (an identical copy, no cross-import). File names directly
// under .team (project-profile.md) are not slugs.
const SLUG_IN_TEXT = /\.team\/([A-Za-z0-9][A-Za-z0-9._-]*)(?=$|[\/\s"'`)\]};,:])/g;
const NOT_SLUG = /\.(?:md|json|txt|png|jpg|jpeg|svg)$/i;
export function slugFrom(...texts: (string | null | undefined)[]): string | null {
  for (const t of texts) {
    if (typeof t !== 'string') continue;
    for (const m of t.matchAll(SLUG_IN_TEXT)) if (!NOT_SLUG.test(m[1])) return m[1];
  }
  return null;
}

export function parseCard(md: string, fallbackId: string) {
  const head = md.match(/^#\s*((?:T|F)\d+)\s*:\s*(.+)$/m);
  const wave = md.match(/\*\*Wave:\*\*\s*(\d+)/i);
  const deps = md.match(/\*\*Depends on:\*\*\s*([^\n*]+)/i);
  const firstHeading = md.match(/^#\s+(.+)$/m)?.[1]?.trim();
  return {
    id: head?.[1] ?? fallbackId,
    title: (head?.[2] ?? firstHeading ?? fallbackId).trim(),
    wave: wave ? Number(wave[1]) : null,
    depends: (deps?.[1] ?? '').trim().replace(/^—$|^none$/i, ''),
  };
}

// Plan table rows: | T1 | Title | files | depends | wave |
export function parsePlan(md: string) {
  const title = md.match(/^#\s*Plan:\s*(.+)$/m)?.[1]?.trim() ?? md.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? null;
  const rows: { id: string; title: string; depends: string; wave: number | null }[] = [];
  for (const line of md.split('\n')) {
    const cells = line.split('|').map((c) => c.trim());
    if (cells.length < 6 || !/^(?:T|F)\d+$/.test(cells[1])) continue;
    const wave = Number(cells[5]);
    rows.push({ id: cells[1], title: cells[2], depends: cells[4].replace(/^—$|^-$/, ''), wave: Number.isFinite(wave) && cells[5] ? wave : null });
  }
  return { title, rows };
}

// Last "## Round N" of a review file and its blocker/major/minor counts.
export function parseReview(md: string, role: TeamReview['role'], file: string, label: string = role): TeamReview | null {
  const parts = md.split(/^##\s*Round\s*(\d+)\s*$/im);
  if (parts.length < 3) return null;
  const round = Number(parts[parts.length - 2]);
  const body = parts[parts.length - 1];
  const count = (sev: string) => {
    const m = body.match(new RegExp(`\\b${sev}s?\\b\\W{0,6}(\\d+)`, 'i'));
    return m ? Number(m[1]) : null;
  };
  let blocker = count('blocker'), major = count('major'), minor = count('minor');
  if (blocker == null && major == null && minor == null) {
    // No explicit counts: count findings that are tagged with a severity.
    blocker = 0; major = 0; minor = 0;
    for (const line of body.split('\n')) {
      if (!/^\s*(?:[-*]|\d+\.|#{3,})\s/.test(line)) continue;
      const sev = line.match(/\b(blocker|major|minor)\b/i)?.[1]?.toLowerCase();
      if (sev === 'blocker') blocker++; else if (sev === 'major') major++; else if (sev === 'minor') minor++;
    }
  }
  const verdict = body.match(/\bverdict\b\W{0,4}([^\n]+)/i)?.[1]?.replace(/[*_`]/g, '').trim() ?? null;
  return { role, label, round, blocker: blocker ?? 0, major: major ?? 0, minor: minor ?? 0, verdict, file };
}

// reviews/<stem>.md → role by the stem's prefix (reviewer-frontend → reviewer); unknown → null.
export function reviewRoleOf(stem: string): TeamReview['role'] | null {
  const m = stem.toLowerCase().match(/^(reviewer|qa|security|designer)/);
  return m ? (m[1] as TeamReview['role']) : null;
}

// Discussion participants comment on the plan; they never work on a task.
const working = (a: SubAgentInfo) => a.mode !== 'discussion';
const hasFixes = (tasks: TeamTask[], agents: SubAgentInfo[]) =>
  tasks.some((t) => t.kind === 'fix') || agents.some((a) => a.role === 'developer' && working(a) && !!a.task?.startsWith('F'));

// Phase from the evidence (files + agents), used when state.md is missing or does not map.
export function phaseOf(b: { hasPlan: boolean; hasReport: boolean; tasks: TeamTask[]; designFile?: string | null }, agents: SubAgentInfo[]): number {
  if (b.hasReport) return 8;
  if (hasFixes(b.tasks, agents)) return 7;
  const workers = agents.filter(working);
  if (workers.some((a) => a.role === 'reviewer' || a.role === 'qa' || a.role === 'security')) return 6;
  if (workers.some((a) => a.role === 'developer')) return 5;
  if (b.designFile || agents.some((a) => a.role === 'designer' && (a.mode === 'design' || a.mode === 'design-qa'))) return 4;
  if (agents.some((a) => a.mode === 'discussion' && a.status === 'running')) return 2;
  const architectRunning = agents.some((a) => a.role === 'architect' && a.status === 'running');
  if (b.hasPlan && !architectRunning) return 3;
  if (b.hasPlan || architectRunning) return 1;
  return 0;
}

const MD_NAME = /^[A-Za-z0-9][A-Za-z0-9._@ -]*\.md$/;
const stem = (f: string) => f.replace(/\.md$/i, '');

// teamDir must come from safeTeamDir(). A slug folder that is not a real directory under it
// (symlink, missing, bad name) reads as an empty workspace.
export function readBoard(teamDir: string, slug: string, agents: SubAgentInfo[], gitSubjects: string[], branch: string | null): TeamBoard {
  const dir = path.join(teamDir, slug);
  const ok = isSlug(slug) && !!safeDir(teamDir, dir);
  const md = (...p: string[]) => (ok ? readCapped(teamDir, path.join(dir, ...p)) : null);
  const file = (...p: string[]) => (ok ? safeFile(teamDir, path.join(dir, ...p)) : null);
  const list = (sub: string, re: RegExp, cap: number) =>
    (ok && safeDir(teamDir, path.join(dir, sub)) ? listFiles(path.join(dir, sub), re, cap) : []);

  const planMd = md('plan.md');
  const plan = planMd != null ? parsePlan(planMd) : { title: null, rows: [] };

  // Cards override the plan table (they are the source the developers get).
  const byId = new Map<string, TeamTask>();
  for (const r of plan.rows) byId.set(r.id, { id: r.id, title: r.title, wave: r.wave, depends: r.depends, kind: r.id.startsWith('F') ? 'fix' : 'task', status: 'todo' });
  for (const f of list('tasks', /^(?:T|F)\d+.*\.md$/, CAPS.tasks)) {
    const card = md('tasks', f);
    if (!card) continue;
    const c = parseCard(card, stem(f));
    const prev = byId.get(c.id);
    byId.set(c.id, { id: c.id, title: c.title || prev?.title || c.id, wave: c.wave ?? prev?.wave ?? null, depends: c.depends || prev?.depends || '', kind: c.id.startsWith('F') ? 'fix' : 'task', status: 'todo' });
  }

  const merged = new Set(gitSubjects.flatMap((s) => [...s.matchAll(/team: merge ((?:T|F)\d+)/g)].map((m) => m[1])));
  const committed = new Set(gitSubjects.map((s) => s.match(/^((?:T|F)\d+):/)?.[1]).filter(Boolean) as string[]);
  for (const t of byId.values()) {
    const mine = agents.filter((a) => a.role === 'developer' && working(a) && a.task === t.id);
    if (merged.has(t.id)) t.status = 'merged';
    else if (mine.some((a) => a.status === 'running')) t.status = 'running';
    else if (mine.some((a) => a.status === 'done') || committed.has(t.id)) t.status = 'done';
  }
  const num = (id: string) => Number(id.slice(1));
  const tasks = [...byId.values()].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'task' ? -1 : 1) || num(a.id) - num(b.id));

  const reviews: TeamReview[] = [];
  for (const f of list('reviews', MD_NAME, CAPS.reviews)) {
    const role = reviewRoleOf(stem(f));
    const text = role ? md('reviews', f) : null;
    const real = text != null ? file('reviews', f) : null;
    const r = role && text != null && real ? parseReview(text, role, real, stem(f)) : null;
    if (r) reviews.push(r);
  }

  const discussion: TeamDiscussionNote[] = [];
  for (const f of list('discussion', MD_NAME, CAPS.discussion)) {
    const text = md('discussion', f);
    const real = text != null ? file('discussion', f) : null;
    if (text != null && real) discussion.push({ role: stem(f), file: real, points: countPoints(text) });
  }

  const stateMd = md('state.md');
  const p = stateMd != null ? parseState(stateMd) : null;
  const staffingMd = md('staffing.md');
  const designFile = file('design.md');

  const board: TeamBoard = {
    slug, dir, title: plan.title, phase: 0, phases: PHASES, tasks, reviews,
    hasPlan: planMd != null, hasReport: !!file('report.md'), branch,
    state: p && { task: p.task, phase: p.phase, branch: p.branch, base: p.base, hired: p.hired, nextStep: p.nextStep, updated: p.updated },
    stateFile: stateMd != null ? file('state.md') : null,
    cancelled: false,
    checkpoints: [...CHECKPOINTS],
    skipped: [],
    staffing: staffingMd != null ? parseStaffing(staffingMd) : [],
    staffingFile: staffingMd != null ? file('staffing.md') : null,
    discussion,
    discussionLog: planMd != null ? parseDiscussionLog(planMd) : null,
    designFile,
    designImages: ok ? listDesignImages(teamDir, slug) : [],
    profileFile: safeFile(teamDir, path.join(teamDir, 'project-profile.md')),
  };

  // state.md wins when its phase maps; otherwise (missing, unknown, cancelled) the evidence decides.
  const evidence = phaseOf(board, agents);
  const declared = phaseFromState(p?.phase);
  board.phase = typeof declared === 'number' ? declared : evidence;
  board.cancelled = declared === 'cancelled';

  const fixes = hasFixes(tasks, agents);
  const designer = agents.some((a) => a.role === 'designer');
  board.skipped = [1, 2, 4, 7].filter((i) => i < board.phase && (
    (i === 1 && !board.hasPlan) ||
    (i === 2 && !discussion.length) ||
    (i === 4 && !designFile && !designer) ||
    (i === 7 && !fixes)));
  return board;
}
