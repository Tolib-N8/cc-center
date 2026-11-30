// Accounts: thin layer over the CLI core + periodic usage polling with history.
import fs from 'node:fs';
import path from 'node:path';
import { CCS_DIR, ensureDir } from '../../../src/paths.js';
import { loadProfiles } from '../../../src/profiles.js';
import { activeProfile, currentAccountUuid, snapshotActive, useProfile, addCurrent, removeProfile, renameProfile } from '../../../src/switch.js';
import { usageFor } from '../../../src/usage.js';
import { hookInstalled, statusHooksInstalled, installHook } from '../../../src/hook.js';
import { forecast } from './forecast';
import type { AccountsState, UsagePoint, UsageWindow } from '../shared';

const HISTORY = path.join(CCS_DIR, 'usage-history.jsonl');
const POLL_MS = 2 * 60_000;

type Listener = (s: AccountsState) => void;
const listeners = new Set<Listener>();
let usage = new Map<string, any>();
let updatedAt: number | null = null;
let timer: NodeJS.Timeout | null = null;

const win = (w: any): UsageWindow | null =>
  w ? { pct: w.pct, locked: !!w.locked, resetsAt: w.resetsAt ? new Date(w.resetsAt).toISOString() : null } : null;

export function accountsState(): AccountsState {
  const profiles = loadProfiles();
  const act = activeProfile(profiles);
  const recent = usageHistory(2 * 3600_000);
  const now = Date.now();
  return {
    accounts: profiles.map((p: any) => {
      const u = usage.get(p.name);
      const five = win(u?.five);
      return {
        name: p.name, uuid: p.accountUuid, email: p.email ?? '', plan: p.plan ?? null, active: p.name === act?.name,
        five, week: win(u?.week), error: u?.error ?? null,
        forecast: five ? forecast(recent.filter((x) => x.name === p.name), now, five.pct, five.resetsAt) : null,
      };
    }),
    activeName: act?.name ?? null,
    unsavedLogin: !act && !!currentAccountUuid(),
    updatedAt,
    hooksInstalled: hookInstalled() && statusHooksInstalled(),
  };
}

const emit = () => { const s = accountsState(); for (const l of listeners) l(s); };
// Fired after each usage refresh: proactive switching, resuming paused tabs, the queue.
const refreshed = new Set<(s: AccountsState) => void>();
export const onRefreshed = (fn: (s: AccountsState) => void) => { refreshed.add(fn); return () => refreshed.delete(fn); };
export const onAccounts = (l: Listener) => { listeners.add(l); return () => listeners.delete(l); };

export async function refreshUsage() {
  try { snapshotActive(); } catch {}
  const profiles = loadProfiles();
  const act = activeProfile(profiles);
  const results = process.env.CCS_DEMO_USAGE
    ? demoUsage(profiles)
    : await Promise.all(profiles.map((p: any) => usageFor(p, p.name === act?.name)));
  usage = new Map(profiles.map((p: any, i: number) => [p.name, results[i]]));
  updatedAt = Date.now();
  ensureDir(CCS_DIR);
  const lines = profiles
    .map((p: any, i: number) => results[i].error ? null : JSON.stringify({ at: updatedAt, name: p.name, five: results[i].five?.pct ?? null, week: results[i].week?.pct ?? null }))
    .filter(Boolean);
  if (lines.length) fs.appendFileSync(HISTORY, lines.join('\n') + '\n');
  emit();
  const st = accountsState();
  for (const fn of refreshed) { try { fn(st); } catch (e) { console.error('after refresh', e); } }
}

// Development/screenshots: CCS_DEMO_USAGE=file.json with {"name": {"five": {"pct", "resetsInMin"}, "week": {...}}}
function demoUsage(profiles: any[]) {
  let d: any = {};
  try { d = JSON.parse(fs.readFileSync(process.env.CCS_DEMO_USAGE!, 'utf8')); } catch {}
  const w = (x: any) => x && { pct: x.pct, locked: false, resetsAt: new Date(Date.now() + (x.resetsInMin ?? 60) * 60_000) };
  return profiles.map((p) => (d[p.name] ? { five: w(d[p.name].five), week: w(d[p.name].week), error: null } : { error: 'нет данных' }));
}

export function startPolling() {
  refreshUsage().catch(() => {});
  timer = setInterval(() => refreshUsage().catch(() => {}), POLL_MS);
}
export const stopPolling = () => timer && clearInterval(timer);

export function usageHistory(sinceMs = 7 * 86400_000): UsagePoint[] {
  try {
    const since = Date.now() - sinceMs;
    return fs.readFileSync(HISTORY, 'utf8').split('\n').filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } })
      .filter((p) => p && p.at >= since);
  } catch {
    return [];
  }
}

export function switchTo(name: string) { useProfile(name); emit(); refreshUsage().catch(() => {}); }
export function addAccount(name: string) { addCurrent(name); emit(); refreshUsage().catch(() => {}); }
export function removeAccount(name: string) { removeProfile(name); usage.delete(name); emit(); }
export function renameAccount(a: string, b: string) { renameProfile(a, b); emit(); }
export function setupHooks() { installHook(); emit(); }
export const activeName = (): string | null => activeProfile()?.name ?? null;
export const activeUuid = (): string | null => currentAccountUuid();
