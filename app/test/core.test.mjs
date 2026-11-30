import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildResumeArgs } from '../../src/autoswitch.js';

test('resume args keep flags, drop prompt/continue/worktree', () => {
  assert.deepEqual(
    buildResumeArgs(['-w', 'feat', '--model', 'opus', '-c', 'hello', '--dangerously-skip-permissions'], 'S1', null),
    ['--model', 'opus', '--dangerously-skip-permissions', '--resume', 'S1'],
  );
  assert.deepEqual(buildResumeArgs([], null, 'go'), ['--continue', 'go']);
});

// The sessions worker on a synthetic ~/.claude/projects (built file: run `npm run build` first).
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ccs-sessions-'));
const projects = path.join(tmp, 'projects', '-Users-demo-shop-api');
fs.mkdirSync(projects, { recursive: true });
const L = (o) => JSON.stringify(o) + '\n';
const SID = '11111111-2222-3333-4444-555555555555';
fs.writeFileSync(path.join(projects, `${SID}.jsonl`),
  L({ type: 'user', cwd: '/Users/demo/shop-api', gitBranch: 'main', timestamp: '2026-11-30T10:00:00Z', message: { content: 'Добавь кэширование в каталог' } }) +
  L({ type: 'assistant', timestamp: '2026-11-30T10:00:05Z', message: { id: 'm1', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Готово: кэш на 5 минут.' }], usage: { input_tokens: 100, output_tokens: 50, cache_creation_input_tokens: 10 } } }) +
  L({ type: 'ai-title', aiTitle: 'Кэширование каталога' }));
process.env.CCS_CLAUDE_PROJECTS = path.join(tmp, 'projects');
process.env.CCS_HOME = tmp;

function call(msg) {
  const w = new Worker(fileURLToPath(new URL('../out/main/sessionsWorker.js', import.meta.url)), { env: process.env });
  return new Promise((res, rej) => {
    w.on('message', (m) => { w.terminate(); m.error ? rej(new Error(m.error)) : res(m.result); });
    w.postMessage({ ...msg, id: 1 });
  });
}

test('indexes, reads and searches transcripts', async () => {
  const list = await call({ type: 'index' });
  assert.equal(list.length, 1);
  const s = list[0];
  assert.equal(s.title, 'Кэширование каталога');
  assert.equal(s.project, '/Users/demo/shop-api');
  assert.equal(s.gitBranch, 'main');
  assert.deepEqual(s.tokens, { input: 100, output: 50, cacheRead: 0, cacheWrite: 10 });
  assert.deepEqual(s.daily, { '2026-11-30': { 'claude-opus-5-5': 160 } });
  const tr = await call({ type: 'transcript', file: s.file });
  assert.deepEqual(tr.map((x) => x.role), ['user', 'assistant']);
  const hits = await call({ type: 'search', q: 'кэш', files: [s.file] });
  assert.equal(hits.length, 1);
});
