const tty = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code) => (s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : String(s));
export const bold = c('1'), dim = c('2'), red = c('31'), green = c('32'), yellow = c('33'), cyan = c('36'), inv = c('7');

export function bar(pct, width = 14) {
  if (pct == null) return dim('·'.repeat(width));
  const n = Math.round((pct / 100) * width);
  const color = pct >= 100 ? red : pct >= 80 ? yellow : green;
  return color('█'.repeat(n)) + dim('░'.repeat(width - n));
}

export const pctStr = (w) => (w ? `${String(Math.round(w.pct)).padStart(3)}%` : '   —');
