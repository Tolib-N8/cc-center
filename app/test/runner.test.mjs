// Live preview runner: recipes, URL detection, process lifecycle, asks to busy agents, the agent message.
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';

process.env.CCS_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'ccs-runner-home-'));
const rn = await import('../electron/services/runner.ts');
const { composeAsk } = await import('../src/lib/previewAsk.ts');

const updates = [];
rn.initRunner({ env: () => process.env, onChange: (root, s) => updates.push([root, s]) });
beforeEach(() => { rn._reset(); updates.length = 0; });
after(() => rn.stopAll());

const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const until = async (fn, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 100)); } throw new Error('timeout'); };
const up = async (url) => { try { await fetch(url); return true; } catch { return false; } };

function project(serverPort, { printUrl = true } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ccs-runner-proj-')));
  fs.mkdirSync(path.join(dir, 'web'));
  fs.writeFileSync(path.join(dir, 'web', 'server.js'), `
    const http = require('http');
    http.createServer((q, r) => r.end('hi')).listen(${serverPort}, '127.0.0.1', () => {
      ${printUrl ? `console.log('  ➜  Local:   \\x1b[36mhttp://localhost:${serverPort}/\\x1b[39m');` : ''}
    });`);
  return dir;
}

test('only local addresses are allowed in the preview', () => {
  for (const u of ['http://localhost:3000', 'http://127.0.0.1:8000/x', 'http://[::1]:5173/', 'https://localhost:4443']) assert.ok(rn.isPreviewUrl(u), u);
  for (const u of ['https://example.com', 'http://217.0.0.1:80', 'file:///etc/passwd', 'javascript:alert(1)', 'http://localhost.evil.com', 'nonsense']) assert.ok(!rn.isPreviewUrl(u), u);
});

test('dev server URL is read from logs', () => {
  assert.equal(rn.urlFromLogs('  ➜  Local:   \x1b[36mhttp://localhost:5173/\x1b[39m'), 'http://localhost:5173/');
  assert.equal(rn.urlFromLogs('- Local:        http://localhost:3000'), 'http://localhost:3000');
  assert.equal(rn.urlFromLogs('Uvicorn running on http://0.0.0.0:8000 (Press CTRL+C to quit)'), 'http://localhost:8000');
  assert.equal(rn.urlFromLogs('ready - started server on [::]:3000, url: http://localhost:3000.'), 'http://localhost:3000');
  assert.equal(rn.urlFromLogs('docs at https://nextjs.org/docs'), null);
});

test('recipes are validated; approval is dropped when commands change', () => {
  assert.throws(() => rn.validateRecipe({ services: [] }), /ни одного/);
  assert.throws(() => rn.validateRecipe({ services: [{ cmd: 'x', cwd: '../other' }] }), /внутри проекта/);
  assert.throws(() => rn.validateRecipe({ services: [{ cmd: 'x', cwd: '.', url: 'https://prod.example.com' }] }), /локальным/);
  const root = '/tmp/some-project';
  const r = rn.setRecipe(root, { services: [{ name: 'web', cwd: 'web', cmd: 'npm run dev', url: 'http://localhost:3000' }], warnings: ['нужен .env'] }, true);
  assert.equal(r.approved, true);
  assert.equal(rn.setRecipe(root, { ...r, warnings: [] }).approved, true, 'same commands keep approval');
  assert.equal(rn.setRecipe(root, { ...r, services: [{ ...r.services[0], cmd: 'rm -rf ~' }] }).approved, false, 'changed command needs approval again');
  const saved = JSON.parse(fs.readFileSync(path.join(process.env.CCS_HOME, 'projects.json'), 'utf8'));
  assert.equal(saved[root].services[0].cmd, 'rm -rf ~');
});

test('nothing runs without an approved recipe', async () => {
  assert.match(await rn.start('/tmp/none'), /рецепт/);
  rn.setRecipe('/tmp/unapproved', { services: [{ cwd: '.', cmd: 'echo hi' }] });
  assert.match(await rn.start('/tmp/unapproved'), /подтверди/);
});

test('start → ready (url from logs) → stop kills the process tree', async () => {
  const port = await freePort();
  const dir = project(port);
  rn.setRecipe(dir, { services: [{ name: 'web', cwd: 'web', cmd: 'node server.js', url: null }] }, true);
  assert.equal(await rn.start(dir), null);
  const st = await until(() => { const s = rn.state(dir); return s.ready && s; });
  assert.equal(st.url, `http://localhost:${port}/`);
  assert.match(rn.logs(dir, 'web'), /Local:/);
  assert.ok(await up(st.url));
  rn.stop(dir);
  await until(() => rn.state(dir).services[0].status === 'stopped');
  const end = Date.now() + 5000;
  while (Date.now() < end && (await up(st.url))) await new Promise((r) => setTimeout(r, 100));
  assert.equal(await up(st.url), false, 'server is gone after stop');
});

test('a server that is already running is reused, a crashing one is reported', async () => {
  const port = await freePort();
  const dir = project(port);
  const http = await import('node:http');
  const srv = http.createServer((q, r) => r.end('outside')).listen(port, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  rn.setRecipe(dir, { services: [{ name: 'web', cwd: 'web', cmd: 'node server.js', url: `http://localhost:${port}` }] }, true);
  await rn.start(dir);
  const s = rn.state(dir);
  assert.equal(s.ready, true);
  assert.equal(s.services[0].external, true);
  srv.close();

  rn.setRecipe(dir, { services: [{ name: 'api', cwd: '.', cmd: 'echo boom >&2; exit 3', url: null }] }, true);
  await rn.start(dir);
  await until(() => rn.state(dir).services[0].status === 'failed');
  assert.equal(rn.state(dir).services[0].code, 3);
  assert.match(rn.logs(dir, 'api'), /boom[\s\S]*кодом 3/);
});

test('asks wait for a busy agent and go out when it finishes', () => {
  const sent = [];
  const submit = (id, t) => sent.push([id, t]);
  assert.equal(rn.askAgent('t1', 'a', { status: 'working' }, submit), 'queued');
  assert.equal(rn.askAgent('t1', 'b', { status: 'waiting' }, submit), 'queued');
  assert.equal(rn.pendingAsks('t1'), 2);
  assert.equal(rn.askAgent('t2', 'c', { status: 'done' }, submit), 'sent');
  assert.equal(rn.askAgent('t3', 'd', null, submit), 'вкладка агента закрыта');
  assert.equal(rn.flushAsk('t1', submit), true);
  assert.equal(rn.flushAsk('t1', submit), true);
  assert.equal(rn.flushAsk('t1', submit), false);
  assert.deepEqual(sent, [['t2', 'c'], ['t1', 'a'], ['t1', 'b']]);
});

test('learned recipe: structured output is validated', () => {
  const ok = JSON.stringify({ is_error: false, structured_output: { services: [{ name: 'web', cwd: 'frontend', cmd: 'npm run dev', url: 'http://localhost:3000' }], warnings: ['бэкенд ходит на настоящее оборудование'] } });
  const r = rn.parseLearned(ok);
  assert.equal(r.approved, false);
  assert.equal(r.warnings[0], 'бэкенд ходит на настоящее оборудование');
  assert.throws(() => rn.parseLearned(JSON.stringify({ is_error: true, result: 'limit' })), /limit/);
  assert.throws(() => rn.parseLearned(JSON.stringify({ structured_output: { services: [{ cwd: '/etc', cmd: 'x' }], warnings: [] } })), /внутри проекта/);
  const args = rn.learnArgs('sonnet');
  assert.ok(args.includes('--json-schema') && args.includes('dontAsk'));
  assert.ok(!args.slice(args.indexOf('--allowedTools'), args.indexOf('--disallowedTools')).some((t) => /^(Edit|Write|Bash)$/.test(t)));
});

test('the agent message carries the place, the screenshots, the errors and the ask', () => {
  const text = composeAsk({
    ask: 'сделай кнопку зелёной', url: 'http://localhost:3000/pay',
    element: { selector: 'main > button:nth-of-type(2)', tag: 'button', text: 'Оплатить', role: null, testid: 'pay-btn', nearby: 'Итого 25 сомони', rect: { x: 1, y: 2, width: 3, height: 4 } },
    shots: { element: '/s/el.png', page: '/s/page.png' },
    errors: [{ kind: 'network', text: 'POST /api/pay → 500', count: 2, at: 0 }],
  });
  assert.match(text, /страница http:\/\/localhost:3000\/pay/);
  assert.match(text, /<button> «Оплатить» data-testid=pay-btn/);
  assert.match(text, /`main > button:nth-of-type\(2\)`/);
  assert.match(text, /элемент — \/s\/el\.png; вся страница — \/s\/page\.png/);
  assert.match(text, /запрос: POST \/api\/pay → 500 \(×2\)/);
  assert.match(text, /Просьба: сделай кнопку зелёной/);
  assert.match(composeAsk({ ask: ' ', url: 'u', errors: [{ kind: 'console', text: 'x', count: 1, at: 0 }] }), /разберись, почему на странице эти ошибки/);
});

test('dev servers left by a crashed app are killed on the next start, unrelated processes are not', async () => {
  assert.equal(rn.programOf('NEXT_PUBLIC_API_URL=http://x A=1 npm run dev -- -p 3000'), 'npm');
  assert.equal(rn.programOf('.venv/bin/uvicorn app.main:app'), 'uvicorn');
  const { spawn } = await import('node:child_process');
  const orphan = spawn('/bin/sh', ['-c', 'exec sleep 60'], { detached: true, stdio: 'ignore' });
  const other = spawn('/bin/sh', ['-c', 'exec sleep 61'], { detached: true, stdio: 'ignore' });
  const file = path.join(process.env.CCS_HOME, 'pids-test.json');
  fs.writeFileSync(file, JSON.stringify([{ pgid: orphan.pid, program: 'sleep' }, { pgid: other.pid, program: 'node' }, { pgid: 999999, program: 'x' }]));
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  assert.equal(rn.reapOrphans(file), 1);
  await until(() => !alive(orphan.pid) || orphan.exitCode !== null || orphan.signalCode !== null);
  assert.ok(alive(other.pid), 'a process whose program does not match is left alone');
  other.kill('SIGKILL');
  assert.equal(fs.existsSync(file), false);
});

test('mobile view and marker screenshots reach the agent; a pasted phone screenshot needs no preview', () => {
  const m = composeAsk({ ask: 'кнопка уезжает за край', url: 'http://localhost:3000/', device: 'iPhone (393×852)', shots: { marked: '/s/marked.png' } });
  assert.match(m, /мобильном виде: iPhone \(393×852\)/);
  assert.match(m, /отмечено красным маркером[^\n]*\/s\/marked\.png/);
  const p = composeAsk({ ask: 'тут текст обрезан', source: 'image', shots: { marked: '/s/phone.png' } });
  assert.match(p, /^Правка по скриншоту/);
  assert.doesNotMatch(p, /превью обновится/);
  assert.doesNotMatch(p, /страница undefined/);
});
