// Reads the /team workflow's shared workspace (.team/<slug>/) into a board:
// tasks with waves and status, review rounds with severity counts, and the phase.
// Pure apart from reading files, so it is unit-tested directly.
import fs from 'node:fs';
import path from 'node:path';
import type { SubAgentInfo, TeamBoard, TeamReview, TeamRole, TeamTask } from '../shared';

export const PHASES = ['План', 'Согласование', 'Разработка', 'Проверка', 'Исправления', 'Готово'];

const ROLES: TeamRole[] = ['architect', 'developer', 'qa', 'reviewer', 'security'];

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

// The workspace slug mentioned in prompts: ".../.team/<slug>/..."
export function slugFrom(...texts: (string | null | undefined)[]): string | null {
  for (const t of texts) {
    const m = t?.match(/\.team\/([A-Za-z0-9._-]+)\//);
    if (m) return m[1];
  }
  return null;
}

const read = (f: string) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };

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
export function parseReview(md: string, role: TeamReview['role'], file: string): TeamReview | null {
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
  return { role, round, blocker: blocker ?? 0, major: major ?? 0, minor: minor ?? 0, verdict, file };
}

export function phaseOf(b: { hasPlan: boolean; hasReport: boolean; tasks: TeamTask[] }, agents: SubAgentInfo[]): number {
  if (b.hasReport) return 5;
  const devs = agents.filter((a) => a.role === 'developer');
  const verifiers = agents.filter((a) => a.role === 'reviewer' || a.role === 'qa' || a.role === 'security');
  const fixes = b.tasks.some((t) => t.kind === 'fix') || devs.some((a) => a.task?.startsWith('F'));
  if (fixes) return 4;
  if (verifiers.length) return 3;
  if (devs.length) return 2;
  if (b.hasPlan && !agents.some((a) => a.role === 'architect' && a.status === 'running')) return 1;
  return 0;
}

export function readBoard(teamDir: string, slug: string, agents: SubAgentInfo[], gitSubjects: string[], branch: string | null): TeamBoard {
  const dir = path.join(teamDir, slug);
  const planMd = read(path.join(dir, 'plan.md'));
  const plan = planMd ? parsePlan(planMd) : { title: null, rows: [] };

  // Cards override the plan table (they are the source the developers get).
  const byId = new Map<string, TeamTask>();
  for (const r of plan.rows) byId.set(r.id, { id: r.id, title: r.title, wave: r.wave, depends: r.depends, kind: r.id.startsWith('F') ? 'fix' : 'task', status: 'todo' });
  let cards: string[] = [];
  try { cards = fs.readdirSync(path.join(dir, 'tasks')).filter((f) => /^(?:T|F)\d+.*\.md$/.test(f)); } catch {}
  for (const f of cards) {
    const md = read(path.join(dir, 'tasks', f));
    if (!md) continue;
    const c = parseCard(md, f.replace(/\.md$/, ''));
    const prev = byId.get(c.id);
    byId.set(c.id, { id: c.id, title: c.title || prev?.title || c.id, wave: c.wave ?? prev?.wave ?? null, depends: c.depends || prev?.depends || '', kind: c.id.startsWith('F') ? 'fix' : 'task', status: 'todo' });
  }

  const merged = new Set(gitSubjects.flatMap((s) => [...s.matchAll(/team: merge ((?:T|F)\d+)/g)].map((m) => m[1])));
  const committed = new Set(gitSubjects.map((s) => s.match(/^((?:T|F)\d+):/)?.[1]).filter(Boolean) as string[]);
  for (const t of byId.values()) {
    const mine = agents.filter((a) => a.role === 'developer' && a.task === t.id);
    if (merged.has(t.id)) t.status = 'merged';
    else if (mine.some((a) => a.status === 'running')) t.status = 'running';
    else if (mine.some((a) => a.status === 'done') || committed.has(t.id)) t.status = 'done';
  }
  const num = (id: string) => Number(id.slice(1));
  const tasks = [...byId.values()].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'task' ? -1 : 1) || num(a.id) - num(b.id));

  const reviews: TeamReview[] = [];
  for (const role of ['reviewer', 'qa', 'security'] as const) {
    const f = path.join(dir, 'reviews', `${role}.md`);
    const md = read(f);
    const r = md && parseReview(md, role, f);
    if (r) reviews.push(r);
  }
  const hasReport = fs.existsSync(path.join(dir, 'report.md'));
  const board: TeamBoard = {
    slug, dir, title: plan.title, phase: 0, phases: PHASES, tasks, reviews,
    hasPlan: !!planMd, hasReport, branch,
  };
  board.phase = phaseOf(board, agents);
  return board;
}
