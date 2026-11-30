import { useEffect, useMemo, useState } from 'react';
import { ResponsiveContainer, LineChart, Line, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip } from 'recharts';
import { api, type UsagePoint } from '../lib/api';
import { useUi, run } from '../lib/store';
import { AccountCard } from '../components/AccountCard';
import { fmtTokens, baseName, shortPath } from '../lib/format';
import { useCssVars } from '../lib/useCssVars';

interface Stats {
  daily: { date: string; byModel: Record<string, number> }[];
  models: { model: string; tokens: number; messages: number }[];
  projects: { project: string; tokens: number; sessions: number }[];
  totals: { sessions: number; messages: number; tokens: number };
}

const VARS = ['s1', 's2', 's3', 's4', 's-other', 'grid', 'axis', 'chart-surface', 'text', 'muted'] as const;
// Color follows the entity: a model family keeps its slot whatever else is on screen.
const FAMILY_SLOT: Record<string, 's1' | 's2' | 's3' | 's4'> = { opus: 's1', sonnet: 's2', fable: 's3', haiku: 's4' };
const family = (m: string) => Object.keys(FAMILY_SLOT).find((f) => m.includes(f)) ?? 'other';
const FAMILY_LABEL: Record<string, string> = { opus: 'Opus', sonnet: 'Sonnet', fable: 'Fable', haiku: 'Haiku', other: 'Другие' };
const dayLabel = (d: string) => new Date(d + 'T12:00:00').toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });

function Tip({ active, payload, label, fmt, head }: any) {
  if (!active || !payload?.length) return null;
  const rows = payload.filter((p: any) => p.value != null && p.value !== 0);
  return (
    <div className="tip">
      <div className="t-h">{head ? head(label) : label}</div>
      {rows.map((p: any) => (
        <div key={p.dataKey} className="t-r"><span><i style={{ background: p.color }} />{p.name}</span><b>{fmt(p.value)}</b></div>
      ))}
      {!rows.length ? <div className="muted">нет данных</div> : null}
    </div>
  );
}

export function UsageView() {
  const accounts = useUi((s) => s.accounts);
  const c = useCssVars(VARS);
  const [stats, setStats] = useState<Stats | null>(null);
  const [history, setHistory] = useState<UsagePoint[]>([]);
  const [days, setDays] = useState(30);

  useEffect(() => { run(api.stats.get(days) as Promise<Stats>).then((s) => s && setStats(s)); }, [days]);
  useEffect(() => { api.accounts.history().then((h: any) => setHistory(h)); }, [accounts?.updatedAt]);

  const names = accounts?.accounts.map((a) => a.name) ?? [];
  const acctColor = (i: number) => [c.s1, c.s2, c.s3, c.s4][i] ?? c['s-other'];

  // Usage history: one row per poll, a column per account.
  const histRows = useMemo(() => {
    const byAt = new Map<number, Record<string, number | null>>();
    for (const p of history) {
      const k = Math.round(p.at / 60000) * 60000;
      const row = byAt.get(k) ?? {};
      row[p.name] = p.five;
      byAt.set(k, row);
    }
    return [...byAt].sort((a, b) => a[0] - b[0]).map(([at, r]) => ({ at, ...r }));
  }, [history]);

  const families = useMemo(() => {
    const seen = new Set<string>();
    for (const m of stats?.models ?? []) seen.add(family(m.model));
    return ['opus', 'sonnet', 'fable', 'haiku', 'other'].filter((f) => seen.has(f));
  }, [stats]);
  const dailyRows = useMemo(() => (stats?.daily ?? []).map((d) => {
    const row: Record<string, any> = { date: d.date };
    for (const [m, n] of Object.entries(d.byModel)) row[family(m)] = (row[family(m)] ?? 0) + n;
    return row;
  }), [stats]);
  const famColor = (f: string) => (f === 'other' ? c['s-other'] : c[FAMILY_SLOT[f]]);
  const periodTokens = dailyRows.reduce((s, r) => s + families.reduce((x, f) => x + (r[f] ?? 0), 0), 0);
  const maxProj = Math.max(1, ...(stats?.projects ?? []).map((p) => p.tokens));
  const axisTick = { fill: c.axis, fontSize: 11 };

  return (
    <div className="page">
      <h1>Расход и лимиты</h1>
      <p className="sub">Лимиты обновляются каждые 2 минуты. Токены считаются по локальным сессиям Claude Code.</p>

      <div className="cards">
        {accounts?.accounts.map((a) => <AccountCard key={a.name} a={a} big />)}
        {!accounts?.accounts.length ? <div className="hint">Сохрани аккаунты в настройках, и здесь появятся их лимиты.</div> : null}
      </div>

      <h2>Лимит за 5 часов, последние 7 дней</h2>
      <div className="chart-card">
        {names.length > 1 ? (
          <div className="legend">{names.map((n, i) => <span key={n}><i style={{ background: acctColor(i) }} />{n}</span>)}</div>
        ) : null}
        {histRows.length > 1 ? (
          <ResponsiveContainer width="100%" height={220}>
            <LineChart data={histRows} margin={{ top: 8, right: 16, bottom: 0, left: -12 }}>
              <CartesianGrid stroke={c.grid} vertical={false} />
              <XAxis dataKey="at" type="number" scale="time" domain={['dataMin', 'dataMax']} tick={axisTick} stroke={c.grid} tickLine={false}
                tickFormatter={(t) => new Date(t).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} minTickGap={60} />
              <YAxis domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} tick={axisTick} stroke={c.grid} tickLine={false} axisLine={false} tickFormatter={(v) => `${v}%`} />
              <Tooltip cursor={{ stroke: c.axis, strokeDasharray: '3 3' }}
                content={<Tip fmt={(v: number) => `${Math.round(v)}%`} head={(t: number) => new Date(t).toLocaleString('ru-RU')} />} />
              {names.map((n, i) => (
                <Line key={n} type="monotone" dataKey={n} name={n} stroke={acctColor(i)} strokeWidth={2} dot={false} connectNulls
                  activeDot={{ r: 4, stroke: c['chart-surface'], strokeWidth: 2 }} isAnimationActive={false} />
              ))}
            </LineChart>
          </ResponsiveContainer>
        ) : (
          <p className="muted" style={{ padding: '30px 0', textAlign: 'center' }}>История копится, пока приложение открыто. Первые точки появятся через несколько минут.</p>
        )}
      </div>

      <div style={{ display: 'flex', alignItems: 'baseline', gap: 12 }}>
        <h2 style={{ marginRight: 'auto' }}>Токены по дням</h2>
        <select value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Период">
          <option value={7}>7 дней</option><option value={30}>30 дней</option><option value={90}>90 дней</option>
        </select>
      </div>
      {stats ? (
        <>
          <div className="kpis" style={{ marginBottom: 12 }}>
            <div className="kpi"><b>{fmtTokens(periodTokens)}</b><span>токенов за {days} дн (без чтения кэша)</span></div>
            <div className="kpi"><b>{stats.totals.sessions}</b><span>сессий всего</span></div>
            <div className="kpi"><b>{fmtTokens(stats.totals.messages)}</b><span>сообщений всего</span></div>
          </div>
          <div className="chart-card">
            <div className="legend">{families.map((f) => <span key={f}><i style={{ background: famColor(f) }} />{FAMILY_LABEL[f]}</span>)}</div>
            <ResponsiveContainer width="100%" height={240}>
              <BarChart data={dailyRows} margin={{ top: 8, right: 16, bottom: 0, left: -4 }} barCategoryGap={days > 30 ? 1 : 3}>
                <CartesianGrid stroke={c.grid} vertical={false} />
                <XAxis dataKey="date" tick={axisTick} stroke={c.grid} tickLine={false} tickFormatter={dayLabel} minTickGap={24} />
                <YAxis tick={axisTick} stroke={c.grid} tickLine={false} axisLine={false} tickFormatter={(v) => fmtTokens(v)} width={64} />
                <Tooltip cursor={{ fill: c.grid, opacity: 0.4 }} content={<Tip fmt={fmtTokens} head={dayLabel} />} />
                {families.map((f, i) => (
                  <Bar key={f} dataKey={f} name={FAMILY_LABEL[f]} stackId="t" fill={famColor(f)} stroke={c['chart-surface']} strokeWidth={1}
                    radius={i === families.length - 1 ? [4, 4, 0, 0] : 0} isAnimationActive={false} />
                ))}
              </BarChart>
            </ResponsiveContainer>
          </div>

          <div className="grid-2" style={{ marginTop: 12 }}>
            <div className="card">
              <h3>Модели <span className="r">за {days} дн</span></h3>
              <table className="data">
                <thead><tr><th>Модель</th><th className="n">Токены</th><th className="n">Ответов всего</th></tr></thead>
                <tbody>
                  {stats.models.map((m) => (
                    <tr key={m.model}><td><i style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 2, background: famColor(family(m.model)), marginRight: 8 }} />{m.model}</td>
                      <td className="n">{fmtTokens(m.tokens)}</td><td className="n">{m.messages}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="card">
              <h3>Проекты <span className="r">токены за всё время</span></h3>
              <div className="rows">
                {stats.projects.map((p) => (
                  <div key={p.project} className="rowbar" title={`${shortPath(p.project)}: ${p.sessions} сессий`}>
                    <span className="nm">{baseName(p.project)}</span>
                    <span className="track"><i style={{ width: `${(p.tokens / maxProj) * 100}%` }} /></span>
                    <span className="n">{fmtTokens(p.tokens)}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </>
      ) : <p className="muted">Считаю статистику по сессиям…</p>}
    </div>
  );
}
