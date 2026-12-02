// Pure model of the menu bar menu: descriptors, labels, title, tooltip, click routing, throttle.
// tray.ts only turns these into Electron calls. No Electron import here.
import type { AccountInfo, PermissionInfo, QueueItem, TabStatus } from '../shared';
// The explicit .ts extension is needed by the node test runner; tsconfig does not enable
// allowImportingTsExtensions, so the one diagnostic (TS5097) is silenced here.
// @ts-ignore
import { decisionOf } from '../decision.ts';

export interface TrayTab {
  id: string;
  title: string;
  status: TabStatus;
  statusText: string;
  agent: string | null;
  team: { running: number; total: number; phase: string | null; title: string | null } | null;
  warn?: string | null; // early warning: working on a previous account that nears its limit
}
// agentType is optional: the sublabel shows the role when the permission carries one.
export type TrayPerm = PermissionInfo & { agentType?: string | null };
export interface TrayInput {
  accounts: AccountInfo[];
  activeName: string | null;
  tabs: TrayTab[];
  perms: TrayPerm[];
  queue: QueueItem[];
  now: number;
}
export type TrayAction =
  | { kind: 'perm'; id: string; decision: 'allow' | 'deny' }
  | { kind: 'focusTab'; tabId: string }
  | { kind: 'openTeam'; tabId: string }
  | { kind: 'switchAccount'; name: string }
  | { kind: 'newTask' }
  | { kind: 'refresh' }
  | { kind: 'show' }
  | { kind: 'openQueue' }
  | { kind: 'quit' };
export interface TrayItem {
  kind: 'item' | 'header' | 'separator' | 'radio';
  label?: string;
  sublabel?: string;
  toolTip?: string;
  enabled?: boolean;
  checked?: boolean;
  action?: TrayAction;
  submenu?: TrayItem[];
}
export interface TrayHandlers {
  answer(id: string, decision: 'allow' | 'deny'): void;
  focusTab(tabId: string): void;
  openTeam(tabId: string): void;
  switchAccount(name: string): void;
  newTask(): void;
  refresh(): void;
  show(): void;
  openQueue(): void;
  quit(): void;
}

const MASK = '•••';
const MAX_LABEL = 48;
const MAX_TITLE = 24;
const MAX_CONTEXT = 70;
const MAX_TOOLTIP = 400;
const MAX_ROWS = 6;

// One place to switch the glyphs off if the system font lacks them (design.md 2.3).
export const STATUS_GLYPH: Record<TabStatus, string> = {
  working: '●', starting: '●', switching: '●',
  waiting: '◐', paused: '◐',
  ready: '○', done: '○', exited: '○',
  error: '×',
};

// ---------- sanitizing ----------

const SECRET_PATTERNS: RegExp[] = [
  /sk-ant-[A-Za-z0-9_-]+/g,
  /sk-[A-Za-z0-9]{20,}/g,
  /gh[pousr]_[A-Za-z0-9_]+/g,
  /github_pat_[A-Za-z0-9_]+/g,
  /AKIA[0-9A-Z]{16}/g,
  /Bearer\s+[A-Za-z0-9._~+/=-]+/gi,
];
const ENV_SECRET = /\b([A-Za-z0-9_]*(?:TOKEN|KEY|SECRET|PASSWORD|PASSWD)[A-Za-z0-9_]*)=("[^"]*"|'[^']*'|\S+)/gi;

export function sanitize(s: string): { text: string; redacted: boolean } {
  let t = String(s ?? '');
  // whitespace controls become a space first, then the other C0/C1 controls and invisible/bidi chars go
  t = t.replace(/[\t\n\v\f\r\u0085\u2028\u2029]/g, ' ');
  t = t.replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2060\uFEFF\u202A-\u202E\u2066-\u2069]/g, '');
  t = t.replace(/\s+/g, ' ').trim();
  let redacted = false;
  const hit = (): string => { redacted = true; return MASK; };
  for (const re of SECRET_PATTERNS) t = t.replace(re, hit);
  t = t.replace(ENV_SECRET, (_m, name: string) => { redacted = true; return `${name}=${MASK}`; });
  return { text: t, redacted };
}

function truncate(s: string, max: number): string {
  const chars = Array.from(s);
  if (chars.length <= max) return s;
  return chars.slice(0, max - 1).join('').trimEnd() + '…';
}

export function cleanLabel(s: string, max = MAX_LABEL): string {
  return truncate(sanitize(s).text, max);
}

// ---------- helpers ----------

function tabTitle(t: { title: string }): string {
  return cleanLabel(t.title, MAX_TITLE) || 'без названия';
}

function activeAccount(input: TrayInput): AccountInfo | null {
  const byName = input.activeName != null ? input.accounts.find((a) => a.name === input.activeName) : undefined;
  return byName ?? input.accounts.find((a) => a.active) ?? null;
}

function waitingTabs(input: TrayInput): TrayTab[] {
  const withPerm = new Set(input.perms.map((p) => p.tabId));
  return input.tabs.filter((t) => t.status === 'waiting' && !withPerm.has(t.id));
}
function waitingCount(input: TrayInput): number {
  return input.perms.length + waitingTabs(input).length;
}

const MONTHS = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const pad2 = (n: number): string => String(n).padStart(2, '0');
function resetTime(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
function resetDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getDate()} ${MONTHS[d.getMonth()]}, ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
function pctText(w: { pct: number } | null | undefined): string {
  return w && Number.isFinite(w.pct) ? `${Math.round(w.pct)}%` : '—';
}

function forecastRow(f: AccountInfo['forecast']): string | null {
  if (!f || f.minutesLeft == null) return null;
  if (f.minutesLeft === 0) return 'Лимит исчерпан';
  if (f.untilReset) return 'Хватит до сброса лимита';
  const m = f.minutesLeft;
  const t = m < 60 ? `${m} мин` : `${Math.floor(m / 60)} ч${m % 60 ? ` ${m % 60} мин` : ''}`;
  return `≈ ${t} до лимита`;
}

function statusWord(t: TrayTab): string {
  switch (t.status) {
    case 'working': return 'работает';
    case 'starting': return 'запускается';
    case 'switching': return 'меняет аккаунт';
    case 'waiting':
      if (decisionOf(t.status, t.statusText)) return 'ждёт решения';
      if (/^разрешение/.test((t.statusText ?? '').trim())) return 'ждёт разрешения';
      return 'ждёт тебя';
    case 'paused': return 'ждёт сброса лимита';
    case 'ready': return 'готов';
    case 'done': return 'ответил';
    case 'exited': return 'завершён';
    case 'error': return 'ошибка';
    default: return '';
  }
}

function priority(s: TabStatus): number {
  if (s === 'waiting' || s === 'paused') return 0;
  if (s === 'working' || s === 'starting' || s === 'switching') return 1;
  if (s === 'error') return 2;
  return 3;
}

const ROLES: Array<[RegExp, string]> = [
  [/architect/i, 'Архитектор'], [/designer/i, 'Дизайнер'], [/developer/i, 'Разработчик'],
  [/(^|[^a-z])qa([^a-z]|$)/i, 'QA'], [/reviewer/i, 'Ревьюер'], [/security/i, 'Безопасность'],
];
function roleOf(agentType: string | null | undefined): string | null {
  if (!agentType) return null;
  for (const [re, label] of ROLES) if (re.test(agentType)) return label;
  const seg = agentType.split(/[:/]/).pop() ?? '';
  return cleanLabel(seg, 20) || null;
}

const item = (label: string, action: TrayAction, extra: Partial<TrayItem> = {}): TrayItem =>
  ({ kind: 'item', label: cleanLabel(label), action, ...extra });
const header = (label: string): TrayItem => ({ kind: 'header', label: cleanLabel(label), enabled: false });
const more = (n: number): TrayItem => item(`Ещё ${n}…`, { kind: 'show' });

// ---------- sections ----------

function accountSection(input: TrayInput): TrayItem[] {
  const a = activeAccount(input);
  if (!a) return [];
  const name = cleanLabel(a.name, MAX_TITLE) || 'без названия';
  const plan = a.plan ? cleanLabel(a.plan, 12) : '';
  const out: TrayItem[] = [header(plan ? `${name} · ${plan}` : name)];
  const show: TrayAction = { kind: 'show' };
  if (a.error) {
    out.push(item('Нет данных о лимитах', show, { sublabel: cleanLabel(a.error) }));
    return out;
  }
  const fiveSub = resetTime(a.five?.resetsAt);
  const weekSub = resetDate(a.week?.resetsAt);
  out.push(item(`5 ч: ${pctText(a.five)}`, show, fiveSub ? { sublabel: `сброс в ${fiveSub}` } : {}));
  out.push(item(`Неделя: ${pctText(a.week)}`, show, weekSub ? { sublabel: `сброс ${weekSub}` } : {}));
  const f = forecastRow(a.forecast);
  if (f) out.push(item(f, show));
  return out;
}

// Split a cleaned summary into at most 4 rows of at most 70 chars, preferring a space in the last 20.
function contextRows(text: string): { rows: string[]; truncated: boolean } {
  const rows: string[] = [];
  let rest = Array.from(text);
  while (rest.length > 0 && rows.length < 4) {
    if (rest.length <= MAX_CONTEXT) { rows.push(rest.join('')); rest = []; break; }
    if (rows.length === 3) {
      rows.push(rest.slice(0, MAX_CONTEXT - 1).join('').trimEnd() + '…');
      return { rows, truncated: true };
    }
    let cut = MAX_CONTEXT;
    for (let i = MAX_CONTEXT; i >= MAX_CONTEXT - 20; i--) if (rest[i] === ' ') { cut = i; break; }
    rows.push(rest.slice(0, cut).join('').trimEnd());
    rest = rest.slice(cut);
    while (rest[0] === ' ') rest.shift();
  }
  return { rows, truncated: rest.length > 0 };
}

// Tools whose one-line summary is their whole effective input (the command, the path, the query);
// must match EXACT_TOOLS in src/hook.js. For Write/Edit/MCP/Agent… the summary hides the payload,
// and for Grep/Glob/WebFetch it hides the search path or the prompt, so the tray never allows them.
const ALLOW_TOOLS = new Set(['Bash', 'Read', 'WebSearch']);

function permItem(p: TrayPerm): TrayItem {
  const { text: summary, redacted } = sanitize(p.summary);
  const raw = String(p.summary ?? '');
  const { rows, truncated } = contextRows(summary);
  // Allow only when the user sees exactly what will run: the hook marked the summary as the tool's
  // whole input, unmodified (exact; missing = older hook = no), the tool is one whose summary is
  // all of it, and nothing was truncated, redacted or altered here.
  const allowOk = p.exact === true && ALLOW_TOOLS.has(p.toolName)
    && !truncated && !redacted && raw.length < MAX_TOOLTIP && summary === raw;
  const sub: TrayItem[] = rows.map((r) => ({ kind: 'item' as const, label: cleanLabel(r, MAX_CONTEXT), enabled: false }));
  if (sub.length) sub.push({ kind: 'separator' });
  sub.push(item('Отказать', { kind: 'perm', id: p.id, decision: 'deny' }));
  if (allowOk) sub.push(item('Разрешить', { kind: 'perm', id: p.id, decision: 'allow' }));
  sub.push({ kind: 'separator' });
  sub.push(item('Открыть в CC Center', { kind: 'focusTab', tabId: p.tabId },
    allowOk ? {} : { sublabel: 'разрешить можно только там' }));
  const title = tabTitle({ title: p.tabTitle });
  const role = roleOf(p.agentType);
  return {
    kind: 'item',
    label: cleanLabel(`${p.toolName}: ${p.summary}`),
    sublabel: cleanLabel(role ? `${title} · ${role}` : title),
    toolTip: cleanLabel(p.summary, MAX_TOOLTIP),
    submenu: sub,
  };
}

function waitTabItem(t: TrayTab): TrayItem {
  const title = tabTitle(t);
  const action: TrayAction = { kind: 'focusTab', tabId: t.id };
  const d = decisionOf(t.status, t.statusText);
  if (d?.kind === 'question') {
    return item(`${title}: ${d.text}`, action, { sublabel: 'вопрос · ответь в терминале' });
  }
  if (d?.kind === 'plan') return item(`${title}: план готов`, action, { sublabel: 'прими или отклони в терминале' });
  const sub = cleanLabel(t.statusText);
  return item(`${title} — ждёт тебя`, action, sub ? { sublabel: sub } : {});
}

function waitingSection(input: TrayInput): TrayItem[] {
  const perms = input.perms.map((p, i) => ({ p, i })).sort((x, y) => x.p.at - y.p.at || x.i - y.i).map((x) => x.p);
  const tabs = waitingTabs(input);
  const total = perms.length + tabs.length;
  if (total === 0) return [];
  const rows = [...perms.map(permItem), ...tabs.map(waitTabItem)];
  const out: TrayItem[] = [header(`Ждут ответа · ${total}`), ...rows.slice(0, MAX_ROWS)];
  if (total > MAX_ROWS) out.push(more(total - MAX_ROWS));
  return out;
}

function agentItem(t: TrayTab): TrayItem {
  const title = tabTitle(t);
  const word = statusWord(t);
  const parts: string[] = [];
  if (t.warn) parts.push(`⚠ ${t.warn}`);
  if (t.agent === 'team-lead') parts.push('главный программист');
  if (t.team) {
    parts.push(`команда ${t.team.running}/${t.team.total}`);
    if (t.team.phase) parts.push(t.team.phase);
  }
  const st = cleanLabel(t.statusText, 200);
  const row: TrayItem = {
    kind: 'item',
    label: cleanLabel(`${STATUS_GLYPH[t.status] ?? '○'} ${title} — ${word}`),
    toolTip: cleanLabel(`${cleanLabel(t.title, 100) || 'без названия'} — ${word}${st ? `: ${st}` : ''}`, MAX_TOOLTIP),
  };
  if (parts.length) row.sublabel = cleanLabel(parts.join(' · '));
  if (t.team) {
    row.submenu = [
      item('Открыть терминал', { kind: 'focusTab', tabId: t.id }),
      item('Открыть команду', { kind: 'openTeam', tabId: t.id }),
    ];
  } else {
    row.action = { kind: 'focusTab', tabId: t.id };
  }
  return row;
}

function agentsSection(input: TrayInput): TrayItem[] {
  if (input.tabs.length === 0) return [];
  const sorted = input.tabs.map((t, i) => ({ t, i }))
    .sort((a, b) => priority(a.t.status) - priority(b.t.status) || a.i - b.i).map((x) => x.t);
  const out: TrayItem[] = [header(`Агенты · ${sorted.length}`), ...sorted.slice(0, MAX_ROWS).map(agentItem)];
  if (sorted.length > MAX_ROWS) out.push(more(sorted.length - MAX_ROWS));
  return out;
}

function accountsSection(input: TrayInput): TrayItem[] {
  const out: TrayItem[] = [];
  const active = activeAccount(input);
  if (input.accounts.length > 0) {
    const radios: TrayItem[] = input.accounts.map((a) => {
      const name = cleanLabel(a.name, MAX_TITLE) || 'без названия';
      const checked = active != null && a.name === active.name;
      if (a.error) {
        return { kind: 'radio' as const, label: name, sublabel: cleanLabel(`ошибка: ${a.error}`), enabled: false, checked };
      }
      return {
        kind: 'radio' as const, label: name,
        sublabel: `5 ч ${pctText(a.five)} · неделя ${pctText(a.week)}`,
        checked, action: { kind: 'switchAccount' as const, name: a.name },
      };
    });
    out.push({ kind: 'item', label: 'Аккаунты', submenu: radios });
  }
  const n = input.queue.filter((q) => q.status === 'waiting').length;
  if (n > 0) {
    const verb = n % 10 === 1 && n % 100 !== 11 ? 'ждёт' : 'ждут';
    out.push(item(`Очередь: ${n} ${verb}…`, { kind: 'openQueue' }));
  }
  return out;
}

function actionsSection(input: TrayInput): TrayItem[] {
  const out: TrayItem[] = [item('Новый агент…', { kind: 'newTask' })];
  if (input.accounts.length > 0) out.push(item('Обновить лимиты', { kind: 'refresh' }));
  out.push(item('Открыть CC Center', { kind: 'show' }));
  return out;
}

export function buildTrayMenu(input: TrayInput): TrayItem[] {
  const sections = [
    accountSection(input), waitingSection(input), agentsSection(input),
    accountsSection(input), actionsSection(input), [item('Выйти', { kind: 'quit' })],
  ].filter((s) => s.length > 0);
  const out: TrayItem[] = [];
  sections.forEach((s, i) => {
    if (i > 0) out.push({ kind: 'separator' });
    out.push(...s);
  });
  return out;
}

// ---------- title, tooltip, attention ----------

export function trayTitle(input: TrayInput): string {
  const a = activeAccount(input);
  if (!a || !a.five || !Number.isFinite(a.five.pct)) return '';
  let t = `${Math.round(a.five.pct)}%`;
  const f = a.forecast;
  if (f && !f.untilReset && f.minutesLeft != null && f.minutesLeft >= 1 && f.minutesLeft < 60) {
    t += ` · ~${Math.round(f.minutesLeft)}м`;
  }
  return t;
}

// Zero counts are hidden (design checkpoint decision).
export function trayTooltip(input: TrayInput): string {
  const a = activeAccount(input);
  let head = 'CC Center';
  if (a) {
    const name = cleanLabel(a.name, MAX_TITLE);
    head = `CC Center — ${a.five ? `${name} · 5 ч ${pctText(a.five)}` : name}`;
  }
  const waiting = waitingCount(input);
  const working = input.tabs.filter((t) => t.status === 'working').length;
  const rest: string[] = [];
  if (waiting > 0) rest.push(`ждут ответа: ${waiting}`);
  if (working > 0) rest.push(`работают: ${working}`);
  return cleanLabel([head, ...rest].join(' · '), 120);
}

export function trayAttention(input: TrayInput): boolean {
  return waitingCount(input) > 0;
}

export function menuKey(items: TrayItem[]): string {
  return JSON.stringify(items);
}

// ---------- click routing ----------

export function dispatchTrayAction(a: TrayAction, h: TrayHandlers): void {
  switch (a.kind) {
    case 'perm':
      if (a.decision === 'allow' || a.decision === 'deny') h.answer(a.id, a.decision);
      return;
    case 'focusTab': h.focusTab(a.tabId); return;
    case 'openTeam': h.openTeam(a.tabId); return;
    case 'switchAccount': h.switchAccount(a.name); return;
    case 'newTask': h.newTask(); return;
    case 'refresh': h.refresh(); return;
    case 'show': h.show(); return;
    case 'openQueue': h.openQueue(); return;
    case 'quit': h.quit(); return;
    default: return;
  }
}

// ---------- throttle ----------

export interface ThrottleTimers {
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (id: unknown) => void;
  now: () => number;
}
const realTimers: ThrottleTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
};

// Leading call runs at once; calls inside the window collapse into one trailing call at its end.
export function createThrottle(fn: () => void, ms: number, t: ThrottleTimers = realTimers): () => void {
  let last = -Infinity;
  let waiting = false;
  return () => {
    if (waiting) return;
    const n = t.now();
    const elapsed = n - last;
    if (elapsed >= ms) {
      last = n;
      fn();
      return;
    }
    waiting = true;
    t.setTimeout(() => {
      waiting = false;
      last = t.now();
      fn();
    }, ms - elapsed);
  };
}
