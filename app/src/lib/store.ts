// Tiny global store for the renderer (no extra deps).
import { useSyncExternalStore } from 'react';
import { api, type TabInfo, type AccountsState, type AppState, type PermissionInfo, type PermissionDecision, type QueueItem, type AppNavigate, type Review } from './api';
import type { StaleTabs } from '../../electron/shared';

export type View = 'agents' | 'queue' | 'sessions' | 'usage' | 'settings';

interface UiState {
  view: View;
  tabs: TabInfo[];
  activeTab: string | null;
  accounts: AccountsState | null;
  app: AppState | null;
  newTabOpen: boolean;
  newTabCwd: string | null;
  newTabQuick: boolean; // opened by the global shortcut: focus the task field
  paletteOpen: boolean;
  toast: { text: string; err?: boolean } | null;
  staleTabs: StaleTabs | null; // tabs left on the previous account after a switch (banner)
  perms: PermissionInfo[];
  changesOpen: boolean;
  teamOpen: boolean;
  reviewOpen: boolean;
  previewOpen: boolean;
  reviews: Review[];
  agentsGrid: boolean;
  queue: QueueItem[];
  changesCount: Record<string, number>;
}

let state: UiState = {
  view: 'agents', tabs: [], activeTab: null, accounts: null, app: null,
  newTabOpen: false, newTabCwd: null, newTabQuick: false, paletteOpen: false, toast: null, staleTabs: null, perms: [], changesOpen: false, teamOpen: false, reviewOpen: false, previewOpen: false, reviews: [], agentsGrid: false, changesCount: {}, queue: [],
};
const subs = new Set<() => void>();

export function set(patch: Partial<UiState> | ((s: UiState) => Partial<UiState>)) {
  state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) };
  for (const s of subs) s();
}
export const get = () => state;
export function useUi<T>(sel: (s: UiState) => T): T {
  return useSyncExternalStore((cb) => { subs.add(cb); return () => subs.delete(cb); }, () => sel(state));
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function toast(text: string, err = false) {
  set({ toast: { text, err } });
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => set({ toast: null }), err ? 6000 : 3200);
}

export async function run<T>(p: Promise<T>, ok?: string): Promise<T | undefined> {
  try { const r = await p; if (ok) toast(ok); return r; }
  catch (e: any) { toast(String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), true); return undefined; }
}

export async function init() {
  // Subscribe first: anything that changes while the initial fetch runs is not lost.
  api.tabs.onUpdate((tabs: TabInfo[]) => set((s) => ({
    tabs,
    activeTab: tabs.some((t) => t.id === s.activeTab) ? s.activeTab : tabs[tabs.length - 1]?.id ?? null,
  })));
  api.accounts.onUpdate((accounts: AccountsState) => set({ accounts }));
  api.perm.onUpdate((perms: PermissionInfo[]) => set({ perms }));
  api.tabs.onFocus((id: string) => set({ view: 'agents', activeTab: id }));
  api.onNavigate((n: AppNavigate) => {
    if (n?.view === 'queue') set({ view: 'queue' });
    else if (n?.view === 'agents' && typeof n.tabId === 'string') {
      const id = n.tabId;
      set((s) => (s.tabs.some((t) => t.id === id)
        ? { view: 'agents', activeTab: id, agentsGrid: false, changesOpen: false, teamOpen: !!n.team, reviewOpen: !!n.review, previewOpen: false }
        : {}));
    }
  });
  api.queue.onUpdate((queue: QueueItem[]) => set({ queue }));
  api.review.onUpdate((reviews: Review[]) => set({ reviews }));
  api.onNotice((text: string) => toast(text));
  api.tabs.onStaleOffer((s: StaleTabs) => set({ staleTabs: s }));
  api.onQuickTask(() => set({ newTabOpen: true, newTabCwd: null, newTabQuick: true }));
  const [tabs, accounts, app, perms, queue, reviews] = await Promise.all([api.tabs.list(), api.accounts.state(), api.store.get(), api.perm.list(), api.queue.list(), api.review.list()]);
  set((s) => ({ tabs, accounts: s.accounts ?? accounts, app, perms, queue, reviews, activeTab: s.activeTab ?? tabs[0]?.id ?? null }));
}

export async function openTab(req: Parameters<typeof api.tabs.create>[0]) {
  const info = await run(api.tabs.create(req) as Promise<TabInfo>);
  if (info) set({ activeTab: info.id, view: 'agents', newTabOpen: false, newTabQuick: false, agentsGrid: false });
  return info;
}

export async function saveApp(patch: Partial<AppState>) {
  const app = await run(api.store.update(patch) as Promise<AppState>);
  if (app) set({ app });
}

export async function switchAccount(name: string) {
  const r = await run(api.accounts.switch(name), `Активен «${name}»`);
  if (r === undefined && get().toast?.err) return;
  const stale = (await api.tabs.stale()) as StaleTabs;
  set({ staleTabs: stale.quiet.length || stale.busy.length ? stale : null });
}

export function answerPerm(id: string, decision: PermissionDecision) {
  return run(api.perm.answer(id, decision));
}
