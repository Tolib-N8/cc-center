// Menu bar item. The menu, title, tooltip and click routing come from the pure model in
// trayMenu.ts and the icon from trayIcon.ts; this file only turns them into Electron calls.
import { Tray, Menu, nativeImage, app } from 'electron';
import type { MenuItemConstructorOptions, NativeImage } from 'electron';
import * as accounts from './accounts';
import * as tabs from './tabs';
import * as queue from './queue';
import { listPermissions } from './permissions';
import { buildTrayMenu, createThrottle, dispatchTrayAction, menuKey, trayAttention, trayTitle, trayTooltip } from './trayMenu';
import type { TrayHandlers, TrayInput, TrayItem, TrayTab } from './trayMenu';
import { TRAY_MASKS, maskToBitmap } from './trayIcon';
import type { TrayMaskSet } from './trayIcon';
import type { AccountsState, TabInfo } from '../shared';

export interface TrayDeps {
  show(): void;
  focusTab(tabId: string): void;
  openTeam(tabId: string): void;
  openQueue(): void;
  newTask(): void;
}

const TICK_MS = 60_000; // forecast and reset times move with the clock

let tray: Tray | null = null;
let handlers: TrayHandlers | null = null;
let acc: AccountsState | null = null;
let images: { normal: NativeImage; attention: NativeImage } | null = null;
let shownAttention: boolean | null = null;
let lastKey = '';
let lastTitle: string | null = null;
let lastTip: string | null = null;

// Template image with @1x and @2x pixels from the masks; macOS tints it for the menu bar.
function iconOf(set: TrayMaskSet): NativeImage {
  const x1 = maskToBitmap(set.x1);
  const x2 = maskToBitmap(set.x2);
  const img = nativeImage.createFromBitmap(x1.buffer, { width: x1.width, height: x1.height, scaleFactor: 1 });
  img.addRepresentation({ scaleFactor: 2, width: x2.width, height: x2.height, buffer: x2.buffer });
  img.setTemplateImage(true);
  return img;
}

const trayTab = (t: TabInfo): TrayTab => ({
  id: t.id, title: t.title, status: t.status, statusText: t.statusText, agent: t.agent, warn: t.limitWarn,
  team: t.team ? { running: t.team.running, total: t.team.total, phase: t.team.phase, title: t.team.title } : null,
});

function input(): TrayInput {
  const st = acc ?? (acc = accounts.accountsState());
  return {
    accounts: st.accounts, activeName: st.activeName,
    tabs: tabs.listTabs().map(trayTab), perms: listPermissions(), queue: queue.listQueue(), now: Date.now(),
  };
}

function toMenu(items: TrayItem[], h: TrayHandlers): MenuItemConstructorOptions[] {
  return items.map((it): MenuItemConstructorOptions => {
    if (it.kind === 'separator') return { type: 'separator' };
    const o: MenuItemConstructorOptions = { label: it.label ?? '' };
    if (it.kind === 'header') { o.type = 'header'; o.enabled = false; }
    if (it.kind === 'radio') { o.type = 'radio'; o.checked = !!it.checked; }
    if (it.sublabel) o.sublabel = it.sublabel;
    if (it.toolTip) o.toolTip = it.toolTip;
    if (it.enabled === false) o.enabled = false;
    if (it.submenu) o.submenu = toMenu(it.submenu, h);
    const action = it.action;
    if (action && it.kind !== 'header') o.click = () => dispatchTrayAction(action, h);
    return o;
  });
}

function rebuild() {
  if (!tray || tray.isDestroyed() || !images || !handlers) return;
  const inp = input();
  const attention = trayAttention(inp);
  if (attention !== shownAttention) {
    shownAttention = attention;
    tray.setImage(attention ? images.attention : images.normal);
  }
  const title = trayTitle(inp);
  if (title !== lastTitle) { lastTitle = title; tray.setTitle(title, { fontType: 'monospacedDigit' }); }
  const tip = trayTooltip(inp);
  if (tip !== lastTip) { lastTip = tip; tray.setToolTip(tip); }
  const items = buildTrayMenu(inp);
  const key = menuKey(items);
  if (key === lastKey) return;
  lastKey = key;
  tray.setContextMenu(Menu.buildFromTemplate(toMenu(items, handlers)));
}

const throttled = createThrottle(rebuild, 1000);
// Safe to call before the tray exists (tab and permission events start earlier).
export function refreshTray() {
  if (tray) throttled();
}

export function createTray(deps: TrayDeps) {
  if (tray) return;
  images = { normal: iconOf(TRAY_MASKS.normal), attention: iconOf(TRAY_MASKS.attention) };
  handlers = {
    // Second guard after dispatchTrayAction: the tray answers allow/deny only, never "always".
    answer: (id, decision) => { if (decision === 'allow' || decision === 'deny') tabs.answer(id, decision); },
    focusTab: (id) => deps.focusTab(id),
    openTeam: (id) => deps.openTeam(id),
    switchAccount: (name) => {
      // Restarts nothing: working tabs follow once quiet, the window offers the quiet ones.
      try { accounts.switchTo(name); tabs.afterSwitch(); } catch {}
      // macOS already moved the radio check; rebuild even if the model did not change (switch failed).
      lastKey = '';
      refreshTray();
    },
    newTask: () => deps.newTask(),
    refresh: () => { accounts.refreshUsage().catch(() => {}); },
    show: () => deps.show(),
    openQueue: () => deps.openQueue(),
    quit: () => app.quit(),
  };
  tray = new Tray(images.normal);
  shownAttention = false;
  accounts.onAccounts((s) => { acc = s; refreshTray(); });
  setInterval(() => { acc = accounts.accountsState(); refreshTray(); }, TICK_MS);
  rebuild();
}
