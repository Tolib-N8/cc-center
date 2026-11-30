import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

export const HOME = os.homedir();
export const USER = os.userInfo().username;
export const CCS_DIR = process.env.CCS_HOME || path.join(HOME, '.cc-center');
export const PROFILES_FILE = path.join(CCS_DIR, 'profiles.json');
export const BACKUP_DIR = path.join(CCS_DIR, 'backups');
export const RUN_DIR = path.join(CCS_DIR, 'run');
export const CLAUDE_JSON = process.env.CCS_CLAUDE_JSON || path.join(HOME, '.claude.json');
export const CLAUDE_SETTINGS = process.env.CCS_CLAUDE_SETTINGS || path.join(HOME, '.claude', 'settings.json');

// Keychain item Claude Code uses for its OAuth login (default config dir).
export const CLAUDE_KC_SERVICE = process.env.CCS_CLAUDE_KC_SERVICE || 'Claude Code-credentials';
export const CLAUDE_KC_ACCOUNT = USER;
// Our own keychain items: one per saved profile.
export const CCS_KC_SERVICE = process.env.CCS_KC_SERVICE || 'cc-center';

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
}

export function writeJsonAtomic(file, data) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
}
