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
