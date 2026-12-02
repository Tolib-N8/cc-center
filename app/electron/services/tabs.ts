// Tabs: each one is a real `claude` process in a PTY.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import * as pty from 'node-pty';
import { APP_SOCKET } from '../../../src/hook.js';
import { ensureDir, CCS_DIR, writeJsonAtomic } from '../../../src/paths.js';
import { RESUME_PROMPT, pickNext } from '../../../src/autoswitch.js';
import { snapshotActive } from '../../../src/switch.js';
import { fmtReset } from '../../../src/usage.js';
import { shellEnv, findClaude } from './env';
import { presetById, touchProject, getState } from './store';
import * as accounts from './accounts';
import { TranscriptTail } from './transcriptTail';
import { TeamTracker } from './team';
import { addPermission, answerPermission, releaseTab, pendingForTab } from './permissions';
import { buildArgs as claudeArgs, initialModel, isAllowedAgent, leadAgentStatus } from './claudeArgs';
import type { TeamState, TeamTimeline, AgentFeed, AccountsState, NewTabRequest, PermissionDecision, PermissionInfo, TabInfo, TabStatus } from '../shared';

interface Tab {
  info: TabInfo;
  appendSystemPrompt: string;
  proc: pty.IPty | null;
  accountUuid: string | null;
  restarting: boolean;
  out: string;
  flush: NodeJS.Timeout | null;
  cols: number;
  rows: number;
  tail: TranscriptTail | null;    // token/turn counter over the session transcript
  team: TeamTracker;              // subagents of the session (+ /team board)
  restartWhenIdle: string | null; // banner; restart on the next Stop (account switched while busy)
  transcript: string | null; // session file from the hooks; resume only once it exists
  backlog: string; // tail of everything shown, replayed when a window/renderer opens again
  total: number;   // chars emitted so far; the renderer uses it to skip what the backlog has
}

const BACKLOG_MAX = 256 * 1024;

export interface TabEvents {
  data(id: string, chunk: string, end: number): void;
  update(tabs: TabInfo[]): void;
  attention(tab: TabInfo, kind: 'waiting' | 'done' | 'error' | 'switched'): void;
  permission(p: PermissionInfo): void;
  notice(title: string, body: string): void;
}

const tabs = new Map<string, Tab>();
let events: TabEvents;
let server: net.Server | null = null;
const OPEN_TABS = path.join(CCS_DIR, 'open-tabs.json');

export const listTabs = (): TabInfo[] => [...tabs.values()].map((t) => t.info);

function changed() {
  events.update(listTabs());
  try {
    writeJsonAtomic(OPEN_TABS, [...tabs.values()].filter(resumable).map(({ info: t }) => ({
      cwd: t.cwd, sessionId: t.sessionId, presetId: t.presetId, title: t.title,
      model: t.model, effort: t.effort, permissionMode: t.permissionMode, agent: t.agent,
    })));
  } catch {}
}

export function savedTabs(): any[] {
  try { return JSON.parse(fs.readFileSync(OPEN_TABS, 'utf8')); } catch { return []; }
}

function emit(t: Tab, text: string) {
  if (!text) return;
  t.total += text.length;
  t.backlog += text;
  if (t.backlog.length > BACKLOG_MAX) t.backlog = t.backlog.slice(-BACKLOG_MAX);
  events.data(t.info.id, text, t.total);
}

export function backlog(id: string) {
  const t = tabs.get(id);
  return t ? { text: t.backlog, end: t.total } : { text: '', end: 0 };
}

// Read new transcript lines into the tab's usage/lastText. True when something changed.
// The lead finished its turn but subagents still run in the background: say so.
const TEAM_TEXT = 'агенты работают: ';
function teamStatusText(t: Tab) {
  const n = t.info.team?.running ?? 0;
  if (n && (t.info.status === 'done' || t.info.status === 'ready') && (!t.info.statusText || t.info.statusText.startsWith(TEAM_TEXT))) t.info.statusText = TEAM_TEXT + n;
  else if (!n && t.info.statusText.startsWith(TEAM_TEXT)) t.info.statusText = '';
}

function refreshStats(t: Tab): boolean {
  if (t.team.refresh(busy(t))) {
    t.info.team = t.team.summary();
    teamStatusText(t);
    if (t.tail) t.tail.update();
    return true;
  }
  if (!t.tail || !t.tail.update()) return false;
  const u = t.tail.stats;
  t.info.usage = { tokens: u.input + u.output + u.cacheWrite, output: u.output, cacheRead: u.cacheRead, turns: u.turns };
  t.info.lastText = u.lastText;
  return true;
}

function setStatus(t: Tab, status: TabStatus, text = '') {
  if (t.info.status !== status) t.info.statusSince = Date.now();
  refreshStats(t);
  t.info.status = status;
  t.info.statusText = text;
  teamStatusText(t);
  changed();
}

function buildArgs(t: Tab, opts: { resume?: string | null; prompt?: string | null; worktree?: string | null }) {
  return claudeArgs({
    agent: t.info.agent, model: t.info.model, effort: t.info.effort, permissionMode: t.info.permissionMode,
    appendSystemPrompt: t.appendSystemPrompt, ...opts,
  });
}

const spawnCwd = (t: Tab) => (fs.existsSync(t.info.cwd) ? t.info.cwd : process.env.HOME!);

// A project-level .claude/agents/team-lead.md would replace the user's own agent (Claude Code
// resolves the project one first), so agent tabs in such a folder never start.
const PROJECT_LEAD_REASON = 'В проекте свой .claude/agents/team-lead.md — режим «Главный программист» для этой папки отключён';
const NO_LEAD_REASON = 'Агент team-lead не найден — режим «Главный программист» недоступен';
function leadBlock(cwd: string, needUserFile: boolean): { reason: string; file: string | null } | null {
  const st = leadAgentStatus(cwd, shellEnv(), os.homedir());
  if (st.projectFile) return { reason: PROJECT_LEAD_REASON, file: st.projectFile };
  if (needUserFile && !st.available) return { reason: NO_LEAD_REASON, file: null };
  return null;
}

// node-pty's install script normally chmods spawn-helper; we skip install scripts,
// so make sure it is executable before the first spawn (also inside the packaged .app).
let helperChecked = false;
function ensureSpawnHelper() {
  if (helperChecked) return;
  helperChecked = true;
  try {
    const root = path.dirname(path.dirname(createRequire(import.meta.url).resolve('node-pty')))
      .replace('app.asar', 'app.asar.unpacked');
    for (const rel of [`prebuilds/${process.platform}-${process.arch}/spawn-helper`, 'build/Release/spawn-helper']) {
      const p = path.join(root, rel);
      if (!fs.existsSync(p)) continue;
      if ((fs.statSync(p).mode & 0o111) === 0) fs.chmodSync(p, 0o755);
    }
  } catch (e) {
    console.error('spawn-helper check failed', e);
  }
}

function spawn(t: Tab, args: string[]) {
  ensureSpawnHelper();
  const cwd = spawnCwd(t);
  t.accountUuid = accounts.activeUuid();
  t.info.accountName = accounts.activeName();
  const proc = pty.spawn(findClaude(), args, {
    name: 'xterm-256color', cols: t.cols, rows: t.rows, cwd,
    env: { ...shellEnv(), CCS_APP_SOCKET: APP_SOCKET, CCS_TAB_ID: t.info.id } as Record<string, string>,
  });
  t.proc = proc;
  let gotOutput = false;
  // A silent claude right after start almost always means macOS is waiting for the user
  // to allow folder access (Documents/Desktop/Downloads) in a system dialog.
  setTimeout(() => {
    if (gotOutput || t.proc !== proc) return;
    emit(t,
      '\x1b[33mClaude пока ничего не вывел. Если macOS спрашивает, можно ли «CC Center» открыть папку ' +
      '(Документы, Рабочий стол, Загрузки), нажми «Разрешить» — запуск продолжится сам.\x1b[0m\r\n' +
      '\x1b[2mРазрешения: Системные настройки → Конфиденциальность и безопасность → Файлы и папки.\x1b[0m\r\n');
  }, 5000);
  proc.onData((d) => {
    gotOutput = true;
    t.out += d;
    if (!t.flush) t.flush = setTimeout(() => { emit(t, t.out); t.out = ''; t.flush = null; }, 8);
  });
  proc.onExit(({ exitCode }) => {
    if (t.proc !== proc) return;
    t.proc = null;
    if (t.restarting) return;
    emit(t, `\r\n\x1b[2m[claude завершился, код ${exitCode}. Enter — перезапустить]\x1b[0m\r\n`);
    setStatus(t, 'exited', `код ${exitCode}`);
  });
  setStatus(t, 'starting');
}

export function createTab(req: NewTabRequest): TabInfo {
  if (!req || typeof req.cwd !== 'string' || !req.cwd) throw new Error('Не указана папка');
  const preset = presetById(req.presetId);
  // Whitelisted here, in main: the renderer (new-tab dialog, restored tabs) is not trusted with it.
  const agent = isAllowedAgent(req.agent) ? req.agent : null;
  if (agent) {
    const block = leadBlock(fs.existsSync(req.cwd) ? req.cwd : process.env.HOME!, true);
    if (block) throw new Error(block.reason);
  }
  const id = randomUUID().slice(0, 8);
  const folder = path.basename(req.cwd) || req.cwd;
  const t: Tab = {
    info: {
      id, title: req.title || (agent ? `${folder} · главный программист` : folder), cwd: req.cwd, presetId: preset.id,
      model: initialModel(agent, preset.model), effort: preset.effort, permissionMode: preset.permissionMode,
      worktree: req.worktree ?? null, sessionId: req.resumeSessionId ?? null,
      status: 'starting', statusText: '', accountName: null, createdAt: Date.now(), resumeAt: null, statusSince: Date.now(), usage: null, lastText: '', team: null, agent,
    },
    appendSystemPrompt: preset.appendSystemPrompt, proc: null, accountUuid: null, restarting: false, transcript: null, restartWhenIdle: null, tail: null, team: new TeamTracker(req.cwd),
    out: '', flush: null, cols: 120, rows: 32, backlog: '', total: 0,
  };
  tabs.set(id, t);
  touchProject(req.cwd);
  spawn(t, buildArgs(t, { resume: req.resumeSessionId, worktree: req.resumeSessionId ? null : req.worktree, prompt: req.prompt?.trim() || null }));
  return t.info;
}

export function closeTab(id: string) {
  const t = tabs.get(id);
  if (!t) return;
  releaseTab(id);
  t.restarting = true;
  t.proc?.kill();
  tabs.delete(id);
  changed();
}

export function write(id: string, data: string) {
  const t = tabs.get(id);
  if (!t) return;
  if (!t.proc) {
    if (t.info.status === 'exited' && /\r/.test(data)) restart(id, null);
    return;
  }
  // Answering a permission prompt / question means claude is busy again.
  if (t.info.status === 'waiting') setStatus(t, 'working');
  t.proc.write(data);
}

export function resize(id: string, cols: number, rows: number) {
  const t = tabs.get(id);
  if (!t || cols < 2 || rows < 2) return;
  t.cols = cols; t.rows = rows;
  try { t.proc?.resize(cols, rows); } catch {}
}

// Restart a tab's claude, resuming its session (with new flags / account).
export function restart(id: string, prompt: string | null = null, banner?: string) {
  const t = tabs.get(id);
  if (!t) return;
  releaseTab(id);
  t.info.resumeAt = null;
  t.restartWhenIdle = null;
  t.restarting = true;
  const old = t.proc;
  t.proc = null;
  old?.kill();
  t.restarting = false;
  // Every agent-tab spawn (restart, resume, option change, account switch) re-checks the folder.
  const blocked = t.info.agent ? leadBlock(spawnCwd(t), false) : null;
  if (blocked) {
    emit(t, `\r\n\x1b[1;31m${blocked.reason}. Claude не запущен.\x1b[0m\r\n`);
    if (blocked.file) emit(t, `\x1b[2m${blocked.file}\x1b[0m\r\n`);
    setStatus(t, 'error', blocked.reason);
    events.attention(t.info, 'error');
    return;
  }
  emit(t, '\x1b[2J\x1b[H');
  if (banner) emit(t, `\x1b[1;36m── ${banner} ──\x1b[0m\r\n`);
  spawn(t, buildArgs(t, { resume: resumable(t) ? t.info.sessionId : null, prompt }));
}

// A brand-new session has an id (SessionStart) but no file until the first message;
// `--resume` on it fails with "No conversation found".
function resumable(t: Tab) {
  if (!t.info.sessionId) return false;
  if (t.transcript) return fs.existsSync(t.transcript);
  return true; // restored/resumed tabs: the id came from an existing session
}

const busy = (t: Tab) => t.info.status === 'working' || t.info.status === 'waiting';

// Tab settings are applied by restarting claude with new CLI flags (resuming the same
// session). We deliberately avoid `/model` and `/effort`: those slash commands also save
// the choice as the user's global default in ~/.claude/settings.json.
const OPTION_LABEL = { model: 'модель', effort: 'effort', permissionMode: 'режим' } as const;
export function setTabOption(id: string, key: 'model' | 'effort' | 'permissionMode', value: string) {
  const t = tabs.get(id);
  if (!t) return { ok: false, reason: 'нет вкладки' };
  if (busy(t)) return { ok: false, reason: 'Claude сейчас работает. Дождись конца ответа.' };
  t.info[key] = value;
  if (t.proc) restart(id, null, `${OPTION_LABEL[key]}: ${value || 'по умолчанию'}`);
  changed();
  return { ok: true };
}

export function pasteSnippet(id: string, text: string) {
  const t = tabs.get(id);
  t?.proc?.write(`\x1b[200~${text}\x1b[201~`);
}

// After a manual account switch: tabs that started on another account and are idle.
export function staleTabs(): string[] {
  const uuid = accounts.activeUuid();
  return [...tabs.values()].filter((t) => t.proc && t.accountUuid !== uuid && t.info.sessionId && !busy(t)).map((t) => t.info.id);
}

export function restartStale() {
  const name = accounts.activeName();
  for (const id of staleTabs()) restart(id, null, `аккаунт: ${name}`);
}

const switching = new Set<string>();

async function onRateLimit(t: Tab) {
  if (!getState().settings.autoSwitch) {
    setStatus(t, 'error', 'лимит аккаунта');
    events.attention(t.info, 'error');
    return;
  }
  if (switching.has(t.info.id)) return;
  switching.add(t.info.id);
  try {
    setStatus(t, 'switching', 'лимит, переключаю аккаунт…');
    try { snapshotActive(); } catch {}
    // Another tab may already have switched the global account: just follow it.
    if (t.accountUuid && accounts.activeUuid() !== t.accountUuid) {
      restart(t.info.id, RESUME_PROMPT, `лимит → продолжаю на «${accounts.activeName()}»`);
      events.attention(t.info, 'switched');
      return;
    }
    const from = accounts.activeName();
    const next = await pickNext(from);
    if (!next.name) {
      // Everything is at the limit: wait for the earliest reset and continue by itself.
      const at = next.earliest ? new Date(next.earliest).getTime() + 60_000 : Date.now() + 30 * 60_000;
      t.info.resumeAt = at;
      const hhmm = new Date(at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
      setStatus(t, 'paused', `все аккаунты на лимите, продолжу в ${hhmm}`);
      events.attention(t.info, 'error');
      return;
    }
    accounts.switchTo(next.name);
    restart(t.info.id, RESUME_PROMPT, `лимит на «${from}» → переключился на «${next.name}»`);
    events.attention(t.info, 'switched');
  } finally {
    switching.delete(t.info.id);
  }
}

function onHook(msg: any) {
  const t = tabs.get(msg.tabId);
  if (!t) return;
  if (msg.sessionId && msg.sessionId !== t.info.sessionId) { t.info.sessionId = msg.sessionId; t.transcript = null; }
  if (msg.transcriptPath) {
    t.transcript = msg.transcriptPath;
    if (t.tail?.file !== msg.transcriptPath) t.tail = new TranscriptTail(msg.transcriptPath);
    t.team.setTranscript(msg.transcriptPath);
  }
  if (msg.cwd && msg.cwd !== t.info.cwd && fs.existsSync(msg.cwd)) t.info.cwd = msg.cwd;
  // Claude moved on (new turn, finished, restarted): any open card is stale.
  if (['SessionStart', 'UserPromptSubmit', 'Stop', 'StopFailure', 'SessionEnd'].includes(msg.event)) releaseTab(t.info.id);
  switch (msg.event) {
    case 'SessionStart': setStatus(t, 'ready'); break;
    case 'UserPromptSubmit': setStatus(t, 'working', msg.prompt ?? ''); break;
    case 'PermissionRequest':
      setStatus(t, 'waiting', msg.message ?? (msg.toolName ? `разрешение: ${msg.toolName}` : 'нужно разрешение'));
      events.attention(t.info, 'waiting'); break;
    case 'Notification':
      if (pendingForTab(t.info.id).length) break; // the permission card already says what it waits for
      if (t.info.status !== 'done') { setStatus(t, 'waiting', msg.message ?? 'ждёт тебя'); events.attention(t.info, 'waiting'); }
      break;
    case 'Stop':
      if (t.restartWhenIdle) { const b = t.restartWhenIdle; t.restartWhenIdle = null; setTimeout(() => restart(t.info.id, null, b), 300); break; }
      setStatus(t, 'done'); events.attention(t.info, 'done'); break;
    case 'StopFailure':
      if (msg.error === 'rate_limit') onRateLimit(t);
      else { setStatus(t, 'error', String(msg.message ?? msg.error ?? 'ошибка API')); events.attention(t.info, 'error'); }
      break;
    case 'SessionEnd': break;
    case 'SubagentStart':
    case 'SubagentStop':
      t.team.onHook(msg.event, msg.agentId, msg.agentType, msg.lastMessage ?? undefined);
      t.team.refresh(busy(t));
      t.info.team = t.team.summary();
      teamStatusText(t);
      changed();
      break;
    default: changed();
  }
}

// A PermissionRequest hook keeps its socket open and waits for our answer.
function onPermission(msg: any, sock: net.Socket) {
  sock.write(JSON.stringify({ ack: true }) + '\n');
  const t = tabs.get(msg.tabId);
  const label = `${msg.toolName ?? 'инструмент'}${msg.summary ? `: ${msg.summary}` : ''}`;
  if (!t || !getState().settings.answerPermissionsInApp) {
    sock.end(JSON.stringify({ decision: 'terminal' }) + '\n');
    if (t) { setStatus(t, 'waiting', `разрешение: ${label}`); events.attention(t.info, 'waiting'); }
    return;
  }
  if (msg.sessionId) t.info.sessionId = msg.sessionId;
  const info: PermissionInfo = {
    id: String(msg.requestId), tabId: t.info.id, tabTitle: t.info.title, toolName: msg.toolName ?? 'инструмент',
    summary: msg.summary ?? '', alwaysLabel: msg.alwaysLabel ?? null, agentType: msg.agentType ?? null, at: Date.now(),
  };
  addPermission(info, sock);
  setStatus(t, 'waiting', `разрешение: ${label}`);
  events.permission(info);
}

export function answer(id: string, decision: PermissionDecision) {
  const p = answerPermission(id, decision);
  const t = p && tabs.get(p.tabId);
  if (!t) return;
  if (decision === 'terminal') { changed(); return; }
  setStatus(t, 'working', decision === 'deny' ? 'отказано' : 'разрешено');
}

export function startHookServer(ev: TabEvents) {
  events = ev;
  ensureDir(CCS_DIR);
  try { fs.rmSync(APP_SOCKET, { force: true }); } catch {}
  server = net.createServer((c) => {
    let buf = '';
    const handle = (line: string) => {
      let msg: any;
      try { msg = JSON.parse(line); } catch { return; }
      if (msg.type === 'permission') onPermission(msg, c); else onHook(msg);
    };
    c.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (line) handle(line); }
    });
    c.on('end', () => { if (buf.trim()) handle(buf); buf = ''; });
    c.on('error', () => {});
  });
  server.listen(APP_SOCKET, () => { try { fs.chmodSync(APP_SOCKET, 0o600); } catch {} });
}

export function shutdown() {
  for (const t of tabs.values()) { t.restarting = true; t.proc?.kill(); }
  server?.close();
  try { fs.rmSync(APP_SOCKET, { force: true }); } catch {}
}

// ── Limits: proactive switching and resuming paused tabs ───────────────────────

const isBlocked = (a: AccountsState['accounts'][number]) =>
  !!a.five && (a.five.pct >= 100 || a.five.locked || (a.week?.pct ?? 0) >= 100 || !!a.week?.locked);

let lastProactive = 0;

// Active account crossed the threshold and another one has room: switch now instead
// of waiting for a rate-limit error. Idle tabs restart right away, busy ones on Stop.
function proactiveSwitch(st: AccountsState) {
  const th = getState().settings.switchAt;
  if (!th || Date.now() - lastProactive < 10 * 60_000) return;
  const act = st.accounts.find((a) => a.active);
  if (!act?.five || (act.five.pct < th && (act.week?.pct ?? 0) < th)) return;
  const cand = st.accounts
    .filter((a) => !a.active && !a.error && a.five && !isBlocked(a) && a.five.pct < th - 10 && (a.week?.pct ?? 0) < th)
    .sort((a, b) => a.five!.pct - b.five!.pct)[0];
  if (!cand) return;
  lastProactive = Date.now();
  try { snapshotActive(); } catch {}
  accounts.switchTo(cand.name);
  const banner = `«${act.name}» на ${act.five.pct}% → продолжаю на «${cand.name}»`;
  const uuid = accounts.activeUuid();
  for (const t of tabs.values()) {
    if (!t.proc || t.accountUuid === uuid || t.info.status === 'paused') continue;
    if (busy(t)) t.restartWhenIdle = banner;
    else restart(t.info.id, null, banner);
  }
  events.notice(`Аккаунт переключён заранее на «${cand.name}»`, `«${act.name}» израсходован на ${act.five.pct}%. Вкладки продолжат на «${cand.name}».`);
}

function resumePaused(st: AccountsState) {
  const now = Date.now();
  for (const t of tabs.values()) {
    if (t.info.status !== 'paused' || !t.info.resumeAt || now < t.info.resumeAt) continue;
    const act = st.accounts.find((a) => a.active);
    if (act && !isBlocked(act)) { restart(t.info.id, RESUME_PROMPT, `лимит сброшен, продолжаю на «${act.name}»`); continue; }
    const free = st.accounts.find((a) => !a.active && !a.error && !isBlocked(a));
    if (free) {
      accounts.switchTo(free.name);
      restart(t.info.id, RESUME_PROMPT, `лимит сброшен, продолжаю на «${free.name}»`);
      continue;
    }
    t.info.resumeAt = now + 5 * 60_000; // usage not updated yet: look again soon
    changed();
  }
}

export const hasPaused = () => [...tabs.values()].some((t) => t.info.status === 'paused');

// Live token counters while agents work (no persistence, just a UI update).
setInterval(() => {
  let any = false;
  // All tabs: claude writes the final answer to the transcript after the Stop hook,
  // so finished tabs need one more read. Unchanged files cost a single stat().
  for (const t of tabs.values()) if (refreshStats(t)) any = true;
  if (any && events) events.update(listTabs());
}, 4000);

export function startLimitWatch() {
  accounts.onRefreshed((st) => { proactiveSwitch(st); resumePaused(st); });
  // Resets happen between usage polls: refresh as soon as a paused tab is due.
  setInterval(() => {
    if ([...tabs.values()].some((t) => t.info.status === 'paused' && t.info.resumeAt && Date.now() >= t.info.resumeAt)) {
      accounts.refreshUsage().catch(() => {});
    }
  }, 60_000);
}

// IPC input: a run slug, null (the run without a slug) or undefined (the default run).
const slugArg = (slug: unknown): string | null | undefined =>
  typeof slug === 'string' || slug === null ? slug : undefined;

export function teamState(id: string, slug?: string | null): TeamState | null {
  const t = tabs.get(id);
  if (!t) return null;
  t.team.refresh(busy(t));
  const st = t.team.state(slugArg(slug));
  t.info.team = t.team.summary();
  return st;
}

export function teamTimeline(id: string, slug?: string | null): TeamTimeline | null {
  const t = tabs.get(id);
  if (!t) return null;
  t.team.refresh(busy(t));
  return t.team.timeline(slugArg(slug));
}

// Design images are addressed by tab + run slug + file name only; the tracker validates the rest.
export function teamImage(id: unknown, slug: unknown, name: unknown): string | null {
  if (typeof id !== 'string' || typeof slug !== 'string' || typeof name !== 'string') return null;
  return tabs.get(id)?.team.designImage(slug, name) ?? null;
}

export function teamImagePath(id: unknown, slug: unknown, name: unknown): string | null {
  if (typeof id !== 'string' || typeof slug !== 'string' || typeof name !== 'string') return null;
  return tabs.get(id)?.team.designImagePath(slug, name) ?? null;
}

export function teamFeed(id: string, agentId: string, from: number): AgentFeed | null {
  const t = tabs.get(id);
  return t ? t.team.feed(agentId, from) : null;
}
