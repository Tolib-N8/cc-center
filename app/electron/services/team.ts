// Subagents of one tab's session, read from Claude Code's own files:
//   <session>.jsonl → <session>/subagents/agent-<id>.jsonl + agent-<id>.meta.json
// The filesystem is the source of truth (works after an app restart or a resume);
// SubagentStart/SubagentStop hooks only make updates instant.
// A session can hold several /team runs (one per .team/<slug>/); agents are grouped into runs
// by slug and time. A session that never ran a team shows all its agents and no board.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { StdioOptions } from 'node:child_process';
import { TranscriptTail } from './transcriptTail.ts';
import { PHASES, readBoard, roleOf, slugFrom, taskIdFrom } from './teamBoard.ts';
import { batches, groupRuns, leadMarks, runStart, teamStarts } from './teamTimeline.ts';
import type { RunGroup } from './teamTimeline.ts';
import { designImagePath, isSlug, parseProfile, readDesignImage, safeDir, safeTeamDir } from './teamFiles.ts';
import type { AgentFeed, SubAgentInfo, TabInfo, TeamBoard, TeamRunSummary, TeamState, TeamTimeline } from '../shared';

interface Entry { info: SubAgentInfo; tail: TranscriptTail; meta: string; metaDone: boolean; toolUseId: string | null }
interface Run extends RunGroup { entries: Entry[] }

const STALE_MS = 3 * 60_000; // unfinished agent with no new lines for this long while the tab is idle → stopped
const SILENT_AGENT_MS = 10 * 60_000; // a `stopped` agent still counts as working for restarts this long
const BOARD_TTL = 3000;
const CANCELLED_LABEL = 'Отменено';
const DONE_PHASE = PHASES.length - 1;
const GIT: { encoding: 'utf8'; stdio: StdioOptions } = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] };
const byStart = (a: Entry, b: Entry) => a.info.startedAt - b.info.startedAt;

export class TeamTracker {
  private entries = new Map<string, Entry>();
  private dir: string | null = null;
  private root: string | null | undefined;   // git top level of the tab folder (undefined = not looked up)
  private common: string | null | undefined; // main checkout of a worktree (dirname of the git common dir)
  private boards = new Map<string, { at: number; value: TeamBoard }>(); // per slug
  private lead: TranscriptTail | null = null; // the lead's own transcript: spawns, questions, merges, slug sightings

  private cwd: string;
  constructor(cwd: string) { this.cwd = cwd; }

  setTranscript(transcript: string) {
    const dir = path.join(transcript.replace(/\.jsonl$/, ''), 'subagents');
    if (dir !== this.dir) { this.dir = dir; this.entries.clear(); this.boards.clear(); }
    if (this.lead?.file !== transcript) this.lead = new TranscriptTail(transcript, false, 'lead');
  }

  // Hook: an agent just started / stopped. Creates the entry before its files appear.
  onHook(event: string, agentId: string | undefined, agentType: string | undefined, lastMessage?: string) {
    if (!agentId || !this.dir) return;
    const e = this.entry(agentId);
    if (agentType && !e.info.type) { e.info.type = agentType; e.info.role = roleOf(agentType); }
    if (event === 'SubagentStop') {
      e.info.status = 'done';
      e.info.endedAt = Date.now();
      if (lastMessage) e.info.lastText = lastMessage.slice(-600);
    }
  }

  private entry(id: string): Entry {
    let e = this.entries.get(id);
    if (!e) {
      const file = path.join(this.dir!, `agent-${id}.jsonl`);
      e = {
        info: { id, type: '', role: null, description: '', model: null, status: 'running', startedAt: Date.now(), endedAt: null, tokens: 0, toolCalls: 0, lastTool: '', lastText: '', cwd: '', task: null, slug: null, profile: null, level: null, mode: null },
        tail: new TranscriptTail(file, true, 'all'), meta: path.join(this.dir!, `agent-${id}.meta.json`), metaDone: false, toolUseId: null,
      };
      try { e.info.startedAt = fs.statSync(file).birthtimeMs || e.info.startedAt; } catch {}
      this.entries.set(id, e);
    }
    return e;
  }

  // Re-read the subagents folder (and the lead's new lines). Returns true when anything changed.
  refresh(tabBusy: boolean): boolean {
    if (!this.dir) return false;
    const sightings = this.lead?.slugs.size ?? 0;
    this.lead?.update();
    let changed = (this.lead?.slugs.size ?? 0) !== sightings; // a new run seen in the lead's inputs
    let files: string[] = [];
    try { files = fs.readdirSync(this.dir); } catch { return changed; } // no agents yet
    // The slug the lead put in each Agent call's prompt, by tool_use id.
    const spawnSlug = new Map<string, string>();
    for (const ev of this.lead?.events ?? []) if (ev.id && typeof ev.input?.slug === 'string') spawnSlug.set(ev.id, ev.input.slug);
    for (const f of files) {
      const m = f.match(/^agent-(.+)\.jsonl$/);
      if (!m) continue;
      const known = this.entries.has(m[1]);
      const e = this.entry(m[1]);
      if (!known) changed = true;
      const before = JSON.stringify(e.info);
      if (!e.metaDone) {
        try {
          const meta = JSON.parse(fs.readFileSync(e.meta, 'utf8'));
          e.info.type ||= meta.agentType ?? '';
          e.info.role = roleOf(e.info.type);
          e.info.description = meta.description ?? e.info.description;
          e.info.model = meta.model ?? e.info.model;
          e.toolUseId = meta.toolUseId ?? e.toolUseId;
          if (meta.finished) { e.info.status = 'done'; e.metaDone = true; }
        } catch {}
      }
      e.tail.update();
      const s = e.tail.stats;
      e.info.tokens = s.input + s.output + s.cacheWrite;
      e.info.toolCalls = s.toolCalls;
      e.info.lastTool = s.lastTool;
      if (s.lastText) e.info.lastText = s.lastText;
      e.info.cwd = s.cwd;
      const slug = (e.toolUseId ? spawnSlug.get(e.toolUseId) : undefined) ?? slugFrom(s.firstPrompt, e.info.description);
      e.info.slug = isSlug(slug) ? slug : null;
      const p = parseProfile(s.firstPrompt, e.info.role);
      e.info.profile = p.profile;
      e.info.level = p.level;
      e.info.mode = p.mode;
      e.info.task = e.info.role === 'developer' && p.mode !== 'discussion' ? taskIdFrom(s.firstPrompt, e.info.description) : null;
      if (e.info.status === 'done') e.info.endedAt ??= s.lastAt || Date.now();
      else if (!tabBusy && s.lastAt && Date.now() - s.lastAt > STALE_MS) e.info.status = 'stopped';
      else if (e.info.status === 'stopped' && tabBusy) e.info.status = 'running';
      if (JSON.stringify(e.info) !== before) changed = true;
    }
    if (changed) this.boards.clear();
    return changed;
  }

  private gitRoot(): string | null {
    if (this.root === undefined) {
      try { this.root = execFileSync('git', ['-C', this.cwd, 'rev-parse', '--show-toplevel'], GIT).trim() || null; }
      catch { this.root = null; }
    }
    return this.root;
  }

  // The validated .team folder: in the tab's git top level (or folder), else, for a worktree,
  // in the main checkout. Looked up on each call (cheap), so a .team created later is found;
  // only the git calls are cached.
  private teamDir(): string | null {
    const own = safeTeamDir(this.gitRoot() ?? this.cwd);
    if (own) return own;
    if (this.common === undefined) {
      try {
        const dir = execFileSync('git', ['-C', this.cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir'], GIT).trim();
        this.common = dir && path.isAbsolute(dir) ? path.dirname(dir) : null;
      } catch { this.common = null; }
    }
    return this.common ? safeTeamDir(this.common) : null;
  }

  // Runs of this session, sorted by start; [] when it never ran a team (or none has a folder).
  private runs(): { teamDir: string | null; runs: Run[] } {
    this.lead?.update();
    const all = [...this.entries.values()];
    const sightings = this.lead?.slugs ?? new Map<string, number>();
    const candidates = new Set([...sightings.keys(), ...all.map((e) => e.info.slug).filter((s): s is string => !!s)]);
    if (!candidates.size) return { teamDir: null, runs: [] };
    const teamDir = this.teamDir();
    if (!teamDir) return { teamDir: null, runs: [] };
    const real = new Set([...candidates].filter((s) => isSlug(s) && !!safeDir(teamDir, path.join(teamDir, s))));
    if (!real.size) return { teamDir, runs: [] };
    const groups = groupRuns(
      all.map((e) => ({ id: e.info.id, startedAt: e.info.startedAt, slug: e.info.slug && real.has(e.info.slug) ? e.info.slug : null })),
      new Map([...sightings].filter(([s]) => real.has(s))),
      teamStarts(this.lead?.events ?? []),
    );
    return { teamDir, runs: groups.map((g) => ({ ...g, entries: g.agentIds.map((id) => this.entries.get(id)!).filter(Boolean) })) };
  }

  // The board of one run's folder, cached per slug for a few seconds.
  private board(teamDir: string, run: Run): TeamBoard | null {
    if (!run.slug) return null;
    const hit = this.boards.get(run.slug);
    if (hit && Date.now() - hit.at < BOARD_TTL) return hit.value;
    const root = this.gitRoot() ?? this.cwd;
    const branch = `team/${run.slug}`;
    let subjects: string[] = [];
    let hasBranch = false;
    try {
      execFileSync('git', ['-C', root, 'rev-parse', '--verify', '--quiet', branch], { stdio: 'ignore' });
      hasBranch = true;
    } catch {}
    try {
      subjects = execFileSync('git', ['-C', root, 'log', '--format=%s', '-n', '400', hasBranch ? branch : 'HEAD'], GIT).split('\n');
    } catch {}
    const value = readBoard(teamDir, run.slug, run.entries.map((e) => e.info), subjects, hasBranch ? branch : null);
    this.boards.set(run.slug, { at: Date.now(), value });
    return value;
  }

  private summarize(run: Run, board: TeamBoard | null): TeamRunSummary {
    let lastAt = run.start;
    for (const e of run.entries) lastAt = Math.max(lastAt, e.tail.stats.lastAt || 0, e.info.endedAt ?? 0);
    if (board?.stateFile) try { lastAt = Math.max(lastAt, fs.statSync(board.stateFile).mtimeMs); } catch {}
    const cancelled = !!board?.cancelled;
    return {
      slug: run.slug,
      title: board?.state?.task ?? board?.title ?? run.slug,
      phase: board ? (cancelled ? CANCELLED_LABEL : PHASES[board.phase] ?? null) : null,
      done: !!board && !cancelled && board.phase === DONE_PHASE,
      cancelled,
      start: run.start,
      lastAt,
      running: run.entries.filter((e) => e.info.status === 'running').length,
      total: run.entries.length,
    };
  }

  // The runs and the one picked by `slug` (undefined → the default: the newest run with running
  // agents or a state.md phase other than done/cancelled, else the newest run). A slug that is not
  // a run falls back to the default. Boards are read lazily: summary() runs on every tab poll, and
  // the newest-first search usually stops at the first run.
  private pick(slug?: string | null) {
    const { teamDir, runs } = this.runs();
    if (!runs.length) return null;
    const boards = new Map<Run, TeamBoard | null>();
    const boardOf = (run: Run) => {
      if (!boards.has(run)) boards.set(run, teamDir ? this.board(teamDir, run) : null);
      return boards.get(run)!;
    };
    const summaryOf = (run: Run) => this.summarize(run, boardOf(run));
    const active = (run: Run) => {
      if (run.entries.some((e) => e.info.status === 'running')) return true;
      const b = boardOf(run);
      return !!b?.state?.phase && !b.cancelled && b.phase !== DONE_PHASE;
    };
    const newestFirst = [...runs].reverse(); // runs are sorted by start
    const fallback = newestFirst.find(active) ?? newestFirst[0];
    const run = slug === undefined ? fallback : runs.find((r) => r.slug === slug) ?? fallback;
    return { runs, run, boardOf, summaryOf };
  }

  // Agents of the latest /team run (all agents when the session never ran /team).
  private legacyAgents(): { since: number | null; list: Entry[] } {
    this.lead?.update();
    const since = this.lead ? runStart(this.lead.events) : null;
    const all = [...this.entries.values()];
    const list = since ? all.filter((e) => e.info.startedAt >= since - 5000) : all;
    return { since, list: list.length ? list : all };
  }

  private lanes(list: Entry[]) {
    return list.sort(byStart).map((e) => ({
      agentId: e.info.id,
      start: e.info.startedAt,
      end: e.info.status === 'running' ? null : e.info.endedAt ?? (e.tail.stats.lastAt || e.info.startedAt),
      ticks: e.tail.events.filter((ev) => ev.kind === 'tool').map((ev) => [ev.at, ev.cat ?? 'other', ev.error ? 1 : 0, ev.i, ev.label.slice(0, 90)] as [number, any, 0 | 1, number, string]),
    }));
  }

  private columns(list: Entry[], marks: TeamTimeline['lead']) {
    return batches(list.map((e) => ({ id: e.info.id, startedAt: e.info.startedAt, toolUseId: e.toolUseId })), marks);
  }

  timeline(slug?: string | null): TeamTimeline {
    const picked = this.pick(slug);
    if (!picked) {
      const { since, list } = this.legacyAgents();
      const marks = leadMarks(this.lead?.events ?? [], since);
      const lanes = this.lanes(list);
      const starts = [...lanes.map((l) => l.start), ...marks.map((m) => m.at)].filter(Boolean);
      const run = marks.find((m) => m.kind === 'run');
      return {
        start: since ?? (starts.length ? Math.min(...starts) : Date.now()),
        now: Date.now(),
        run: run?.label ?? null,
        lead: marks,
        lanes,
        columns: this.columns(list, marks),
      };
    }
    const { runs, run, summaryOf } = picked;
    const next = runs.find((r) => r.start > run.start)?.start ?? Infinity;
    const marks = leadMarks(this.lead?.events ?? [], run.start - 5000).filter((m) => m.at < next);
    const list = [...run.entries];
    return {
      start: Math.min(run.start, ...marks.map((m) => m.at).filter(Boolean)),
      now: Date.now(),
      run: marks.find((m) => m.kind === 'run')?.label ?? summaryOf(run).title,
      lead: marks,
      lanes: this.lanes(list),
      columns: this.columns(list, marks),
    };
  }

  // Steps of one agent from event index `from` on (the feed loads incrementally).
  feed(agentId: string, from = 0): AgentFeed {
    const e = this.entries.get(agentId);
    if (!e) return { agentId, events: [], next: from };
    const events = e.tail.events.filter((ev) => ev.i >= from).map(({ i, at, kind, label, name, cat, end, error, result }) => ({ i, at, kind, label, name, cat, end, error, result }));
    const last = e.tail.events[e.tail.events.length - 1];
    return { agentId, events, next: last ? last.i + 1 : from };
  }

  private static sorted(list: SubAgentInfo[]): SubAgentInfo[] {
    const rank = (a: SubAgentInfo) => (a.status === 'running' ? 0 : 1);
    return list.sort((a, b) => rank(a) - rank(b) || b.startedAt - a.startedAt);
  }

  // All agents of the session.
  agents(): SubAgentInfo[] {
    return TeamTracker.sorted([...this.entries.values()].map((e) => e.info));
  }

  // One run's agents and board plus the list of runs. `undefined` → the default run.
  state(slug?: string | null): TeamState {
    const picked = this.pick(slug);
    if (!picked) return { agents: this.agents(), board: null, runs: [], run: null };
    const { runs, run, boardOf, summaryOf } = picked;
    return {
      agents: TeamTracker.sorted(run.entries.map((e) => e.info)),
      board: boardOf(run),
      runs: runs.map(summaryOf),
      run: run.slug,
    };
  }

  // What a restart of the tab would interrupt, across ALL runs of the session (call refresh() first).
  // An agent the stale rule marked `stopped` (silent while the lead is idle) still counts while its
  // transcript moved within SILENT_AGENT_MS: a long silent tool call is not a dead agent.
  // pendingBackground stays 0: background Agent spawns are the agents above, and the completion
  // notice of a background Bash could not be confirmed in Claude Code's transcript format.
  activity(now = Date.now()): { runningAgents: number; pendingBackground: number; lastWriteAt: number } {
    let runningAgents = 0;
    let lastWriteAt = this.lead?.stats.lastAt ?? 0;
    for (const e of this.entries.values()) {
      const last = e.tail.stats.lastAt || 0;
      lastWriteAt = Math.max(lastWriteAt, last);
      if (e.info.status === 'running' || (e.info.status === 'stopped' && last && now - last < SILENT_AGENT_MS)) runningAgents++;
    }
    return { runningAgents, pendingBackground: 0, lastWriteAt };
  }

  summary(): NonNullable<TabInfo['team']> | null {
    const picked = this.pick();
    if (!picked) {
      const list = this.agents();
      if (!list.length) return null;
      return { running: list.filter((a) => a.status === 'running').length, total: list.length, phase: null, slug: null, title: null };
    }
    const s = picked.summaryOf(picked.run);
    return { running: s.running, total: s.total, phase: s.phase, slug: s.slug, title: s.title };
  }

  // A design image of a known run's folder (validated by teamFiles), or null.
  private runDir(slug: unknown): string | null {
    if (!isSlug(slug)) return null;
    const { teamDir, runs } = this.runs();
    return teamDir && runs.some((r) => r.slug === slug) ? teamDir : null;
  }

  designImage(slug: string, name: string): string | null {
    const teamDir = this.runDir(slug);
    return teamDir ? readDesignImage(teamDir, slug, name) : null;
  }

  designImagePath(slug: string, name: string): string | null {
    const teamDir = this.runDir(slug);
    return teamDir ? designImagePath(teamDir, slug, name) : null;
  }
}
