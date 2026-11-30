import fs from 'node:fs';
import { PROFILES_FILE, CCS_KC_SERVICE, writeJsonAtomic } from './paths.js';
import { readSecret, writeSecret, deleteSecret } from './keychain.js';

export function loadProfiles() {
  try {
    const d = JSON.parse(fs.readFileSync(PROFILES_FILE, 'utf8'));
    return Array.isArray(d.profiles) ? d.profiles : [];
  } catch {
    return [];
  }
}

export function saveProfiles(profiles) {
  writeJsonAtomic(PROFILES_FILE, { profiles });
}

export function findProfile(profiles, name) {
  return profiles.find((p) => p.name === name) ?? null;
}

export const readProfileBlob = (name) => readSecret(CCS_KC_SERVICE, name);
// Profiles keep only the Claude login. Claude Code's keychain item also holds MCP
// server tokens; those belong to the machine, not to an account, and make the item
// too large for `security -i`.
export function loginOnly(blob) {
  const cred = parseBlob(blob);
  return cred ? JSON.stringify({ claudeAiOauth: cred }) : blob;
}
export const writeProfileBlob = (name, blob) => writeSecret(CCS_KC_SERVICE, name, loginOnly(blob));
export const deleteProfileBlob = (name) => deleteSecret(CCS_KC_SERVICE, name);

export function parseBlob(blob) {
  try {
    return JSON.parse(blob)?.claudeAiOauth ?? null;
  } catch {
    return null;
  }
}
