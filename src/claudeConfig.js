import fs from 'node:fs';
import path from 'node:path';
import { CLAUDE_JSON, BACKUP_DIR, ensureDir, writeJsonAtomic } from './paths.js';

export function readClaudeJson() {
  return JSON.parse(fs.readFileSync(CLAUDE_JSON, 'utf8'));
}

export function getOauthAccount() {
  try {
    return readClaudeJson().oauthAccount ?? null;
  } catch {
    return null;
  }
}

// Read-modify-write only the oauthAccount key, keeping every other key as is.
export function setOauthAccount(oauthAccount) {
  const raw = fs.readFileSync(CLAUDE_JSON, 'utf8');
  const data = JSON.parse(raw);
  ensureDir(BACKUP_DIR);
  const backups = fs.readdirSync(BACKUP_DIR).filter((f) => f.startsWith('claude.json.')).sort();
  for (const old of backups.slice(0, Math.max(0, backups.length - 9))) fs.rmSync(path.join(BACKUP_DIR, old));
  fs.writeFileSync(path.join(BACKUP_DIR, `claude.json.${Date.now()}`), raw, { mode: 0o600 });
  data.oauthAccount = oauthAccount;
  writeJsonAtomic(CLAUDE_JSON, data);
}
