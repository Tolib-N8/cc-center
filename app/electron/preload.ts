import { contextBridge, ipcRenderer } from 'electron';

const invoke = (ch: string) => (...a: unknown[]) => ipcRenderer.invoke(ch, ...a);
const on = (ch: string) => (fn: (...a: any[]) => void) => {
  const l = (_e: unknown, ...a: any[]) => fn(...a);
  ipcRenderer.on(ch, l);
  return () => { ipcRenderer.removeListener(ch, l); };
};

const api = {
  tabs: {
    list: invoke('tabs:list'), create: invoke('tabs:create'), close: invoke('tabs:close'), restart: invoke('tabs:restart'),
    setOption: invoke('tabs:setOption'), paste: invoke('tabs:paste'), stale: invoke('tabs:stale'),
    restartStale: invoke('tabs:restartStale'), keepStale: invoke('tabs:keepStale'), saved: invoke('tabs:saved'), backlog: invoke('tabs:backlog'),
    onUpdate: on('tabs:update'), onAttention: on('tabs:attention'), onFocus: on('tabs:focus'), onStaleOffer: on('tabs:staleOffer'),
  },
  pty: {
    write: (id: string, data: string) => ipcRenderer.send('pty:write', id, data),
    resize: (id: string, cols: number, rows: number) => ipcRenderer.send('pty:resize', id, cols, rows),
    onData: on('pty:data'),
  },
  accounts: {
    state: invoke('accounts:state'), refresh: invoke('accounts:refresh'), switch: invoke('accounts:switch'),
    add: invoke('accounts:add'), remove: invoke('accounts:remove'), rename: invoke('accounts:rename'),
    history: invoke('accounts:history'), installHooks: invoke('hooks:install'), onUpdate: on('accounts:update'),
  },
  sessions: { list: invoke('sessions:list'), search: invoke('sessions:search'), transcript: invoke('sessions:transcript') },
  team: {
    get: invoke('team:get'), timeline: invoke('team:timeline'), feed: invoke('team:feed'),
    image: invoke('team:image'), openImage: invoke('team:openImage'), leadAvailable: invoke('team:leadAvailable'),
  },
  perm: { list: invoke('perm:list'), answer: invoke('perm:answer'), onUpdate: on('perm:update') },
  queue: { list: invoke('queue:list'), add: invoke('queue:add'), remove: invoke('queue:remove'), runNow: invoke('queue:runNow'), onUpdate: on('queue:update') },
  runner: {
    project: invoke('runner:project'), learn: invoke('runner:learn'), setRecipe: invoke('runner:setRecipe'), forget: invoke('runner:forget'),
    start: invoke('runner:start'), stop: invoke('runner:stop'), logs: invoke('runner:logs'), onUpdate: on('runner:update'),
  },
  preview: { capture: invoke('preview:capture'), ask: invoke('preview:ask'), emulate: invoke('preview:emulate'), readShot: invoke('preview:readShot'), saveShot: invoke('preview:saveShot'), onNet: on('preview:net'), onAgentDone: on('preview:agentDone') },
  review: { list: invoke('review:list'), run: invoke('review:run'), fix: invoke('review:fix'), dismiss: invoke('review:dismiss'), onUpdate: on('review:update') },
  onNotice: on('app:notice'),
  onQuickTask: on('app:quickTask'),
  onNavigate: on('app:navigate'),
  hotkeyStatus: invoke('hotkey:status'),
  stats: { get: invoke('stats:get') },
  store: { get: invoke('store:get'), update: invoke('store:update') },
  pickFolder: invoke('dialog:pickFolder'),
  reveal: invoke('shell:reveal'),
  open: invoke('shell:open'),
  git: {
    changes: invoke('git:changes'), diff: invoke('git:diff'), revert: invoke('git:revert'), commit: invoke('git:commit'),
    merge: invoke('git:merge'), removeWorktree: invoke('git:removeWorktree'),
  },
};

contextBridge.exposeInMainWorld('cc', api);
export type CcApi = typeof api;
