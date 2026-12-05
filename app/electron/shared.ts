// Types shared by main, preload and renderer.
export type TabStatus = 'starting' | 'ready' | 'working' | 'waiting' | 'done' | 'error' | 'switching' | 'paused' | 'exited';

export interface Preset {
  id: string;
  name: string;
  model: string;          // '' = Claude Code default
  effort: string;         // '' | low | medium | high | xhigh | max
  permissionMode: string; // '' | acceptEdits | auto | bypassPermissions | manual | dontAsk | plan
  appendSystemPrompt: string;
}

export interface Project {
  path: string;
  name: string;
  pinned: boolean;
  presetId?: string;
  lastOpened?: number;
}

export interface Snippet { id: string; title: string; text: string }

export interface Settings {
  autoSwitch: boolean;
  notifications: boolean;
  defaultPresetId: string;
  answerPermissionsInApp: boolean; // agents' permission prompts show up as cards in the app
  switchAt: number;                // switch accounts ahead of the limit at this 5h %, 0 = off
  queueParallel: number;           // max queued tasks running at once
  quickHotkey: string;             // global shortcut for a quick task ('' = off), Electron accelerator
  autoReview: boolean;             // review every change an agent makes, when it finishes a task
  reviewModel: string;             // model of the reviewer (sonnet by default)
}

export type PermissionDecision = 'allow' | 'always' | 'deny' | 'terminal';
export interface PermissionInfo {
  id: string;
  tabId: string;
  tabTitle: string;
  toolName: string;
  summary: string;
  alwaysLabel: string | null; // rules "always allow" adds; null = not offered
  agentType: string | null;   // set when a subagent asks (e.g. team-developer)
  at: number;
  // The hook says the summary is the tool's whole relevant input, unmodified (no newline/tab,
  // no ~ rewrite, not cut). False for an older hook. The tray offers Allow only when true.
  exact: boolean;
}

export interface AppState {
  projects: Project[];
  presets: Preset[];
  snippets: Snippet[];
  settings: Settings;
}

export interface TabInfo {
  id: string;
  title: string;
  cwd: string;
  presetId: string;
  model: string;
  effort: string;
  permissionMode: string;
  worktree: string | null;
  sessionId: string | null;
  status: TabStatus;
  statusText: string;
  accountName: string | null;
  createdAt: number;
  resumeAt: number | null;    // paused: all accounts at the limit, continue at this time
  statusSince: number;        // when the current status started
  usage: { tokens: number; output: number; cacheRead: number; turns: number } | null; // this session so far
  lastText: string;           // the agent's last words (tail)
  team: { running: number; total: number; phase: string | null; slug: string | null; title: string | null } | null; // subagents of this session
  agent: string | null;       // `claude --agent <name>` (e.g. team-lead), null = plain claude
  quiet: boolean;             // a restart would interrupt nothing (lead idle, no agents, no permission, 20 s since the last write)
  busyReason: string | null;  // why it is not quiet ("работают агенты: 2"), null when quiet
  runningAgents: number;      // subagents of all runs still working
  limitWarn: string | null;   // left on another account while working, and that account nears its limit
}

// Tabs still on the previous account after a switch (with a process and a session).
export interface StaleTabs { quiet: string[]; busy: string[] }

export interface NewTabRequest {
  cwd: string;
  presetId?: string;
  worktree?: string | null;   // null/undefined = no worktree, '' = auto-named
  resumeSessionId?: string;
  title?: string;
  prompt?: string;            // first message, sent right away
  agent?: string | null;      // run as `claude --agent <name>` (whitelisted in main)
}

export interface UsageWindow { pct: number; locked: boolean; resetsAt: string | null }
// minutesLeft: null = not burning (idle); untilReset: the 5h window resets before running out
export interface UsageForecast { minutesLeft: number | null; untilReset: boolean; ratePerHour: number | null }
export interface AccountInfo {
  name: string;
  uuid: string;
  email: string;
  plan: string | null;
  active: boolean;
  five: UsageWindow | null;
  week: UsageWindow | null;
  forecast: UsageForecast | null;
  error: string | null;
}
export interface AccountsState {
  accounts: AccountInfo[];
  activeName: string | null;
  unsavedLogin: boolean;
  updatedAt: number | null;
  hooksInstalled: boolean;
}

export interface SessionMeta {
  sessionId: string;
  file: string;
  project: string;       // cwd
  title: string;
  firstPrompt: string;
  gitBranch: string | null;
  startedAt: number;
  updatedAt: number;
  userMessages: number;
  assistantMessages: number;
  models: Record<string, number>;
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number };
  accountUuid: string | null;
  daily: Record<string, Record<string, number>>; // date -> model -> tokens (in+out+cacheWrite)
}

export interface TranscriptItem { role: 'user' | 'assistant' | 'tool'; text: string; at: number | null }
export interface SearchHit { sessionId: string; snippet: string }

export interface UsagePoint { at: number; name: string; five: number | null; week: number | null }

export interface GitFile {
  path: string;
  from: string | null; // renamed from
  status: 'modified' | 'added' | 'deleted' | 'renamed' | 'new';
  xy: string;          // raw porcelain status
  added: number;
  removed: number;
}
export interface GitChanges {
  isRepo: boolean;
  root: string | null;
  branch: string | null;
  files: GitFile[];
  worktree: { mainPath: string; branch: string | null; baseBranch: string | null } | null;
}

// Queue: when = 'free' (as soon as an account has room) or an ISO time
export interface QueueRequest { cwd: string; title?: string; presetId?: string; worktree?: string | null; prompt: string; when: string }
export interface QueueItem {
  id: string;
  cwd: string;
  title: string;
  presetId: string | null;
  worktree: string | null;
  prompt: string;
  when: string;
  status: 'waiting' | 'started' | 'failed';
  createdAt: number;
  startedAt: number | null;
  tabId: string | null;
  error: string | null;
}

// Subagents of a session and the /team workflow board (.team/<slug>/)
export type TeamRole = 'architect' | 'designer' | 'developer' | 'qa' | 'reviewer' | 'security';
export type AgentMode = 'discussion' | 'design' | 'design-qa';
export interface SubAgentInfo {
  id: string;
  type: string;               // agent type, e.g. team-developer, Explore
  role: TeamRole | null;
  description: string;
  model: string | null;
  status: 'running' | 'done' | 'stopped';
  startedAt: number;
  endedAt: number | null;
  tokens: number;
  toolCalls: number;
  lastTool: string;
  lastText: string;
  cwd: string;                // worktree for isolated developers
  task: string | null;        // T2 / F1 for team developers
  slug: string | null;        // .team/<slug> run this agent belongs to
  profile: string | null;     // from the prompt's `## Your profile` block (no prompt text is kept)
  level: 'senior' | 'middle' | null;
  mode: AgentMode | null;     // discussion participants never count as working on a task
}
export interface TeamTask { id: string; title: string; wave: number | null; depends: string; kind: 'task' | 'fix'; status: 'todo' | 'running' | 'done' | 'merged' }
export interface TeamReview { role: 'reviewer' | 'qa' | 'security' | 'designer'; label: string; round: number; blocker: number; major: number; minor: number; verdict: string | null; file: string } // label = file stem
// state.md of a run (source of truth for the phase when it maps)
export interface TeamRunState { task: string | null; phase: string | null; branch: string | null; base: string | null; hired: string | null; nextStep: string | null; updated: string | null }
export interface TeamStaffRow { role: string; profile: string; level: string; count: string; why: string; task: string | null }
export interface TeamDiscussionNote { role: string; file: string; points: number }
export interface TeamBoard {
  slug: string;
  dir: string;
  title: string | null;
  phase: number;              // index into phases
  phases: string[];
  tasks: TeamTask[];
  reviews: TeamReview[];
  hasPlan: boolean;           // hasPlan/hasReport and every *File: only for validated regular files
  hasReport: boolean;
  branch: string | null;
  state: TeamRunState | null;
  stateFile: string | null;
  cancelled: boolean;
  checkpoints: number[];      // phase indexes where the user decides
  skipped: number[];          // past phases that did not happen in this run
  staffing: TeamStaffRow[];
  staffingFile: string | null;
  discussion: TeamDiscussionNote[];
  discussionLog: { accepted: number; rejected: number; open: number } | null;
  designFile: string | null;
  designImages: string[];     // file names in <slug>/design
  profileFile: string | null; // .team/project-profile.md
}
export interface TeamRunSummary { slug: string | null; title: string | null; phase: string | null; done: boolean; cancelled: boolean; start: number; lastAt: number; running: number; total: number }
export interface TeamState { agents: SubAgentInfo[]; board: TeamBoard | null; runs: TeamRunSummary[]; run: string | null }
export interface LeadAgentStatus { available: boolean; projectFile: string | null }
export interface AppNavigate { view: 'agents' | 'queue'; tabId?: string; team?: boolean; review?: boolean }

// Timeline of a team run
export interface LeadMark {
  at: number;
  end?: number;
  kind: 'run' | 'spawn' | 'question' | 'merge';
  label: string;
  agentType?: string | null;
  toolUseId?: string;
  msg?: string;
  answer?: string | null;
  error?: boolean;
}
export type ToolCat = 'read' | 'edit' | 'run' | 'web' | 'other';
export interface TimelineLane {
  agentId: string;
  start: number;
  end: number | null;          // null = still running
  ticks: [number, ToolCat, 0 | 1, number, string][]; // [time, category, error, event index, short label]
}
export interface TeamTimeline {
  start: number;               // left edge: run start or first agent
  now: number;
  run: string | null;          // the /team prompt, if any
  lead: LeadMark[];
  lanes: TimelineLane[];
  columns: string[][];         // agent ids started together
}
export interface FeedEvent {
  i: number;
  at: number;
  kind: 'tool' | 'text' | 'prompt';
  label: string;
  name?: string;
  cat?: ToolCat;
  end?: number;
  error?: boolean;
  result?: string;
}
export interface AgentFeed { agentId: string; events: FeedEvent[]; next: number }

// Auto-review: a fresh read-only agent checks what a tab's agent changed, after every task.
export type ReviewSeverity = 'critical' | 'major' | 'minor';
export type ReviewVerdict = 'ok' | 'warn' | 'block';
export interface ReviewFinding {
  severity: ReviewSeverity;
  file: string;
  line: number | null;
  title: string;   // what breaks, for a person who does not read code
  detail: string;  // why and where, 1-3 sentences
}
export interface Review {
  id: string;
  tabId: string;
  tabTitle: string;
  root: string;
  base: string;          // git tree before the change
  target: string;        // git tree after the change
  files: string[];       // changed files
  trigger: 'auto' | 'manual';
  status: 'running' | 'done' | 'error';
  verdict: ReviewVerdict | null;
  summary: string;
  findings: ReviewFinding[];
  error: string | null;
  costUsd: number | null;
  startedAt: number;
  finishedAt: number | null;
  sentToAgent: boolean;  // "Исправить" was pressed
}

// Live preview: a project's dev servers and what the user points at on its page.
export interface RunService { name: string; cwd: string; cmd: string; url: string | null }
export interface RunRecipe { services: RunService[]; warnings: string[]; approved: boolean }
export interface RunServiceState { name: string; cwd: string; cmd: string; status: 'stopped' | 'starting' | 'running' | 'failed'; url: string | null; code: number | null; external: boolean }
export interface RunState { root: string; recipe: RunRecipe | null; services: RunServiceState[]; url: string | null; ready: boolean }
export interface PreviewElement { selector: string; tag: string; text: string; role: string | null; testid: string | null; nearby: string; rect: { x: number; y: number; width: number; height: number } }
export interface PreviewError { kind: 'console' | 'network'; text: string; count: number; at: number }
