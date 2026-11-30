import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cachedSessions } from './sessions';

export interface Stats {
  daily: { date: string; byModel: Record<string, number> }[];
  models: { model: string; tokens: number; messages: number }[];
  projects: { project: string; tokens: number; sessions: number }[];
  totals: { sessions: number; messages: number; tokens: number };
}

const shortModel = (m: string) => m.replace(/^claude-/, '').replace(/-\d{8}$/, '');

export function computeStats(days = 30): Stats {
  const sessions = cachedSessions();
  const since = new Date(Date.now() - days * 86400_000).toISOString().slice(0, 10);
  const daily = new Map<string, Record<string, number>>();
  const models = new Map<string, { tokens: number; messages: number }>();
  const projects = new Map<string, { tokens: number; sessions: number }>();
  let messages = 0, tokens = 0;
  for (const s of sessions) {
    let sTok = 0;
    for (const [day, byModel] of Object.entries(s.daily)) {
      for (const [m, n] of Object.entries(byModel)) {
        sTok += n;
        if (day < since) continue;
        const d = daily.get(day) ?? {};
        d[shortModel(m)] = (d[shortModel(m)] ?? 0) + n;
        daily.set(day, d);
        const mm = models.get(shortModel(m)) ?? { tokens: 0, messages: 0 };
        mm.tokens += n;
        models.set(shortModel(m), mm);
      }
    }
    for (const [m, n] of Object.entries(s.models)) {
      const mm = models.get(shortModel(m)) ?? { tokens: 0, messages: 0 };
      mm.messages += n;
      models.set(shortModel(m), mm);
    }
    messages += s.userMessages + s.assistantMessages;
    tokens += sTok;
    const key = s.project || '?';
    const p = projects.get(key) ?? { tokens: 0, sessions: 0 };
    p.tokens += sTok; p.sessions++;
    projects.set(key, p);
  }
  const out: Stats['daily'] = [];
  for (let i = days - 1; i >= 0; i--) {
    const date = new Date(Date.now() - i * 86400_000).toISOString().slice(0, 10);
    out.push({ date, byModel: daily.get(date) ?? {} });
  }
  return {
    daily: out,
    models: [...models].map(([model, v]) => ({ model, ...v })).filter((m) => m.tokens > 0).sort((a, b) => b.tokens - a.tokens),
    projects: [...projects].map(([project, v]) => ({ project, ...v })).sort((a, b) => b.tokens - a.tokens).slice(0, 8),
    totals: { sessions: sessions.length, messages, tokens },
  };
}

// Claude Code's own aggregate, used as a fallback/extra source.
export function claudeStatsCache(): any {
  try { return JSON.parse(fs.readFileSync(path.join(os.homedir(), '.claude', 'stats-cache.json'), 'utf8')); } catch { return null; }
}
