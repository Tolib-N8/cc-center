// Live preview: run a project's dev servers and talk to its agent about what is on screen.
//
// A project's run recipe (services: name, folder, command, url) lives in ~/.cc-center/projects.json,
// keyed by the repository root; nothing is written into the project. A recipe is found by a headless,
// read-only Claude ("Научить запуску") or typed by hand, and nothing runs until the user approves the
// exact commands. Services run as process groups, so stopping kills the whole tree.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { CCS_DIR, writeJsonAtomic } from '../../../src/paths.js';
import type { RunRecipe, RunService, RunState, RunServiceState } from '../shared';

const FILE = path.join(CCS_DIR, 'projects.json');
const LOG_LINES = 1500;
const READY_TIMEOUT_MS = 180_000;
// Process groups we started, so a crash or a force-quit of the app does not leave dev servers behind.
const PIDS_FILE = path.join(CCS_DIR, 'run', 'preview-pids.json');

// ---------------------------------------------------------------- pure helpers

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1', '0.0.0.0']);

/** Only the user's own local servers may be shown (and navigated to) in the preview. */
export function isPreviewUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return (u.protocol === 'http:' || u.protocol === 'https:') && LOCAL_HOSTS.has(u.hostname);
  } catch { return false; }
}

/** The first local URL a dev server prints ("Local: http://localhost:3000"), normalized for the browser. */
export function urlFromLogs(text: string): string | null {
  // eslint-disable-next-line no-control-regex
  const clean = text.replace(/\x1b\[[0-9;]*m/g, '');
  const m = clean.match(/https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(?::\d{2,5})(?:\/[^\s'"`)]*)?/);
  if (!m) return null;
  return m[0].replace('0.0.0.0', 'localhost').replace(/\[::1?\]/, 'localhost').replace(/[.,;]+$/, '');
}

export function validateRecipe(r: unknown): RunRecipe {
  const x = r as any;
  if (!x || !Array.isArray(x.services) || !x.services.length) throw new Error('в рецепте нет ни одного сервиса');
  const services: RunService[] = x.services.slice(0, 6).map((s: any, i: number) => {
    const cmd = String(s?.cmd ?? '').trim();
    if (!cmd) throw new Error(`у сервиса ${i + 1} нет команды`);
    const cwd = String(s?.cwd ?? '.').trim() || '.';
    if (path.isAbsolute(cwd) || cwd.split(/[\\/]/).includes('..')) throw new Error(`папка сервиса должна быть внутри проекта: ${cwd}`);
    const url = s?.url ? String(s.url).trim() : null;
    if (url && !isPreviewUrl(url)) throw new Error(`адрес превью должен быть локальным: ${url}`);
    return { name: String(s?.name ?? `service${i + 1}`).trim().slice(0, 40) || `service${i + 1}`, cwd, cmd, url: url || null };
  });
  const warnings = (Array.isArray(x.warnings) ? x.warnings : []).map((w: unknown) => String(w).slice(0, 400)).slice(0, 8);
  return { services, warnings, approved: false };
}

const sameCommands = (a: RunRecipe, b: RunRecipe) =>
  JSON.stringify(a.services.map((s) => [s.cwd, s.cmd])) === JSON.stringify(b.services.map((s) => [s.cwd, s.cmd]));

// ---------------------------------------------------------------- recipes (persisted)

type Saved = Record<string, RunRecipe>;
let saved: Saved | null = null;
function recipes(): Saved {
  if (saved) return saved;
  try { saved = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { saved = {}; }
  return saved!;
}
export function getRecipe(root: string): RunRecipe | null { return recipes()[root] ?? null; }
export function setRecipe(root: string, r: unknown, approved = false): RunRecipe {
  const next = validateRecipe(r);
  const prev = recipes()[root];
  // Approval survives only if the commands themselves did not change.
  next.approved = approved || (!!prev?.approved && sameCommands(prev, next));
  recipes()[root] = next;
  writeJsonAtomic(FILE, recipes());
  emit(root);
  return next;
}
export function forgetRecipe(root: string) {
  stop(root);
  delete recipes()[root];
  writeJsonAtomic(FILE, recipes());
  emit(root);
}

// ---------------------------------------------------------------- learning a recipe (headless claude)

export const RECIPE_SCHEMA = {
  type: 'object',
  properties: {
    services: {
      type: 'array',
      items: {
        type: 'object',
        properties: { name: { type: 'string' }, cwd: { type: 'string' }, cmd: { type: 'string' }, url: { type: ['string', 'null'] } },
        required: ['name', 'cwd', 'cmd', 'url'],
      },
    },
    warnings: { type: 'array', items: { type: 'string' } },
  },
  required: ['services', 'warnings'],
};

export const LEARN_PROMPT = `Ты помогаешь CC Center запустить этот проект локально, чтобы человек видел его сайт в окне превью.
Изучи проект (package.json, README, docker-compose, Makefile, конфиги фреймворков, .env.example) и верни рецепт запуска в режиме разработки.

Правила:
- services — процессы, которые нужно запустить, чтобы открыть интерфейс: обычно фронтенд dev-сервер и, если без него интерфейс пуст, бэкенд. Не больше 4.
- cwd — папка относительно корня проекта (например "frontend" или "."), cmd — одна команда для shell (например "npm run dev" или ".venv/bin/uvicorn app.main:app --reload --port 8000"). Только то, что реально есть в проекте: не придумывай скрипты.
- url — локальный адрес, который откроется в превью (http://localhost:ПОРТ), только у сервиса с интерфейсом; у остальных null.
- Предпочитай dev-серверы без docker. Не предлагай команды, которые выкатывают, пушат, мигрируют боевую базу, ставят пакеты глобально или удаляют данные.
- warnings — по-русски и коротко: чего не хватает (зависимости не установлены, нужен .env) и, главное, если код при запуске может обращаться к настоящим внешним системам: боевым серверам, оборудованию, платёжкам, рассылкам. Это важно для безопасности.
- Ничего не меняй и не запускай: только читай.`;

export function learnArgs(model: string): string[] {
  return [
    '-p', LEARN_PROMPT,
    '--output-format', 'json',
    '--json-schema', JSON.stringify(RECIPE_SCHEMA),
    '--model', model || 'sonnet',
    '--permission-mode', 'dontAsk',
    '--allowedTools', 'Read', 'Grep', 'Glob', 'Bash(ls:*)', 'Bash(git ls-files:*)',
    '--disallowedTools', 'Edit', 'Write', 'NotebookEdit',
    '--no-session-persistence',
    '--setting-sources', 'project,local',
    '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
  ];
}

export function parseLearned(stdout: string): RunRecipe {
  let env: any;
  try { env = JSON.parse(stdout.trim().split('\n').filter(Boolean).pop() ?? ''); } catch { throw new Error('Claude вернул не JSON'); }
  if (env.is_error) throw new Error(String(env.result ?? 'ошибка Claude').slice(0, 300));
  let out = env.structured_output;
  if (!out && typeof env.result === 'string') { const m = env.result.match(/\{[\s\S]*\}/); if (m) { try { out = JSON.parse(m[0]); } catch { /* below */ } } }
  return validateRecipe(out);
}

// ---------------------------------------------------------------- processes

interface Proc { svc: RunService; child: ChildProcess | null; status: RunServiceState['status']; url: string | null; log: string[]; partial: string; code: number | null; startedAt: number; external: boolean }
const running = new Map<string, Proc[]>();
let envFn: () => NodeJS.ProcessEnv = () => process.env;
let onChange: (root: string, s: RunState) => void = () => {};

export function initRunner(o: { env: () => NodeJS.ProcessEnv; onChange: (root: string, s: RunState) => void }) { envFn = o.env; onChange = o.onChange; reapOrphans(); }

/** The program a shell command runs, after any VAR=value prefixes: "A=1 npm run dev" → "npm". */
export function programOf(cmd: string): string {
  const tok = cmd.trim().split(/\s+/).find((t) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) ?? '';
  return path.basename(tok.replace(/^["']|["']$/g, ''));
}

function savePids() {
  const list = [...running.values()].flat().filter((p) => p.child?.pid).map((p) => ({ pgid: p.child!.pid!, program: programOf(p.svc.cmd) }));
  try { fs.mkdirSync(path.dirname(PIDS_FILE), { recursive: true }); writeJsonAtomic(PIDS_FILE, list); } catch { /* best effort */ }
}

/** Kill dev servers left by a previous run of the app that ended without stopping them. */
export function reapOrphans(file = PIDS_FILE): number {
  let list: { pgid: number; program: string }[] = [];
  try { list = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return 0; }
  let killed = 0;
  for (const { pgid, program } of Array.isArray(list) ? list : []) {
    if (!Number.isInteger(pgid) || pgid <= 1) continue;
    try {
      // Still the same group (pid reuse check): the leader is alive, leads its group and runs the same program.
      const out = execFileSync('ps', ['-o', 'pgid=,command=', '-p', String(pgid)], { encoding: 'utf8' }).trim();
      const m = out.match(/^(\d+)\s+(.*)$/);
      if (!m || Number(m[1]) !== pgid || (program && !m[2].includes(program))) continue;
      process.kill(-pgid, 'SIGTERM');
      killed++;
    } catch { /* gone */ }
  }
  try { fs.rmSync(file, { force: true }); } catch { /* ignore */ }
  return killed;
}

export function state(root: string): RunState {
  const procs = running.get(root) ?? [];
  const recipe = getRecipe(root);
  const services: RunServiceState[] = (recipe?.services ?? []).map((svc) => {
    const p = procs.find((x) => x.svc.name === svc.name);
    return { name: svc.name, cwd: svc.cwd, cmd: svc.cmd, status: p?.status ?? 'stopped', url: p?.url ?? svc.url, code: p?.code ?? null, external: !!p?.external };
  });
  const ui = services.find((s) => s.url && (s.status === 'running' || s.status === 'starting')) ?? services.find((s) => s.url) ?? null;
  return { root, recipe, services, url: ui?.url ?? null, ready: !!ui && ui.status === 'running' };
}
function emit(root: string) { try { onChange(root, state(root)); } catch { /* listener */ } }

export function logs(root: string, name: string): string {
  const p = (running.get(root) ?? []).find((x) => x.svc.name === name);
  return p ? [...p.log, p.partial].join('\n') : '';
}

function push(p: Proc, chunk: string) {
  const text = p.partial + chunk;
  const lines = text.split(/\r?\n/);
  p.partial = lines.pop() ?? '';
  p.log.push(...lines);
  if (p.log.length > LOG_LINES) p.log.splice(0, p.log.length - LOG_LINES);
}

async function responds(url: string): Promise<boolean> {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 2500);
    await fetch(url, { signal: ctl.signal, redirect: 'manual' });
    clearTimeout(t);
    return true; // any HTTP answer means the server is up
  } catch { return false; }
}

async function waitReady(root: string, p: Proc) {
  const until = Date.now() + READY_TIMEOUT_MS;
  // When the recipe names no page, the page is whatever a service prints ("Local: http://localhost:5173").
  const recipeHasPage = !!getRecipe(root)?.services.some((s) => s.url);
  while (p.status === 'starting' && Date.now() < until) {
    if (!p.url && !recipeHasPage) {
      const u = urlFromLogs(p.log.slice(-200).join('\n') + p.partial);
      if (u) { p.url = u; emit(root); }
    }
    if (p.url) {
      if (await responds(p.url)) { p.status = 'running'; emit(root); return; }
    } else if (p.child && p.child.exitCode === null && Date.now() - p.startedAt > (recipeHasPage ? 4000 : 15000)) {
      p.status = 'running'; emit(root); return; // a service without a page (an API): alive is enough
    }
    await new Promise((r) => setTimeout(r, 700));
  }
  if (p.status === 'starting') { p.status = 'failed'; push(p, '\n[CC Center] сервис не ответил за 3 минуты\n'); emit(root); }
}

/** Start every service of an approved recipe. Returns null or a reason. */
export async function start(root: string): Promise<string | null> {
  const recipe = getRecipe(root);
  if (!recipe) return 'сначала нужен рецепт запуска';
  if (!recipe.approved) return 'подтверди команды запуска';
  const procs = running.get(root) ?? [];
  for (const svc of recipe.services) {
    let p = procs.find((x) => x.svc.name === svc.name);
    if (p && (p.status === 'running' || p.status === 'starting')) continue;
    if (svc.url && (await responds(svc.url))) {
      // Already up (started in a terminal, say): just use it.
      p = { svc, child: null, status: 'running', url: svc.url, log: ['[CC Center] сервер уже запущен вне CC Center, просто подключаюсь'], partial: '', code: null, startedAt: Date.now(), external: true };
      replace(procs, p);
      continue;
    }
    const cwd = path.join(root, svc.cwd);
    if (!fs.existsSync(cwd)) { p = { svc, child: null, status: 'failed', url: null, log: [`[CC Center] нет папки ${svc.cwd}`], partial: '', code: null, startedAt: Date.now(), external: false }; replace(procs, p); continue; }
    const child = spawn('/bin/sh', ['-c', svc.cmd], {
      cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...envFn(), BROWSER: 'none', FORCE_COLOR: '0', CI: '', CCS_PREVIEW: '1' },
    });
    p = { svc, child, status: 'starting', url: svc.url, log: [`$ ${svc.cmd}   (в ${svc.cwd})`], partial: '', code: null, startedAt: Date.now(), external: false };
    replace(procs, p);
    const me = p;
    child.stdout!.on('data', (d) => push(me, String(d)));
    child.stderr!.on('data', (d) => push(me, String(d)));
    child.on('exit', (code) => {
      me.code = code; me.child = null;
      if (me.status !== 'stopped') { me.status = 'failed'; push(me, `\n[CC Center] процесс завершился с кодом ${code}\n`); }
      savePids();
      emit(root);
    });
    child.on('error', (e) => { me.status = 'failed'; push(me, `\n[CC Center] не запустилось: ${e.message}\n`); emit(root); });
    void waitReady(root, p);
  }
  running.set(root, procs);
  savePids();
  emit(root);
  return null;
}

function replace(procs: Proc[], p: Proc) {
  const i = procs.findIndex((x) => x.svc.name === p.svc.name);
  if (i >= 0) procs[i] = p; else procs.push(p);
}

function killTree(child: ChildProcess, signal: NodeJS.Signals) {
  try { if (child.pid) process.kill(-child.pid, signal); } catch { try { child.kill(signal); } catch { /* gone */ } }
}

export function stop(root: string) {
  for (const p of running.get(root) ?? []) {
    p.status = 'stopped';
    const c = p.child;
    if (!c) continue;
    killTree(c, 'SIGTERM');
    setTimeout(() => { if (c.exitCode === null && c.signalCode === null) killTree(c, 'SIGKILL'); }, 3000).unref();
  }
  emit(root);
}

/** On quit: stop everything right away. */
export function stopAll() {
  for (const procs of running.values()) for (const p of procs) { p.status = 'stopped'; if (p.child) killTree(p.child, 'SIGTERM'); }
  try { fs.rmSync(PIDS_FILE, { force: true }); } catch { /* ignore */ }
}

// ---------------------------------------------------------------- asks to busy agents

const pending = new Map<string, string[]>();
/** Send now if the agent is free, otherwise when it finishes. */
export function askAgent(tabId: string, text: string, tab: { status: string } | null, submit: (id: string, t: string) => void): 'sent' | 'queued' | string {
  if (!tab || tab.status === 'exited') return 'вкладка агента закрыта';
  if (tab.status === 'working' || tab.status === 'waiting') {
    pending.set(tabId, [...(pending.get(tabId) ?? []), text]);
    return 'queued';
  }
  submit(tabId, text);
  return 'sent';
}
/** The agent finished: hand it the next queued ask. Returns true if one was sent. */
export function flushAsk(tabId: string, submit: (id: string, t: string) => void): boolean {
  const q = pending.get(tabId);
  if (!q?.length) return false;
  const next = q.shift()!;
  if (!q.length) pending.delete(tabId);
  submit(tabId, next);
  return true;
}
export const pendingAsks = (tabId: string) => pending.get(tabId)?.length ?? 0;
export function dropAsks(tabId: string) { pending.delete(tabId); }

/** For tests. */
export function _reset() { stopAll(); running.clear(); pending.clear(); saved = null; }
