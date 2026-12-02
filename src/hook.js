// Claude Code hook handler, installed by `ccs setup`.
// - Under the desktop app (CCS_APP_SOCKET + CCS_TAB_ID): forwards every event to
//   the app over a unix socket, so tabs can show status and auto-switch.
//   PermissionRequest waits for the user's answer in the app (allow / deny) and
//   falls back to claude's own dialog when the app passes or does not answer.
// - Under the `ccr` wrapper (CCS_SIGNAL_FILE): drops a signal file on rate_limit.
// - Plain `claude`: macOS notification on rate_limit, nothing otherwise.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { CLAUDE_SETTINGS, BACKUP_DIR, CCS_DIR, ensureDir, writeJsonAtomic } from './paths.js';

const HOOK_MARK = 'cc-center';
// The desktop app bundles this file, so it passes the real CLI path via env.
const ccsBin = () => process.env.CCS_BIN_PATH || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'ccs.js');
// Unix socket paths are limited to 104 bytes on macOS; a long CCS_HOME falls back
// to a short, per-user path in /tmp.
const SOCKET_DEFAULT = path.join(CCS_DIR, 'app.sock');
export const APP_SOCKET = Buffer.byteLength(SOCKET_DEFAULT) < 100 ? SOCKET_DEFAULT
  : path.join('/tmp', `cc-center-${process.getuid?.() ?? 0}-${createHash('sha1').update(CCS_DIR).digest('hex').slice(0, 10)}.sock`);

// Events the app uses for tab status. StopFailure is always on (rate-limit switching).
export const STATUS_EVENTS = ['SessionStart', 'UserPromptSubmit', 'Stop', 'Notification', 'PermissionRequest', 'SessionEnd', 'SubagentStart', 'SubagentStop'];
// Claude Code kills a hook after its `timeout` (seconds). The permission hook waits
// for a human, so it gets a long one; the hook itself gives up a bit earlier.
export const PERMISSION_HOOK_TIMEOUT = 900;
const PERMISSION_WAIT_MS = () => Math.max(5, Number(process.env.CCS_PERMISSION_WAIT) || 840) * 1000;

const SUMMARY_MAX = 400;
const pickField = (i) => i.command ?? i.file_path ?? i.notebook_path ?? i.url ?? i.query ?? i.pattern ?? i.description ?? i.prompt;

// One line describing what the tool wants to do, for the app's card.
export function toolSummary(name = '', input = {}) {
  return permissionSummary(name, input).summary;
}

// Tools whose summary can be exact: the field shown, and every other input key allowed next to it
// (with the type it must have). Those keys only describe or narrow what the shown field does. Any
// other key (Bash `dangerouslyDisableSandbox`, `run_in_background`; Grep/Glob `path`…) or any
// other tool → not exact, so the tray never allows something whose effect is partly hidden.
const EXACT_TOOLS = new Map([
  ['Bash', { main: 'command', extra: new Map([['description', 'string'], ['timeout', 'number']]) }],
  ['Read', { main: 'file_path', extra: new Map([['offset', 'number'], ['limit', 'number']]) }],
  ['WebSearch', { main: 'query', extra: new Map() }],
]);

function exactShape(name, i) {
  const spec = EXACT_TOOLS.get(name);
  if (!spec || Array.isArray(i) || typeof i[spec.main] !== 'string') return false;
  for (const k of Object.keys(i)) {
    if (k === spec.main) continue;
    const type = spec.extra.get(k);
    if (!type || typeof i[k] !== type || (type === 'number' && !Number.isFinite(i[k]))) return false;
  }
  return true;
}

// The summary plus `exact`: true only when the tool and all its input keys are whitelisted
// (EXACT_TOOLS) and the summary is the tool's main field itself, unmodified — a string with no
// CR/LF/tab, no $HOME → ~ rewrite, no whitespace collapsed or trimmed, under 400 chars.
// The tray offers "allow" only for exact summaries (what the user reads is what runs).
export function permissionSummary(name = '', input = {}) {
  const i = input && typeof input === 'object' ? input : {};
  const pick = pickField(i);
  const home = process.env.HOME;
  let text = typeof pick === 'string' ? pick : JSON.stringify(i);
  if (home) text = text.split(home + '/').join('~/'); // shorter, and no user name on screen
  const summary = text.replace(/\s+/g, ' ').trim().slice(0, SUMMARY_MAX);
  const exact = exactShape(name, i) && pick === i[EXACT_TOOLS.get(name).main]
    && !/[\r\n\t]/.test(pick) && pick.length < SUMMARY_MAX && summary === pick;
  return { summary, exact };
}

// Labels for the rules "always allow" would add, e.g. `Bash(npm install:*)`.
export function suggestionLabel(suggestions) {
  if (!Array.isArray(suggestions)) return null;
  const parts = [];
  for (const s of suggestions) {
    if (s?.type === 'addRules' && Array.isArray(s.rules)) {
      for (const r of s.rules) parts.push(r.ruleContent ? `${r.toolName}(${r.ruleContent})` : r.toolName);
    } else if (s?.type === 'addDirectories' && Array.isArray(s.directories)) {
      const home = process.env.HOME || '';
      parts.push(...s.directories.map((d) => `доступ к папке ${home && d.startsWith(home) ? '~' + d.slice(home.length) : d}`));
    }
    else if (s?.type === 'setMode' && s.mode) parts.push(`режим ${s.mode}`);
  }
  return parts.length ? parts.join(', ') : null;
}

const QUESTION_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode']);
export function questionText(tool, input = {}) {
  if (tool === 'AskUserQuestion') {
    const q = Array.isArray(input?.questions) ? input.questions[0] : null;
    return `вопрос: ${(q?.question ?? '').replace(/\s+/g, ' ').slice(0, 200)}`;
  }
  return 'план ждёт одобрения';
}

// What the hook prints for the app's answer; null = let claude ask in the terminal.
export function permissionOutput(decision, suggestions) {
  let d = null;
  if (decision === 'allow') d = { behavior: 'allow' };
  else if (decision === 'always') {
    d = { behavior: 'allow' };
    if (Array.isArray(suggestions) && suggestions.length) d.updatedPermissions = suggestions;
  } else if (decision === 'deny') d = { behavior: 'deny', message: 'Отклонено пользователем в CC Center' };
  return d && { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: d } };
}

function sendToApp(sock, msg) {
  return new Promise((resolve) => {
    const c = net.createConnection(sock);
    const done = () => { c.destroy(); resolve(); };
    c.setTimeout(1000, done);
    c.on('error', done);
    c.on('connect', () => c.end(JSON.stringify(msg) + '\n', done));
  });
}

// Sends the request and keeps the connection open until the app answers with
// {"decision": ...}. The app acks right away; no ack within 1.5 s (old app, app
// busy or closed) means we do not wait at all.
function askApp(sock, msg, waitMs) {
  return new Promise((resolve) => {
    const c = net.createConnection(sock);
    let buf = '', acked = false, done = false;
    const finish = (v) => {
      if (done) return;
      done = true; clearTimeout(ackTimer); clearTimeout(waitTimer); c.destroy(); resolve(v);
    };
    const ackTimer = setTimeout(() => { if (!acked) finish(null); }, 1500);
    const waitTimer = setTimeout(() => finish(null), waitMs);
    c.on('error', () => finish(null));
    c.on('close', () => finish(null));
    c.on('connect', () => c.write(JSON.stringify(msg) + '\n'));
    c.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let m; try { m = JSON.parse(line); } catch { continue; }
        if (m.ack) acked = true;
        if (m.decision) finish(m.decision);
      }
    });
  });
}

export async function runHook() {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  let ev = {};
  try { ev = JSON.parse(input); } catch {}
  const event = ev.hook_event_name;

  const sock = process.env.CCS_APP_SOCKET, tab = process.env.CCS_TAB_ID;
  // Questions to the user (checkpoints, plan approval) are answered in the terminal,
  // not with allow/deny: only tell the app what is being asked.
  if (sock && tab && event === 'PermissionRequest' && QUESTION_TOOLS.has(ev.tool_name)) {
    await sendToApp(sock, {
      tabId: tab, event, sessionId: ev.session_id, cwd: ev.cwd, toolName: ev.tool_name,
      message: questionText(ev.tool_name, ev.tool_input), agentType: ev.agent_type ?? null, at: Date.now(),
    });
    return;
  }
  if (sock && tab && event === 'PermissionRequest') {
    const decision = await askApp(sock, {
      type: 'permission', requestId: randomUUID(), tabId: tab, event, sessionId: ev.session_id, cwd: ev.cwd,
      toolName: ev.tool_name ?? null, ...permissionSummary(ev.tool_name, ev.tool_input),
      alwaysLabel: suggestionLabel(ev.permission_suggestions), agentType: ev.agent_type ?? null, at: Date.now(),
    }, PERMISSION_WAIT_MS());
    const out = permissionOutput(decision, ev.permission_suggestions);
    if (out) process.stdout.write(JSON.stringify(out));
    return;
  }
  if (sock && tab) {
    await sendToApp(sock, {
      tabId: tab, event, sessionId: ev.session_id, cwd: ev.cwd, error: ev.error,
      message: ev.message ?? ev.error_details ?? null, toolName: ev.tool_name ?? null,
      transcriptPath: ev.transcript_path ?? null, source: ev.source ?? null,
      prompt: typeof ev.prompt === 'string' ? ev.prompt.slice(0, 300) : null,
      agentId: ev.agent_id ?? null, agentType: ev.agent_type ?? null,
      lastMessage: typeof ev.last_assistant_message === 'string' ? ev.last_assistant_message.slice(-600) : null,
      at: Date.now(),
    });
    return;
  }
  if (event !== 'StopFailure' || ev.error !== 'rate_limit') return;
  const signal = process.env.CCS_SIGNAL_FILE;
  if (signal) {
    fs.writeFileSync(signal, JSON.stringify({ session_id: ev.session_id, cwd: ev.cwd, error: ev.error, at: Date.now() }));
    return;
  }
  const msg = 'Лимит аккаунта исчерпан. Выполни: ccs next, затем claude --continue (или запускай через ccr)';
  execFile('osascript', ['-e', `display notification "${msg}" with title "cc-center"`], () => {});
}

const q = (s) => `'${s.replace(/'/g, `'\\''`)}'`;
// Prefer a stable node path (Homebrew's Cellar path changes on every upgrade).
const nodeBin = () => ['/opt/homebrew/bin/node', '/usr/local/bin/node'].find((p) => fs.existsSync(p)) ?? process.execPath;
export const hookCommand = () => `${q(nodeBin())} ${q(ccsBin())} hook # ${HOOK_MARK}`;
// Status hooks fire constantly; outside the app the shell guard skips starting node at all.
const guardedCommand = () => `[ -z "$CCS_TAB_ID" ] || ${hookCommand()}`;

function readSettings() {
  try { return JSON.parse(fs.readFileSync(CLAUDE_SETTINGS, 'utf8')); } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw new Error(`cannot parse ${CLAUDE_SETTINGS}: ${e.message}`);
  }
}

const isOurs = (h) => typeof h?.command === 'string' && h.command.includes(`# ${HOOK_MARK}`);
const stripOurs = (list = []) =>
  list.map((m) => ({ ...m, hooks: (m.hooks ?? []).filter((h) => !isOurs(h)) })).filter((m) => m.hooks.length);

export function hookInstalled() {
  const s = readSettings();
  return (s.hooks?.StopFailure ?? []).some((m) => (m.hooks ?? []).some(isOurs));
}

export function statusHooksInstalled() {
  const s = readSettings();
  const ok = (e, h) => isOurs(h) && (e !== 'PermissionRequest' || (h.timeout ?? 0) >= PERMISSION_HOOK_TIMEOUT);
  return STATUS_EVENTS.every((e) => (s.hooks?.[e] ?? []).some((m) => (m.hooks ?? []).some((h) => ok(e, h))));
}

function backupSettings() {
  if (!fs.existsSync(CLAUDE_SETTINGS)) return;
  ensureDir(BACKUP_DIR);
  fs.copyFileSync(CLAUDE_SETTINGS, path.join(BACKUP_DIR, `settings.json.${Date.now()}`));
}

export function installHook() {
  const s = readSettings();
  s.hooks ??= {};
  s.hooks.StopFailure = [...stripOurs(s.hooks.StopFailure), { matcher: 'rate_limit', hooks: [{ type: 'command', command: hookCommand() }] }];
  for (const e of STATUS_EVENTS) {
    const hook = { type: 'command', command: guardedCommand() };
    if (e === 'PermissionRequest') hook.timeout = PERMISSION_HOOK_TIMEOUT;
    s.hooks[e] = [...stripOurs(s.hooks[e]), { hooks: [hook] }];
  }
  backupSettings();
  writeJsonAtomic(CLAUDE_SETTINGS, s);
}

export function uninstallHook() {
  const s = readSettings();
  if (!s.hooks) return;
  for (const e of ['StopFailure', ...STATUS_EVENTS]) {
    if (!s.hooks[e]) continue;
    const list = stripOurs(s.hooks[e]);
    if (list.length) s.hooks[e] = list; else delete s.hooks[e];
  }
  backupSettings();
  writeJsonAtomic(CLAUDE_SETTINGS, s);
}
