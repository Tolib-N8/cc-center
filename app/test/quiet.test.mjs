// Restarts never interrupt running work (quiet check, deferred restarts), the early warning for a
// working tab's old account, and the anti-flapping guard for limit switches. No GUI, no node-pty,
// no keychain: pure helpers plus a TeamTracker over a synthetic session on disk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  QUIET_GRACE_MS, STARTING_MAX_MS, FLAP_WINDOW_MS, quietReason, isQuiet, refusalText, restartConfirmText, restartDecision, deferredAction,
  shouldFireDeferred, switchPlan, oldAccountWarning, blockedUntil, usable, pickUsable, nextUsableAt, limitHit, limitDecision,
  resumeDecision, takeResumePrompt, INPUT_GRACE_MS, isUserInput, restartPlan,
} from '../electron/services/quiet.ts';
import { TeamTracker } from '../electron/services/team.ts';
import { buildTrayMenu } from '../electron/services/trayMenu.ts';

const NOW = 1_800_000_000_000;
const act = (over = {}) => ({ status: 'done', hasProc: true, pendingPerms: 0, runningAgents: 0, pendingBackground: 0, lastWriteAt: NOW - 60_000, now: NOW, ...over });

// ---------- quietReason ----------

test('quietReason: every branch', () => {
  assert.equal(quietReason(act()), null);
  assert.equal(isQuiet(act()), true);
  for (const s of ['starting', 'working', 'switching']) assert.equal(quietReason(act({ status: s })), 'Claude отвечает');
  assert.equal(quietReason(act({ status: 'waiting' })), 'ждёт ответа');
  assert.equal(quietReason(act({ pendingPerms: 1 })), 'ждёт разрешения');
  assert.equal(quietReason(act({ runningAgents: 2 })), 'работают агенты: 2');
  assert.equal(quietReason(act({ pendingBackground: 1 })), 'фоновая задача');
  assert.equal(quietReason(act({ lastWriteAt: NOW - 5000 })), 'только что работал');
  for (const s of ['ready', 'done', 'error']) assert.equal(quietReason(act({ status: s })), null, s);
  // own paths: paused (resumePaused), exited / no process (restart on Enter)
  assert.equal(quietReason(act({ status: 'paused', runningAgents: 3 })), null);
  assert.equal(quietReason(act({ status: 'exited', lastWriteAt: NOW })), null);
  assert.equal(quietReason(act({ status: 'working', hasProc: false })), null);
});

test('quietReason: order — lead first, then permission, agents, background, grace', () => {
  assert.equal(quietReason(act({ status: 'working', pendingPerms: 1, runningAgents: 1 })), 'Claude отвечает');
  assert.equal(quietReason(act({ pendingPerms: 1, runningAgents: 1 })), 'ждёт разрешения');
  assert.equal(quietReason(act({ runningAgents: 1, pendingBackground: 1, lastWriteAt: NOW })), 'работают агенты: 1');
  assert.equal(quietReason(act({ pendingBackground: 1, lastWriteAt: NOW })), 'фоновая задача');
});

test('quietReason: `starting` counts for STARTING_MAX_MS only (no status hooks → it never ends)', () => {
  assert.equal(quietReason(act({ status: 'starting', statusSince: NOW - STARTING_MAX_MS + 1 })), 'Claude отвечает');
  assert.equal(quietReason(act({ status: 'starting', statusSince: NOW - STARTING_MAX_MS })), null);
  assert.equal(quietReason(act({ status: 'starting', statusSince: NOW - STARTING_MAX_MS, lastWriteAt: NOW - 1000 })), 'только что работал');
  assert.equal(quietReason(act({ status: 'working', statusSince: NOW - 10 * STARTING_MAX_MS })), 'Claude отвечает', 'only starting is capped');
});

test('quietReason: grace boundary', () => {
  assert.equal(QUIET_GRACE_MS, 20_000);
  assert.equal(quietReason(act({ lastWriteAt: NOW - 19_999 })), 'только что работал');
  assert.equal(quietReason(act({ lastWriteAt: NOW - 20_000 })), null);
});

test('refusal and restart confirmation texts', () => {
  assert.equal(refusalText('работают агенты: 2'), 'Сейчас работают агенты: 2. Дождись, пока закончат.');
  assert.match(refusalText('Claude отвечает'), /Дождись конца ответа/);
  assert.match(refusalText('ждёт разрешения'), /разрешения/);
  assert.match(refusalText('только что работал'), /Подожди/);
  assert.equal(restartConfirmText(2, 'работают агенты: 2'), 'Вкладка ещё работает (агенты/фоновые задачи). Перезапуск остановит 2 агента. Перезапустить?');
  assert.match(restartConfirmText(1, null), /остановит 1 агент\./);
  assert.match(restartConfirmText(5, null), /остановит 5 агентов\./);
  assert.match(restartConfirmText(11, null), /остановит 11 агентов\./);
  assert.match(restartConfirmText(0, 'фоновая задача'), /\(фоновая задача\)\. Перезапуск прервёт её работу/);
});

// ---------- restart decisions ----------

test('restartDecision / deferredAction', () => {
  assert.equal(restartDecision({ stale: true, quiet: true, hasProc: true }), 'now');
  assert.equal(restartDecision({ stale: true, quiet: false, hasProc: true }), 'defer');
  assert.equal(restartDecision({ stale: false, quiet: true, hasProc: true }), 'none');
  assert.equal(restartDecision({ stale: true, quiet: true, hasProc: false }), 'none');
  assert.equal(restartDecision({ stale: true, quiet: true, hasProc: true, paused: true }), 'none');

  const d = (o) => deferredAction({ pending: true, stale: true, quiet: true, hasProc: true, ...o });
  assert.equal(d({}), 'fire');
  assert.equal(d({ quiet: false }), 'keep', 'not quiet yet: wait');
  assert.equal(d({ stale: false }), 'drop', 'switched back to its account');
  assert.equal(d({ hasProc: false }), 'drop');
  assert.equal(d({ paused: true }), 'keep', 'resumePaused restarts it with the prompt');
  assert.equal(d({ pending: false }), 'keep');
  assert.equal(shouldFireDeferred({ pending: true, stale: true, quiet: true, hasProc: true }), true);
});

test('switchPlan splits quiet and busy stale tabs', () => {
  const plan = switchPlan([
    { id: 'a', stale: true, quiet: true },
    { id: 'b', stale: true, quiet: false },
    { id: 'c', stale: false, quiet: true },
    { id: 'd', stale: false, quiet: false },
    { id: 'e', stale: true, quiet: true },
  ]);
  assert.deepEqual(plan, { restartNow: ['a', 'e'], deferred: ['b'] });
});

test('a Stop from the lead while a subagent runs does not fire the deferred restart', () => {
  // the lead just finished its turn: status done, one agent still running
  const reason = quietReason(act({ status: 'done', runningAgents: 1, lastWriteAt: NOW }));
  assert.equal(reason, 'работают агенты: 1');
  assert.equal(deferredAction({ pending: true, stale: true, quiet: reason === null, hasProc: true }), 'keep');
  // a pending permission or a fresh transcript write also blocks it
  assert.equal(deferredAction({ pending: true, stale: true, quiet: isQuiet(act({ pendingPerms: 1 })), hasProc: true }), 'keep');
  assert.equal(deferredAction({ pending: true, stale: true, quiet: isQuiet(act({ lastWriteAt: NOW - 1000 })), hasProc: true }), 'keep');
});

// ---------- TeamTracker.activity ----------

const L = (o) => JSON.stringify(o) + '\n';
const iso = (ms) => new Date(ms).toISOString();

// A lead transcript (last line `leadAgo` ms ago) and subagents { id, ago, finished } with the last
// line `ago` ms before now.
function liveSession(leadAgo, agents) {
  const now = Date.now();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ccs-quiet-'));
  const main = path.join(root, 'S.jsonl');
  fs.writeFileSync(main,
    L({ type: 'user', timestamp: iso(now - leadAgo - 1000), message: { content: 'go' } }) +
    L({ type: 'assistant', timestamp: iso(now - leadAgo), message: { id: 'm1', content: [{ type: 'text', text: 'ok' }], usage: { output_tokens: 1 } } }));
  const sub = path.join(root, 'S', 'subagents');
  fs.mkdirSync(sub, { recursive: true });
  for (const a of agents) {
    fs.writeFileSync(path.join(sub, `agent-${a.id}.meta.json`), JSON.stringify({ agentType: 'team-developer', description: a.id, finished: !!a.finished }));
    fs.writeFileSync(path.join(sub, `agent-${a.id}.jsonl`),
      L({ type: 'user', isSidechain: true, timestamp: iso(now - a.ago - 1000), message: { content: 'task' } }) +
      L({ type: 'assistant', isSidechain: true, timestamp: iso(now - a.ago), message: { id: `m-${a.id}`, content: [{ type: 'tool_use', id: `t-${a.id}`, name: 'Bash', input: { command: 'npm test' } }] } }));
  }
  const tr = new TeamTracker(root);
  tr.setTranscript(main);
  return tr;
}

test('activity: lead done + 1 running subagent → not quiet; after SubagentStop + grace → quiet', () => {
  const tr = liveSession(60_000, [{ id: 'dev1', ago: 2000 }, { id: 'old', ago: 30_000, finished: true }]);
  tr.refresh(false); // the lead is not busy (done)
  let a = tr.activity();
  assert.equal(a.runningAgents, 1);
  assert.equal(a.pendingBackground, 0);
  const now = Date.now();
  assert.ok(now - a.lastWriteAt < 5000, 'lastWriteAt is the newest of the lead and agent tails');
  assert.equal(quietReason({ status: 'done', hasProc: true, pendingPerms: 0, ...a, now }), 'работают агенты: 1');
  assert.equal(restartDecision({ stale: true, quiet: false, hasProc: true }), 'defer', 'a proactive switch does not restart it');

  tr.onHook('SubagentStop', 'dev1', 'team-developer');
  tr.refresh(false);
  a = tr.activity();
  assert.equal(a.runningAgents, 0);
  assert.equal(quietReason({ status: 'done', hasProc: true, pendingPerms: 0, ...a, now }), 'только что работал', 'grace after the last write');
  const later = a.lastWriteAt + QUIET_GRACE_MS;
  assert.equal(quietReason({ status: 'done', hasProc: true, pendingPerms: 0, ...a, now: later }), null);
  assert.equal(deferredAction({ pending: true, stale: true, quiet: true, hasProc: true }), 'fire');
});

test('activity: agents of ALL runs count, not only the default run', () => {
  const tr = liveSession(60_000, [{ id: 'r1', ago: 1000 }, { id: 'r2', ago: 1500 }]);
  tr.refresh(true);
  assert.equal(tr.activity().runningAgents, 2);
});

test('activity: a silent agent marked stopped still counts for a while; refresh() is unchanged', () => {
  const tr = liveSession(15 * 60_000, [{ id: 'quiet5', ago: 5 * 60_000 }, { id: 'dead', ago: 12 * 60_000 }]);
  tr.refresh(false);
  // the stale rule of refresh(tabBusy) is as before: both silent > 3 min with the lead idle → stopped
  assert.deepEqual(tr.agents().map((x) => [x.id, x.status]).sort(), [['dead', 'stopped'], ['quiet5', 'stopped']]);
  // for restarts the one silent for 5 min still counts, the one silent for 12 min does not
  assert.equal(tr.activity().runningAgents, 1);
  assert.equal(tr.activity(Date.now() + 6 * 60_000).runningAgents, 0);
});

// ---------- early warning ----------

const acc = (name, five, week = 10, over = {}) => ({ name, error: null, five: five == null ? null : { pct: five, locked: false, resetsAt: null }, week: { pct: week, locked: false, resetsAt: null }, ...over });

test('oldAccountWarning: text and threshold', () => {
  const busy = { stale: true, quiet: false, hasProc: true };
  assert.equal(oldAccountWarning(busy, acc('work', 92), 0), 'старый аккаунт «work» на 92%', 'switchAt 0 → 90% default');
  assert.equal(oldAccountWarning(busy, acc('work', 89.6), 0), null);
  assert.equal(oldAccountWarning(busy, acc('work', 90), 0), 'старый аккаунт «work» на 90%');
  assert.equal(oldAccountWarning(busy, acc('work', 86), 85), 'старый аккаунт «work» на 86%');
  assert.equal(oldAccountWarning(busy, acc('work', 50, 97), 95), 'старый аккаунт «work» на 97%', 'the week counts too');
  assert.equal(oldAccountWarning({ ...busy, quiet: true }, acc('work', 99), 0), null, 'quiet tabs restart instead');
  assert.equal(oldAccountWarning({ ...busy, stale: false }, acc('work', 99), 0), null, 'on the active account');
  assert.equal(oldAccountWarning({ ...busy, hasProc: false }, acc('work', 99), 0), null);
  assert.equal(oldAccountWarning(busy, null, 0), null);
  assert.equal(oldAccountWarning(busy, acc('work', null, 10), 0), null);
});

test('tray agent row shows the warning', () => {
  const tab = { id: 't1', title: 'api', status: 'done', statusText: '', agent: 'team-lead', team: null, warn: 'старый аккаунт «work» на 92%' };
  const m = buildTrayMenu({ accounts: [], activeName: null, tabs: [tab], perms: [], queue: [], now: 0 });
  const row = m.find((x) => x.label?.includes('api'));
  assert.ok(row.sublabel.startsWith('⚠ старый аккаунт «work» на 92% · главный'), row.sublabel); // first, then the usual parts (capped)
  const plain = buildTrayMenu({ accounts: [], activeName: null, tabs: [{ ...tab, warn: null }], perms: [], queue: [], now: 0 });
  assert.equal(plain.find((x) => x.label?.includes('api')).sublabel, 'главный программист');
});

// ---------- anti-flapping ----------

const H = 3600_000;
const win = (pct, resetIn, locked = false) => ({ pct, locked, resetsAt: resetIn == null ? null : NOW + resetIn });

test('blockedUntil / usable', () => {
  assert.equal(blockedUntil({ name: 'a', five: win(100, 2 * H), week: win(10, 50 * H) }, NOW), NOW + 2 * H);
  assert.equal(blockedUntil({ name: 'a', five: win(40, 2 * H), week: win(100, 50 * H) }, NOW), NOW + 50 * H, 'the later of the blocked windows');
  assert.equal(blockedUntil({ name: 'a', five: win(30, 2 * H, true), week: null }, NOW), NOW + 2 * H, 'locked');
  assert.equal(blockedUntil({ name: 'a', five: win(100, -60_000), week: null }, NOW), null, 'reset passed');
  assert.equal(blockedUntil({ name: 'a', five: win(100, null), week: null }, NOW), NOW + H, 'unknown reset → 1 h');
  assert.equal(blockedUntil({ name: 'a', five: win(99, H), week: null }, NOW), null);
  const hit = { name: 'a', at: NOW - 10 * 60_000, resetAt: null };
  assert.equal(usable({ name: 'a', five: win(50, H), week: null }, [hit], NOW), false, 'left for a limit 10 min ago');
  assert.equal(usable({ name: 'a', five: win(50, H), week: null }, [hit], NOW - 10 * 60_000 + FLAP_WINDOW_MS), true, 'window over');
  assert.equal(usable({ name: 'a', five: win(50, H), week: null }, [{ ...hit, resetAt: NOW - 1 }], NOW), true, 'its reset passed');
  assert.equal(usable({ name: 'b', five: win(50, H), week: null }, [hit], NOW), true);
});

test('overnight: both accounts at the limit → one switch, then a pause, never back and forth', () => {
  // usage lags: B still shows 95 % when the switch happens
  let accounts = [{ name: 'A', five: win(100, 2 * H), week: win(40, 50 * H) }, { name: 'B', five: win(95, 3 * H), week: win(40, 50 * H) }];
  let hits = [limitHit('A', accounts[0], NOW)];
  assert.deepEqual(hits[0], { name: 'A', at: NOW, resetAt: NOW + 2 * H });
  const first = limitDecision({ accounts, hits, now: NOW, tabAccount: 'A', activeName: 'A' });
  assert.deepEqual(first, { kind: 'switch', name: 'B' });

  // B hits the limit 2 min later, its usage still shows 97 %: A was left 2 min ago → no switch back
  const t2 = NOW + 2 * 60_000;
  accounts = [{ name: 'A', five: win(80, 2 * H), week: win(40, 50 * H) }, { name: 'B', five: win(97, 3 * H), week: win(40, 50 * H) }];
  hits = [...hits, limitHit('B', accounts[1], t2)];
  const second = limitDecision({ accounts, hits, now: t2, tabAccount: 'B', activeName: 'B' });
  assert.equal(second.kind, 'pause');
  // A becomes usable when its 30 min window ends (its reset is later); +1 min margin
  assert.equal(second.resumeAt, NOW + FLAP_WINDOW_MS + 60_000);
  assert.equal(nextUsableAt(accounts, hits, t2), NOW + FLAP_WINDOW_MS);

  // a second tab on B hitting the limit meanwhile does not flip either
  assert.equal(limitDecision({ accounts, hits, now: t2 + 1000, tabAccount: 'B', activeName: 'B' }).kind, 'pause');

  // at resume time: A is free of the guard again (B is still held back)
  const t3 = second.resumeAt;
  assert.deepEqual(resumeDecision({ accounts, hits, now: t3, activeName: 'B' }), { kind: 'switch', name: 'A' });
  // still inside both windows → wait
  assert.deepEqual(resumeDecision({ accounts, hits, now: t2 + 60_000, activeName: 'B' }), { kind: 'wait' });
});

test('limitDecision: never to a blocked account; follow a usable active one; pause with nothing usable', () => {
  const accounts = [
    { name: 'A', five: win(100, H), week: null },
    { name: 'B', five: win(100, 2 * H, true), week: null },
    { name: 'C', five: win(30, H), week: null },
  ];
  const hits = [limitHit('A', accounts[0], NOW)];
  assert.deepEqual(limitDecision({ accounts, hits, now: NOW, tabAccount: 'A', activeName: 'A' }), { kind: 'switch', name: 'C' });
  // another tab already switched to C: follow it
  assert.deepEqual(limitDecision({ accounts, hits, now: NOW, tabAccount: 'A', activeName: 'C' }), { kind: 'follow', name: 'C' });
  // the active account was itself left for a limit just now: do not follow, pick another
  const both = [...hits, limitHit('C', accounts[2], NOW)];
  const d = limitDecision({ accounts, hits: both, now: NOW, tabAccount: 'A', activeName: 'C' });
  assert.equal(d.kind, 'pause');
  // A is blocked for 1 h, B for 2 h, C only by its 30 min hit window → the earliest is C (+1 min)
  assert.equal(d.resumeAt, NOW + FLAP_WINDOW_MS + 60_000);
});

test('limitDecision: no accounts → pause 30 min; accounts with unreadable usage are not switch targets', () => {
  const d = limitDecision({ accounts: [], hits: [], now: NOW, tabAccount: null, activeName: null });
  assert.deepEqual(d, { kind: 'pause', resumeAt: NOW + FLAP_WINDOW_MS + 60_000 });
  const accounts = [{ name: 'A', five: win(100, H), week: null }, { name: 'X', error: 'HTTP 500', five: null, week: null }];
  assert.equal(pickUsable(accounts, [], NOW, 'A'), null);
  assert.equal(limitDecision({ accounts, hits: [limitHit('A', accounts[0], NOW)], now: NOW, tabAccount: 'A', activeName: 'A' }).kind, 'pause');
});

test('pickUsable: least used, unknown usage ranks as 50 %', () => {
  const accounts = [{ name: 'a', five: win(70, H), week: null }, { name: 'b', five: null, week: null }, { name: 'c', five: win(20, H), week: null }];
  assert.equal(pickUsable(accounts, [], NOW).name, 'c');
  assert.equal(pickUsable(accounts, [], NOW, 'c').name, 'b');
});

test('the resume prompt goes out at most once per pause', () => {
  const pause = { prompted: false };
  assert.equal(takeResumePrompt(pause), true);
  assert.equal(takeResumePrompt(pause), false);
  assert.equal(takeResumePrompt(null), false);
  assert.equal(takeResumePrompt({ prompted: false }), true, 'a new pause gets its own prompt');
});

// ---------- input in the terminal (round 1 fix) ----------

test('quietReason: keyboard input within INPUT_GRACE_MS is not quiet, after it is (boundary)', () => {
  assert.ok(INPUT_GRACE_MS >= QUIET_GRACE_MS);
  assert.equal(quietReason(act({ lastInputAt: NOW })), 'печатает');
  assert.equal(quietReason(act({ lastInputAt: NOW - INPUT_GRACE_MS + 1 })), 'печатает');
  assert.equal(quietReason(act({ lastInputAt: NOW - INPUT_GRACE_MS })), null);
  assert.equal(quietReason(act({ lastInputAt: NOW - INPUT_GRACE_MS - 5_000 })), null);
  // No input recorded (0 / missing) never blocks.
  assert.equal(quietReason(act({ lastInputAt: 0 })), null);
  assert.equal(quietReason(act()), null);
  // Lead busy still wins; no process / paused stay quiet (their own paths).
  assert.equal(quietReason(act({ status: 'working', lastInputAt: NOW })), 'Claude отвечает');
  assert.equal(quietReason(act({ hasProc: false, lastInputAt: NOW })), null);
  assert.equal(refusalText('печатает').includes('сообщение'), true);
});

test('deferred restart does not fire between Enter and UserPromptSubmit', () => {
  // The lead finished (done), nothing runs, the last transcript write is old; the user just pressed Enter.
  const typed = act({ status: 'done', lastInputAt: NOW - 200 });
  assert.equal(isQuiet(typed), false);
  assert.equal(deferredAction({ pending: true, stale: true, hasProc: true, quiet: isQuiet(typed) }), 'keep');
  // Once the window passed without UserPromptSubmit (nothing was sent), it fires.
  const later = act({ status: 'done', lastInputAt: NOW - INPUT_GRACE_MS - 1 });
  assert.equal(deferredAction({ pending: true, stale: true, hasProc: true, quiet: isQuiet(later) }), 'fire');
});

test('isUserInput: keys count, terminal replies do not', () => {
  for (const k of ['a', 'hello', '\r', '\x1b[A', '\x1b', '\x7f', '\x1b[200~text\x1b[201~', '\x03']) assert.equal(isUserInput(k), true, JSON.stringify(k));
  for (const r of ['', '\x1b[I', '\x1b[O', '\x1b[I\x1b[O', '\x1b[12;40R', '\x1b[?1;2c', '\x1b[>0;276;0c', '\x1b[?2004;1$y',
    '\x1b]11;rgb:0000/0000/0000\x07', '\x1b]10;rgb:ffff/ffff/ffff\x1b\\', '\x1bP1$r0m\x1b\\']) assert.equal(isUserInput(r), false, JSON.stringify(r));
  // A reply glued to a real key is input.
  assert.equal(isUserInput('\x1b[Ia'), true);
});

test('restartPlan: a blocked restart never kills a running claude', () => {
  assert.equal(restartPlan({ blocked: false, hasProc: true }), 'spawn');
  assert.equal(restartPlan({ blocked: false, hasProc: false }), 'spawn');
  assert.equal(restartPlan({ blocked: true, hasProc: true }), 'keep');
  assert.equal(restartPlan({ blocked: true, hasProc: false }), 'refuse');
});
