import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TranscriptTail } from '../electron/services/transcriptTail.ts';

const line = (o) => JSON.stringify(o) + '\n';
const asst = (id, text, usage) => line({ type: 'assistant', message: { id, model: 'claude-opus-5-5', content: [{ type: 'text', text }], usage } });

test('counts tokens once per API message, reads incrementally', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ccs-tail-')), 's.jsonl');
  const u = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 20 };
  fs.writeFileSync(f, line({ type: 'user', message: { content: 'сделай X' } }) + asst('m1', 'Начинаю', u) + asst('m1', 'Начинаю', u));
  const t = new TranscriptTail(f);
  assert.equal(t.update(), true);
  const { input, output, cacheRead, cacheWrite, turns, lastText, firstPrompt } = t.stats;
  assert.deepEqual({ input, output, cacheRead, cacheWrite, turns, lastText, firstPrompt }, { input: 10, output: 5, cacheRead: 100, cacheWrite: 20, turns: 1, lastText: 'Начинаю', firstPrompt: 'сделай X' });
  assert.equal(t.update(), false, 'nothing new');

  // tool result is not a turn; a half-written line waits for its end
  const half = asst('m2', 'Готово', u);
  fs.appendFileSync(f, line({ type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } }) + half.slice(0, 20));
  t.update();
  assert.equal(t.stats.turns, 1);
  assert.equal(t.stats.output, 5);
  fs.appendFileSync(f, half.slice(20) + line({ type: 'assistant', isSidechain: true, message: { id: 'x', usage: { output_tokens: 999 } } }));
  t.update();
  assert.equal(t.stats.output, 10);
  assert.equal(t.stats.lastText, 'Готово');
});

test('subagent transcript: sidechain lines, tool calls, last tool, cwd', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ccs-tail-')), 'agent-x.jsonl');
  const home = process.env.HOME;
  fs.writeFileSync(f,
    line({ type: 'user', isSidechain: true, cwd: '/repo/.claude/worktrees/t1', timestamp: '2026-12-01T10:00:00Z', message: { content: 'Implement:\n# T1: Cache module' } }) +
    line({ type: 'assistant', isSidechain: true, timestamp: '2026-12-01T10:00:05Z', message: { id: 'm1', content: [{ type: 'tool_use', id: 'u1', name: 'Edit', input: { file_path: `${home}/repo/src/cache.js` } }], usage: { output_tokens: 7 } } }) +
    line({ type: 'assistant', isSidechain: true, timestamp: '2026-12-01T10:00:06Z', message: { id: 'm1', content: [{ type: 'tool_use', id: 'u1', name: 'Edit', input: {} }], usage: { output_tokens: 7 } } }));
  const t = new TranscriptTail(f, true);
  t.update();
  assert.equal(t.stats.toolCalls, 1);
  assert.equal(t.stats.lastTool, 'Edit ~/repo/src/cache.js');
  assert.equal(t.stats.output, 7);
  assert.equal(t.stats.cwd, '/repo/.claude/worktrees/t1');
  assert.match(t.stats.firstPrompt, /# T1: Cache module/);
  assert.equal(t.stats.lastAt, Date.parse('2026-12-01T10:00:06Z'));
  assert.equal(new TranscriptTail(f).update() && new TranscriptTail(f).stats.toolCalls, 0, 'main-session reader skips sidechains');
});

const at = (s) => `2026-12-01T10:00:${String(s).padStart(2, '0')}Z`;
const toolLine = (s, id, name, input) => line({ type: 'assistant', timestamp: at(s), message: { id: `m-${id}-${s}`, content: [{ type: 'tool_use', id, name, input }] } });

test('lead mode: first sighting of each .team slug in any tool input', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ccs-tail-')), 'lead.jsonl');
  fs.writeFileSync(f,
    line({ type: 'user', timestamp: at(0), message: { content: 'work on /r/.team/from-user-text/' } }) +
    toolLine(1, 'u1', 'Bash', { command: 'mkdir -p .team/foo' }) +
    toolLine(2, 'u2', 'Read', { file_path: '/r/.team/foo/plan.md' }) +
    toolLine(3, 'u3', 'Write', { file_path: '/r/notes.md', content: `${'x'.repeat(100)} /r/.team/bar/state.md` }) +
    toolLine(4, 'u4', 'Write', { file_path: '/r/other.md', content: `${'x'.repeat(2100)} /r/.team/late/state.md` }) +
    toolLine(5, 'u5', 'Read', { file_path: '/r/.team/project-profile.md' }) +
    toolLine(6, 'u6', 'Glob', { path: '/r/.team/qq', pattern: '*.md' }) +
    toolLine(7, 'u7', 'Grep', { pattern: '.team/gg/' }) +
    toolLine(8, 'u8', 'Agent', { subagent_type: 'team-developer', description: 'T1: x', prompt: 'SECRET-CARD-TEXT\nWorkspace: /r/.team/baz/tasks/T1.md' }) +
    toolLine(9, 'u9', 'Task', { subagent_type: 'Explore', description: 'look around', prompt: 'SECRET-CARD-TEXT no workspace' }) +
    toolLine(10, 'u1', 'Bash', { command: 'mkdir -p .team/dup' })); // a tool_use id seen before: ignored
  const t = new TranscriptTail(f, false, 'lead');
  t.update();
  assert.deepEqual([...t.slugs].map(([s, ms]) => [s, (ms - Date.parse(at(0))) / 1000]),
    [['foo', 1], ['bar', 3], ['qq', 6], ['gg', 7], ['baz', 8]]);
  const spawns = t.events.filter((e) => e.name === 'Agent' || e.name === 'Task');
  assert.deepEqual(spawns.map((e) => e.input.slug), ['baz', undefined]);
  assert.ok(spawns.every((e) => !('prompt' in e.input)), 'spawn inputs keep no prompt');
  assert.ok(!JSON.stringify(t.events).includes('SECRET-CARD-TEXT'), 'no prompt text in lead events');
  const all = new TranscriptTail(f, false, 'all');
  all.update();
  assert.equal(all.slugs.size, 0, 'only lead mode records sightings');
});

test('firstPrompt cap: 16000 for sidechain tails, 4000 otherwise', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccs-tail-'));
  const card = 'c'.repeat(9000) + ' /r/.team/deep/ ' + 'd'.repeat(12000);
  const side = path.join(dir, 'agent-x.jsonl');
  fs.writeFileSync(side, line({ type: 'user', isSidechain: true, message: { content: card } }));
  const s = new TranscriptTail(side, true, 'all');
  s.update();
  assert.equal(s.stats.firstPrompt.length, 16000);
  assert.match(s.stats.firstPrompt, /\.team\/deep\//);
  const main = path.join(dir, 'main.jsonl');
  fs.writeFileSync(main, line({ type: 'user', message: { content: card } }));
  const m = new TranscriptTail(main);
  m.update();
  assert.equal(m.stats.firstPrompt.length, 4000);
});
