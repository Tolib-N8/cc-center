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
