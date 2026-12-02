import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decisionOf } from '../electron/decision.ts';

test('question', () => {
  assert.deepEqual(decisionOf('waiting', 'вопрос: Принять план?'), { kind: 'question', text: 'Принять план?' });
});
test('plan', () => {
  const d = decisionOf('waiting', 'план ждёт одобрения');
  assert.equal(d.kind, 'plan');
  assert.equal(d.text, 'План готов. Прими или отклони его в терминале');
});
test('not a decision', () => {
  assert.equal(decisionOf('waiting', 'разрешение: Bash'), null);
  assert.equal(decisionOf('waiting', 'ждёт тебя'), null);
  assert.equal(decisionOf('working', 'вопрос: x'), null);
  assert.equal(decisionOf('waiting', ''), null);
});
