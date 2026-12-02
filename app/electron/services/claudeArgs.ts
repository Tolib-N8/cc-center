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

// Claude Code resolves `--agent` by the frontmatter `name:`, not by the file name, so every agent
// file of a project `.claude/agents` (subfolders too) is checked. Bounded and hardened like the
// /team workspace reads: regular files only (lstat; symlinks are not followed), opened with
// O_NOFOLLOW and the fd checked against the lstat, at most AGENT_SCAN_BYTES read per file (the
// frontmatter is at the top, so a padded file is still checked), at most AGENT_SCAN_FILES agent
// files and AGENT_SCAN_ENTRIES directory entries in all.
export const AGENT_SCAN_FILES = 50;
export const AGENT_SCAN_ENTRIES = 500;
export const AGENT_SCAN_BYTES = 64 * 1024;
const AGENT_SCAN_DEPTH = 3;

// The `name:` of a markdown agent's YAML frontmatter (key case-insensitive, any spacing, quoted or
// not), or null. Only the frontmatter block counts; an unclosed one runs to the end of the text.
export function frontmatterName(text: string): string | null {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  if (lines[0]?.trim() !== '---') return null;
  for (let k = 1; k < lines.length; k++) {
    const line = lines[k];
    if (line.trim() === '---') break;
    const m = /^\s*name\s*:\s*(.*?)\s*$/i.exec(line);
    if (!m) continue;
    let v = m[1];
    const q = /^(["'])(.*)\1(?:\s+#.*)?$/.exec(v);
    if (q) v = q[2];
    else v = v.replace(/\s+#.*$/, '');
    return v.trim();
  }
  return null;
}

const isLeadName = (name: string | null) => name !== null && name.toLowerCase() === LEAD_AGENT;

function readHead(file: string, st: fs.Stats): string | null {
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const f = fs.fstatSync(fd);
    if (!f.isFile() || f.ino !== st.ino || f.dev !== st.dev) return null;
    const buf = Buffer.alloc(Math.min(f.size, AGENT_SCAN_BYTES));
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    return buf.subarray(0, n).toString('utf8');
  } catch {
    return null;
  } finally {
    if (fd !== null) try { fs.closeSync(fd); } catch {}
  }
}

// An agent file under `agentsDir` whose frontmatter name is team-lead (skipping `skipReal`, the
// user's own file). Past the caps the scan fails closed: the dir itself is returned, so a folder
// padded with files cannot hide one.
export function findLeadByName(agentsDir: string, skipReal: string | null = null): string | null {
  let count = 0, entries = 0;
  const walk = (dir: string, depth: number): string | null => {
    let names: string[];
    try { names = fs.readdirSync(dir).sort(); } catch { return null; }
    for (const n of names) {
      if (++entries > AGENT_SCAN_ENTRIES) return agentsDir;
      const p = path.join(dir, n);
      let st: fs.Stats;
      try { st = fs.lstatSync(p); } catch { continue; }
      if (st.isDirectory()) {
        if (depth < AGENT_SCAN_DEPTH) { const hit = walk(p, depth + 1); if (hit) return hit; }
        continue;
      }
      if (!st.isFile() || !n.toLowerCase().endsWith('.md')) continue;
      if (++count > AGENT_SCAN_FILES) return agentsDir;
      if (skipReal && real(p) === skipReal) continue;
      if (isLeadName(frontmatterName(readHead(p, st) ?? ''))) return p;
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
