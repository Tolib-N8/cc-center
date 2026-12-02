// Turns the lead's transcript events and the subagents into a picture of the run:
// when /team started, the lead's markers (spawns, questions, merges) and which agents
// were started together (columns of the flow map). Pure, unit-tested.
import type { TailEvent } from './transcriptTail';
import type { LeadMark } from '../shared';

// Start of the latest /team run in the session, or null if there was none.
export function runStart(lead: TailEvent[]): number | null {
  for (let i = lead.length - 1; i >= 0; i--) if (lead[i].kind === 'prompt' && lead[i].name === 'team') return lead[i].at || null;
  return null;
}

// "Q?"="A" pairs from an AskUserQuestion result
export function answersOf(result: string | undefined): string {
  if (!result) return '';
  return [...result.matchAll(/"((?:[^"\\]|\\.)*)"="((?:[^"\\]|\\.)*)"/g)].map((m) => m[2]).join('; ');
}

export function leadMarks(lead: TailEvent[], since: number | null): LeadMark[] {
  const out: LeadMark[] = [];
  for (const e of lead) {
    if (since && e.at < since) continue;
    if (e.kind === 'prompt' && e.name === 'team') {
      out.push({ at: e.at, kind: 'run', label: e.label });
    } else if (e.kind === 'tool' && (e.name === 'Agent' || e.name === 'Task')) {
      out.push({ at: e.at, kind: 'spawn', label: String(e.input?.description ?? e.label), agentType: (e.input?.subagent_type as string) ?? null, toolUseId: e.id, msg: e.msg });
    } else if (e.kind === 'tool' && (e.name === 'AskUserQuestion' || e.name === 'ExitPlanMode')) {
      const qs = (e.input?.questions as string[] | undefined)?.filter(Boolean) ?? [];
      out.push({ at: e.at, end: e.end, kind: 'question', label: e.name === 'ExitPlanMode' ? 'План на одобрение' : qs.join(' · ') || 'Вопрос', answer: answersOf(e.result) || null });
    } else if (e.kind === 'tool' && e.name === 'merge') {
      const cmd = String(e.input?.command ?? '');
      const branch = cmd.match(/git\s+merge\s+(?:--?[\w-]+\s+)*([^\s-][^\s]*)/)?.[1] ?? '';
      const label = cmd.match(/-m\s+["']([^"']+)["']/)?.[1] ?? (branch ? `merge ${branch}` : 'merge');
      out.push({ at: e.at, end: e.end, kind: 'merge', label, error: !!e.error });
    }
  }
  return out;
}

// Columns of agents started together. Agents spawned in one lead message (parallel tool
// calls) share a column; without that link, agents started within 15 s are grouped.
export function batches(agents: { id: string; startedAt: number; toolUseId: string | null }[], marks: LeadMark[]): string[][] {
  const msgOf = new Map(marks.filter((m) => m.kind === 'spawn' && m.toolUseId).map((m) => [m.toolUseId!, m.msg ?? m.toolUseId!]));
  const groups = new Map<string, { start: number; ids: string[] }>();
  const loose: { id: string; startedAt: number }[] = [];
  for (const a of agents) {
    const key = a.toolUseId ? msgOf.get(a.toolUseId) : undefined;
    if (!key) { loose.push(a); continue; }
    const g = groups.get(key) ?? { start: a.startedAt, ids: [] };
    g.start = Math.min(g.start, a.startedAt);
    g.ids.push(a.id);
    groups.set(key, g);
  }
  const cols = [...groups.values()];
  loose.sort((a, b) => a.startedAt - b.startedAt);
  let cur: { start: number; last: number; ids: string[] } | null = null;
  for (const a of loose) {
    if (!cur || a.startedAt - cur.last > 15_000) { cur = { start: a.startedAt, last: a.startedAt, ids: [] }; cols.push(cur); }
    cur.ids.push(a.id);
    cur.last = a.startedAt;
  }
  const startOf = new Map(agents.map((a) => [a.id, a.startedAt]));
  return cols.sort((a, b) => a.start - b.start).map((c) => c.ids.sort((x, y) => (startOf.get(x) ?? 0) - (startOf.get(y) ?? 0)));
}

// Starts of every /team prompt in the session, oldest first.
export function teamStarts(lead: TailEvent[]): number[] {
  return lead.filter((e) => e.kind === 'prompt' && e.name === 'team' && e.at).map((e) => e.at);
}

const PULL_MS = 10 * 60_000; // a /team prompt this long before a run's first sighting starts that run
const GRACE_MS = 5000;       // a slug-less agent may start this much before its run's start

export interface RunGroup { slug: string | null; start: number; agentIds: string[] }

// Splits a session's agents into runs, one per .team slug, sorted by start.
// - A run starts at its first sighting in the lead's tool inputs or at its first agent, whichever
//   is earlier; a /team prompt up to 10 min before that pulls the start back to the prompt.
// - Agents with a slug join that run. The others join the latest run that started by their own
//   start (+5 s), so with overlapping runs they go to the newer one; agents older than every run
//   form a run with slug null (always the first).
// - Runs seen only in the lead's inputs (no agents yet) are kept.
export function groupRuns(agents: { id: string; startedAt: number; slug: string | null }[], sightings: Map<string, number>, teamStarts: number[]): RunGroup[] {
  const bySlug = new Map<string, RunGroup>();
  const seen = (slug: string, at: number) => {
    const r = bySlug.get(slug);
    if (!r) bySlug.set(slug, { slug, start: at, agentIds: [] });
    else r.start = Math.min(r.start, at);
  };
  for (const [slug, at] of sightings) seen(slug, at);
  for (const a of agents) if (a.slug) seen(a.slug, a.startedAt);
  const starts = teamStarts.filter((t) => Number.isFinite(t) && t > 0).sort((a, b) => a - b);
  for (const r of bySlug.values()) {
    const pull = starts.filter((t) => t <= r.start && r.start - t <= PULL_MS).pop();
    if (pull != null) r.start = pull;
  }
  const runs = [...bySlug.values()].sort((a, b) => a.start - b.start || String(a.slug).localeCompare(String(b.slug)));
  const loose: RunGroup = { slug: null, start: Infinity, agentIds: [] };
  for (const a of [...agents].sort((x, y) => x.startedAt - y.startedAt)) {
    let run = a.slug ? bySlug.get(a.slug) : undefined;
    if (!run) for (const r of runs) if (r.start <= a.startedAt + GRACE_MS) run = r;
    if (run) run.agentIds.push(a.id);
    else { loose.agentIds.push(a.id); loose.start = Math.min(loose.start, a.startedAt); }
  }
  return loose.agentIds.length ? [loose, ...runs] : runs;
}
