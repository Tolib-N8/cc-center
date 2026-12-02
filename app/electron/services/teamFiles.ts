// The /team workspace (.team/) is written by agents, so everything in it is untrusted input:
// hardened file access (anchored to a real, non-symlink .team directory, regular files only,
// size and count caps, image magic bytes) plus pure parsers for the workspace's markdown files.
// Only node:fs / node:path and type imports, so tests import it directly.
import fs from 'node:fs';
import path from 'node:path';
import type { AgentMode, TeamRunState, TeamStaffRow } from '../shared';

export const MD_MAX = 512 * 1024;
export const IMAGE_MAX = 4 * 1024 * 1024;
export const CAPS = { tasks: 100, discussion: 50, reviews: 50, images: 12 } as const;
export const IMAGE_RE = /^[A-Za-z0-9._@ -]+\.(png|jpe?g)$/i;
const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

// ---------- safe file access ----------

const lstat = (p: string) => { try { return fs.lstatSync(p); } catch { return null; } };
const realpath = (p: string) => { try { return fs.realpathSync(p); } catch { return null; } };
const inside = (child: string, parent: string) => child.startsWith(parent + path.sep);

// realpath of <root>/.team when it is a real directory (not a symlink), else null.
// Every other read is checked against this anchor.
export function safeTeamDir(root: string | null | undefined): string | null {
  if (typeof root !== 'string' || !root || !path.isAbsolute(root)) return null;
  const p = path.join(root, '.team');
  const st = lstat(p);
  if (!st || st.isSymbolicLink() || !st.isDirectory()) return null;
  return realpath(p);
}

export const isSlug = (slug: unknown): slug is string =>
  typeof slug === 'string' && slug.length <= 200 && SLUG_RE.test(slug) && slug !== '.' && slug !== '..';

// A real (non-symlink) directory whose realpath is exactly where it should be under teamDir.
// Used for <slug>/ and its subfolders so a symlinked folder can't redirect reads or listings.
export function safeDir(teamDir: string, dir: string): string | null {
  const root = realpath(teamDir);
  const st = lstat(dir);
  if (!root || !st || st.isSymbolicLink() || !st.isDirectory()) return null;
  const rel = path.relative(path.resolve(teamDir), path.resolve(dir));
  const real = realpath(dir);
  return real && inside(real, root) && real === path.join(root, rel) ? real : null;
}

// realpath of `file` when it is a regular file (not a symlink) inside realpath(teamDir), else null.
export function safeFile(teamDir: string, file: string): string | null {
  const st = lstat(file);
  if (!st || st.isSymbolicLink() || !st.isFile()) return null;
  const root = realpath(teamDir);
  const real = realpath(file);
  return root && real && inside(real, root) ? real : null;
}

// Reads at most max+1 bytes through an fd opened with O_NOFOLLOW; the fd is checked to be the
// same regular file lstat saw (no swap between the check and the open). Larger than max → null.
function readBytes(teamDir: string, file: string, max: number): Buffer | null {
  const real = safeFile(teamDir, file);
  if (!real) return null;
  const st = lstat(real);
  if (!st || !st.isFile() || st.size > max) return null;
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  let fd: number | null = null;
  try {
    fd = fs.openSync(real, O_RDONLY | (O_NOFOLLOW ?? 0) | (O_NONBLOCK ?? 0));
    const fst = fs.fstatSync(fd);
    if (!fst.isFile() || fst.ino !== st.ino || fst.dev !== st.dev) return null;
    const buf = Buffer.alloc(Math.min(max, fst.size) + 1);
    let n = 0;
    for (;;) {
      const r = fs.readSync(fd, buf, n, buf.length - n, n);
      if (r <= 0) break;
      n += r;
      if (n >= buf.length) break;
    }
    // A full buffer means more bytes than fstat reported (or than max): over the cap or still growing.
    if (n === buf.length) return null;
    return buf.subarray(0, n);
  } catch {
    return null;
  } finally {
    if (fd != null) try { fs.closeSync(fd); } catch {}
  }
}

// Text of a regular file inside teamDir, or null (symlink, outside, missing, or over `max` bytes).
export function readCapped(teamDir: string, file: string, max = MD_MAX): string | null {
  return readBytes(teamDir, file, max)?.toString('utf8') ?? null;
}

// Regular, non-symlink entries of a real directory whose names match `re`, sorted, at most `cap`.
export function listFiles(dir: string, re: RegExp, cap: number): string[] {
  const st = lstat(dir);
  if (!st || st.isSymbolicLink() || !st.isDirectory()) return [];
  let entries: fs.Dirent[] = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  return entries.filter((d) => d.isFile() && re.test(d.name)).map((d) => d.name).sort().slice(0, cap);
}

// ---------- design images ----------

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_MAGIC = [0xff, 0xd8, 0xff];
const startsWith = (buf: Buffer, magic: number[]) => buf.length >= magic.length && magic.every((b, i) => buf[i] === b);
// The mime comes from the magic bytes, and they must agree with the extension
// (a .png holding JPEG or SVG bytes is refused).
const mimeOf = (buf: Buffer, name: string) => {
  const mime = startsWith(buf, PNG_MAGIC) ? 'image/png' : startsWith(buf, JPEG_MAGIC) ? 'image/jpeg' : null;
  const ext = /\.png$/i.test(name) ? 'image/png' : 'image/jpeg';
  return mime === ext ? mime : null;
};

// <teamDir>/<slug>/design as a validated real directory, or null.
function designDir(teamDir: string, slug: string): string | null {
  if (!isSlug(slug)) return null;
  const slugDir = path.join(teamDir, slug);
  return safeDir(teamDir, slugDir) && safeDir(teamDir, path.join(slugDir, 'design'));
}

// Image file names in <slug>/design (png/jpg/jpeg, ≤ 4 MB), at most 12.
export function listDesignImages(teamDir: string, slug: string): string[] {
  const dir = designDir(teamDir, slug);
  if (!dir) return [];
  return listFiles(dir, IMAGE_RE, 50)
    .filter((n) => { const st = lstat(path.join(dir, n)); return !!st && st.size <= IMAGE_MAX; })
    .slice(0, CAPS.images);
}

// Checks everything except the content; returns the file's realpath and the design dir.
function imageFile(teamDir: string, slug: string, name: string): string | null {
  if (typeof name !== 'string' || name.includes('/') || name.includes('\\') || !IMAGE_RE.test(name)) return null;
  const dir = designDir(teamDir, slug);
  if (!dir) return null;
  const real = safeFile(teamDir, path.join(dir, name));
  if (!real || !inside(real, dir)) return null;
  const st = lstat(real);
  return st && st.size <= IMAGE_MAX ? real : null;
}

// Absolute path of a validated design image (PNG/JPEG magic bytes checked), or null.
export function designImagePath(teamDir: string, slug: string, name: string): string | null {
  const real = imageFile(teamDir, slug, name);
  if (!real) return null;
  const buf = readBytes(teamDir, real, IMAGE_MAX);
  return buf && mimeOf(buf, name) ? real : null;
}

// data:image/png|jpeg;base64,… (mime from the magic bytes), or null.
export function readDesignImage(teamDir: string, slug: string, name: string): string | null {
  const real = imageFile(teamDir, slug, name);
  if (!real) return null;
  const buf = readBytes(teamDir, real, IMAGE_MAX);
  const mime = buf && mimeOf(buf, name);
  return buf && mime ? `data:${mime};base64,${buf.toString('base64')}` : null;
}

// ---------- parsers ----------

const VALUE_MAX = 500;
const STATE_KEYS: Record<string, keyof ParsedState> = {
  task: 'task', slug: 'slug', phase: 'phase', branch: 'branch', base: 'base', 'original branch': 'originalBranch',
  hired: 'hired', 'last update': 'updated', 'next step': 'nextStep',
};
const STATE_KEY_RE = /^(original branch|last update|next step|task|slug|phase|branch|base|hired)\s*:\s*(.*)$/i;
export type ParsedState = TeamRunState & { slug: string | null; originalBranch: string | null };

// state.md: `key: value` pairs separated by newlines or 3+ spaces. The first value of a key wins.
// Tolerates `**phase:**`, `- phase:` and any case; missing keys are null.
export function parseState(md: string | null | undefined): ParsedState {
  const out: ParsedState = { task: null, slug: null, phase: null, branch: null, base: null, originalBranch: null, hired: null, nextStep: null, updated: null };
  for (const line of (md ?? '').split(/\r?\n/)) {
    let prev: keyof ParsedState | null = null;
    for (const seg of line.split(/ {3,}|\t+/)) {
      const s = seg.trim().replace(/^(?:[-*+]|\d+\.)\s+/, '').replace(/\*\*|__|`/g, '').trim();
      const m = s.match(STATE_KEY_RE);
      if (m) {
        const key = STATE_KEYS[m[1].toLowerCase().replace(/\s+/g, ' ')];
        prev = out[key] == null ? key : null;
        if (prev) out[prev] = m[2].trim().slice(0, VALUE_MAX) || null;
      } else if (prev && s) {
        out[prev] = `${out[prev] ?? ''} ${s}`.trim().slice(0, VALUE_MAX);
      }
    }
  }
  return out;
}

// `phase N` in the SKILL's numbering (0–9) → index in PHASES.
const SKILL_PHASE = [0, 0, 1, 2, 3, 4, 5, 6, 7, 8];
// Specific phrases win over single words (in order of appearance).
const PHRASES: [string, number][] = [
  ['final checkpoint', 8], ['checkpoint 2', 8], ['plan checkpoint', 3], ['plan approval', 3], ['checkpoint 1', 3],
  ['design checkpoint', 4], ['fix loop', 7], ['plan draft', 1],
];
// Words match at a word start (so `fix` covers `fixes`, `разработк` covers `разработки`).
const WORDS: [string, number][] = [
  ['setup', 0], ['staffing', 0], ['hiring', 0], ['preflight', 0], ['найм', 0],
  ['architect', 1], ['план', 1],
  ['discussion', 2], ['обсужд', 2],
  ['согласован', 3],
  ['design', 4], ['дизайн', 4],
  ['implementation', 5], ['develop', 5], ['wave', 5], ['разработк', 5],
  ['verification', 6], ['review', 6], ['проверк', 6],
  ['fix', 7], ['исправлен', 7],
  ['result', 8], ['report', 8], ['результат', 8],
];
// Only used when nothing else matched: "implementation complete" is still implementation.
const TERMINAL: [string, number][] = [['done', 9], ['merged', 9], ['complete', 9], ['готов', 9]];
const CANCELLED = ['cancelled', 'canceled', 'aborted', 'отменен'];

function firstHit(text: string, list: [string, number][]): number | null {
  let best: { at: number; phase: number } | null = null;
  for (const [kw, phase] of list) {
    const m = new RegExp(`(?<![\\p{L}\\p{N}])${kw}`, 'u').exec(text);
    if (m && (!best || m.index < best.at)) best = { at: m.index, phase };
  }
  return best ? best.phase : null;
}

// Free-form `phase:` text of state.md → index into PHASES, 'cancelled', or null (unknown).
export function phaseFromState(raw: string | null | undefined): number | 'cancelled' | null {
  if (typeof raw !== 'string') return null;
  const text = raw.slice(0, VALUE_MAX).toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  if (!text) return null;
  if (CANCELLED.some((w) => new RegExp(`(?<![\\p{L}\\p{N}])${w}`, 'u').test(text))) return 'cancelled';
  const phrase = firstHit(text, PHRASES);
  if (phrase != null) return phrase;
  const n = text.match(/(?<![\p{L}\p{N}])(?:phase|фаза)\s*(\d+)(?![\p{N}])/u);
  if (n && Number(n[1]) < SKILL_PHASE.length) return SKILL_PHASE[Number(n[1])];
  return firstHit(text, WORDS) ?? firstHit(text, TERMINAL);
}

const cellsOf = (line: string): string[] | null => {
  const t = line.trim();
  if (!t.startsWith('|')) return null;
  const cells = t.replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
  return cells;
};
const isSeparator = (cells: string[]) => cells.every((c) => /^:?-{2,}:?$/.test(c));
const dash = (c: string | undefined) => { const v = (c ?? '').trim(); return /^[—–-]$/.test(v) ? '' : v.slice(0, VALUE_MAX); };

// staffing.md: the table with Role/Profile/Level/Count/Why (+ optional Task) header cells,
// columns mapped by header name.
export function parseStaffing(md: string | null | undefined): TeamStaffRow[] {
  const lines = (md ?? '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const head = cellsOf(lines[i]);
    if (!head) continue;
    const names = head.map((c) => c.replace(/[*_`]/g, '').trim().toLowerCase());
    const col = (n: string) => names.indexOf(n);
    if (col('role') < 0 || col('profile') < 0 || col('level') < 0) continue;
    const rows: TeamStaffRow[] = [];
    for (let j = i + 1; j < lines.length && rows.length < 50; j++) {
      const cells = cellsOf(lines[j]);
      if (!cells) break;
      if (isSeparator(cells)) continue;
      const get = (n: string) => (col(n) >= 0 ? dash(cells[col(n)]) : '');
      if (!get('role')) continue;
      rows.push({
        role: get('role'), profile: get('profile'), level: get('level'), count: get('count'), why: get('why'),
        task: col('task') >= 0 ? get('task') || null : null,
      });
    }
    return rows;
  }
  return [];
}

// Top-level bullets (`- `, `* `, `1. `) outside code fences.
export function countPoints(md: string | null | undefined): number {
  let n = 0, fence = false;
  for (const line of (md ?? '').split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; continue; }
    if (!fence && /^(?:[-*]|\d+\.)\s+\S/.test(line)) n++;
  }
  return n;
}

// A placeholder cell from the template: "<concern / suggestion>", "accepted: <what changed>".
const placeholder = (c: string) => /^(?:(?:accepted|rejected)\s*:\s*)?<[^<>]*>$/i.test(c.trim());

// The table under `## Discussion log` in plan.md → decision counts; no section → null.
export function parseDiscussionLog(planMd: string | null | undefined): { accepted: number; rejected: number; open: number } | null {
  const lines = (planMd ?? '').split(/\r?\n/);
  const start = lines.findIndex((l) => /^##\s+discussion log\b/i.test(l.trim()));
  if (start < 0) return null;
  const out = { accepted: 0, rejected: 0, open: 0 };
  let decision: number | null = null; // column index, from the header (the first table row)
  for (let i = start + 1; i < lines.length; i++) {
    if (/^##\s/.test(lines[i])) break;
    const cells = cellsOf(lines[i]);
    if (!cells || isSeparator(cells)) continue;
    if (decision == null) {
      const names = cells.map((c) => c.replace(/[*_`]/g, '').trim().toLowerCase());
      decision = Math.max(names.indexOf('decision'), names.indexOf('решение'));
      if (decision < 0) decision = cells.length - 1;
      continue;
    }
    if (cells.some(placeholder)) continue;
    const d = (cells[decision] ?? cells[cells.length - 1] ?? '').toLowerCase();
    const acc = d.search(/(?<![\p{L}])(?:accepted|принят)/u);
    const rej = d.search(/(?<![\p{L}])(?:rejected|отклон)/u);
    if (acc >= 0 && (rej < 0 || acc < rej)) out.accepted++;
    else if (rej >= 0) out.rejected++;
    else out.open++;
  }
  return out;
}

const PROFILE_TOKEN = /^[\p{L}\p{N}][\p{L}\p{N}._+-]{0,39}$/u;
const MODE_PHRASE = /(?<![\p{L}-])(?:`?(design-qa|discussion|design)`?\s+mode\b|mode\s*:\s*`?(design-qa|discussion|design)\b)/iu;

// `## Your profile` block of a subagent prompt → profile/level/mode. Designers get their mode
// from the prompt text even without a block.
export function parseProfile(prompt: string | null | undefined, role?: string | null): { profile: string | null; level: 'senior' | 'middle' | null; mode: AgentMode | null } {
  const out: { profile: string | null; level: 'senior' | 'middle' | null; mode: AgentMode | null } = { profile: null, level: null, mode: null };
  const text = typeof prompt === 'string' ? prompt : '';
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^##\s+your profile\b/i.test(l.trim()));
  if (start >= 0) {
    for (let i = start + 1; i < lines.length; i++) {
      const line = lines[i];
      if (/^##\s/.test(line)) break;
      const level = line.match(/\blevel\s*:\s*\**\s*(senior|middle)\b/i);
      if (level) { out.level ??= level[1].toLowerCase() as 'senior' | 'middle'; continue; }
      if (/(?<![\p{L}-])discussion-mode\b/iu.test(line)) { out.mode = 'discussion'; continue; }
      const h = line.match(/^###\s+(.+)$/);
      if (h && out.profile == null) {
        const token = h[1].replace(/[*`]/g, '').trim().split(/ — | - |\(|,|\s/)[0]?.trim() ?? '';
        if (PROFILE_TOKEN.test(token)) out.profile = token;
      }
    }
  }
  if (role === 'designer' && !out.mode) {
    const m = text.match(MODE_PHRASE);
    const mode = (m?.[1] ?? m?.[2])?.toLowerCase();
    if (mode) out.mode = mode as AgentMode;
    else if (/(?<![\p{L}-])design-qa\b/iu.test(text)) out.mode = 'design-qa';
  }
  return out;
}
