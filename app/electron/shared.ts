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
  team: { running: number; total: number; phase: string | null } | null; // subagents of this session
}

export interface NewTabRequest {
  cwd: string;
  presetId?: string;
  worktree?: string | null;   // null/undefined = no worktree, '' = auto-named
  resumeSessionId?: string;
  title?: string;
  prompt?: string;            // first message, sent right away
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
export type TeamRole = 'architect' | 'developer' | 'qa' | 'reviewer' | 'security';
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
}
export interface TeamTask { id: string; title: string; wave: number | null; depends: string; kind: 'task' | 'fix'; status: 'todo' | 'running' | 'done' | 'merged' }
export interface TeamReview { role: 'reviewer' | 'qa' | 'security'; round: number; blocker: number; major: number; minor: number; verdict: string | null; file: string }
export interface TeamBoard {
  slug: string;
  dir: string;
  title: string | null;
  phase: number;              // index into phases
  phases: string[];
  tasks: TeamTask[];
  reviews: TeamReview[];
  hasPlan: boolean;
  hasReport: boolean;
  branch: string | null;
}
export interface TeamState { agents: SubAgentInfo[]; board: TeamBoard | null }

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
