// Best-effort usage limits per profile. Uses the same (undocumented) endpoint
// Claude Code's /usage screen reads; any failure just shows as "unknown".
import { readProfileBlob, writeProfileBlob, parseBlob, loadProfiles } from './profiles.js';
import { activeProfile, readClaudeBlob } from './switch.js';

const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
const TOKEN_URL = 'https://platform.claude.com/v1/oauth/token';
const CLIENT_ID = '9d1c250a-e61b-44d9-88ed-5944d1962f5e';
const UA = 'cc-center/0.1';

async function fetchJson(url, opts, ms = 8000) {
  const res = await fetch(url, { ...opts, signal: AbortSignal.timeout(ms) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

// Refresh an INACTIVE profile's token ourselves (nobody else holds it).
// The active login is never refreshed here: Claude Code owns that one.
async function refreshInactive(name, blob) {
  const outer = JSON.parse(blob);
  const c = outer.claudeAiOauth;
  const data = await fetchJson(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': UA },
    body: JSON.stringify({
      grant_type: 'refresh_token',
      refresh_token: c.refreshToken,
      client_id: CLIENT_ID,
      scope: (c.scopes ?? []).join(' '),
    }),
  }, 15000);
  c.accessToken = data.access_token;
  if (data.refresh_token) c.refreshToken = data.refresh_token;
  c.expiresAt = Date.now() + data.expires_in * 1000;
  if (data.refresh_token_expires_in) c.refreshTokenExpiresAt = Date.now() + data.refresh_token_expires_in * 1000;
  const next = JSON.stringify(outer);
  writeProfileBlob(name, next);
  return next;
}

function normWindow(w) {
  if (!w || typeof w !== 'object') return null;
  const pct = w.utilization ?? w.percent ?? w.used_percent;
  if (typeof pct !== 'number') return null;
  return { pct: Math.max(0, Math.min(100, pct)), locked: !!w.locked_reason, resetsAt: w.resets_at ? new Date(w.resets_at) : null };
}

export async function usageFor(profile, isActive) {
  try {
    let blob = isActive ? readClaudeBlob() : readProfileBlob(profile.name);
    let c = parseBlob(blob);
    if (!c) return { error: 'no login' };
    if (c.expiresAt && c.expiresAt < Date.now() + 60_000) {
      if (isActive) return { error: 'token expired (open claude once)' };
      blob = await refreshInactive(profile.name, blob);
      c = parseBlob(blob);
    }
    const u = await fetchJson(USAGE_URL, {
      headers: {
        Authorization: `Bearer ${c.accessToken}`,
        'anthropic-beta': 'oauth-2025-04-20',
        'Content-Type': 'application/json',
        'User-Agent': UA,
      },
    });
    return { five: normWindow(u.five_hour), week: normWindow(u.seven_day) };
  } catch (e) {
    return { error: e.message };
  }
}

export async function usageAll() {
  const profiles = loadProfiles();
  const active = activeProfile(profiles);
  const results = await Promise.all(profiles.map((p) => usageFor(p, p.name === active?.name)));
  return profiles.map((p, i) => ({ profile: p, active: p.name === active?.name, usage: results[i] }));
}

// A profile is "blocked" if any window is at 100% and has not reset yet.
export function blockedUntil(usage) {
  if (!usage || usage.error) return null;
  const hits = [usage.five, usage.week].filter((w) => w && (w.pct >= 100 || w.locked) && (!w.resetsAt || w.resetsAt > new Date()));
  if (!hits.length) return null;
  return hits.map((w) => w.resetsAt).filter(Boolean).sort((a, b) => b - a)[0] ?? new Date(Date.now() + 3600_000);
}

export function fmtReset(d) {
  if (!d) return '';
  const mins = Math.round((d - Date.now()) / 60000);
  if (mins <= 0) return 'now';
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  if (h < 48) return `${h}h${String(mins % 60).padStart(2, '0')}m`;
  return `${Math.round(h / 24)}d`;
}
