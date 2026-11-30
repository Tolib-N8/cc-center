import type { UsageWindow } from '../lib/api';
import { fmtReset } from '../lib/format';

export function Gauge({ label, w, big }: { label: string; w: UsageWindow | null; big?: boolean }) {
  const n = w ? Math.round((w.pct / 100) * 20) : 0;
  const hot = !!w && (w.pct >= 90 || w.locked);
  return (
    <div className="gauge" title={w?.resetsAt ? `Сброс через ${fmtReset(w.resetsAt)}` : undefined}>
      <span>{label}</span>
      <div className={`ticks${hot ? ' hot' : ''}${w ? '' : ' none'}`} role="meter" aria-valuenow={w?.pct ?? 0} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
        {Array.from({ length: 20 }, (_, i) => <i key={i} className={i < n ? 'f' : ''} />)}
      </div>
      <span className="val">
        {w ? `${Math.round(w.pct)}%` : '—'}
        {big && w?.resetsAt ? <small>{fmtReset(w.resetsAt)}</small> : null}
      </span>
    </div>
  );
}
