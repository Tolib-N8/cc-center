// Pure decisions about when a tab may be restarted (account switch, option change) and which
// account a limit switch may go to. No Electron, no node-pty, no I/O: tabs.ts feeds the inputs,
// the node tests call these directly.
import type { TabStatus } from '../shared';

// ---------- is the tab quiet? ----------

export interface Activity {
  status: TabStatus;
  hasProc: boolean;
  pendingPerms: number;
  runningAgents: number;     // subagents of ALL runs of the session that have not stopped
  pendingBackground: number; // background work the lead started and that has not finished
  lastWriteAt: number;       // last transcript line of the lead or any subagent, ms
  now: number;
  statusSince?: number;      // when the status began; caps `starting` (see STARTING_MAX_MS)
  lastInputAt?: number;      // last keyboard input sent to the PTY (tabs.write), ms; 0/undefined = none
}

export const QUIET_GRACE_MS = 20_000;
// Typing (or Enter right before UserPromptSubmit arrives) keeps the tab busy this long: a restart
// would clear the screen and lose the typed prompt or the turn just submitted.
export const INPUT_GRACE_MS = 20_000;
// Without the status hooks a tab never leaves `starting`; past this the other signals decide.
export const STARTING_MAX_MS = 60_000;

const LEAD_BUSY: Partial<Record<TabStatus, string>> = {
  starting: 'Claude отвечает', working: 'Claude отвечает', switching: 'Claude отвечает', waiting: 'ждёт ответа',
};

// null = quiet (nothing would be interrupted by a restart); else a short Russian reason.
// paused / exited / no process: their own paths handle them (resumePaused, restart on Enter),
// so they count as quiet here and the restart callers skip them.
export function quietReason(a: Activity): string | null {
  if (!a.hasProc || a.status === 'paused' || a.status === 'exited') return null;
  const lead = LEAD_BUSY[a.status];
  const stuckStarting = a.status === 'starting' && a.statusSince !== undefined && a.now - a.statusSince >= STARTING_MAX_MS;
  if (lead && !stuckStarting) return lead;
  if (a.pendingPerms > 0) return 'ждёт разрешения';
  if (a.runningAgents > 0) return `работают агенты: ${a.runningAgents}`;
  if (a.pendingBackground > 0) return 'фоновая задача';
  if (a.lastInputAt && a.now - a.lastInputAt < INPUT_GRACE_MS) return 'печатает';
  if (a.now - a.lastWriteAt < QUIET_GRACE_MS) return 'только что работал';
  return null;
}

// Replies the terminal emulator sends by itself (focus in/out, cursor position, device attributes,
// mode and OSC/DCS reports): not the user typing, so they do not count as input.
const TERMINAL_REPLY = /^(?:\x1b\[[IO]|\x1b\[\d+;\d+R|\x1b\[[?>=]?[\d;]*c|\x1b\[\??[\d;]*\$y|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1bP[^\x1b]*\x1b\\)+$/;
export const isUserInput = (data: string) => data.length > 0 && !TERMINAL_REPLY.test(data);

export const isQuiet = (a: Activity) => quietReason(a) === null;

// The sentence shown when a restart (option change) is refused.
export function refusalText(reason: string): string {
  if (reason.startsWith('работают агенты')) return `Сейчас ${reason}. Дождись, пока закончат.`;
  switch (reason) {
    case 'Claude отвечает': return 'Claude сейчас отвечает. Дождись конца ответа.';
    case 'ждёт ответа': return 'Claude ждёт ответа в терминале. Сначала ответь.';
    case 'ждёт разрешения': return 'Вкладка ждёт разрешения. Сначала ответь на запрос.';
    case 'фоновая задача': return 'Идёт фоновая задача. Дождись, пока закончится.';
    case 'только что работал': return 'Claude только что работал. Подожди несколько секунд.';
    case 'печатает': return 'В терминале набирается сообщение. Отправь или сотри его и подожди несколько секунд.';
    default: return `Вкладка ещё работает (${reason}). Дождись, пока закончит.`;
  }
}

const agentsWord = (n: number) => {
  const d = n % 10, h = n % 100;
  if (d === 1 && h !== 11) return 'агент';
  if (d >= 2 && d <= 4 && (h < 12 || h > 14)) return 'агента';
  return 'агентов';
};

// Confirmation for the toolbar restart of a tab that is not quiet.
export function restartConfirmText(runningAgents: number, reason: string | null): string {
  if (runningAgents > 0) {
    return `Вкладка ещё работает (агенты/фоновые задачи). Перезапуск остановит ${runningAgents} ${agentsWord(runningAgents)}. Перезапустить?`;
  }
  return `Вкладка ещё работает (${reason ?? 'агенты/фоновые задачи'}). Перезапуск прервёт её работу. Перезапустить?`;
}

// ---------- restarts after an account switch ----------

export interface RestartInput { stale: boolean; quiet: boolean; hasProc: boolean; paused?: boolean }
export type RestartDecision = 'now' | 'defer' | 'none';

// stale = the tab's claude runs on another account than the active one.
export function restartDecision(t: RestartInput): RestartDecision {
  if (!t.hasProc || !t.stale || t.paused) return 'none';
  return t.quiet ? 'now' : 'defer';
}

// A pending restartWhenIdle: fire once quiet; drop it when the tab is back on the active
// account or has no process; paused tabs keep it (resumePaused restarts them with the prompt).
export function deferredAction(t: RestartInput & { pending: boolean }): 'fire' | 'keep' | 'drop' {
  if (!t.pending) return 'keep';
  if (!t.hasProc || !t.stale) return 'drop';
  if (t.paused || !t.quiet) return 'keep';
  return 'fire';
}
export const shouldFireDeferred = (t: RestartInput & { pending: boolean }) => deferredAction(t) === 'fire';

// A restart of an agent tab whose folder now refuses `--agent team-lead` (project override, no user
// agent): the check runs before anything is killed. 'spawn' = not blocked; 'keep' = blocked while
// claude still runs, so the healthy session stays; 'refuse' = blocked and nothing runs (show why).
export function restartPlan(i: { blocked: boolean; hasProc: boolean }): 'spawn' | 'keep' | 'refuse' {
  if (!i.blocked) return 'spawn';
  return i.hasProc ? 'keep' : 'refuse';
}

export function switchPlan(tabs: { id: string; stale: boolean; quiet: boolean }[]): { restartNow: string[]; deferred: string[] } {
  const restartNow: string[] = [];
  const deferred: string[] = [];
  for (const t of tabs) {
    const d = restartDecision({ ...t, hasProc: true });
    if (d === 'now') restartNow.push(t.id);
    else if (d === 'defer') deferred.push(t.id);
  }
  return { restartNow, deferred };
}

// ---------- early warning: a busy tab's old account nears its limit ----------

export const WARN_DEFAULT_PCT = 90;

// "старый аккаунт «work» на 92%" for a tab left on another account while it works, once that
// account reaches the switchAt threshold (0 = proactive switching off → the 90% default).
export function oldAccountWarning(t: { stale: boolean; quiet: boolean; hasProc: boolean }, account: { name: string; five: { pct: number } | null; week: { pct: number } | null } | null, switchAt: number): string | null {
  if (!account || !t.hasProc || !t.stale || t.quiet) return null;
  const th = switchAt > 0 ? switchAt : WARN_DEFAULT_PCT;
  const pct = Math.max(account.five?.pct ?? 0, account.week?.pct ?? 0);
  if (pct < th) return null;
  return `старый аккаунт «${account.name}» на ${Math.round(pct)}%`;
}

// ---------- anti-flapping: which account a limit switch may use ----------

export interface UsageLike { pct: number; locked: boolean; resetsAt: string | number | null }
export interface AccountLike { name: string; error?: string | null; five: UsageLike | null; week: UsageLike | null }
// An account the app left (or a tab stopped on) because of a rate limit.
export interface LimitHit { name: string; at: number; resetAt: number | null }

export const FLAP_WINDOW_MS = 30 * 60_000;
const UNKNOWN_RESET_MS = 60 * 60_000;

const resetMs = (w: UsageLike) => (w.resetsAt == null ? null : new Date(w.resetsAt).getTime() || null);

// When the account's blocked window resets (ms), or null when it is not blocked now.
export function blockedUntil(a: AccountLike, now: number): number | null {
  let until: number | null = null;
  for (const w of [a.five, a.week]) {
    if (!w || !(w.pct >= 100 || w.locked)) continue;
    const r = resetMs(w);
    if (r !== null && r <= now) continue; // already reset, the usage poll has not caught up
    const end = r ?? now + UNKNOWN_RESET_MS;
    until = until === null ? end : Math.max(until, end);
  }
  return until;
}

// A hit holds the account back for FLAP_WINDOW_MS, or until its reset time if that comes first.
const hitEnd = (h: LimitHit) => Math.min(h.at + FLAP_WINDOW_MS, h.resetAt ?? Infinity);

export function recentHit(name: string, hits: LimitHit[], now: number): LimitHit | null {
  let found: LimitHit | null = null;
  for (const h of hits) if (h.name === name && now < hitEnd(h) && (!found || hitEnd(h) > hitEnd(found))) found = h;
  return found;
}

// Usage that cannot be read (error) is not proof of a block, as before; the hit guard still applies.
export const usable = (a: AccountLike, hits: LimitHit[], now: number) =>
  blockedUntil(a, now) === null && !recentHit(a.name, hits, now);

// The least-used usable account other than `exclude`, to switch to. An account whose usage could
// not be read (error) is not a target: switching to it could fail or land on a blocked login.
export function pickUsable(accounts: AccountLike[], hits: LimitHit[], now: number, exclude: string | null = null): AccountLike | null {
  const pct = (a: AccountLike) => (a.five ? a.five.pct : 50);
  return accounts.filter((a) => a.name !== exclude && !a.error && usable(a, hits, now)).sort((a, b) => pct(a) - pct(b))[0] ?? null;
}

// The earliest moment some account may be usable again (null: no accounts at all).
export function nextUsableAt(accounts: AccountLike[], hits: LimitHit[], now: number): number | null {
  let best: number | null = null;
  for (const a of accounts) {
    const h = recentHit(a.name, hits, now);
    const at = Math.max(blockedUntil(a, now) ?? now, h ? hitEnd(h) : now);
    best = best === null ? at : Math.min(best, at);
  }
  return best;
}

// What to record when a tab hits the limit on `name`: the reset of its blocked window if the usage
// shows one, else no reset (the plain window applies).
export function limitHit(name: string, account: AccountLike | null, now: number): LimitHit {
  return { name, at: now, resetAt: account ? blockedUntil(account, now) : null };
}

export type LimitDecision =
  | { kind: 'follow'; name: string }  // the active account is another usable one: restart the tab on it
  | { kind: 'switch'; name: string }  // switch the global account to this one
  | { kind: 'pause'; resumeAt: number }; // nothing usable: wait (resume prompt once, at resumeAt)

// The tab hit the rate limit on `tabAccount`. Never go to a blocked account or one left for a rate
// limit within FLAP_WINDOW_MS (unless its reset passed); with nothing usable, pause.
// `hits` must already include the hit that triggered this decision.
export function limitDecision(i: { accounts: AccountLike[]; hits: LimitHit[]; now: number; tabAccount: string | null; activeName: string | null }): LimitDecision {
  const { accounts, hits, now, tabAccount, activeName } = i;
  const active = activeName ? accounts.find((a) => a.name === activeName) ?? null : null;
  if (active && active.name !== tabAccount && usable(active, hits, now)) return { kind: 'follow', name: active.name };
  const next = pickUsable(accounts.filter((a) => a.name !== activeName), hits, now, tabAccount);
  if (next) return { kind: 'switch', name: next.name };
  const at = nextUsableAt(accounts, hits, now);
  return { kind: 'pause', resumeAt: (at !== null && at > now ? at : now + FLAP_WINDOW_MS) + 60_000 };
}

// A paused tab is due: continue on the active account if usable, else switch, else look again later.
export function resumeDecision(i: { accounts: AccountLike[]; hits: LimitHit[]; now: number; activeName: string | null }): { kind: 'resume' | 'switch'; name: string } | { kind: 'wait' } {
  const active = i.activeName ? i.accounts.find((a) => a.name === i.activeName) ?? null : null;
  if (active && usable(active, i.hits, i.now)) return { kind: 'resume', name: active.name };
  const next = pickUsable(i.accounts, i.hits, i.now, i.activeName);
  return next ? { kind: 'switch', name: next.name } : { kind: 'wait' };
}

// The resume prompt goes out at most once per pause.
export function takeResumePrompt(pause: { prompted: boolean } | null): boolean {
  if (!pause || pause.prompted) return false;
  pause.prompted = true;
  return true;
}
