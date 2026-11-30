// "At this pace the 5-hour limit runs out in ~N minutes": a linear trend over the
// recent usage history of one account. Pure, so it is unit-tested directly.
import type { UsageForecast } from '../shared';

interface Point { at: number; five: number | null }

const WINDOW_MS = 60 * 60_000;  // look at the last hour
const MIN_SPAN_MS = 8 * 60_000; // need at least this much history to say anything
const MIN_RATE = 2 / 3_600_000; // < 2 %/h counts as idle

export function forecast(points: Point[], now: number, pct: number | null, resetsAt: string | null): UsageForecast | null {
  if (pct == null) return null;
  if (pct >= 100) return { minutesLeft: 0, untilReset: false, ratePerHour: null };
  let pts = points.filter((p) => p.five != null && p.at >= now - WINDOW_MS && p.at <= now).sort((a, b) => a.at - b.at);
  // The window reset (big drop) inside the hour: only the part after it counts.
  for (let i = pts.length - 1; i > 0; i--) {
    if ((pts[i].five as number) < (pts[i - 1].five as number) - 5) { pts = pts.slice(i); break; }
  }
  if (pts.length < 2 || pts[pts.length - 1].at - pts[0].at < MIN_SPAN_MS) return null;
  // least-squares slope, % per ms
  const n = pts.length;
  const mx = pts.reduce((s, p) => s + p.at, 0) / n;
  const my = pts.reduce((s, p) => s + (p.five as number), 0) / n;
  let num = 0, den = 0;
  for (const p of pts) { num += (p.at - mx) * ((p.five as number) - my); den += (p.at - mx) ** 2; }
  const rate = den ? num / den : 0;
  const ratePerHour = Math.round(rate * 3_600_000 * 10) / 10;
  if (rate < MIN_RATE) return { minutesLeft: null, untilReset: true, ratePerHour };
  const minutesLeft = Math.max(1, Math.round((100 - pct) / rate / 60_000));
  const reset = resetsAt ? Date.parse(resetsAt) : NaN;
  const untilReset = Number.isFinite(reset) && now + minutesLeft * 60_000 >= reset;
  return { minutesLeft, untilReset, ratePerHour };
}
