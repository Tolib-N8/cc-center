// Shared by the `ccr` CLI wrapper and the desktop app.
import { usageAll, blockedUntil } from './usage.js';

export const RESUME_PROMPT = process.env.CCS_RESUME_PROMPT ||
  'Лимит предыдущего аккаунта исчерпан, я переключил аккаунт. Продолжай с того места, где остановился.';

// Flags whose next argv entry is their value (so it is not mistaken for a prompt).
const VALUE_FLAGS = new Set([
  '--model', '--fallback-model', '--permission-mode', '--add-dir', '--settings', '--mcp-config',
  '--append-system-prompt', '--system-prompt', '--allowedTools', '--allowed-tools', '--disallowedTools',
  '--disallowed-tools', '--agent', '--agents', '--effort', '--setting-sources', '--plugin-dir', '-n', '--name',
  '--output-format', '--input-format', '--max-turns', '--betas', '--debug-file',
]);
const DROP_WITH_VALUE = new Set(['--session-id']);
const DROP = new Set(['-c', '--continue']);

export function buildResumeArgs(args, sessionId, prompt = RESUME_PROMPT) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (DROP.has(a)) continue;
    if (DROP_WITH_VALUE.has(a)) { i++; continue; }
    // worktree: the resumed session already lives in its worktree (relaunch with its cwd)
    if (a === '-r' || a === '--resume' || a === '-w' || a === '--worktree') { if (args[i + 1] && !args[i + 1].startsWith('-')) i++; continue; }
    if (/^--(resume|session-id|worktree)=/.test(a)) continue;
    if (VALUE_FLAGS.has(a)) { out.push(a); if (args[i + 1] !== undefined) out.push(args[++i]); continue; }
    if (a.startsWith('-')) { out.push(a); continue; }
    // positional = the original prompt: drop it, we send our own
  }
  out.push(...(sessionId ? ['--resume', sessionId] : ['--continue']));
  if (prompt) out.push(prompt);
  return out;
}


// Pick the least-used other account that is not currently blocked.
export async function pickNext(fromName) {
  const all = await usageAll();
  const others = all.filter((r) => r.profile.name !== fromName);
  const free = others.filter((r) => !blockedUntil(r.usage));
  if (free.length) {
    free.sort((a, b) => (a.usage.five?.pct ?? 50) - (b.usage.five?.pct ?? 50));
    return { name: free[0].profile.name };
  }
  const resets = all.map((r) => blockedUntil(r.usage)).filter(Boolean).sort((a, b) => a - b);
  return { name: null, earliest: resets[0] ?? null };
}

