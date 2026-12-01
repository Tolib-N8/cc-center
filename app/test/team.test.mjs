// /team board: plan + cards + reviews + git → tasks, counts and phase.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readBoard, roleOf, taskIdFrom, slugFrom, parseReview, phaseOf } from '../electron/services/teamBoard.ts';

const agent = (o) => ({ id: 'a', type: '', role: null, description: '', model: null, status: 'done', startedAt: 0, endedAt: 1, tokens: 0, toolCalls: 0, lastTool: '', lastText: '', cwd: '', task: null, ...o });

test('helpers', () => {
  assert.equal(roleOf('team-developer'), 'developer');
  assert.equal(roleOf('myplugin:team-qa'), 'qa');
  assert.equal(roleOf('Explore'), null);
  assert.equal(taskIdFrom('Implement this card:\n# T2: Cache layer\n...', 'dev T9'), 'T2');
  assert.equal(taskIdFrom(null, 'Fix round 1 (F1)'), 'F1');
  assert.equal(slugFrom('Output dir: /repo/.team/add-cache/plan.md'), 'add-cache');
});

test('review rounds: explicit counts and tagged findings', () => {
  const explicit = parseReview('## Round 1\n- blocker: x\n## Round 2\n**Verdict:** approve\nCounts: blocker 0 / major 1 / minor 3\n', 'reviewer', 'f');
  assert.deepEqual({ ...explicit, file: undefined }, { role: 'reviewer', round: 2, blocker: 0, major: 1, minor: 3, verdict: 'approve', file: undefined });
  const tagged = parseReview('## Round 1\n- **blocker** a.js:3 — crash\n- major b.js:9 — edge\n- minor c.js — naming\n- minor d.js — naming\n', 'qa', 'f');
  assert.deepEqual([tagged.blocker, tagged.major, tagged.minor], [1, 1, 2]);
  assert.equal(parseReview('no rounds yet', 'qa', 'f'), null);
});

test('board from a .team workspace', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ccs-team-'));
  const dir = path.join(root, '.team', 'add-cache');
  fs.mkdirSync(path.join(dir, 'tasks'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'reviews'));
  fs.writeFileSync(path.join(dir, 'plan.md'), `# Plan: Кэш для каталога

## Tasks
| ID | Title | Files (owned) | Depends on | Wave |
|----|-------|---------------|------------|------|
| T1 | Cache module | src/cache.js | — | 1 |
| T2 | Use cache in catalog | src/catalog.js | — | 1 |
| T3 | Docs | README.md | T1, T2 | 2 |
`);
  fs.writeFileSync(path.join(dir, 'tasks', 'T1.md'), '# T1: Cache module (TTL)\n\n**Wave:** 1  **Depends on:** none\n');
  fs.writeFileSync(path.join(dir, 'tasks', 'F1.md'), '# F1: Fix stale cache on update\n');
  fs.writeFileSync(path.join(dir, 'reviews', 'reviewer.md'), '## Round 1\nCounts: blocker 1 / major 0 / minor 2\n');

  const agents = [
    agent({ id: 'arch', role: 'architect' }),
    agent({ id: 'd1', role: 'developer', task: 'T1' }),
    agent({ id: 'd2', role: 'developer', task: 'T2', status: 'running' }),
    agent({ id: 'r', role: 'reviewer' }),
  ];
  const b = readBoard(path.join(root, '.team'), 'add-cache', agents, ['team: merge T1', 'T2: use cache', 'init'], 'team/add-cache');
  assert.equal(b.title, 'Кэш для каталога');
  assert.deepEqual(b.tasks.map((t) => [t.id, t.title, t.wave, t.kind, t.status]), [
    ['T1', 'Cache module (TTL)', 1, 'task', 'merged'],
    ['T2', 'Use cache in catalog', 1, 'task', 'running'],
    ['T3', 'Docs', 2, 'task', 'todo'],
    ['F1', 'Fix stale cache on update', null, 'fix', 'todo'],
  ]);
  assert.deepEqual(b.reviews.map((r) => [r.role, r.round, r.blocker, r.minor]), [['reviewer', 1, 1, 2]]);
  assert.equal(b.phases[b.phase], 'Исправления');
  assert.equal(b.hasReport, false);

  fs.writeFileSync(path.join(dir, 'report.md'), '# Отчёт');
  assert.equal(readBoard(path.join(root, '.team'), 'add-cache', agents, [], null).phases[5], 'Готово');
});

test('phase progression', () => {
  const base = { hasPlan: false, hasReport: false, tasks: [] };
  assert.equal(phaseOf(base, [agent({ role: 'architect', status: 'running' })]), 0);
  assert.equal(phaseOf({ ...base, hasPlan: true }, [agent({ role: 'architect' })]), 1);
  assert.equal(phaseOf({ ...base, hasPlan: true }, [agent({ role: 'developer', task: 'T1' })]), 2);
  assert.equal(phaseOf({ ...base, hasPlan: true }, [agent({ role: 'developer' }), agent({ role: 'qa' })]), 3);
});
