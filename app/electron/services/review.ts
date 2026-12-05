// Auto-review: after an agent finishes a task, a fresh read-only Claude checks
// what that task changed and reports risks in plain language.
//
// What counts as "the change": the working tree is snapshotted as a git tree
// (temporary index: copy of the real one + `git add -A`, then `write-tree`) when
// the user sends a prompt, and again when the agent stops. Nothing in the repo
// moves: no commit, no stash, no index change; only objects are written. The
// reviewer diffs the two trees, so edits the user had before the task are not
// blamed on the agent, and the next review covers only what changed since.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn as spawnProc } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { CCS_DIR, writeJsonAtomic } from '../../../src/paths.js';
import type { Review, ReviewFinding, Settings, TabInfo } from '../shared';

const FILE = path.join(CCS_DIR, 'reviews.json');
const KEEP = 200;
const STOP_DELAY_MS = 4000;      // let the final transcript writes and subagents settle
const TIMEOUT_MS = 8 * 60_000;
const MAX_PARALLEL = 2;

// ---------------------------------------------------------------- git snapshots

function git(cwd: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0', ...env } },
      (err, stdout, stderr) => (err ? reject(new Error((stderr || err.message).trim().split('\n').slice(-2).join(' '))) : resolve(stdout)));
  });
}

export async function repoRoot(cwd: string): Promise<string | null> {
  try { return (await git(cwd, ['rev-parse', '--show-toplevel'])).trim(); } catch { return null; }
}

/** The whole working tree (tracked + untracked, minus ignored) as a git tree sha. */
export async function snapshot(root: string): Promise<string> {
  const tmp = path.join(os.tmpdir(), `ccs-review-${process.pid}-${randomUUID()}.index`);
  try {
    const real = path.resolve(root, (await git(root, ['rev-parse', '--git-path', 'index'])).trim());
    try {
      fs.copyFileSync(real, tmp);
      // Keep the index's own mtime: git's racy-file check compares file times with it, and a fresh
      // copy would make a file rewritten in the same second with the same size look unchanged.
      const st = fs.statSync(real);
      fs.utimesSync(tmp, st.atime, st.mtime);
    } catch { /* no index yet: start empty */ }
    const env = { GIT_INDEX_FILE: tmp };
    await git(root, ['add', '-A', '--', '.'], env);
    return (await git(root, ['write-tree'], env)).trim();
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

export async function headTree(root: string): Promise<string | null> {
  try { return (await git(root, ['rev-parse', 'HEAD^{tree}'])).trim(); } catch { return null; }
}

export async function changedFiles(root: string, base: string, target: string): Promise<{ files: string[]; lines: number }> {
  if (base === target) return { files: [], lines: 0 };
  const names = (await git(root, ['diff', '--name-only', '--no-renames', base, target])).split('\n').filter(Boolean);
  const stat = await git(root, ['diff', '--shortstat', base, target]);
  const n = [...stat.matchAll(/(\d+) (?:insertion|deletion)/g)].reduce((a, m) => a + Number(m[1]), 0);
  return { files: names, lines: n };
}

// ---------------------------------------------------------------- reviewer prompt and output

export const REVIEW_SCHEMA = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: ['ok', 'warn', 'block'] },
    summary: { type: 'string' },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          severity: { type: 'string', enum: ['critical', 'major', 'minor'] },
          file: { type: 'string' },
          line: { type: ['integer', 'null'] },
          title: { type: 'string' },
          detail: { type: 'string' },
        },
        required: ['severity', 'file', 'line', 'title', 'detail'],
      },
    },
  },
  required: ['verdict', 'summary', 'findings'],
};

export const REVIEWER_TOOLS = [
  'Read', 'Grep', 'Glob',
  'Bash(git diff:*)', 'Bash(git show:*)', 'Bash(git log:*)', 'Bash(git grep:*)', 'Bash(git status:*)', 'Bash(git ls-files:*)',
];

export function buildPrompt(r: { base: string; target: string; files: string[]; lines: number }, previous: ReviewFinding[]): string {
  const list = r.files.slice(0, 60).join('\n') + (r.files.length > 60 ? `\n… и ещё ${r.files.length - 60}` : '');
  const prev = previous.length
    ? `\nПрошлая автопроверка этой вкладки нашла проблемы, и агента попросили их исправить. Проверь каждую: исправлена ли она. Неисправленные включи в ответ снова.\n${previous.map((f, i) => `${i + 1}. [${f.severity}] ${f.file}${f.line ? `:${f.line}` : ''} — ${f.title}`).join('\n')}\n`
    : '';
  return `Ты — автоматический ревьюер CC Center. Агент только что закончил задачу и изменил код в этом репозитории. Найди ошибки, которые внесли ЭТИ изменения, включая поломки в других местах, которые зависят от изменённого кода: места вызова, импорты, фронтенд, читающий поля API, конфиги, тесты.

Изменения: \`git diff ${r.base} ${r.target}\` (это деревья git: «до» и «после»; рабочая папка уже в состоянии «после»). Изменено строк: ${r.lines}. Файлы:
${list}
${prev}
Правила:
- У тебя только чтение: код не меняй, тесты и программы не запускай.
- Сообщай только о реальных проблемах, которые ты проверил по коду: сломанные вызовы и контракты, неверная логика, дыры в доступе и безопасности, потеря или порча данных, деньги, утечка секретов и боевых адресов. Стиль, имена и мелочи не нужны.
- Пиши по-русски для человека, который не читает код. title — что сломается для пользователя или бизнеса (коротко). detail — почему и где, 1–3 предложения.
- file — путь от корня репозитория, line — номер строки или null.
- verdict: block — есть critical (ломается работа, деньги, доступ, данные); warn — есть только major/minor; ok — проблем нет.
- summary — 1–2 фразы: что изменено и итог.`;
}

export function parseOutput(stdout: string): { verdict: Review['verdict']; summary: string; findings: ReviewFinding[]; costUsd: number | null } {
  let env: any;
  try { env = JSON.parse(stdout.trim().split('\n').filter(Boolean).pop() ?? ''); } catch { throw new Error('ревьюер вернул не JSON'); }
  if (env.is_error) throw new Error(String(env.result ?? env.subtype ?? 'ошибка ревьюера').slice(0, 300));
  let out = env.structured_output;
  if (!out && typeof env.result === 'string') {
    const m = env.result.match(/\{[\s\S]*\}/);
    if (m) { try { out = JSON.parse(m[0]); } catch { /* fall through */ } }
  }
  if (!out || !['ok', 'warn', 'block'].includes(out.verdict)) throw new Error('ревьюер не дал вердикт');
  const sev = new Set(['critical', 'major', 'minor']);
  const findings: ReviewFinding[] = (Array.isArray(out.findings) ? out.findings : [])
    .filter((f: any) => f && typeof f.title === 'string')
    .map((f: any) => ({
      severity: sev.has(f.severity) ? f.severity : 'major',
      file: String(f.file ?? ''),
      line: Number.isInteger(f.line) ? f.line : null,
      title: String(f.title).slice(0, 300),
      detail: String(f.detail ?? '').slice(0, 1200),
    }));
  // The verdict must agree with the findings: a critical finding is never "ok".
  let verdict = out.verdict as Review['verdict'];
  if (findings.some((f) => f.severity === 'critical')) verdict = 'block';
  else if (findings.length && verdict === 'ok') verdict = 'warn';
  else if (!findings.length) verdict = 'ok';
  return { verdict, summary: String(out.summary ?? '').slice(0, 600), findings, costUsd: typeof env.total_cost_usd === 'number' ? env.total_cost_usd : null };
}

export function fixMessage(r: Review): string {
  const items = r.findings.map((f, i) => `${i + 1}. [${f.severity}] ${f.file}${f.line ? `:${f.line}` : ''} — ${f.title}. ${f.detail}`).join('\n');
  return `Автопроверка CC Center нашла проблемы в твоих последних изменениях. Проверь каждую по коду и исправь настоящие, не ломая остальное. Если есть тесты, запусти связанные.\n\n${items}`;
}

// ---------------------------------------------------------------- prod guard (no LLM)
// Secrets and production addresses in the lines the agent added. Instant, free, and shown
// even when the reviewer fails or hits a limit.

const SKIP_FILE = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|poetry\.lock|Pipfile\.lock|Cargo\.lock|go\.sum|uv\.lock)$|\.(min\.js|map|snap|svg|lock)$/;
const PLACEHOLDER = /example|placeholder|changeme|change_me|your[_-]?|xxx|\*\*\*|dummy|fake|test|sandbox|disabled|\$\{|\{\{|<[^>]*>|process\.env|os\.environ|getenv|settings\.|config\./i;
const SECRET_PATTERNS: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'приватный ключ'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'ключ AWS'],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}\b/, 'токен GitHub'],
  [/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}\b/, 'API-ключ'],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/, 'токен Slack'],
  [/\b\d{8,10}:AA[A-Za-z0-9_-]{30,}\b/, 'токен Telegram-бота'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, 'JWT-токен'],
];
const ASSIGNED_SECRET = /\b([A-Za-z_]*(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?key|token|auth)[A-Za-z_]*)["']?\s*[:=]\s*["']([^"'\s]{6,})["']/i;
// Not after `-`, `:` or `v` (image tags, package versions: postgres:15.1.0.117, lib-2.0.0.1).
const IPV4 = /(?<![\d.:vV-])((?:\d{1,3}\.){3}\d{1,3})(?![\d.]|-py)/g;
const TEST_FILE = /(^|\/)(tests?|__tests__|spec|fixtures?)\/|(^|\/)test_[^/]*\.py$|_test\.(py|go)$|\.(test|spec)\.[jt]sx?$/;
const isPublicIp = (ip: string) => {
  const p = ip.split('.').map(Number);
  if (p.some((n) => n > 255)) return false;
  const [a, b] = p;
  return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || ip === '1.1.1.1' || ip === '8.8.8.8');
};

/** Findings from a `git diff -U0` text: secrets (critical) and public IP addresses (major) in added lines. */
export function prodGuard(diff: string): ReviewFinding[] {
  const out: ReviewFinding[] = [];
  const ips = new Map<string, { file: string; line: number }[]>();
  let file = ''; let line = 0;
  for (const raw of diff.split('\n')) {
    if (raw.startsWith('+++ ')) { file = raw.slice(4).replace(/^b\//, ''); if (file === '/dev/null') file = ''; continue; }
    const h = raw.match(/^@@ -\d+(?:,\d+)? \+(\d+)/);
    if (h) { line = Number(h[1]); continue; }
    if (!raw.startsWith('+') || raw.startsWith('+++')) { continue; }
    const text = raw.slice(1);
    const at = line++;
    if (!file || SKIP_FILE.test(file) || out.length >= 30) continue;
    const add = (severity: ReviewFinding['severity'], title: string, detail: string) => {
      if (!out.some((f) => f.file === file && f.line === at)) out.push({ severity, file, line: at, title, detail });
    };
    const known = SECRET_PATTERNS.find(([re]) => re.test(text));
    if (known) { add('critical', `В код попал секрет: ${known[1]}`, 'Агент записал секрет прямо в файл. Если это попадёт в git, его увидят все, у кого есть доступ к репозиторию. Вынеси его в .env (не в git) и, если он уже был в коммите, смени его.'); continue; }
    const m = text.match(ASSIGNED_SECRET);
    if (m && !TEST_FILE.test(file) && !PLACEHOLDER.test(m[2]) && !/^[A-Za-z_-]+$/.test(m[2])) { add('critical', `Пароль или ключ прямо в коде (${m[1]})`, 'Значение похоже на настоящий пароль или ключ. Его нужно хранить в .env или менеджере секретов, а в коде читать из окружения.'); continue; }
    if (/^\s*(#|\/\/|\*)/.test(text)) continue; // a comment that mentions an address is not a call to it
    for (const ip of text.matchAll(IPV4)) {
      if (!isPublicIp(ip[1]) || /\bversion|\bv\d/i.test(text)) continue;
      const at2 = ips.get(ip[1]) ?? [];
      at2.push({ file, line: at });
      ips.set(ip[1], at2);
    }
  }
  // One finding per address, however many places it appears in.
  for (const [ip, places] of [...ips].slice(0, 10)) {
    const where = [...new Set(places.map((p) => p.file))];
    out.push({
      severity: 'major', file: places[0].file, line: places[0].line,
      title: `Боевой адрес в коде: ${ip}${places.length > 1 ? ` (${places.length} мест)` : ''}`,
      detail: `В коде появился публичный IP-адрес. Если это сервер или устройство в проде, тесты и запуски агента будут обращаться к нему по-настоящему. Лучше брать адрес из настроек (.env).${where.length > 1 ? ` Файлы: ${where.slice(0, 5).join(', ')}${where.length > 5 ? '…' : ''}.` : ''}`,
    });
  }
  return out;
}

export async function guardFindings(root: string, base: string, target: string): Promise<ReviewFinding[]> {
  try { return prodGuard(await git(root, ['diff', '-U0', '--no-color', '--no-ext-diff', base, target])); } catch { return []; }
}

/** LLM findings plus guard findings the LLM did not report on the same line; verdict follows the worst. */
export function mergeFindings(llm: ReviewFinding[], guard: ReviewFinding[]): ReviewFinding[] {
  const extra = guard.filter((g) => !llm.some((f) => f.file === g.file && f.line != null && Math.abs(f.line - (g.line ?? 0)) <= 1 && f.severity === 'critical'));
  return [...extra, ...llm];
}
export function verdictOf(findings: ReviewFinding[]): Review['verdict'] {
  return findings.some((f) => f.severity === 'critical') ? 'block' : findings.length ? 'warn' : 'ok';
}

// ---------------------------------------------------------------- runner

export interface RunnerResult { code: number | null; stdout: string; stderr: string }
export type Runner = (cwd: string, args: string[]) => Promise<RunnerResult>;

export function reviewerArgs(prompt: string, model: string): string[] {
  return [
    '-p', prompt,
    '--output-format', 'json',
    '--json-schema', JSON.stringify(REVIEW_SCHEMA),
    '--model', model || 'sonnet',
    '--permission-mode', 'dontAsk',
    '--allowedTools', ...REVIEWER_TOOLS,
    '--disallowedTools', 'Edit', 'Write', 'NotebookEdit',
    '--no-session-persistence',
    // The reviewer needs no user hooks, plugins or MCP servers: faster start, nothing fires for it.
    '--setting-sources', 'project,local',
    '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
  ];
}

// ---------------------------------------------------------------- manager

export interface ReviewDeps {
  settings: () => Settings;
  tab: (id: string) => TabInfo | null;
  run: Runner;
  paste: (tabId: string, text: string) => void;   // put text into the agent's prompt and send it
  finished?: (r: Review) => void;                   // notifications
}

interface TabState { root: string | null; base: string | null; running: boolean; again: boolean; timer: NodeJS.Timeout | null }

let deps: ReviewDeps | null = null;
let reviews: Review[] = [];
const state = new Map<string, TabState>();
const listeners = new Set<(list: Review[]) => void>();
let active = 0;
const waiting: (() => void)[] = [];

function load() {
  try {
    const saved = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    // A review that was running when the app quit will never finish.
    reviews = (Array.isArray(saved) ? saved : []).map((r: Review) => (r.status === 'running' ? { ...r, status: 'error', error: 'прервано закрытием приложения' } : r));
  } catch { reviews = []; }
}
function save() { try { writeJsonAtomic(FILE, reviews.slice(0, KEEP)); } catch { /* best effort */ } }
function changed() { save(); for (const l of listeners) l(reviews); }

export function startReviews(d: ReviewDeps) { deps = d; load(); }
export function onReviews(fn: (list: Review[]) => void) { listeners.add(fn); return () => listeners.delete(fn); }
export function listReviews(): Review[] { return reviews; }
export const reviewsForTab = (tabId: string) => reviews.filter((r) => r.tabId === tabId);

function st(tabId: string): TabState {
  let s = state.get(tabId);
  if (!s) { s = { root: null, base: null, running: false, again: false, timer: null }; state.set(tabId, s); }
  return s;
}

/** The user sent a prompt: remember the tree as it is before the agent works on it. */
export async function onPrompt(tab: TabInfo) {
  if (!deps) return;
  const s = st(tab.id);
  const root = await repoRoot(tab.cwd);
  if (!root) { s.root = null; s.base = null; return; }
  if (s.root === root && s.base) return; // keep the base of the unreviewed changes
  s.root = root;
  try { s.base = await snapshot(root); } catch { s.base = null; }
}

/** The agent finished: review what changed, a moment later. */
export function onStop(tab: TabInfo) {
  if (!deps || !deps.settings().autoReview) return;
  const s = st(tab.id);
  if (s.timer) clearTimeout(s.timer);
  s.timer = setTimeout(() => {
    s.timer = null;
    const t = deps!.tab(tab.id);
    // A new prompt went in, or a team is still working: the next Stop will come.
    if (!t || t.status === 'working' || t.runningAgents > 0) return;
    void review(tab.id, 'auto');
  }, STOP_DELAY_MS);
}

export function forgetTab(tabId: string) {
  const s = state.get(tabId);
  if (s?.timer) clearTimeout(s.timer);
  state.delete(tabId);
}

async function slot() {
  if (active < MAX_PARALLEL) { active++; return; }
  await new Promise<void>((r) => waiting.push(r));
  active++;
}
function release() { active--; waiting.shift()?.(); }

/** Review a tab's unreviewed changes now. Returns the review, or a reason when there is nothing to do. */
export async function review(tabId: string, trigger: Review['trigger']): Promise<Review | string> {
  if (!deps) return 'автопроверка не запущена';
  const tab = deps.tab(tabId);
  if (!tab) return 'вкладка закрыта';
  const s = st(tabId);
  if (s.running) { s.again = true; return 'проверка уже идёт, повторю после неё'; }
  const root = await repoRoot(tab.cwd);
  if (!root) return 'папка не под git';
  if (s.root !== root || !s.base) { s.root = root; s.base = await headTree(root); }
  if (!s.base) return 'в репозитории ещё нет коммитов';

  s.running = true;
  let rec: Review | null = null;
  try {
    const target = await snapshot(root);
    const { files, lines } = await changedFiles(root, s.base, target);
    if (!files.length) return 'изменений нет';
    const previous = reviews.find((r) => r.tabId === tabId && r.status === 'done' && r.sentToAgent && r.findings.length)?.findings ?? [];
    rec = {
      id: randomUUID(), tabId, tabTitle: tab.title, root, base: s.base, target, files, trigger,
      status: 'running', verdict: null, summary: '', findings: [], error: null, costUsd: null,
      startedAt: Date.now(), finishedAt: null, sentToAgent: false,
    };
    const guard = await guardFindings(root, s.base, target);
    rec.findings = guard;
    reviews.unshift(rec);
    changed();
    await slot();
    let res: RunnerResult;
    try { res = await deps.run(root, reviewerArgs(buildPrompt({ base: s.base, target, files, lines }, previous), deps.settings().reviewModel)); }
    finally { release(); }
    try {
      const out = parseOutput(res.stdout);
      const findings = mergeFindings(out.findings, guard);
      Object.assign(rec, out, { findings, verdict: verdictOf(findings), status: 'done' as const });
      s.base = target; // the next review covers only what changes after this one
    } catch (e: any) {
      rec.status = 'error';
      rec.verdict = guard.length ? verdictOf(guard) : null; // the guard's findings stand on their own
      rec.error = `${e.message}${res.code ? ` (код ${res.code})` : ''}${res.stderr ? `: ${res.stderr.trim().split('\n').slice(-1)[0].slice(0, 200)}` : ''}`;
    }
    rec.finishedAt = Date.now();
    changed();
    deps.finished?.(rec);
    return rec;
  } catch (e: any) {
    if (rec) { rec.status = 'error'; rec.error = e.message; rec.finishedAt = Date.now(); changed(); }
    return rec ?? `не получилось: ${e.message}`;
  } finally {
    s.running = false;
    if (s.again) { s.again = false; void review(tabId, trigger); }
  }
}

/** Send a review's findings to the agent of its tab as the next prompt. */
export function sendToAgent(reviewId: string): string | null {
  const r = reviews.find((x) => x.id === reviewId);
  if (!r || !deps) return 'проверка не найдена';
  if (!r.findings.length) return 'исправлять нечего';
  const tab = deps.tab(r.tabId);
  if (!tab || tab.status === 'exited') return 'вкладка агента закрыта';
  if (tab.status === 'working' || tab.status === 'waiting') return 'агент сейчас занят, отправь, когда он закончит';
  deps.paste(r.tabId, fixMessage(r));
  r.sentToAgent = true;
  changed();
  return null;
}

export function dismiss(reviewId: string) {
  reviews = reviews.filter((r) => r.id !== reviewId);
  changed();
}

// ---------------------------------------------------------------- default runner (headless claude)

export function claudeRunner(bin: string, env: () => NodeJS.ProcessEnv): Runner {
  return (cwd, args) => new Promise((resolve) => {
    // Not a tab: no app socket, so this session never shows up as a tab or asks for permissions in the app.
    const e: NodeJS.ProcessEnv = { ...env(), CCS_REVIEW: '1' };
    delete e.CCS_APP_SOCKET; delete e.CCS_TAB_ID;
    const child = spawnProc(bin, args, { cwd, env: e, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; if (stderr.length > 20_000) stderr = stderr.slice(-10_000); });
    const timer = setTimeout(() => { stderr += '\nпревышено время проверки'; child.kill('SIGTERM'); }, TIMEOUT_MS);
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    child.on('error', (err) => { clearTimeout(timer); resolve({ code: -1, stdout, stderr: String(err.message) }); });
  });
}

/** For tests: reset module state. */
export function _reset() { deps = null; reviews = []; state.clear(); listeners.clear(); active = 0; waiting.length = 0; }
