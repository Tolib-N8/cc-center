// Auto-review: snapshots, change detection, output parsing and the tab flow (with a fake reviewer).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

process.env.CCS_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'ccs-review-home-'));
const rv = await import('../electron/services/review.ts');

const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
const sh = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env });
function repo() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ccs-review-')));
  sh(dir, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'a.py'), 'def f():\n    return 1\n');
  fs.writeFileSync(path.join(dir, '.gitignore'), 'secret.env\n');
  sh(dir, 'add', '-A'); sh(dir, 'commit', '-qm', 'init');
  return dir;
}
const settings = { autoReview: true, reviewModel: 'sonnet' };
const verdict = (out) => JSON.stringify({ type: 'result', is_error: false, total_cost_usd: 0.07, structured_output: out });

beforeEach(() => rv._reset());

test('snapshot sees untracked files, skips ignored ones and leaves the index alone', async () => {
  const dir = repo();
  const before = await rv.snapshot(dir);
  assert.equal(before, await rv.headTree(dir), 'clean tree = HEAD tree');
  fs.writeFileSync(path.join(dir, 'a.py'), 'def f():\n    return 2\n');
  fs.writeFileSync(path.join(dir, 'new.py'), 'x = 1\n');
  fs.writeFileSync(path.join(dir, 'secret.env'), 'TOKEN=1\n');
  const after = await rv.snapshot(dir);
  const ch = await rv.changedFiles(dir, before, after);
  assert.deepEqual(ch.files, ['a.py', 'new.py']);
  assert.equal(ch.lines, 3);
  assert.equal(sh(dir, 'status', '--porcelain'), ' M a.py\n?? new.py\n', 'nothing was staged');
});

test('parseOutput: structured output, verdict kept consistent with findings, errors', () => {
  const r = rv.parseOutput(verdict({ verdict: 'ok', summary: 's', findings: [{ severity: 'critical', file: 'a.py', line: 2, title: 't', detail: 'd' }] }));
  assert.equal(r.verdict, 'block', 'a critical finding is never ok');
  assert.equal(r.costUsd, 0.07);
  assert.equal(rv.parseOutput(verdict({ verdict: 'block', summary: 's', findings: [] })).verdict, 'ok');
  assert.equal(rv.parseOutput(verdict({ verdict: 'ok', summary: 's', findings: [{ severity: 'weird', file: 'a', line: 'x', title: 't' }] })).findings[0].severity, 'major');
  // fallback: JSON inside the text result
  assert.equal(rv.parseOutput(JSON.stringify({ result: 'Итог:\n{"verdict":"warn","summary":"x","findings":[]}' })).verdict, 'ok');
  assert.throws(() => rv.parseOutput(JSON.stringify({ is_error: true, result: 'limit reached' })), /limit reached/);
  assert.throws(() => rv.parseOutput('not json'), /не JSON/);
});

test('reviewer is read-only', () => {
  const args = rv.reviewerArgs('p', 'sonnet');
  const allowed = args.slice(args.indexOf('--allowedTools') + 1, args.indexOf('--disallowedTools'));
  assert.ok(!allowed.some((t) => /^(Edit|Write|Bash)$|Bash\((?!git (diff|show|log|grep|status|ls-files))/.test(t)), allowed.join(' '));
  assert.ok(args.includes('--json-schema'));
});

test('tab flow: prompt → stop → review of only that task, then "Исправить" and a follow-up review', async () => {
  const dir = repo();
  fs.writeFileSync(path.join(dir, 'mine.txt'), 'user edit before the task\n'); // must not be blamed on the agent
  const tab = { id: 't1', title: 'Агент', cwd: dir, status: 'working', runningAgents: 0 };
  const calls = []; const pasted = [];
  let reply = { verdict: 'block', summary: 'Изменён f', findings: [{ severity: 'critical', file: 'a.py', line: 2, title: 'Сломается расчёт', detail: 'f возвращает 2' }] };
  rv.startReviews({
    settings: () => settings, tab: (id) => (id === 't1' ? tab : null),
    run: async (cwd, args) => { calls.push({ cwd, prompt: args[1] }); return { code: 0, stdout: verdict(reply), stderr: '' }; },
    paste: (id, text) => pasted.push([id, text]),
  });

  await rv.onPrompt(tab);
  fs.writeFileSync(path.join(dir, 'a.py'), 'def f():\n    return 2\n');
  tab.status = 'done';
  const r = await rv.review('t1', 'auto');
  assert.equal(r.status, 'done');
  assert.equal(r.verdict, 'block');
  assert.deepEqual(r.files, ['a.py'], 'only what the agent changed');
  assert.equal(calls[0].cwd, dir);
  assert.match(calls[0].prompt, new RegExp(`git diff ${r.base} ${r.target}`));
  assert.equal(await rv.review('t1', 'manual'), 'изменений нет', 'already reviewed');

  assert.equal(rv.sendToAgent(r.id), null);
  assert.equal(pasted[0][0], 't1');
  assert.match(pasted[0][1], /Сломается расчёт/);
  assert.equal(rv.listReviews()[0].sentToAgent, true);

  // the agent fixes it; the next review checks the previous findings too
  tab.status = 'working'; await rv.onPrompt(tab);
  fs.writeFileSync(path.join(dir, 'a.py'), 'def f():\n    return 1\n');
  tab.status = 'done';
  reply = { verdict: 'ok', summary: 'Исправлено', findings: [] };
  const r2 = await rv.review('t1', 'auto');
  assert.equal(r2.verdict, 'ok');
  assert.match(calls[1].prompt, /Прошлая автопроверка[\s\S]*Сломается расчёт/);
  assert.equal(rv.sendToAgent(r2.id), 'исправлять нечего');

  // persisted
  const saved = JSON.parse(fs.readFileSync(path.join(process.env.CCS_HOME, 'reviews.json'), 'utf8'));
  assert.equal(saved.length, 2);
});

test('no review outside git, while the agent is busy, or when it fails', async () => {
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'ccs-review-nogit-'));
  const dir = repo();
  const tab = { id: 't2', title: 'x', cwd: plain, status: 'done', runningAgents: 0 };
  rv.startReviews({ settings: () => settings, tab: () => tab, run: async () => ({ code: 1, stdout: '', stderr: 'boom' }), paste: () => {} });
  assert.equal(await rv.review('t2', 'manual'), 'папка не под git');
  tab.cwd = dir;
  fs.writeFileSync(path.join(dir, 'a.py'), 'changed\n');
  const r = await rv.review('t2', 'manual');
  assert.equal(r.status, 'error');
  assert.match(r.error, /не JSON.*код 1.*boom/);
  assert.equal(rv.sendToAgent(r.id), 'исправлять нечего');
});

test('prod guard: real secrets and public addresses in added lines, not placeholders, comments or private IPs', () => {
  const diff = [
    'diff --git a/app/gate.py b/app/gate.py',
    '+++ b/app/gate.py',
    '@@ -10,0 +11,7 @@',
    '+GATE_HOST = "203.0.113.77"',
    '+LOCAL = "192.168.1.20"',
    '+password = "S3cure-Pass!9"',
    '+api_key = os.environ["API_KEY"]',
    '+token = "changeme-token"',
    '+# old server was 198.51.100.4',
    '+BOT = "1234567890:AAH' + 'x'.repeat(33) + '"',
    '+++ b/package-lock.json',
    '@@ -1,0 +1,1 @@',
    '+"resolved": "http://198.51.100.9/x"',
  ].join('\n');
  const f = rv.prodGuard(diff);
  assert.deepEqual(f.map((x) => [x.file, x.line, x.severity]), [
    ['app/gate.py', 13, 'critical'],
    ['app/gate.py', 17, 'critical'],
    ['app/gate.py', 11, 'major'],
  ]);
  assert.match(f[1].title, /Telegram/);
  assert.match(f[2].title, /203\.0\.113\.77/);
  // versions and image tags are not addresses; test fixtures may hold passwords
  assert.deepEqual(rv.prodGuard('+++ b/docker-compose.yml\n@@ -0,0 +1,2 @@\n+  image: supabase/postgres:15.1.0.117\n+RUN pip install lib-2.0.0.1-py3.whl'), []);
  assert.deepEqual(rv.prodGuard('+++ b/tests/test_auth.py\n@@ -0,0 +1,2 @@\n+password = "Hunter2-long"\n+headers = {"WWW-Authenticate": "Bearer"}'), []);
});

test('guard findings survive a failed reviewer and merge with the reviewer ones', async () => {
  const dir = repo();
  const tab = { id: 't3', title: 'x', cwd: dir, status: 'done', runningAgents: 0 };
  let ok = false;
  rv.startReviews({ settings: () => settings, tab: () => tab, paste: () => {},
    run: async () => (ok
      ? { code: 0, stdout: verdict({ verdict: 'warn', summary: 's', findings: [{ severity: 'minor', file: 'a.py', line: 1, title: 'мелочь', detail: '' }] }), stderr: '' }
      : { code: 1, stdout: JSON.stringify({ is_error: true, result: 'limit' }), stderr: '' }) });
  fs.writeFileSync(path.join(dir, 'a.py'), 'SERVER = "203.0.113.5"\n');
  const r = await rv.review('t3', 'auto');
  assert.equal(r.status, 'error');
  assert.equal(r.verdict, 'warn');
  assert.match(r.findings[0].title, /Боевой адрес/);
  ok = true;
  const r2 = await rv.review('t3', 'manual'); // base did not move: the same change is reviewed again
  assert.equal(r2.status, 'done');
  assert.deepEqual(r2.findings.map((f) => f.severity), ['major', 'minor']);
  assert.equal(r2.verdict, 'warn');
});
