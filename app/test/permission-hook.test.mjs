// End-to-end: `ccs hook` with a PermissionRequest talks to a fake app socket.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CCS = fileURLToPath(new URL('../../bin/ccs.js', import.meta.url));
const SUGGESTIONS = [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm install:*' }], behavior: 'allow', destination: 'localSettings' }];

// reply: decision string, null = ack then close, 'noack' = never answer (old app)
async function runWith(reply) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccs-perm-'));
  const sock = path.join(dir, 's.sock');
  let got = null;
  const server = net.createServer((c) => {
    let buf = '';
    c.on('data', (d) => {
      buf += d;
      if (!buf.includes('\n') || got) return;
      got = JSON.parse(buf.slice(0, buf.indexOf('\n')));
      if (reply === 'noack') return;
      c.write(JSON.stringify({ ack: true }) + '\n');
      if (reply) setTimeout(() => c.end(JSON.stringify({ decision: reply }) + '\n'), 50); else c.end();
    });
    c.on('error', () => {});
  });
  await new Promise((r) => server.listen(sock, r));
  const started = Date.now();
  const child = spawn(process.execPath, [CCS, 'hook'], {
    env: { ...process.env, CCS_APP_SOCKET: sock, CCS_TAB_ID: 'tab1', CCS_PERMISSION_WAIT: '10' },
  });
  child.stdin.end(JSON.stringify({
    hook_event_name: 'PermissionRequest', session_id: 'S1', cwd: dir,
    tool_name: 'Bash', tool_input: { command: 'npm install' }, permission_suggestions: SUGGESTIONS,
  }));
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  const code = await new Promise((r) => child.on('close', r));
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
  return { code, out, got, ms: Date.now() - started };
}

test('allow / always / deny are printed as PermissionRequest decisions', async () => {
  const a = await runWith('allow');
  assert.equal(a.code, 0);
  assert.equal(a.got.type, 'permission');
  assert.equal(a.got.summary, 'npm install');
  assert.equal(a.got.alwaysLabel, 'Bash(npm install:*)');
  assert.deepEqual(JSON.parse(a.out), { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } });

  const al = JSON.parse((await runWith('always')).out);
  assert.deepEqual(al.hookSpecificOutput.decision, { behavior: 'allow', updatedPermissions: SUGGESTIONS });

  const d = JSON.parse((await runWith('deny')).out);
  assert.equal(d.hookSpecificOutput.decision.behavior, 'deny');
});

test('terminal, closed socket and old app fall back to claude\'s own dialog', async () => {
  assert.equal((await runWith('terminal')).out, '');
  assert.equal((await runWith(null)).out, '');
  const old = await runWith('noack');
  assert.equal(old.out, '');
  assert.ok(old.ms < 4000, `gave up quickly without ack (${old.ms} ms)`);
});

test('questions (AskUserQuestion) are not answered by the app, only reported', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccs-q-'));
  const sock = path.join(dir, 's.sock');
  let got = null;
  const server = net.createServer((c) => { let b = ''; c.on('data', (d) => { b += d; }); c.on('end', () => { got = JSON.parse(b); }); });
  await new Promise((r) => server.listen(sock, r));
  const child = spawn(process.execPath, [CCS, 'hook'], { env: { ...process.env, CCS_APP_SOCKET: sock, CCS_TAB_ID: 'tab1' } });
  child.stdin.end(JSON.stringify({ hook_event_name: 'PermissionRequest', tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Что делаем с веткой?' }] } }));
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  await new Promise((r) => child.on('close', r));
  await new Promise((r) => setTimeout(r, 50));
  server.close();
  assert.equal(out, '');
  assert.equal(got.type, undefined);
  assert.equal(got.message, 'вопрос: Что делаем с веткой?');
});
