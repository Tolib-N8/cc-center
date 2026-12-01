// Timeline of a team run: transcript events, lead markers, columns, and TeamTracker
// on a synthetic session (lead + 4 subagents, two developers in parallel).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TranscriptTail, toolCategory } from '../electron/services/transcriptTail.ts';
import { runStart, leadMarks, batches, answersOf } from '../electron/services/teamTimeline.ts';
import { TeamTracker } from '../electron/services/team.ts';

const L = (o) => JSON.stringify(o) + '\n';
const T = (s) => `2026-12-01T10:${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}Z`;
const asst = (s, msgId, content, extra = {}) => L({ type: 'assistant', timestamp: T(s), message: { id: msgId, content, usage: { output_tokens: 10 } }, ...extra });
const tool = (id, name, input) => ({ type: 'tool_use', id, name, input });
const result = (s, id, text, isError = false, extra = {}) => L({ type: 'user', timestamp: T(s), message: { content: [{ type: 'tool_result', tool_use_id: id, content: text, is_error: isError }] }, ...extra });

test('tool categories', () => {
  assert.deepEqual(['Read', 'Grep', 'Edit', 'Write', 'Bash', 'WebFetch', 'Agent'].map(toolCategory), ['read', 'read', 'edit', 'edit', 'run', 'web', 'other']);
});

test('subagent events: tool ↔ result, errors, text, prompt', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ccs-ev-')), 'a.jsonl');
  const sc = { isSidechain: true };
  fs.writeFileSync(f,
    L({ type: 'user', isSidechain: true, timestamp: T(0), message: { content: '# T2: Use cache' } }) +
    asst(1, 'm1', [{ type: 'text', text: 'Читаю код' }, tool('u1', 'Read', { file_path: '/x/a.js' })], sc) +
    result(2, 'u1', 'file body', false, sc) +
    asst(3, 'm2', [tool('u2', 'Bash', { command: 'npm test' })], sc) +
    result(9, 'u2', [{ type: 'text', text: '1 failed' }], true, sc));
  const t = new TranscriptTail(f, true, 'all');
  t.update();
  const ev = t.events;
  assert.deepEqual(ev.map((e) => [e.kind, e.name ?? '', e.label]), [
    ['prompt', '', '# T2: Use cache'], ['text', '', 'Читаю код'], ['tool', 'Read', 'Read /x/a.js'], ['tool', 'Bash', 'Bash npm test'],
  ]);
  assert.equal(ev[2].cat, 'read');
  assert.equal(ev[2].end - ev[2].at, 1000);
  assert.equal(ev[3].error, true);
  assert.equal(ev[3].result, '1 failed');
  assert.deepEqual(ev.map((e) => e.i), [0, 1, 2, 3]);
});

// A whole session on disk: lead transcript + subagents folder.
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ccs-run-'));
  const main = path.join(root, 'S1.jsonl');
  const sub = path.join(root, 'S1', 'subagents');
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(main,
    L({ type: 'user', timestamp: T(0), message: { content: 'старый промпт' } }) +
    L({ type: 'user', timestamp: T(10), message: { content: '<command-message>team</command-message>\n<command-name>/team</command-name>\n<command-args>add cache</command-args>' } }) +
    asst(12, 'L1', [tool('sp-arch', 'Agent', { subagent_type: 'team-architect', description: 'Plan cache' })]) +
    result(13, 'sp-arch', 'launched') +
    asst(60, 'L2', [tool('ask1', 'AskUserQuestion', { questions: [{ question: 'Принять план?' }] })]) +
    result(70, 'ask1', 'Your questions have been answered: "Принять план?"="Принять". You can now continue.') +
    asst(72, 'L3', [tool('sp-d1', 'Agent', { subagent_type: 'team-developer', description: 'T1: cache module' }), tool('sp-d2', 'Agent', { subagent_type: 'team-developer', description: 'T2: use cache' })]) +
    asst(200, 'L4', [tool('mg1', 'Bash', { command: 'git merge --no-ff worktree-agent-d1 -m "team: merge T1"' })]) +
    result(201, 'mg1', 'Merge made') +
    asst(205, 'L5', [tool('sp-rev', 'Agent', { subagent_type: 'team-reviewer', description: 'Review diff' })]));
  const agent = (id, toolUseId, type, desc, start, lines, finished = true) => {
    fs.writeFileSync(path.join(sub, `agent-${id}.meta.json`), JSON.stringify({ agentType: type, description: desc, toolUseId, model: 'claude-sonnet-5-5', finished }));
    fs.writeFileSync(path.join(sub, `agent-${id}.jsonl`), L({ type: 'user', isSidechain: true, timestamp: T(start), message: { content: `.team/add-cache/ ${desc}` } }) + lines);
    const t = new Date(T(start)); fs.utimesSync(path.join(sub, `agent-${id}.jsonl`), t, t);
  };
  const sc = { isSidechain: true };
  agent('arch', 'sp-arch', 'team-architect', 'Plan cache', 13, asst(20, 'a1', [tool('x1', 'Read', { file_path: 'a' })], sc) + result(21, 'x1', 'ok', false, sc));
  agent('d1', 'sp-d1', 'team-developer', 'T1: cache module', 73, asst(80, 'b1', [tool('y1', 'Edit', { file_path: 'c.js' })], sc) + result(81, 'y1', 'ok', false, sc));
  agent('d2', 'sp-d2', 'team-developer', 'T2: use cache', 74, asst(90, 'c1', [tool('z1', 'Bash', { command: 'npm test' })], sc) + result(95, 'z1', '1 failed', true, sc));
  agent('rev', 'sp-rev', 'team-reviewer', 'Review diff', 206, asst(210, 'd1', [{ type: 'text', text: 'Смотрю дифф' }], sc), false);
  return { root, main };
}

test('lead markers, run start and columns', () => {
  const { main } = fixture();
  const lead = new TranscriptTail(main, false, 'lead');
  lead.update();
  const since = runStart(lead.events);
  assert.equal(since, Date.parse(T(10)));
  const marks = leadMarks(lead.events, since);
  assert.deepEqual(marks.map((m) => m.kind), ['run', 'spawn', 'question', 'spawn', 'spawn', 'merge', 'spawn']);
  assert.equal(marks[2].answer, 'Принять');
  assert.equal(marks[5].label, 'team: merge T1');
  assert.equal(answersOf('"a"="b"; "c"="d"'), 'b; d');
  const cols = batches([
    { id: 'arch', startedAt: 13, toolUseId: 'sp-arch' }, { id: 'd2', startedAt: 74, toolUseId: 'sp-d2' },
    { id: 'd1', startedAt: 73, toolUseId: 'sp-d1' }, { id: 'x', startedAt: 500, toolUseId: null }, { id: 'y', startedAt: 505, toolUseId: null },
  ], marks);
  assert.deepEqual(cols, [['arch'], ['d1', 'd2'], ['x', 'y']]);
});

test('TeamTracker: timeline and incremental feed from a session on disk', () => {
  const { root, main } = fixture();
  const tr = new TeamTracker(root);
  tr.setTranscript(main);
  tr.refresh(true);
  const tl = tr.timeline();
  assert.equal(tl.start, Date.parse(T(10)));
  assert.deepEqual(tl.columns, [['arch'], ['d1', 'd2'], ['rev']]);
  const lane = (id) => tl.lanes.find((l) => l.agentId === id);
  assert.equal(lane('rev').end, null, 'reviewer still running');
  assert.deepEqual(lane('d2').ticks.map((t) => [t[1], t[2]]), [['run', 1]]);
  assert.ok(tl.lead.some((m) => m.kind === 'question' && m.answer === 'Принять'));

  const f1 = tr.feed('d2', 0);
  assert.deepEqual(f1.events.map((e) => e.kind), ['prompt', 'tool']);
  assert.equal(f1.events[1].error, true);
  assert.deepEqual(tr.feed('d2', f1.next).events, [], 'nothing new');
  assert.deepEqual(tr.agents().map((a) => [a.id, a.role, a.task, a.status])[0], ['rev', 'reviewer', null, 'running']);
});
