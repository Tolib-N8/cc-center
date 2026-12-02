// Timeline of a team run: transcript events, lead markers, columns, and TeamTracker
// on a synthetic session (lead + 4 subagents, two developers in parallel).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TranscriptTail, toolCategory } from '../electron/services/transcriptTail.ts';
import { execFileSync } from 'node:child_process';
import { runStart, leadMarks, batches, answersOf, groupRuns } from '../electron/services/teamTimeline.ts';
import { TeamTracker } from '../electron/services/team.ts';
import { PHASES } from '../electron/services/teamBoard.ts';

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

test('no .team folder: no runs, all agents, no board (as before runs existed)', () => {
  const { root, main } = fixture(); // prompts mention .team/add-cache/, but there is no folder
  const tr = new TeamTracker(root);
  tr.setTranscript(main);
  tr.refresh(true);
  const st = tr.state();
  assert.deepEqual([st.runs, st.run, st.board], [[], null, null]);
  assert.deepEqual(st.agents.map((a) => a.id).sort(), ['arch', 'd1', 'd2', 'rev']);
  assert.deepEqual(tr.summary(), { running: 1, total: 4, phase: null, slug: null, title: null });
  assert.equal(tr.timeline().run, 'add cache');
});

// ---------- runs: one lead session, several .team/<slug>/ workspaces ----------

const SECRET = 'SECRET-PROMPT-TEXT';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

// A project folder with .team/<slug>/ for each slug plus files under .team.
function project(slugs, files = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ccs-proj-'));
  fs.mkdirSync(path.join(root, '.team'), { recursive: true });
  for (const s of slugs) fs.mkdirSync(path.join(root, '.team', s), { recursive: true });
  for (const [rel, body] of Object.entries(files)) {
    const p = path.join(root, '.team', rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, body);
  }
  return root;
}

// A lead transcript plus its subagents; agents: { id, toolUseId?, type, desc, start, end?, prompt, finished? }.
function session(lead, agents = []) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ccs-sess-'));
  const main = path.join(root, 'S.jsonl');
  fs.writeFileSync(main, lead);
  const sub = path.join(root, 'S', 'subagents');
  if (agents.length) fs.mkdirSync(sub, { recursive: true });
  for (const a of agents) {
    const meta = { agentType: a.type, description: a.desc, model: 'claude-sonnet-5-5', finished: a.finished ?? true };
    if (a.toolUseId) meta.toolUseId = a.toolUseId;
    fs.writeFileSync(path.join(sub, `agent-${a.id}.meta.json`), JSON.stringify(meta));
    const file = path.join(sub, `agent-${a.id}.jsonl`);
    fs.writeFileSync(file, L({ type: 'user', isSidechain: true, timestamp: T(a.start), message: { content: a.prompt } }) +
      asst(a.end ?? a.start + 1, `m-${a.id}`, [tool(`t-${a.id}`, 'Read', { file_path: 'src/x.ts' })], { isSidechain: true }));
    const t = new Date(T(a.start)); fs.utimesSync(file, t, t);
  }
  return main;
}
const track = (cwd, main) => { const tr = new TeamTracker(cwd); tr.setTranscript(main); tr.refresh(true); return tr; };
const idsOf = (list) => list.map((a) => a.id).sort();
const at = (s) => Date.parse(T(s));

// Lead without a /team prompt (`claude --agent team-lead`) running two tasks a and b.
// Run a's architect still works when b starts: the runs overlap.
function twoRuns() {
  const P = project(['a', 'b', 'empty'], { 'a/state.md': 'task: Задача A\nphase: implementation\n' });
  const card = `# T1: Build b\n\n## Your profile\n### frontend (React, renderer)\n### level: senior\n\n## Card\n${'x'.repeat(4500)}\nWorkspace: ${P}/.team/b/tasks/T1.md ${SECRET}`;
  const lead =
    L({ type: 'user', timestamp: T(0), message: { content: 'сделай a, потом b' } }) +
    asst(5, 'L1', [tool('l1', 'Bash', { command: 'mkdir -p .team/a' })]) +
    asst(6, 'L2', [tool('l2', 'Write', { file_path: `${P}/.team/a/state.md`, content: 'task: Задача A' })]) +
    asst(10, 'L3', [tool('sp-a1', 'Agent', { subagent_type: 'team-architect', description: 'Plan A', prompt: `${SECRET} Output: ${P}/.team/a/plan.md` })]) +
    asst(100, 'L4', [tool('l4', 'Bash', { command: 'mkdir -p .team/b' })]) +
    asst(110, 'L5', [tool('sp-b1', 'Agent', { subagent_type: 'team-developer', description: 'T1: build b', prompt: card }), tool('sp-d', 'Agent', { subagent_type: 'team-developer', description: 'Discuss plan (T2)', prompt: `${SECRET} write ${P}/.team/b/discussion/dev.md` })]) +
    asst(115, 'L6', [tool('l6', 'Read', { file_path: `${P}/.team/ghost/notes` })]);
  const main = session(lead, [
    // prompt without the slug: it comes from the lead's spawn input
    { id: 'a1', toolUseId: 'sp-a1', type: 'team-architect', desc: 'Plan A', start: 11, end: 200, prompt: `${SECRET} plan it`, finished: false },
    // no link to the spawn: the slug sits in its own prompt after 4500 chars of card
    { id: 'b1', type: 'team-developer', desc: 'T1: build b', start: 112, prompt: card },
    { id: 'd', toolUseId: 'sp-d', type: 'team-developer', desc: 'Discuss plan (T2)', start: 113, prompt: `## Your profile\n### discussion-mode\n${SECRET}` },
    // slug-less, starts while both runs are open → the newer run (b)
    { id: 'exp', type: 'Explore', desc: 'Find files', start: 150, end: 220, prompt: `${SECRET} look at src`, finished: false },
    // a slug without a folder → attributed by time (b)
    { id: 'ghost', type: 'Explore', desc: 'Read notes', start: 160, prompt: `${SECRET} read ${P}/.team/ghost/notes` },
  ]);
  return { P, main };
}

test('runs: a lead without /team running two slugs', () => {
  const { P, main } = twoRuns();
  const tr = track(P, main);
  const st = tr.state();
  assert.deepEqual(st.runs.map((r) => [r.slug, r.start, r.total, r.running]), [['a', at(5), 1, 1], ['b', at(100), 4, 1]], 'ordered by start; ghost is not a run');
  assert.equal(st.run, 'b', 'default: the newer active run');
  assert.deepEqual(idsOf(st.agents), ['b1', 'd', 'exp', 'ghost']);
  assert.equal(st.board.slug, 'b');
  assert.deepEqual(idsOf(tr.state('a').agents), ['a1']);
  assert.equal(tr.state('a').board.slug, 'a');
  assert.equal(tr.state('a').run, 'a');

  const ra = st.runs[0];
  assert.deepEqual([ra.title, ra.phase, ra.done, ra.cancelled], ['Задача A', PHASES[5], false, false]);
  assert.ok(ra.lastAt >= at(200), 'lastAt covers the agent and state.md');
  assert.equal(st.runs[1].title, 'b', 'no state/plan → slug');

  const info = Object.fromEntries(tr.agents().map((a) => [a.id, a]));
  assert.equal(info.a1.slug, 'a', 'from the spawn input');
  assert.deepEqual([info.b1.slug, info.b1.profile, info.b1.level, info.b1.mode, info.b1.task], ['b', 'frontend', 'senior', null, 'T1'], '16000-char cap');
  assert.deepEqual([info.d.slug, info.d.mode, info.d.task], ['b', 'discussion', null]);
  assert.equal(info.exp.slug, null);
  assert.equal(info.ghost.slug, 'ghost');

  assert.deepEqual(tr.summary(), { running: 1, total: 4, phase: st.runs[1].phase, slug: 'b', title: 'b' });
  for (const json of [JSON.stringify(st), JSON.stringify(tr.state('a')), JSON.stringify(tr.agents()), JSON.stringify(tr.summary())]) {
    assert.ok(!json.includes(SECRET), 'no prompt text in agents/state');
  }
});

test('runs: timeline of one run', () => {
  const { P, main } = twoRuns();
  const tr = track(P, main);
  const a = tr.timeline('a');
  assert.deepEqual(a.lanes.map((l) => l.agentId), ['a1']);
  assert.equal(a.start, at(5));
  assert.equal(a.run, 'Задача A', 'no /team prompt → run title');
  assert.deepEqual(a.lead.map((m) => [m.kind, m.at]), [['spawn', at(10)]], 'only marks in [start − 5 s, next run start)');
  const b = tr.timeline();
  assert.deepEqual(b.lanes.map((l) => l.agentId), ['b1', 'd', 'exp', 'ghost']);
  assert.deepEqual(b.lead.map((m) => [m.kind, m.at]), [['spawn', at(110)], ['spawn', at(110)]]);
  assert.deepEqual(b.columns, [['b1'], ['d'], ['exp', 'ghost']], 'b1 has no spawn link, so it does not share d\'s column');
  assert.equal(b.run, 'b');
});

test('runs: design images only for known runs', () => {
  const { P, main } = twoRuns();
  fs.mkdirSync(path.join(P, '.team', 'a', 'design'));
  fs.writeFileSync(path.join(P, '.team', 'a', 'design', 'm.png'), PNG);
  fs.mkdirSync(path.join(P, '.team', 'other', 'design'), { recursive: true });
  fs.writeFileSync(path.join(P, '.team', 'other', 'design', 'm.png'), PNG);
  const tr = track(P, main);
  assert.match(tr.designImage('a', 'm.png'), /^data:image\/png;base64,/);
  assert.equal(tr.designImagePath('a', 'm.png'), path.join(fs.realpathSync(P), '.team', 'a', 'design', 'm.png'));
  assert.equal(tr.designImage('other', 'm.png'), null, 'a folder that is not a run of this session');
  assert.equal(tr.designImage('nope', 'm.png'), null);
  assert.equal(tr.designImage('../a', 'm.png'), null);
  assert.equal(tr.designImagePath('ghost', 'm.png'), null);
  assert.equal(tr.designImage('a', '../a/design/m.png'), null);
});

// Two finished-or-not runs with given state.md phases; a1 runs when aRunning.
function runsWith(aPhase, bPhase, aRunning = false) {
  const P = project(['a', 'b'], { 'a/state.md': `phase: ${aPhase}\n`, 'b/state.md': `phase: ${bPhase}\n` });
  const lead =
    asst(5, 'L1', [tool('l1', 'Bash', { command: 'mkdir -p .team/a' })]) +
    asst(100, 'L2', [tool('l2', 'Bash', { command: `mkdir -p ${P}/.team/b` })]);
  const main = session(lead, [
    { id: 'a1', type: 'team-architect', desc: 'Plan', start: 10, prompt: '.team/a/plan.md', finished: !aRunning },
    { id: 'b1', type: 'team-architect', desc: 'Plan', start: 110, prompt: '.team/b/plan.md' },
  ]);
  return track(P, main);
}

test('runs: default run', () => {
  assert.equal(runsWith('implementation', 'done').state().run, 'a', 'the only active one (state phase)');
  assert.equal(runsWith('done', 'done', true).state().run, 'a', 'the only active one (running agent)');
  assert.equal(runsWith('implementation', 'review').state().run, 'b', 'the newer active one');
  const both = runsWith('done', 'cancelled').state();
  assert.equal(both.run, 'b', 'none active → the newest');
  assert.deepEqual(both.runs.map((r) => [r.phase, r.done, r.cancelled]), [[PHASES[9], true, false], ['Отменено', false, true]]);
  assert.equal(runsWith('done', 'done').summary().slug, 'b');
  assert.equal(runsWith('done', 'done').state('a').run, 'a');
  assert.equal(runsWith('done', 'done').state('zzz').run, 'b', 'unknown slug → default run');
});

test('runs: a run seen only in the lead inputs (mkdir -p, state.md Write)', () => {
  const P = project(['foo'], { 'foo/state.md': 'task: Foo\nphase: staffing\n' });
  const main = session(
    L({ type: 'user', timestamp: T(0), message: { content: 'новая задача' } }) +
    asst(5, 'L1', [tool('l1', 'Bash', { command: 'mkdir -p .team/foo' })]) +
    asst(6, 'L2', [tool('l2', 'Write', { file_path: `${P}/.team/foo/state.md`, content: 'phase: staffing' })]));
  const tr = new TeamTracker(P);
  tr.setTranscript(main);
  assert.equal(tr.refresh(true), true, 'a new sighting is a change (no subagents folder yet)');
  assert.equal(tr.refresh(true), false);
  const st = tr.state();
  assert.deepEqual(st.runs.map((r) => [r.slug, r.title, r.total, r.running, r.start]), [['foo', 'Foo', 0, 0, at(5)]]);
  assert.equal(st.board.slug, 'foo');
  assert.deepEqual(st.agents, []);
  assert.deepEqual(tr.summary(), { running: 0, total: 0, phase: PHASES[0], slug: 'foo', title: 'Foo' });
  assert.equal(tr.timeline().run, 'Foo');
});

test('runs: a slug without a .team/<slug>/ folder is not a run', () => {
  const P = project([]);
  const main = session(
    asst(5, 'L1', [tool('l1', 'Read', { file_path: `${P}/.team/nodir/plan.md` })]),
    [{ id: 'x', type: 'team-architect', desc: 'Plan', start: 10, prompt: `${P}/.team/nodir/plan.md` }]);
  const tr = track(P, main);
  const st = tr.state();
  assert.deepEqual([st.runs, st.run, st.board, idsOf(st.agents)], [[], null, null, ['x']]);
  assert.deepEqual(tr.summary(), { running: 0, total: 1, phase: null, slug: null, title: null });
  assert.equal(tr.designImage('nodir', 'm.png'), null);
});

test('runs: a /team prompt up to 10 min before the first sighting starts the run', () => {
  const P = project(['c']);
  const main = session(
    L({ type: 'user', timestamp: T(0), message: { content: '<command-name>/team</command-name>\n<command-args>add c</command-args>' } }) +
    asst(30, 'L1', [tool('l1', 'Bash', { command: 'mkdir -p .team/c' })]),
    [{ id: 'early', type: 'Explore', desc: 'Look', start: 2, prompt: 'look' }]);
  const tr = track(P, main);
  const st = tr.state();
  assert.deepEqual(st.runs.map((r) => [r.slug, r.start, r.total]), [['c', at(0), 1]]);
  const tl = tr.timeline('c');
  assert.equal(tl.run, 'add c', 'the /team prompt labels the run');
  assert.equal(tl.start, at(0));
});

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'pipe', encoding: 'utf8' });
function repoWithWorktree(prepare) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ccs-git-')));
  const mainDir = path.join(base, 'main');
  fs.mkdirSync(mainDir);
  git(mainDir, 'init', '-q', '-b', 'main');
  git(mainDir, 'commit', '-q', '--allow-empty', '-m', 'init');
  prepare(mainDir, base);
  const wt = path.join(base, 'wt');
  git(mainDir, 'worktree', 'add', '-q', wt, '-b', 'feature');
  return { mainDir, wt };
}

test('runs: a worktree cwd finds .team in the main checkout', () => {
  const { mainDir, wt } = repoWithWorktree((m) => fs.mkdirSync(path.join(m, '.team', 'wt-run'), { recursive: true }));
  const main = session(asst(5, 'L1', [tool('l1', 'Bash', { command: 'mkdir -p .team/wt-run' })]));
  const st = track(wt, main).state();
  assert.deepEqual(st.runs.map((r) => r.slug), ['wt-run']);
  assert.equal(st.board.dir, path.join(mainDir, '.team', 'wt-run'));
});

test('runs: a common dir without a real .team is rejected', () => {
  const lead = asst(5, 'L1', [tool('l1', 'Bash', { command: 'mkdir -p .team/wt-run' })]);
  const none = repoWithWorktree(() => {});
  assert.deepEqual(track(none.wt, session(lead)).state().runs, [], 'no .team in the main checkout');
  const linked = repoWithWorktree((m, base) => {
    fs.mkdirSync(path.join(base, 'elsewhere', 'wt-run'), { recursive: true });
    fs.symlinkSync(path.join(base, 'elsewhere'), path.join(m, '.team'));
  });
  assert.deepEqual(track(linked.wt, session(lead)).state().runs, [], 'a symlinked .team is refused');
});

test('groupRuns', () => {
  const m = (o) => new Map(Object.entries(o));
  const min = 60_000;
  assert.deepEqual(groupRuns([], new Map(), []), []);
  assert.deepEqual(groupRuns([], m({ a: 100 }), []), [{ slug: 'a', start: 100, agentIds: [] }], 'sightings without agents are kept');
  assert.deepEqual(groupRuns([{ id: 'x', startedAt: 50, slug: 'a' }], m({ a: 100 }), []), [{ slug: 'a', start: 50, agentIds: ['x'] }], 'start = earliest of sighting and agent');
  assert.equal(groupRuns([], m({ a: 20 * min }), [9 * min, 12 * min])[0].start, 12 * min, 'latest /team within 10 min');
  assert.equal(groupRuns([], m({ a: 20 * min }), [9 * min])[0].start, 20 * min, '/team too early');
  assert.equal(groupRuns([], m({ a: 20 * min }), [21 * min])[0].start, 20 * min, '/team after the start');
  // Slug-less agents: 5 s grace, overlapping runs → the newer run, before every run → slug null (first).
  assert.deepEqual(groupRuns([
    { id: 'late', startedAt: 300_000, slug: null },
    { id: 'a1', startedAt: 101_000, slug: 'a' },
    { id: 'early', startedAt: 1000, slug: null },
    { id: 'grace', startedAt: 96_000, slug: null },
    { id: 'mid', startedAt: 150_000, slug: null },
    { id: 'a2', startedAt: 250_000, slug: 'a' },
  ], m({ a: 100_000, b: 200_000 }), []), [
    { slug: null, start: 1000, agentIds: ['early'] },
    { slug: 'a', start: 100_000, agentIds: ['grace', 'a1', 'mid', 'a2'] },
    { slug: 'b', start: 200_000, agentIds: ['late'] },
  ]);
});
