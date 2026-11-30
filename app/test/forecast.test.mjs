import { test } from 'node:test';
import assert from 'node:assert/strict';
import { forecast } from '../electron/services/forecast.ts';

const now = Date.parse('2026-12-01T12:00:00Z');
const series = (startPct, perHour, minutes = 60, step = 2) =>
  Array.from({ length: minutes / step + 1 }, (_, i) => ({ at: now - (minutes - i * step) * 60_000, five: startPct + perHour * (i * step) / 60 }));

test('steady burn → minutes left', () => {
  const f = forecast(series(40, 30), now, 70, null); // 30 %/h, 30 % left → ~60 min
  assert.equal(f.ratePerHour, 30);
  assert.ok(Math.abs(f.minutesLeft - 60) <= 1, String(f.minutesLeft));
  assert.equal(f.untilReset, false);
});

test('reset comes first → enough until reset', () => {
  const f = forecast(series(40, 30), now, 70, new Date(now + 20 * 60_000).toISOString());
  assert.equal(f.untilReset, true);
});

test('idle, too little history, unknown, exhausted', () => {
  assert.deepEqual(forecast(series(50, 0), now, 50, null), { minutesLeft: null, untilReset: true, ratePerHour: 0 });
  assert.equal(forecast(series(10, 30, 4), now, 12, null), null);
  assert.equal(forecast([], now, null, null), null);
  assert.equal(forecast([], now, 100, null).minutesLeft, 0);
});

test('a window reset inside the hour is ignored', () => {
  const pts = [...series(80, 20, 60).slice(0, 10), ...series(0, 60, 30).map((p) => ({ ...p }))];
  const f = forecast(pts, now, 30, null); // after the drop: 60 %/h, 70 % left → ~70 min
  assert.ok(Math.abs(f.minutesLeft - 70) <= 2, String(f.minutesLeft));
});
