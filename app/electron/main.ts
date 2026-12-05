import { app, BrowserWindow, ipcMain, dialog, Notification, shell, nativeTheme, Menu, powerSaveBlocker, globalShortcut, session, webContents } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as tabs from './services/tabs';
import * as accounts from './services/accounts';
import * as sessions from './services/sessions';
import * as store from './services/store';
import { listPermissions, onPermissions } from './services/permissions';
import { computeStats } from './services/stats';
import * as git from './services/git';
import * as queue from './services/queue';
import * as review from './services/review';
import * as runner from './services/runner';
import { CCS_DIR } from '../../src/paths.js';
import { findClaude } from './services/env';
import { createTray, refreshTray } from './services/tray';
import { leadAgentStatus } from './services/claudeArgs';
import { shellEnv } from './services/env';
import type { PreviewElement, Review } from './shared';
import type { AppNavigate, TabInfo } from './shared';

declare const __CCS_ROOT__: string;
process.env.CCS_BIN_PATH ||= path.join(__CCS_ROOT__, 'bin', 'ccs.js');
// A second, isolated instance (dev/testing next to the installed app): own Electron
// profile here, own ~/.cc-center (socket, settings) via CCS_HOME.
if (process.env.CCS_USER_DATA) app.setPath('userData', process.env.CCS_USER_DATA);

const here = path.dirname(fileURLToPath(import.meta.url));
let win: BrowserWindow | null = null;

function send(channel: string, ...args: unknown[]) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args);
}

// ---------------------------------------------------------------- live preview

const PREVIEW_PARTITION = 'persist:ccs-preview';
const SHOTS_DIR = path.join(CCS_DIR, 'shots');

/** The only <webview> allowed: our preview, on a local URL, with our preload and no Node. */
function guardPreviews(w: BrowserWindow) {
  w.webContents.on('will-attach-webview', (e, prefs, params) => {
    if (!runner.isPreviewUrl(params.src) || params.partition !== PREVIEW_PARTITION) { e.preventDefault(); return; }
    delete (prefs as any).preloadURL;
    prefs.preload = path.join(here, '../preload/preview.mjs');
    prefs.nodeIntegration = false;
    prefs.nodeIntegrationInSubFrames = false;
    prefs.contextIsolation = true;
    prefs.sandbox = false; // ESM preload; the page itself still has no Node
    prefs.webSecurity = true;
  });
  w.webContents.on('did-attach-webview', (_e, guest) => {
    const outside = (url: string) => { if (/^https?:/i.test(url)) void shell.openExternal(url); };
    guest.on('will-navigate', (e, url) => { if (!runner.isPreviewUrl(url)) { e.preventDefault(); outside(url); } });
    guest.on('will-redirect', (e, url) => { if (!runner.isPreviewUrl(url)) { e.preventDefault(); outside(url); } });
    guest.setWindowOpenHandler(({ url }) => { outside(url); return { action: 'deny' }; });
  });
}

/** Failed requests of preview pages go to the renderer, keyed by the page's webContents id. */
function watchPreviewNetwork() {
  const ses = session.fromPartition(PREVIEW_PARTITION);
  const skip = (t: string) => t === 'webSocket' || t === 'ping' || t === 'cspReport';
  ses.webRequest.onCompleted({ urls: ['*://*/*'] }, (d) => {
    if (d.statusCode >= 400 && !skip(d.resourceType) && d.webContentsId != null) {
      send('preview:net', d.webContentsId, `${d.method} ${d.url.replace(/^https?:\/\//, '')} → ${d.statusCode}`);
    }
  });
  ses.webRequest.onErrorOccurred({ urls: ['*://*/*'] }, (d) => {
    if (skip(d.resourceType) || /ERR_ABORTED|ERR_BLOCKED_BY_CLIENT|ERR_CACHE_MISS/.test(d.error) || d.webContentsId == null) return;
    send('preview:net', d.webContentsId, `${d.method} ${d.url.replace(/^https?:\/\//, '')} → ${d.error}`);
  });
}

/** Save a screenshot of a preview page (or a part of it) and return the file path. */
async function capturePreview(wcId: number, rect: PreviewElement['rect'] | null, tag: string): Promise<string> {
  const wc = webContents.fromId(wcId);
  if (!wc || wc.isDestroyed() || wc.session !== session.fromPartition(PREVIEW_PARTITION)) throw new Error('превью не найдено');
  let area: Electron.Rectangle | undefined;
  if (rect) {
    const pad = 12;
    const x = Math.max(0, Math.floor(rect.x - pad)); const y = Math.max(0, Math.floor(rect.y - pad));
    area = { x, y, width: Math.max(1, Math.ceil(rect.width + pad * 2)), height: Math.max(1, Math.ceil(rect.height + pad * 2)) };
  }
  const img = await wc.capturePage(area);
  fs.mkdirSync(SHOTS_DIR, { recursive: true });
  const file = path.join(SHOTS_DIR, `${new Date().toISOString().replace(/[:.]/g, '-')}-${tag}.png`);
  fs.writeFileSync(file, img.toPNG());
  return file;
}

/** Phone/tablet emulation of a preview page: mobile viewport, touch, mobile user agent. null = desktop. */
async function emulatePreview(wcId: number, device: { ua: string; dpr: number } | null) {
  const wc = webContents.fromId(wcId);
  if (!wc || wc.isDestroyed() || wc.session !== session.fromPartition(PREVIEW_PARTITION)) throw new Error('превью не найдено');
  const dbg = wc.debugger;
  if (!dbg.isAttached()) dbg.attach('1.3');
  if (device) {
    await dbg.sendCommand('Emulation.setUserAgentOverride', { userAgent: device.ua, platform: /iPhone|iPad/.test(device.ua) ? 'iPhone' : 'Linux armv8l' });
    await dbg.sendCommand('Emulation.setDeviceMetricsOverride', { width: 0, height: 0, deviceScaleFactor: device.dpr, mobile: true });
    await dbg.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  } else {
    await dbg.sendCommand('Emulation.setUserAgentOverride', { userAgent: wc.session.getUserAgent() });
    await dbg.sendCommand('Emulation.clearDeviceMetricsOverride');
    await dbg.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: false });
  }
  wc.reload(); // the server may render a different page for a phone
}

/** A screenshot as a data URL, for the marker editor. Only files in the shots folder. */
function readShot(file: string): string {
  const p = path.resolve(String(file));
  if (!p.startsWith(SHOTS_DIR + path.sep)) throw new Error('можно открыть только скриншоты CC Center');
  return `data:image/png;base64,${fs.readFileSync(p).toString('base64')}`;
}

/** Save an image the user pasted, dropped or marked up. */
function saveShot(dataUrl: string, tag: string): string {
  const m = String(dataUrl).match(/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/);
  if (!m) throw new Error('это не картинка');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 25 * 1024 * 1024) throw new Error('картинка больше 25 МБ');
  fs.mkdirSync(SHOTS_DIR, { recursive: true });
  const file = path.join(SHOTS_DIR, `${new Date().toISOString().replace(/[:.]/g, '-')}-${String(tag || 'image').replace(/\W/g, '')}.${m[1] === 'jpeg' ? 'jpg' : m[1]}`);
  fs.writeFileSync(file, buf);
  return file;
}

function cleanShots() {
  try {
    const old = Date.now() - 7 * 86400_000;
    for (const f of fs.readdirSync(SHOTS_DIR)) {
      const p = path.join(SHOTS_DIR, f);
      if (fs.statSync(p).mtimeMs < old) fs.rmSync(p, { force: true });
    }
  } catch { /* no shots yet */ }
}

async function projectOf(cwd: string) {
  const root = (await review.repoRoot(cwd)) ?? cwd;
  return runner.state(root);
}

async function learnRecipe(root: string) {
  const res = await claudeRun(root, runner.learnArgs(store.getState().settings.reviewModel));
  const recipe = runner.parseLearned(res.stdout);
  return runner.setRecipe(root, recipe, false);
}

// Created on first use: finding claude reads the login shell's PATH.
let headless: review.Runner | null = null;
const claudeRun: review.Runner = (cwd, args) => (headless ??= review.claudeRunner(findClaude(), shellEnv))(cwd, args);

function updateBadge(list: TabInfo[]) {
  const n = list.filter((t) => t.status === 'waiting' || t.status === 'error').length + listPermissions().filter((p) => !list.some((t) => t.id === p.tabId)).length;
  app.dock?.setBadge(n ? String(n) : '');
}

const ATTENTION_TEXT = {
  waiting: 'ждёт тебя',
  done: 'закончил',
  error: 'ошибка',
  switched: 'аккаунт переключён, продолжаю',
} as const;

// Keep the Mac from sleeping while something waits to run (queue, paused tabs).
let awake: number | null = null;
function updateKeepAwake() {
  const need = queue.hasWaiting() || tabs.hasPaused();
  if (need && awake == null) awake = powerSaveBlocker.start('prevent-app-suspension');
  if (!need && awake != null) { powerSaveBlocker.stop(awake); awake = null; }
}

let queueTickTimer: NodeJS.Timeout | null = null;
const queueTickSoon = () => {
  if (queueTickTimer) return;
  queueTickTimer = setTimeout(() => { queueTickTimer = null; queue.tick(); }, 1500);
};

// Global shortcut: from any app, bring CC Center up with the "new task" dialog.
let hotkey = { accelerator: '', ok: false };
function showWindow() {
  if (!win) createWindow();
  win!.show();
  app.focus({ steal: true });
}
// Bring the window up and send to the renderer once it has loaded (a fresh window is still loading).
function showAndSend(channel: string, ...args: unknown[]) {
  showWindow();
  const go = () => send(channel, ...args);
  if (win!.webContents.isLoading()) win!.webContents.once('did-finish-load', go); else go();
}
function registerHotkey() {
  if (hotkey.accelerator) globalShortcut.unregister(hotkey.accelerator);
  const acc = store.getState().settings.quickHotkey;
  let ok = false;
  if (acc) {
    try {
      ok = globalShortcut.register(acc, () => showAndSend('app:quickTask'));
    } catch { ok = false; }
  }
  hotkey = { accelerator: acc, ok };
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 900, minHeight: 560,
    title: 'CC Center',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 14 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#121826' : '#eef1f6',
    webPreferences: {
      preload: path.join(here, '../preload/index.mjs'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true, // live preview of the project's local site
    },
  });
  guardPreviews(win);
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL);
  else win.loadFile(path.join(here, '../renderer/index.html'));
  win.on('closed', () => { win = null; });
}

function registerIpc() {
  const h = (ch: string, fn: (...a: any[]) => any) => ipcMain.handle(ch, (_e, ...a) => fn(...a));
  // tabs
  h('tabs:list', () => tabs.listTabs());
  h('tabs:create', (req) => tabs.createTab(req));
  h('tabs:close', (id) => tabs.closeTab(id));
  h('tabs:restart', (id) => tabs.restart(id, null, 'перезапуск'));
  h('tabs:setOption', (id, key, value) => tabs.setTabOption(id, key, value));
  h('tabs:paste', (id, text) => tabs.pasteSnippet(id, text));
  h('tabs:stale', () => tabs.staleTabs());
  h('tabs:restartStale', (deferBusy) => tabs.restartStale(deferBusy === true));
  h('tabs:keepStale', () => tabs.keepStale());
  h('tabs:saved', () => tabs.savedTabs());
  h('tabs:backlog', (id) => tabs.backlog(id));
  h('team:get', (id, slug) => tabs.teamState(id, slug));
  h('team:timeline', (id, slug) => tabs.teamTimeline(id, slug));
  // Design images: the renderer names a tab, a run and a file; it never passes a path.
  h('team:image', (id, slug, name) => tabs.teamImage(id, slug, name));
  h('team:openImage', async (id, slug, name) => {
    const p = tabs.teamImagePath(id, slug, name);
    if (!p) return false;
    return (await shell.openPath(p)) === '';
  });
  // Same env as the spawn, so CLAUDE_CONFIG_DIR from the login shell counts.
  h('team:leadAvailable', (cwd) => (typeof cwd === 'string' && cwd ? leadAgentStatus(cwd, shellEnv(), os.homedir()) : null));
  h('team:feed', (id, agentId, from) => tabs.teamFeed(id, agentId, from));
  h('perm:list', () => listPermissions());
  h('queue:list', () => queue.listQueue());
  h('queue:add', (req) => queue.addTask(req));
  h('queue:remove', (id) => queue.removeTask(id));
  h('queue:runNow', (id) => queue.runNow(id));
  h('perm:answer', (id, decision) => tabs.answer(id, decision));
  // auto-review
  h('review:list', () => review.listReviews());
  h('review:run', async (tabId) => { const r = await review.review(tabId, 'manual'); return typeof r === 'string' ? r : null; });
  h('review:fix', (id) => review.sendToAgent(id));
  h('review:dismiss', (id) => review.dismiss(id));
  // live preview
  h('runner:project', (cwd) => projectOf(cwd));
  h('runner:learn', (root) => learnRecipe(root));
  h('runner:setRecipe', (root, recipe, approved) => runner.setRecipe(root, recipe, !!approved));
  h('runner:forget', (root) => runner.forgetRecipe(root));
  h('runner:start', (root) => runner.start(root));
  h('runner:stop', (root) => runner.stop(root));
  h('runner:logs', (root, name) => runner.logs(root, name));
  h('preview:capture', (wcId, rect, tag) => capturePreview(wcId, rect ?? null, String(tag || 'page').replace(/\W/g, '')));
  h('preview:emulate', (wcId, device) => emulatePreview(wcId, device ?? null));
  h('preview:readShot', (file) => readShot(file));
  h('preview:saveShot', (dataUrl, tag) => saveShot(dataUrl, tag));
  h('preview:ask', (tabId, text) => runner.askAgent(tabId, String(text), tabs.getTab(tabId), tabs.submitPrompt));
  ipcMain.on('pty:write', (_e, id, data) => tabs.write(id, data));
  ipcMain.on('pty:resize', (_e, id, cols, rows) => tabs.resize(id, cols, rows));
  // accounts
  h('accounts:state', () => accounts.accountsState());
  h('accounts:refresh', () => accounts.refreshUsage());
  // A manual switch restarts nothing: tabs on the previous account are offered (tabs:staleOffer).
  h('accounts:switch', (name) => { accounts.switchTo(name); tabs.afterSwitch(); });
  h('accounts:add', (name) => accounts.addAccount(name));
  h('accounts:remove', (name) => accounts.removeAccount(name));
  h('accounts:rename', (a, b) => accounts.renameAccount(a, b));
  h('accounts:history', () => accounts.usageHistory());
  h('hooks:install', () => accounts.setupHooks());
  // sessions & stats
  h('sessions:list', () => sessions.listSessions());
  h('sessions:search', (q) => sessions.searchSessions(q));
  h('sessions:transcript', (id) => sessions.readTranscript(id));
  h('stats:get', async (days) => { if (!sessions.cachedSessions().length) await sessions.listSessions(); return computeStats(days); });
  // store
  h('store:get', () => store.getState());
  h('store:update', (patch) => { const st = store.update(patch); if (patch?.settings) registerHotkey(); return st; });
  h('hotkey:status', () => hotkey);
  h('dialog:pickFolder', async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  h('shell:reveal', (p) => shell.showItemInFolder(p));
  h('shell:open', async (p) => { const err = await shell.openPath(p); if (err) throw new Error(err); });
  // git (changes panel)
  const confirm = async (message: string, detail: string, ok: string) =>
    (await dialog.showMessageBox(win!, { type: 'warning', message, detail, buttons: [ok, 'Отмена'], defaultId: 1, cancelId: 1 })).response === 0;
  h('git:changes', (cwd) => git.changes(cwd));
  h('git:diff', (root, f) => git.fileDiff(root, f));
  h('git:revert', async (root, f) => {
    const what = f.status === 'new' || f.status === 'added' ? 'Файл будет перемещён в Корзину.' : 'Изменения в нём пропадут, файл станет таким, как в последнем коммите.';
    if (!(await confirm(`Откатить ${f.path}?`, what, 'Откатить'))) return false;
    await git.revertFile(root, f, (p) => shell.trashItem(p)); return true;
  });
  h('git:commit', (root, message) => git.commitAll(root, message));
  h('git:merge', async (root) => {
    if (!(await confirm('Влить ветку worktree в основную?', 'Слияние делается в основной папке проекта (git merge --no-ff). При конфликте оно отменится.', 'Влить'))) return null;
    return git.mergeWorktree(root);
  });
  h('git:removeWorktree', async (tabId, root) => {
    if (!(await confirm('Удалить worktree?', 'Папка worktree будет удалена, ветка останется. Вкладка этого агента закроется.', 'Удалить'))) return null;
    tabs.closeTab(tabId);
    return git.removeWorktree(root);
  });
}

function buildMenu() {
  // No Cmd+W / Cmd+T accelerators here: the renderer uses them for tabs.
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'appMenu' },
    { role: 'editMenu' },
    { label: 'Вид', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
    { label: 'Окно', submenu: [{ role: 'minimize' }, { role: 'zoom' }] },
  ]));
}

app.whenReady().then(() => {
  buildMenu();
  registerIpc();
  tabs.startHookServer({
    data: (id, chunk, end) => send('pty:data', id, chunk, end),
    update: (list) => { send('tabs:update', list); updateBadge(list); updateKeepAwake(); queueTickSoon(); refreshTray(); },
    staleOffer: (s) => send('tabs:staleOffer', s),
    notice: (title, body) => {
      send('app:notice', `${title}. ${body}`);
      if (!store.getState().settings.notifications) return;
      new Notification({ title, body }).show();
    },
    attention: (tab, kind) => {
      send('tabs:attention', tab.id, kind);
      if (!store.getState().settings.notifications) return;
      if (win?.isFocused() && kind !== 'error') return;
      const n = new Notification({ title: `${tab.title}: ${ATTENTION_TEXT[kind]}`, body: tab.statusText || '', silent: kind === 'done' });
      n.on('click', () => { win?.show(); send('tabs:focus', tab.id); });
      n.show();
    },
    permission: (p) => {
      send('tabs:attention', p.tabId, 'waiting');
      if (!store.getState().settings.notifications || win?.isFocused()) return;
      const actions = [{ type: 'button' as const, text: 'Разрешить' }, { type: 'button' as const, text: 'Отказать' }];
      const n = new Notification({ title: `${p.tabTitle}: нужно разрешение`, body: `${p.toolName}: ${p.summary}`, actions });
      // Buttons show up only when macOS lets this (unsigned) app use alert-style notifications.
      n.on('action', (_e, index) => tabs.answer(p.id, index === 0 ? 'allow' : 'deny'));
      n.on('click', () => { win?.show(); send('tabs:focus', p.tabId); });
      n.show();
    },
  });
  onPermissions((list) => { send('perm:update', list); updateBadge(tabs.listTabs()); refreshTray(); });
  review.startReviews({
    settings: () => store.getState().settings,
    tab: (id) => tabs.getTab(id),
    run: claudeRun,
    paste: (id, text) => tabs.submitPrompt(id, text),
    finished: (r: Review) => {
      if (!r.verdict || r.verdict === 'ok' || !store.getState().settings.notifications) return;
      const n = new Notification({
        title: `${r.tabTitle}: ${r.verdict === 'block' ? '🔴 автопроверка нашла критичное' : '🟡 автопроверка нашла замечания'}`,
        body: r.findings[0] ? `${r.findings[0].title}${r.findings.length > 1 ? ` (+${r.findings.length - 1})` : ''}` : r.summary,
      });
      n.on('click', () => { showWindow(); send('app:navigate', { view: 'agents', tabId: r.tabId, review: true } satisfies AppNavigate); });
      n.show();
    },
  });
  review.onReviews((list) => send('review:update', list));
  tabs.onTabEvent((event, tab) => {
    if (event === 'UserPromptSubmit') void review.onPrompt(tab);
    else if (event === 'Stop') {
      review.onStop(tab);
      runner.flushAsk(tab.id, tabs.submitPrompt); // a preview ask that waited for the agent
      send('preview:agentDone', tab.id);
    } else if (event === 'Closed') { review.forgetTab(tab.id); runner.dropAsks(tab.id); }
  });
  runner.initRunner({ env: shellEnv, onChange: (root, st) => send('runner:update', root, st) });
  watchPreviewNetwork();
  cleanShots();
  queue.onQueue((list) => { send('queue:update', list); updateKeepAwake(); refreshTray(); });
  queue.startQueue({ createTab: tabs.createTab, listTabs: tabs.listTabs });
  tabs.startLimitWatch();
  accounts.onAccounts((s) => send('accounts:update', s));
  accounts.startPolling();
  createWindow();
  createTray({
    show: showWindow,
    focusTab: (id) => showAndSend('tabs:focus', id),
    openTeam: (tabId) => showAndSend('app:navigate', { view: 'agents', tabId, team: true } satisfies AppNavigate),
    openQueue: () => showAndSend('app:navigate', { view: 'queue' } satisfies AppNavigate),
    newTask: () => showAndSend('app:quickTask'),
  });
  registerHotkey();
  app.on('activate', () => { if (!win) createWindow(); });
});

app.on('window-all-closed', () => { /* stay in the menu bar; tabs keep running */ });
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('before-quit', () => { tabs.shutdown(); accounts.stopPolling(); runner.stopAll(); });
// Dev servers run in their own process groups: stop them however the app ends.
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(sig, () => { runner.stopAll(); app.quit(); });
process.on('exit', () => runner.stopAll());
