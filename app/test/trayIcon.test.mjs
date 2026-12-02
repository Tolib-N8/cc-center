import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TRAY_MASKS, maskToBitmap } from '../electron/services/trayIcon.ts';

test('mask shapes', () => {
  for (const v of ['normal', 'attention']) {
    assert.equal(TRAY_MASKS[v].x1.length, 18);
    assert.ok(TRAY_MASKS[v].x1.every((r) => r.length === 18 && /^[#+.]+$/.test(r)));
    assert.equal(TRAY_MASKS[v].x2.length, 36);
    assert.ok(TRAY_MASKS[v].x2.every((r) => r.length === 36 && /^[#+.]+$/.test(r)));
  }
  assert.notDeepEqual(TRAY_MASKS.normal.x1, TRAY_MASKS.attention.x1);
  assert.notDeepEqual(TRAY_MASKS.normal.x2, TRAY_MASKS.attention.x2);
});

test('maskToBitmap x1 and x2', () => {
  const b1 = maskToBitmap(TRAY_MASKS.normal.x1);
  assert.equal(b1.width, 18);
  assert.equal(b1.height, 18);
  assert.equal(b1.buffer.length, 1296);
  const b2 = maskToBitmap(TRAY_MASKS.attention.x2);
  assert.equal(b2.width, 36);
  assert.equal(b2.height, 36);
  assert.equal(b2.buffer.length, 36 * 36 * 4);
});

test('BGRA black with alpha from the mask', () => {
  const mask = ['#+.', '.#+', '+.#'];
  const { buffer } = maskToBitmap(mask);
  for (let y = 0; y < 3; y++) {
    for (let x = 0; x < 3; x++) {
      const o = (y * 3 + x) * 4;
      assert.deepEqual([buffer[o], buffer[o + 1], buffer[o + 2]], [0, 0, 0]);
      const c = mask[y][x];
      assert.equal(buffer[o + 3], c === '#' ? 255 : c === '+' ? 128 : 0);
    }
  }
  const real = maskToBitmap(TRAY_MASKS.normal.x2).buffer;
  for (let i = 0; i < real.length; i += 4) assert.equal(real[i] + real[i + 1] + real[i + 2], 0);
});
