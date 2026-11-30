// GUI apps on macOS start with a minimal PATH; borrow the login shell's
// environment so `claude`, node, git and friends resolve as in a terminal.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let cached: NodeJS.ProcessEnv | null = null;

export function shellEnv(): NodeJS.ProcessEnv {
  if (cached) return cached;
  const env: NodeJS.ProcessEnv = { ...process.env };
  const shell = process.env.SHELL || '/bin/zsh';
  try {
    const out = execFileSync(shell, ['-l', '-c', 'env'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
    for (const line of out.split('\n')) {
      const i = line.indexOf('=');
      if (i > 0 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(line.slice(0, i))) env[line.slice(0, i)] = line.slice(i + 1);
    }
  } catch {}
  const extra = [path.join(os.homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];
  const parts = (env.PATH || '').split(':').filter(Boolean);
  for (const p of extra) if (!parts.includes(p)) parts.push(p);
  env.PATH = parts.join(':');
  env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';
  env.LANG ||= 'en_US.UTF-8';
  delete env.ELECTRON_RUN_AS_NODE;
  // Never look like we are nested inside another claude (e.g. when the app was started
  // from a Claude Code terminal): those markers turn off transcripts and hijack messaging.
  for (const k of Object.keys(env)) {
    if (
      k === 'CLAUDECODE' || k === 'CLAUDE_PID' || k === 'CLAUDE_EFFORT' ||
      /^CLAUDE_CODE_(.*SESSION.*|MESSAGING_.*|BRIDGE_.*|CHILD_.*|ENTRYPOINT|EXECPATH|SSE_PORT)$/.test(k)
    ) delete env[k];
  }
  cached = env;
  return env;
}

export function findClaude(): string {
  if (process.env.CCS_CLAUDE_BIN) return process.env.CCS_CLAUDE_BIN;
  for (const dir of (shellEnv().PATH || '').split(':')) {
    const p = path.join(dir, 'claude');
    try { fs.accessSync(p, fs.constants.X_OK); return p; } catch {}
  }
  return 'claude';
}
