import { CLAUDE_KC_SERVICE, CLAUDE_KC_ACCOUNT } from './paths.js';
import { readSecret, writeSecret } from './keychain.js';
import { getOauthAccount, setOauthAccount } from './claudeConfig.js';
import {
  loadProfiles, saveProfiles, findProfile, readProfileBlob, writeProfileBlob, deleteProfileBlob, parseBlob, loginOnly,
} from './profiles.js';

export const readClaudeBlob = () => readSecret(CLAUDE_KC_SERVICE, CLAUDE_KC_ACCOUNT);

// The account Claude Code is logged in to right now, by accountUuid.
export function currentAccountUuid() {
  const blob = readClaudeBlob();
  return parseBlob(blob)?.accountUuid ?? getOauthAccount()?.accountUuid ?? null;
}

export function activeProfile(profiles = loadProfiles()) {
  const uuid = currentAccountUuid();
  return uuid ? profiles.find((p) => p.accountUuid === uuid) ?? null : null;
}

// Copy the live login (which Claude Code may have refreshed) back into the
// profile it belongs to, so the stored refresh token never goes stale.
export function snapshotActive() {
  const blob = readClaudeBlob();
  const cred = parseBlob(blob);
  if (!cred) return null;
  const oauth = getOauthAccount();
  const uuid = cred.accountUuid ?? oauth?.accountUuid;
  const profiles = loadProfiles();
  const p = profiles.find((x) => x.accountUuid === uuid);
  if (!p) return null;
  if (readProfileBlob(p.name) !== loginOnly(blob)) writeProfileBlob(p.name, blob);
  if (oauth && oauth.accountUuid === uuid) {
    p.oauthAccount = oauth;
    p.email = oauth.emailAddress ?? p.email;
    saveProfiles(profiles);
  }
  return p;
}

export function addCurrent(name) {
  if (!/^[\w.@-]{1,40}$/.test(name)) throw new Error('name may contain letters, digits, . _ - @ (max 40)');
  const blob = readClaudeBlob();
  const cred = parseBlob(blob);
  if (!cred?.refreshToken) throw new Error('Claude Code is not logged in (run `claude` and /login first)');
  const oauth = getOauthAccount();
  const uuid = cred.accountUuid ?? oauth?.accountUuid;
  if (!uuid) throw new Error('could not determine the account of the current login');
  const profiles = loadProfiles();
  const dupe = profiles.find((p) => p.accountUuid === uuid && p.name !== name);
  if (dupe) throw new Error(`this account is already saved as "${dupe.name}"`);
  let p = findProfile(profiles, name);
  if (p && p.accountUuid !== uuid) throw new Error(`profile "${name}" already exists for another account`);
  if (!p) profiles.push((p = { name, addedAt: new Date().toISOString() }));
  p.accountUuid = uuid;
  p.oauthAccount = oauth?.accountUuid === uuid ? oauth : p.oauthAccount ?? null;
  p.email = p.oauthAccount?.emailAddress ?? p.email ?? '?';
  p.plan = cred.subscriptionType ?? p.plan;
  writeProfileBlob(name, blob);
  saveProfiles(profiles);
  return p;
}

export function useProfile(name) {
  const profiles = loadProfiles();
  const target = findProfile(profiles, name);
  if (!target) throw new Error(`no profile "${name}" (see \`ccs list\`)`);
  snapshotActive();
  const cred = parseBlob(readProfileBlob(name));
  if (!cred) throw new Error(`stored login for "${name}" is missing; log in and run \`ccs add ${name}\``);
  // Swap only the Claude login; keep everything else in the live item (MCP tokens).
  let live = {};
  try { live = JSON.parse(readClaudeBlob() ?? '{}') ?? {}; } catch {}
  writeSecret(CLAUDE_KC_SERVICE, CLAUDE_KC_ACCOUNT, JSON.stringify({ ...live, claudeAiOauth: cred }));
  if (target.oauthAccount) setOauthAccount(target.oauthAccount);
  return target;
}

// Next profile in list order after the active one (or after `fromName`).
export function nextProfileName(fromName) {
  const profiles = loadProfiles();
  if (profiles.length < 2) throw new Error('need at least two saved profiles (`ccs add <name>`)');
  const from = fromName ?? activeProfile(profiles)?.name;
  const i = profiles.findIndex((p) => p.name === from);
  return profiles[(i + 1) % profiles.length].name;
}

export function removeProfile(name) {
  const profiles = loadProfiles();
  if (!findProfile(profiles, name)) throw new Error(`no profile "${name}"`);
  saveProfiles(profiles.filter((p) => p.name !== name));
  deleteProfileBlob(name);
}

export function renameProfile(from, to) {
  const profiles = loadProfiles();
  const p = findProfile(profiles, from);
  if (!p) throw new Error(`no profile "${from}"`);
  if (findProfile(profiles, to)) throw new Error(`profile "${to}" already exists`);
  writeProfileBlob(to, readProfileBlob(from));
  p.name = to;
  saveProfiles(profiles);
  deleteProfileBlob(from);
}
