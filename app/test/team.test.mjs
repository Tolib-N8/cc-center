// /team board: plan + cards + reviews + git → tasks, counts and phase.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readBoard, roleOf, taskIdFrom, slugFrom, parseReview, phaseOf, PHASES, CHECKPOINTS } from '../electron/services/teamBoard.ts';
import { safeTeamDir } from '../electron/services/teamFiles.ts';

const agent = (o) => ({ id: 'a', type: '', role: null, description: '', model: null, status: 'done', startedAt: 0, endedAt: 1, tokens: 0, toolCalls: 0, lastTool: '', lastText: '', cwd: '', task: null, slug: null, profile: null, level: null, mode: null, ...o });

// <root>/.team/<slug> → { team (from safeTeamDir), dir }
function workspace(slug = 'add-cache') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ccs-team-'));
  fs.mkdirSync(path.join(root, '.team', slug), { recursive: true });
  const team = safeTeamDir(root);
  return { root, team, dir: path.join(team, slug) };
}
const write = (dir, rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };

test('helpers', () => {
  assert.equal(roleOf('team-developer'), 'developer');
  assert.equal(roleOf('myplugin:team-qa'), 'qa');
  assert.equal(roleOf('team-designer'), 'designer');
  assert.equal(roleOf('Explore'), null);
  assert.equal(taskIdFrom('Implement this card:\n# T2: Cache layer\n...', 'dev T9'), 'T2');
  assert.equal(taskIdFrom(null, 'Fix round 1 (F1)'), 'F1');
  assert.equal(slugFrom('Output dir: /repo/.team/add-cache/plan.md'), 'add-cache');
  assert.equal(PHASES.length, 10);
  assert.deepEqual(CHECKPOINTS, [3, 4, 8]);
  assert.deepEqual([PHASES[0], PHASES[3], PHASES[6], PHASES[9]], ['Найм', 'Согласование плана', 'Проверка', 'Готово']);
});

test('slugFrom: shared slug rule', () => {
  assert.equal(slugFrom('mkdir -p /r/.team/foo'), 'foo');
  assert.equal(slugFrom('/r/.team/foo/plan.md'), 'foo');
  assert.equal(slugFrom('/r/.team/project-profile.md'), null);
  assert.equal(slugFrom('read /r/.team/project-profile.md then /r/.team/bar/state.md'), 'bar');
  assert.equal(slugFrom('"/r/.team/q-1.2"'), 'q-1.2');
  assert.equal(slugFrom('(.team/x)'), 'x');
  assert.equal(slugFrom('.team/x.png'), null);
  assert.equal(slugFrom('.team/-bad/'), null);
  assert.equal(slugFrom('.teams/foo/'), null);
  assert.equal(slugFrom(null, undefined, 'see .team/later/'), 'later');
});

test('review rounds: explicit counts and tagged findings', () => {
  const explicit = parseReview('## Round 1\n- blocker: x\n## Round 2\n**Verdict:** approve\nCounts: blocker 0 / major 1 / minor 3\n', 'reviewer', 'f');
  assert.deepEqual({ ...explicit, file: undefined }, { role: 'reviewer', label: 'reviewer', round: 2, blocker: 0, major: 1, minor: 3, verdict: 'approve', file: undefined });
  const tagged = parseReview('## Round 1\n- **blocker** a.js:3 — crash\n- major b.js:9 — edge\n- minor c.js — naming\n- minor d.js — naming\n', 'qa', 'f', 'qa-api');
  assert.deepEqual([tagged.blocker, tagged.major, tagged.minor, tagged.label], [1, 1, 2, 'qa-api']);
  assert.equal(parseReview('no rounds yet', 'qa', 'f'), null);
});

test('board from a .team workspace', () => {
  const { team, dir } = workspace();
  write(dir, 'plan.md', `# Plan: Кэш для каталога

## Tasks
| ID | Title | Files (owned) | Depends on | Wave |
|----|-------|---------------|------------|------|
| T1 | Cache module | src/cache.js | — | 1 |
| T2 | Use cache in catalog | src/catalog.js | — | 1 |
| T3 | Docs | README.md | T1, T2 | 2 |
`);
  write(dir, 'tasks/T1.md', '# T1: Cache module (TTL)\n\n**Wave:** 1  **Depends on:** none\n');
  write(dir, 'tasks/F1.md', '# F1: Fix stale cache on update\n');
  write(dir, 'reviews/reviewer.md', '## Round 1\nCounts: blocker 1 / major 0 / minor 2\n');

  const agents = [
    agent({ id: 'arch', role: 'architect' }),
    agent({ id: 'd1', role: 'developer', task: 'T1' }),
    agent({ id: 'd2', role: 'developer', task: 'T2', status: 'running' }),
    agent({ id: 'r', role: 'reviewer' }),
  ];
  const b = readBoard(team, 'add-cache', agents, ['team: merge T1', 'T2: use cache', 'init'], 'team/add-cache');
  assert.equal(b.title, 'Кэш для каталога');
  assert.deepEqual(b.tasks.map((t) => [t.id, t.title, t.wave, t.kind, t.status]), [
    ['T1', 'Cache module (TTL)', 1, 'task', 'merged'],
    ['T2', 'Use cache in catalog', 1, 'task', 'running'],
    ['T3', 'Docs', 2, 'task', 'todo'],
    ['F1', 'Fix stale cache on update', null, 'fix', 'todo'],
  ]);
  assert.deepEqual(b.reviews.map((r) => [r.role, r.label, r.round, r.blocker, r.minor]), [['reviewer', 'reviewer', 1, 1, 2]]);
  assert.equal(b.phases[b.phase], 'Исправления');
  assert.equal(b.hasReport, false);
  assert.equal(b.hasPlan, true);
  assert.equal(b.state, null);
  assert.equal(b.cancelled, false);
  assert.deepEqual(b.checkpoints, [3, 4, 8]);
  // no discussion files and no design in this run
  assert.deepEqual(b.skipped, [2, 4]);

  write(dir, 'report.md', '# Отчёт');
  const done = readBoard(team, 'add-cache', agents, [], null);
  assert.equal(done.hasReport, true);
  assert.equal(done.phases[done.phase], 'Результат');
});

test('phase progression (evidence)', () => {
  const base = { hasPlan: false, hasReport: false, tasks: [] };
  assert.equal(phaseOf(base, []), 0);
  assert.equal(phaseOf(base, [agent({ role: 'architect', status: 'running' })]), 1);
  assert.equal(phaseOf({ ...base, hasPlan: true }, [agent({ role: 'architect', status: 'running' })]), 1);
  assert.equal(phaseOf({ ...base, hasPlan: true }, [agent({ role: 'developer', mode: 'discussion', status: 'running' })]), 2);
  assert.equal(phaseOf({ ...base, hasPlan: true }, [agent({ role: 'architect' })]), 3);
  assert.equal(phaseOf({ ...base, hasPlan: true, designFile: '/x/design.md' }, []), 4);
  assert.equal(phaseOf({ ...base, hasPlan: true }, [agent({ role: 'designer', mode: 'design', status: 'running' })]), 4);
  assert.equal(phaseOf({ ...base, hasPlan: true }, [agent({ role: 'developer', task: 'T1' })]), 5);
  assert.equal(phaseOf({ ...base, hasPlan: true }, [agent({ role: 'developer' }), agent({ role: 'qa' })]), 6);
  assert.equal(phaseOf({ ...base, hasPlan: true }, [agent({ role: 'developer', task: 'F1' })]), 7);
  assert.equal(phaseOf({ ...base, hasReport: true }, []), 8);
  // discussion participants never count as developers or verifiers
  assert.equal(phaseOf({ ...base, hasPlan: true }, [agent({ role: 'developer', mode: 'discussion', task: 'T1' }), agent({ role: 'qa', mode: 'discussion' })]), 3);
  assert.equal(phaseOf({ ...base, hasPlan: true }, [agent({ role: 'developer', mode: 'discussion', task: 'F1' })]), 3);
});

test('state.md decides the phase when it maps', () => {
  const { team, dir } = workspace();
  write(dir, 'state.md', 'task: x   slug: add-cache   phase: verification\nnext step: review\n');
  const b = readBoard(team, 'add-cache', [], [], null);
  assert.equal(b.phases[b.phase], 'Проверка');
  assert.equal(b.state.phase, 'verification');
  assert.equal(b.state.nextStep, 'review');
  assert.equal(b.stateFile, path.join(dir, 'state.md'));
  assert.equal('slug' in b.state, false); // contract fields only
  // run without plan, discussion, design or fixes: all of them are skipped
  assert.deepEqual(b.skipped, [1, 2, 4]);

  write(dir, 'state.md', 'phase: something odd\n');
  const unknown = readBoard(team, 'add-cache', [agent({ role: 'developer', task: 'T1', status: 'running' })], [], null);
  assert.equal(unknown.phases[unknown.phase], 'Разработка');

  write(dir, 'state.md', 'phase: cancelled\n');
  const cancelled = readBoard(team, 'add-cache', [agent({ role: 'architect', status: 'running' })], [], null);
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.phases[cancelled.phase], 'План');

  fs.rmSync(path.join(dir, 'state.md'));
  write(dir, 'plan.md', '# Plan: p\n');
  const noState = readBoard(team, 'add-cache', [], [], null);
  assert.equal(noState.state, null);
  assert.equal(noState.stateFile, null);
  assert.equal(noState.phases[noState.phase], 'Согласование плана');
  assert.deepEqual(noState.skipped, [2]);
});

test('skipped: a run with discussion and design skips nothing before verification', () => {
  const { team, dir } = workspace();
  write(dir, 'plan.md', '# Plan: p\n');
  write(dir, 'discussion/qa.md', '- agree');
  write(dir, 'design.md', '# Design');
  write(dir, 'state.md', 'phase: verification\n');
  assert.deepEqual(readBoard(team, 'add-cache', [], [], null).skipped, []);
  write(dir, 'state.md', 'phase: done\n');
  assert.deepEqual(readBoard(team, 'add-cache', [], [], null).skipped, [7]);
});

test('workspace files: staffing, discussion, log, design, project profile', () => {
  const { root, team, dir } = workspace();
  write(dir, 'staffing.md', '| Role | Profile | Level | Count | Why | Task |\n|---|---|---|---|---|---|\n| developer | backend | senior | 1 | auth | T1 |\n');
  write(dir, 'discussion/developer-backend.md', '- agree\n- risk\n  - nested\n');
  write(dir, 'discussion/designer.md', '1. one\n');
  write(dir, 'plan.md', '# Plan: p\n## Discussion log\n| # | Point | Raised by | Decision |\n|---|---|---|---|\n| 1 | <x> | y | accepted: <z> |\n| 2 | a | qa | accepted: yes |\n| 3 | b | qa | rejected: no |\n| 4 | c | qa | later |\n');
  write(dir, 'design.md', '# Design');
  write(dir, 'design/screen.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  fs.writeFileSync(path.join(team, 'project-profile.md'), '# Profile');
  const b = readBoard(team, 'add-cache', [], [], null);
  assert.deepEqual(b.staffing, [{ role: 'developer', profile: 'backend', level: 'senior', count: '1', why: 'auth', task: 'T1' }]);
  assert.equal(b.staffingFile, path.join(dir, 'staffing.md'));
  assert.deepEqual(b.discussion.map((d) => [d.role, d.points]), [['designer', 1], ['developer-backend', 2]]);
  assert.equal(b.discussion[0].file, path.join(dir, 'discussion', 'designer.md'));
  assert.deepEqual(b.discussionLog, { accepted: 1, rejected: 1, open: 1 });
  assert.equal(b.designFile, path.join(dir, 'design.md'));
  assert.deepEqual(b.designImages, ['screen.png']);
  assert.equal(b.profileFile, path.join(team, 'project-profile.md'));
  assert.equal(b.phases[b.phase], 'Дизайн');

  // a symlinked project profile pointing outside .team is not offered
  fs.rmSync(path.join(team, 'project-profile.md'));
  fs.writeFileSync(path.join(root, 'outside.md'), 'x');
  fs.symlinkSync(path.join(root, 'outside.md'), path.join(team, 'project-profile.md'));
  assert.equal(readBoard(team, 'add-cache', [], [], null).profileFile, null);
});

test('symlinks and caps', () => {
  const { root, team, dir } = workspace();
  // plan.md as a symlink → no plan; state.md pointing outside → ignored
  write(root, 'real-plan.md', '# Plan: secret\n| T1 | x | f | — | 1 |\n');
  fs.symlinkSync(path.join(root, 'real-plan.md'), path.join(dir, 'plan.md'));
  write(root, 'outside-state.md', 'phase: done\n');
  fs.symlinkSync(path.join(root, 'outside-state.md'), path.join(dir, 'state.md'));
  fs.symlinkSync(path.join(root, 'real-plan.md'), path.join(dir, 'report.md'));
  const b = readBoard(team, 'add-cache', [], [], null);
  assert.equal(b.hasPlan, false);
  assert.equal(b.title, null);
  assert.equal(b.state, null);
  assert.equal(b.stateFile, null);
  assert.equal(b.hasReport, false);
  assert.equal(b.phase, 0);

  // more than 50 discussion files → at most 50 notes
  for (let i = 0; i < 60; i++) write(dir, `discussion/dev-${String(i).padStart(2, '0')}.md`, '- x\n');
  assert.equal(readBoard(team, 'add-cache', [], [], null).discussion.length, 50);

  // a symlinked slug folder pointing outside .team reads as empty
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'ccs-team-out-'));
  write(outside, 'plan.md', '# Plan: outside\n');
  write(outside, 'state.md', 'phase: done\n');
  fs.symlinkSync(outside, path.join(team, 'evil'));
  const evil = readBoard(team, 'evil', [], [], null);
  assert.equal(evil.hasPlan, false);
  assert.equal(evil.state, null);
  assert.equal(evil.phase, 0);
  // a bad slug reads as empty too
  assert.equal(readBoard(team, '..', [], [], null).hasPlan, false);
});

test('discussion-mode developers never make a task running', () => {
  const { team, dir } = workspace();
  write(dir, 'plan.md', '# Plan: p\n| T1 | One | f | — | 1 |\n');
  const disc = agent({ role: 'developer', task: 'T1', status: 'running', mode: 'discussion' });
  const b = readBoard(team, 'add-cache', [disc], [], null);
  assert.equal(b.tasks[0].status, 'todo');
  assert.equal(b.phases[b.phase], 'Обсуждение');
  const dev = agent({ role: 'developer', task: 'T1', status: 'running' });
  assert.equal(readBoard(team, 'add-cache', [disc, dev], [], null).tasks[0].status, 'running');
});

test('reviews/*.md with labels and roles', () => {
  const { team, dir } = workspace();
  write(dir, 'reviews/reviewer-frontend.md', '## Round 1\nCounts: blocker 0 / major 2 / minor 1\n');
  write(dir, 'reviews/designer.md', '## Round 2\n- major spacing\n');
  write(dir, 'reviews/qa.md', '## Round 1\n- minor flaky\n');
  write(dir, 'reviews/security.md', 'no rounds yet');
  write(dir, 'reviews/notes.md', '## Round 1\n- blocker x\n');
  const b = readBoard(team, 'add-cache', [], [], null);
  assert.deepEqual(b.reviews.map((r) => [r.label, r.role, r.round, r.major]), [
    ['designer', 'designer', 2, 1],
    ['qa', 'qa', 1, 0],
    ['reviewer-frontend', 'reviewer', 1, 2],
  ]);
  assert.equal(b.reviews[2].file, path.join(dir, 'reviews', 'reviewer-frontend.md'));
});
