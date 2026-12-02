import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ROLE_LABEL, agentLabel, phaseShort, runOptionLabel, checkpointAction, reviewLabel } from '../src/lib/teamLabels.ts';

test('agentLabel', () => {
  assert.equal(agentLabel({ role: 'developer', type: 'team-developer', profile: 'frontend', level: 'senior' }), 'Разработчик · frontend · senior');
  assert.equal(agentLabel({ role: 'developer', type: 'team-developer', profile: null, level: null }), 'Разработчик');
  assert.equal(agentLabel({ role: 'developer', type: 'team-developer', profile: 'developer', level: 'middle' }), 'Разработчик · middle');
  assert.equal(agentLabel({ role: 'developer', type: 'team-developer', profile: 'frontend', level: null }), 'Разработчик · frontend');
  assert.equal(agentLabel({ role: 'designer', type: 'team-designer', profile: null, level: null }), 'Дизайнер');
  assert.equal(agentLabel({ role: null, type: 'Explore', profile: null, level: null }), 'Explore');
  assert.equal(ROLE_LABEL.designer, 'Дизайнер');
});

test('phaseShort', () => {
  assert.equal(phaseShort('Согласование плана'), 'Согласование');
  assert.equal(phaseShort('Дизайн'), 'Дизайн');
});

test('runOptionLabel', () => {
  const base = { slug: 's', title: 'Задача', phase: 'Согласование плана', done: false, cancelled: false, running: 0 };
  assert.equal(runOptionLabel({ ...base, running: 2 }), '● Задача — Согласование');
  assert.equal(runOptionLabel({ ...base, done: true }), 'Задача — готово');
  assert.equal(runOptionLabel({ ...base, cancelled: true }), 'Задача — отменено');
  assert.equal(runOptionLabel({ ...base, title: null }), '/team · s — Согласование');
  assert.equal(runOptionLabel({ ...base, title: null, slug: null, done: true }), '/team — готово');
  const long = runOptionLabel({ ...base, title: 'x'.repeat(60), running: 1 });
  assert.equal(long, `● ${'x'.repeat(40)}… — Согласование`);
});

test('checkpointAction', () => {
  const b = { phase: 3, dir: '/d', hasPlan: true, hasReport: true, designFile: '/d/design.md' };
  assert.deepEqual(checkpointAction(b), { label: 'Открыть план', file: '/d/plan.md' });
  assert.equal(checkpointAction({ ...b, hasPlan: false }), null);
  assert.deepEqual(checkpointAction({ ...b, phase: 4 }), { label: 'Открыть дизайн', file: '/d/design.md' });
  assert.equal(checkpointAction({ ...b, phase: 4, designFile: null }), null);
  assert.deepEqual(checkpointAction({ ...b, phase: 8 }), { label: 'Открыть отчёт', file: '/d/report.md' });
  assert.equal(checkpointAction({ ...b, phase: 8, hasReport: false }), null);
  assert.equal(checkpointAction({ ...b, phase: 5 }), null);
});

test('reviewLabel', () => {
  assert.equal(reviewLabel({ role: 'reviewer', label: 'reviewer-frontend' }), 'Ревью · frontend');
  assert.equal(reviewLabel({ role: 'qa', label: 'qa' }), 'Тесты');
  assert.equal(reviewLabel({ role: 'security', label: 'security' }), 'Безопасность');
  assert.equal(reviewLabel({ role: 'designer', label: 'designer' }), 'Дизайн');
  assert.equal(reviewLabel({ role: 'reviewer', label: 'weird-stem' }), 'weird-stem');
});
