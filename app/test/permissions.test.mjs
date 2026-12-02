// Pending permission requests: each answer goes out once, closed sockets drop the request.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { addPermission, answerPermission, releaseTab, listPermissions, pendingForTab, onPermissions } from '../electron/services/permissions.ts';

function fakeSocket() {
  const s = new EventEmitter();
  s.written = [];
  s.end = (data) => { if (data != null) s.written.push(String(data)); };
  return s;
}
const info = (id, tabId = 't1') => ({ id, tabId, tabTitle: 'tab', toolName: 'Bash', summary: 'npm test', alwaysLabel: null, agentType: null, at: Date.now() });
const decisions = (s) => s.written.map((w) => JSON.parse(w).decision);

test('answering twice: the second call returns null and writes nothing', () => {
  const s = fakeSocket();
  addPermission(info('a1'), s);
  const first = answerPermission('a1', 'allow');
  assert.equal(first?.id, 'a1');
  assert.deepEqual(decisions(s), ['allow']);
  assert.equal(answerPermission('a1', 'deny'), null);
  assert.deepEqual(decisions(s), ['allow']);
  assert.equal(answerPermission('nope', 'allow'), null);
  assert.ok(!listPermissions().some((p) => p.id === 'a1'));
});

test('after the socket closes the request is gone', () => {
  const s = fakeSocket();
  let last = null;
  onPermissions((list) => { last = list; });
  addPermission(info('c1'), s);
  assert.ok(listPermissions().some((p) => p.id === 'c1'));
  s.emit('close');
  assert.ok(!listPermissions().some((p) => p.id === 'c1'));
  assert.ok(last && !last.some((p) => p.id === 'c1'));
  assert.equal(answerPermission('c1', 'allow'), null);
  assert.deepEqual(s.written, []);
  onPermissions(() => {});
});

test('a stale close does not drop a newer request with the same id', () => {
  const old = fakeSocket();
  const cur = fakeSocket();
  addPermission(info('r1'), old);
  addPermission(info('r1'), cur);
  old.emit('close');
  assert.ok(listPermissions().some((p) => p.id === 'r1'));
  answerPermission('r1', 'deny');
  assert.deepEqual(decisions(cur), ['deny']);
});

test('releaseTab answers terminal for that tab only', () => {
  const a = fakeSocket();
  const b = fakeSocket();
  const other = fakeSocket();
  addPermission(info('x1', 'tabX'), a);
  addPermission(info('x2', 'tabX'), b);
  addPermission(info('y1', 'tabY'), other);
  releaseTab('tabX');
  assert.deepEqual(decisions(a), ['terminal']);
  assert.deepEqual(decisions(b), ['terminal']);
  assert.deepEqual(pendingForTab('tabX'), []);
  assert.deepEqual(other.written, []);
  assert.equal(pendingForTab('tabY').length, 1);
  releaseTab('tabY');
  assert.deepEqual(decisions(other), ['terminal']);
});
