// Permission requests that agents are waiting on. Each one holds the open socket of
// a `ccs hook` process; answering writes {"decision": ...} to it.
import type net from 'node:net';
import type { PermissionDecision, PermissionInfo } from '../shared';

interface Pending { info: PermissionInfo; sock: net.Socket }

const pending = new Map<string, Pending>();
let listener: (list: PermissionInfo[]) => void = () => {};

export const onPermissions = (fn: (list: PermissionInfo[]) => void) => { listener = fn; };
export const listPermissions = (): PermissionInfo[] => [...pending.values()].map((p) => p.info).sort((a, b) => a.at - b.at);
export const pendingForTab = (tabId: string) => listPermissions().filter((p) => p.tabId === tabId);
const notify = () => listener(listPermissions());

export function addPermission(info: PermissionInfo, sock: net.Socket) {
  pending.set(info.id, { info, sock });
  // The hook gave up (timeout) or claude went away: the card is no longer answerable.
  sock.on('close', () => { if (pending.get(info.id)?.sock === sock) { pending.delete(info.id); notify(); } });
  notify();
}

// Returns the answered request, or null if it is already gone.
export function answerPermission(id: string, decision: PermissionDecision): PermissionInfo | null {
  const p = pending.get(id);
  if (!p) return null;
  pending.delete(id);
  try { p.sock.end(JSON.stringify({ decision }) + '\n'); } catch {}
  notify();
  return p.info;
}

// Hand every request of a tab back to claude's own dialog (tab restarted, moved on…).
export function releaseTab(tabId: string) {
  for (const p of pendingForTab(tabId)) answerPermission(p.id, 'terminal');
}
