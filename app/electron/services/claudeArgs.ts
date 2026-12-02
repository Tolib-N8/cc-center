// CLI flags for a tab's `claude` process and the `--agent team-lead` checks. Pure: no Electron,
// no app state, so the node test runner can import it directly.
import fs from 'node:fs';
import path from 'node:path';
import type { LeadAgentStatus } from '../shared';

export const LEAD_AGENT = 'team-lead';

// The only agent a tab may run as. Anything else (paths, other names, injected text) is dropped.
export const isAllowedAgent = (x: unknown): x is string => x === LEAD_AGENT;

export interface ClaudeArgsInput {
  agent: string | null | undefined;
  model: string;
  effort: string;
  permissionMode: string;
  appendSystemPrompt: string;
  worktree?: string | null;  // null/undefined = no worktree, '' = auto-named
  resume?: string | null;
  prompt?: string | null;
}

// argv for `claude` (spawned without a shell). The order of the flags is the one tabs.ts always used.
export function buildArgs(o: ClaudeArgsInput): string[] {
  const a: string[] = [];
  if (isAllowedAgent(o.agent)) a.push('--agent', o.agent);
  if (o.model) a.push('--model', o.model);
  if (o.effort) a.push('--effort', o.effort);
  if (o.permissionMode) a.push('--permission-mode', o.permissionMode);
  if (o.appendSystemPrompt) a.push('--append-system-prompt', o.appendSystemPrompt);
  if (o.worktree != null) { a.push('--worktree'); if (o.worktree) a.push(o.worktree); }
  if (o.resume) a.push('--resume', o.resume);
  if (o.prompt) a.push(o.prompt);
  return a;
}

// A new tab's model. Agent tabs leave it empty so the agent's own `model:` wins; only a model the
// user picks later in the tab toolbar is passed as `--model` (user decision, checkpoint 1).
export function initialModel(agent: string | null | undefined, presetModel: string): string {
  return isAllowedAgent(agent) ? '' : presetModel;
}

function isFile(p: string): boolean {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}
function real(p: string): string {
  try { return fs.realpathSync(p); } catch { return path.resolve(p); }
}

// ---------- project agents named team-lead ----------

// Claude Code resolves `--agent` by the frontmatter `name:`, not by the file name, and it follows
// symlinks. So every agent file of a project `.claude/agents` (subfolders too) is checked, and the
// check fails closed: anything it cannot see completely counts as an override.
// - A file blocks when its name is team-lead.md or its first AGENT_SCAN_BYTES contain `team-lead`
//   anywhere (case-insensitive; YAML hex escapes and `\`-newline continuations decoded too). No
//   YAML parsing: block scalars, quotes, tags, flow mappings and duplicate keys all still match.
// - Symlinked files are resolved (realpath) and read like regular files: opened with O_NOFOLLOW and
//   the fd checked against the stat of the link target.
// - Refused outright (the path is returned): a symlinked directory, a dangling or unreadable entry,
//   a directory deeper than AGENT_SCAN_DEPTH, a file larger than AGENT_SCAN_BYTES whose frontmatter
//   does not close within them, and more than AGENT_SCAN_FILES agent files or AGENT_SCAN_ENTRIES
//   directory entries in all (the agents dir is returned).
export const AGENT_SCAN_FILES = 50;
export const AGENT_SCAN_ENTRIES = 500;
export const AGENT_SCAN_BYTES = 64 * 1024;
export const AGENT_SCAN_DEPTH = 3;

const LEAD_TEXT = /team-lead/i;
// YAML double-quoted escapes (\x2d, \u002d, \U0000002d) and escaped line breaks, so an escaped
// name is matched too. Applied to a copy; the raw text is matched as well.
function unescapeYaml(text: string): string {
  return text
    .replace(/\\\r?\n[ \t]*/g, '')
    .replace(/\\(?:x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8}))/g, (m, a, b, c) => {
      const cp = parseInt(a ?? b ?? c, 16);
      return cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    });
}
export const mentionsLead = (text: string): boolean => LEAD_TEXT.test(text) || LEAD_TEXT.test(unescapeYaml(text));

// The frontmatter (if any) is closed within `head`: starts with `---` and a later `---` line.
function frontmatterClosed(head: string): boolean {
  const lines = head.replace(/^\uFEFF/, '').split(/\r?\n/);
  if (lines[0]?.trim() !== '---') return false;
  return lines.slice(1, -1).some((l) => l.trim() === '---');
}

type Head = { text: string; complete: boolean };

// The first AGENT_SCAN_BYTES of `file` (already resolved, no symlink), or null when it cannot be
// read or is not the file `st` describes. complete = the whole file was read.
function readHead(file: string, st: fs.Stats): Head | null {
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const f = fs.fstatSync(fd);
    if (!f.isFile() || f.ino !== st.ino || f.dev !== st.dev) return null;
    const buf = Buffer.alloc(Math.min(f.size, AGENT_SCAN_BYTES));
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    return { text: buf.subarray(0, n).toString('utf8'), complete: f.size <= AGENT_SCAN_BYTES };
  } catch {
    return null;
  } finally {
    if (fd !== null) try { fs.closeSync(fd); } catch {}
  }
}

// The first agent file under `agentsDir` that is or may be a team-lead (skipping `skipReal`, the
// user's own file, by realpath), or the path the scan had to refuse; null = nothing found. A
// missing agents dir (or a file in its place) is not an override.
export function findLeadByName(agentsDir: string, skipReal: string | null = null): string | null {
  let count = 0, entries = 0;
  const walk = (dir: string, depth: number): string | null => {
    let names: string[];
    try { names = fs.readdirSync(dir).sort(); } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      return depth === 0 && (code === 'ENOENT' || code === 'ENOTDIR') ? null : dir;
    }
    for (const n of names) {
      if (++entries > AGENT_SCAN_ENTRIES) return agentsDir;
      const p = path.join(dir, n);
      let st: fs.Stats;
      let file = p;
      try {
        st = fs.lstatSync(p);
        if (st.isSymbolicLink()) {
          file = fs.realpathSync(p);
          st = fs.statSync(file);
          if (st.isDirectory()) return p; // a linked folder: refused, not followed
        }
      } catch { return p; } // unreadable or dangling
      if (st.isDirectory()) {
        if (depth >= AGENT_SCAN_DEPTH) return p;
        const hit = walk(p, depth + 1);
        if (hit) return hit;
        continue;
      }
      if (!st.isFile() || !n.toLowerCase().endsWith('.md')) continue;
      if (++count > AGENT_SCAN_FILES) return agentsDir;
      if (skipReal && real(p) === skipReal) continue;
      if (n.toLowerCase() === `${LEAD_AGENT}.md`) return p;
      const head = readHead(file, st);
      if (!head || mentionsLead(head.text)) return p;
      if (!head.complete && !frontmatterClosed(head.text)) return p;
    }
    return null;
  };
  return walk(agentsDir, 0);
}

// available: the user's own team-lead.md exists where the spawned claude looks for it (same env).
// projectFile: a project-level agent that would replace the user's one (the closest to the cwd wins
// in Claude Code): `.claude/agents/team-lead.md`, or any agent file there named `team-lead` in its
// frontmatter. Found walking up from cwd; the walk stops before home and `/`. The user's own agents
// dir (CLAUDE_CONFIG_DIR inside the project tree) is not an override.
export function leadAgentStatus(cwd: string, env: NodeJS.ProcessEnv, home: string): LeadAgentStatus {
  const configDir = env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
  const userDir = path.resolve(configDir, 'agents');
  const userFile = path.join(userDir, `${LEAD_AGENT}.md`);
  const available = isFile(userFile);
  const userReal = available ? real(userFile) : null;
  const userDirReal = real(userDir);
  const stop = path.resolve(home);
  let projectFile: string | null = null;
  let dir = path.resolve(cwd);
  while (dir !== stop && path.dirname(dir) !== dir) {
    const agents = path.join(dir, '.claude', 'agents');
    const f = path.join(agents, `${LEAD_AGENT}.md`);
    if (isFile(f) && real(f) !== userReal) { projectFile = f; break; }
    if (real(agents) !== userDirReal) {
      const byName = findLeadByName(agents, userReal);
      if (byName) { projectFile = byName; break; }
    }
    dir = path.dirname(dir);
  }
  return { available, projectFile };
}
