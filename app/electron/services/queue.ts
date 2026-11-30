// Task queue: prompts that start as new agent tabs later — when an account has room
// or at a set time. Stored in ~/.cc-center/queue.json so it survives restarts.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { CCS_DIR, writeJsonAtomic } from '../../../src/paths.js';
import { getState } from './store';
import * as accounts from './accounts';
import type { AccountsState, QueueItem, QueueRequest, TabInfo } from '../shared';

const FILE = path.join(CCS_DIR, 'queue.json');
let items: QueueItem[] = load();
let listener: (list: QueueItem[]) => void = () => {};
let deps: { createTab: (req: any) => TabInfo; listTabs: () => TabInfo[] } | null = null;

function load(): QueueItem[] {
  try { const d = JSON.parse(fs.readFileSync(FILE, 'utf8')); return Array.isArray(d) ? d : []; } catch { return []; }
}
function save() {
  try { writeJsonAtomic(FILE, items); } catch {}
  listener(listQueue());
}

export const listQueue = () => [...items];
export const onQueue = (fn: (list: QueueItem[]) => void) => { listener = fn; };
export const hasWaiting = () => items.some((i) => i.status === 'waiting');

export function addTask(req: QueueRequest): QueueItem {
  if (!req.prompt?.trim()) throw new Error('Напиши задачу для агента');
  if (req.when !== 'free' && Number.isNaN(Date.parse(req.when))) throw new Error('Не понял время запуска');
  const item: QueueItem = {
    id: randomUUID().slice(0, 8), cwd: req.cwd, title: req.title || path.basename(req.cwd), presetId: req.presetId ?? null,
    worktree: req.worktree ?? null, prompt: req.prompt.trim(), when: req.when, status: 'waiting', createdAt: Date.now(),
    startedAt: null, tabId: null, error: null,
  };
  items.push(item);
  save();
  setTimeout(() => tick(), 0);
  return item;
}

export function removeTask(id: string) { items = items.filter((i) => i.id !== id); save(); }

export function runNow(id: string) {
  const it = items.find((i) => i.id === id && i.status === 'waiting');
  if (!it) throw new Error('Задача уже запущена или удалена');
  start(it);
}

function start(it: QueueItem) {
  try {
    const tab = deps!.createTab({ cwd: it.cwd, presetId: it.presetId ?? undefined, worktree: it.worktree, title: it.title, prompt: it.prompt });
    Object.assign(it, { status: 'started', startedAt: Date.now(), tabId: tab.id, error: null });
  } catch (e) {
    Object.assign(it, { status: 'failed', error: (e as Error).message });
  }
  save();
}

const blocked = (a: AccountsState['accounts'][number]) =>
  !!a.five && (a.five.pct >= 100 || a.five.locked || (a.week?.pct ?? 0) >= 100 || !!a.week?.locked);

// Start due tasks while there is a free slot and an account with room.
export function tick(st: AccountsState = accounts.accountsState()) {
  if (!deps) return;
  const now = Date.now();
  const due = items.filter((i) => i.status === 'waiting' && (i.when === 'free' || Date.parse(i.when) <= now));
  if (!due.length) return;
  const th = getState().settings.switchAt || 100;
  const act = st.accounts.find((a) => a.active);
  // No usage data (no saved accounts) → do not hold tasks back.
  const room = !st.accounts.length || !act?.five || (!blocked(act) && act.five.pct < th);
  if (!room) {
    const free = st.accounts.find((a) => !a.active && !a.error && a.five && !blocked(a) && a.five.pct < th);
    if (!free) return;
    accounts.switchTo(free.name);
  }
  const busy = new Set(deps.listTabs().filter((t) => ['starting', 'ready', 'working', 'waiting', 'switching'].includes(t.status)).map((t) => t.id));
  let running = items.filter((i) => i.status === 'started' && i.tabId && busy.has(i.tabId)).length;
  const limit = Math.max(1, getState().settings.queueParallel || 1);
  for (const it of due.sort((a, b) => a.createdAt - b.createdAt)) {
    if (running >= limit) break;
    start(it);
    running++;
  }
}

export function startQueue(d: NonNullable<typeof deps>) {
  deps = d;
  accounts.onRefreshed((st) => tick(st));
  setInterval(() => tick(), 60_000);
  // Finished queue tasks free a slot: look again when tabs change (cheap).
  setTimeout(() => tick(), 3000);
}
