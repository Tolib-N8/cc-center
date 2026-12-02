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
  assert.equal(a.got.exact, true);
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

test('permission message: exact only for an unmodified short string field', async () => {
  const { permissionSummary, toolSummary } = await import('../../src/hook.js');
  const home = process.env.HOME;
  const ex = (tool, input) => permissionSummary(tool, input).exact;
  assert.equal(ex('Bash', { command: 'npm test' }), true);
  assert.equal(ex('Read', { file_path: '/etc/hosts' }), true);
  assert.equal(ex('Bash', { command: 'a\nb' }), false);       // LF
  assert.equal(ex('Bash', { command: 'a\r\nb' }), false);     // CRLF
  assert.equal(ex('Bash', { command: 'a\rb' }), false);       // CR
  assert.equal(ex('Bash', { command: 'a\tb' }), false);       // tab
  assert.equal(ex('Bash', { command: ' npm test' }), false);   // trimmed
  assert.equal(ex('Bash', { command: 'echo  a' }), false);     // spaces collapsed
  assert.equal(ex('Bash', { command: 'x'.repeat(399) }), true);
  assert.equal(ex('Bash', { command: 'x'.repeat(400) }), false); // length cap
  assert.equal(ex('Bash', { command: 42 }), false);            // not a string
  assert.equal(ex('Thing', { other: 'x' }), false);            // JSON of the whole input
  assert.equal(ex('Bash', {}), false);
  // Per-tool key whitelist (round 2): any key the summary does not account for → not exact.
  assert.equal(ex('Bash', { command: 'ls', description: 'List files' }), true);
  assert.equal(ex('Bash', { command: 'ls', description: 'List files', timeout: 60000 }), true);
  assert.equal(ex('Bash', { command: 'ls', dangerouslyDisableSandbox: true }), false);
  assert.equal(ex('Bash', { command: 'ls', dangerouslyDisableSandbox: false }), false);
  assert.equal(ex('Bash', { command: 'ls', run_in_background: true }), false);
  assert.equal(ex('Bash', { command: 'ls', timeout: '60000' }), false);         // wrong type
  assert.equal(ex('Bash', { command: 'ls', timeout: Infinity }), false);
  assert.equal(ex('Bash', { description: 'ls' }), false);                       // no main field
  assert.equal(ex('Read', { file_path: '/etc/hosts', offset: 10, limit: 20 }), true);
  assert.equal(ex('Read', { file_path: '/etc/hosts', pages: '1-3' }), false);
  assert.equal(ex('WebSearch', { query: 'node pty' }), true);
  assert.equal(ex('WebSearch', { query: 'node pty', allowed_domains: ['x.com'] }), false);
  assert.equal(ex('Grep', { pattern: 'password', path: '/etc' }), false);
  assert.equal(ex('Grep', { pattern: 'TODO' }), false);                         // tool not whitelisted
  assert.equal(ex('Glob', { pattern: '**/*.ts' }), false);
  assert.equal(ex('WebFetch', { url: 'https://example.com', prompt: 'x' }), false);
  assert.equal(ex('Bash', JSON.parse('{"command":"ls","__proto__":{"x":1}}')), false);
  if (home) {
    const p = permissionSummary('Read', { file_path: `${home}/a.txt` });
    assert.deepEqual(p, { summary: '~/a.txt', exact: false });  // $HOME rewrite
  }
  // toolSummary is unchanged for its other callers.
  assert.equal(toolSummary('Bash', { command: 'a\n  b' }), 'a b');
});

test('hook sends exact=false for a multi-line command', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccs-perm-'));
  const sock = path.join(dir, 's.sock');
  let got = null;
  const server = net.createServer((c) => {
    let buf = '';
    c.on('data', (d) => {
      buf += d;
      if (!buf.includes('\n') || got) return;
      got = JSON.parse(buf.slice(0, buf.indexOf('\n')));
      c.write(JSON.stringify({ ack: true }) + '\n');
      c.end(JSON.stringify({ decision: 'terminal' }) + '\n');
    });
    c.on('error', () => {});
  });
  await new Promise((r) => server.listen(sock, r));
  const child = spawn(process.execPath, [CCS, 'hook'], { env: { ...process.env, CCS_APP_SOCKET: sock, CCS_TAB_ID: 'tab1', CCS_PERMISSION_WAIT: '10' } });
  child.stdin.end(JSON.stringify({ hook_event_name: 'PermissionRequest', session_id: 'S1', cwd: dir, tool_name: 'Bash', tool_input: { command: 'grep -r TODO src\nnode x.js' } }));
  await new Promise((r) => child.on('close', r));
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(got.summary, 'grep -r TODO src node x.js');
  assert.equal(got.exact, false);
});
