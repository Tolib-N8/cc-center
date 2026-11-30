import { execFileSync } from 'node:child_process';

// Reads a generic password. Returns null if the item does not exist.
export function readSecret(service, account) {
  try {
    return execFileSync('security', ['find-generic-password', '-s', service, '-a', account, '-w'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).replace(/\n$/, '');
  } catch {
    return null;
  }
}

// `security -i` reads each command into a ~4 KB line buffer and silently truncates
// longer lines, so it can only carry values up to ~2000 chars (hex doubles the size).
const INTERACTIVE_MAX = 4000;

// Writes a generic password, hex-encoded (-X). Short values go through `security -i`
// on stdin, so the secret never shows up in the process list. Longer values (Claude
// Code's own item also holds MCP tokens) don't fit that buffer and go through argv,
// which is what Claude Code itself does in that case. Errors never include security's
// output: it echoes the command line, i.e. the secret.
export function writeSecret(service, account, value) {
  const q = (s) => `"${String(s).replace(/(["\\])/g, '\\$1')}"`;
  const hex = Buffer.from(value, 'utf8').toString('hex');
  const cmd = `add-generic-password -U -a ${q(account)} -s ${q(service)} -X ${q(hex)}\n`;
  try {
    if (Buffer.byteLength(cmd) <= INTERACTIVE_MAX) {
      execFileSync('security', ['-i'], { input: cmd, stdio: ['pipe', 'ignore', 'ignore'] });
    } else {
      execFileSync('security', ['add-generic-password', '-U', '-a', account, '-s', service, '-X', hex], { stdio: 'ignore' });
    }
  } catch (e) {
    throw new Error(`keychain write failed for ${service}/${account} (security exited with ${e?.status ?? 'error'})`);
  }
  if (readSecret(service, account) !== value) throw new Error(`keychain write failed for ${service}/${account} (value did not round-trip)`);
}

export function deleteSecret(service, account) {
  try {
    execFileSync('security', ['delete-generic-password', '-s', service, '-a', account], { stdio: 'ignore' });
  } catch {}
}
