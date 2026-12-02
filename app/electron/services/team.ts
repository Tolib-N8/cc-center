// Subagents of one tab's session, read from Claude Code's own files:
//   <session>.jsonl → <session>/subagents/agent-<id>.jsonl + agent-<id>.meta.json
// The filesystem is the source of truth (works after an app restart or a resume);
// SubagentStart/SubagentStop hooks only make updates instant.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { TranscriptTail } from './transcriptTail.ts';
import { PHASES, readBoard, roleOf, slugFrom, taskIdFrom } from './teamBoard.ts';
import { batches, leadMarks, runStart } from './teamTimeline.ts';
import { safeTeamDir } from './teamFiles.ts';
import type { AgentFeed, SubAgentInfo, TabInfo, TeamBoard, TeamState, TeamTimeline } from '../shared';

interface Entry { info: SubAgentInfo; tail: TranscriptTail; meta: string; metaDone: boolean; toolUseId: string | null }

const STALE_MS = 3 * 60_000; // unfinished agent with no new lines for this long while the tab is idle → stopped

export class TeamTracker {
  private entries = new Map<string, Entry>();
  private dir: string | null = null;
  private root: string | null | undefined; // git top level of the tab folder (undefined = not looked up)
  private board: { at: number; value: TeamBoard | null } = { at: 0, value: null };
  private lead: TranscriptTail | null = null; // the lead's own transcript: spawns, questions, merges

  private cwd: string;
  constructor(cwd: string) { this.cwd = cwd; }

  setTranscript(transcript: string) {
    const dir = path.join(transcript.replace(/\.jsonl$/, ''), 'subagents');
    if (dir !== this.dir) { this.dir = dir; this.entries.clear(); }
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

  // Re-read the subagents folder. Returns true when anything changed.
  refresh(tabBusy: boolean): boolean {
    if (!this.dir) return false;
    let files: string[] = [];
    try { files = fs.readdirSync(this.dir); } catch { return false; }
    let changed = false;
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
      if (e.info.role === 'developer') e.info.task = taskIdFrom(s.firstPrompt, e.info.description);
      if (e.info.status === 'done') e.info.endedAt ??= s.lastAt || Date.now();
      else if (!tabBusy && s.lastAt && Date.now() - s.lastAt > STALE_MS) e.info.status = 'stopped';
      else if (e.info.status === 'stopped' && tabBusy) e.info.status = 'running';
      if (JSON.stringify(e.info) !== before) changed = true;
    }
    if (changed) this.board.at = 0;
    return changed;
  }

  // Agents of the latest /team run (all agents when the session never ran /team).
  private runAgents(): { since: number | null; list: Entry[] } {
    this.lead?.update();
    const since = this.lead ? runStart(this.lead.events) : null;
    const all = [...this.entries.values()];
    const list = since ? all.filter((e) => e.info.startedAt >= since - 5000) : all;
    return { since, list: list.length ? list : all };
  }

  timeline(): TeamTimeline {
    const { since, list } = this.runAgents();
    const marks = leadMarks(this.lead?.events ?? [], since);
    const lanes = list.sort((a, b) => a.info.startedAt - b.info.startedAt).map((e) => ({
      agentId: e.info.id,
      start: e.info.startedAt,
      end: e.info.status === 'running' ? null : e.info.endedAt ?? (e.tail.stats.lastAt || e.info.startedAt),
      ticks: e.tail.events.filter((ev) => ev.kind === 'tool').map((ev) => [ev.at, ev.cat ?? 'other', ev.error ? 1 : 0, ev.i, ev.label.slice(0, 90)] as [number, any, 0 | 1, number, string]),
    }));
    const starts = [...lanes.map((l) => l.start), ...marks.map((m) => m.at)].filter(Boolean);
    const run = marks.find((m) => m.kind === 'run');
    return {
      start: since ?? (starts.length ? Math.min(...starts) : Date.now()),
      now: Date.now(),
      run: run?.label ?? null,
      lead: marks,
      lanes,
      columns: batches(list.map((e) => ({ id: e.info.id, startedAt: e.info.startedAt, toolUseId: e.toolUseId })), marks),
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

  agents(): SubAgentInfo[] {
    const rank = (a: SubAgentInfo) => (a.status === 'running' ? 0 : 1);
    return [...this.entries.values()].map((e) => e.info).sort((a, b) => rank(a) - rank(b) || b.startedAt - a.startedAt);
  }

  private gitRoot(): string | null {
    if (this.root === undefined) {
      try { this.root = execFileSync('git', ['-C', this.cwd, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
      catch { this.root = null; }
    }
    return this.root;
  }

  // The /team board, if this session runs the workflow. Cached for a few seconds.
  teamBoard(): TeamBoard | null {
    if (Date.now() - this.board.at < 3000) return this.board.value;
    const agents = this.agents();
    let value: TeamBoard | null = null;
    const root = this.gitRoot() ?? this.cwd;
    const teamDir = safeTeamDir(root);
    const slug = slugFrom(...[...this.entries.values()].map((e) => e.tail.stats.firstPrompt));
    if (slug && teamDir && fs.existsSync(path.join(teamDir, slug))) {
      const branch = `team/${slug}`;
      let subjects: string[] = [];
      let hasBranch = false;
      try {
        execFileSync('git', ['-C', root, 'rev-parse', '--verify', '--quiet', branch], { stdio: 'ignore' });
        hasBranch = true;
      } catch {}
      try {
        subjects = execFileSync('git', ['-C', root, 'log', '--format=%s', '-n', '400', hasBranch ? branch : 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n');
      } catch {}
      value = readBoard(teamDir, slug, agents, subjects, hasBranch ? branch : null);
    }
    this.board = { at: Date.now(), value };
    return value;
  }

  state(): TeamState { return { agents: this.agents(), board: this.teamBoard(), runs: [], run: null }; }

  summary(): NonNullable<TabInfo['team']> | null {
    const list = this.agents();
    if (!list.length) return null;
    const b = this.board.value;
    return { running: list.filter((a) => a.status === 'running').length, total: list.length, phase: b ? PHASES[b.phase] : null, slug: b?.slug ?? null, title: b?.title ?? null };
  }
}
