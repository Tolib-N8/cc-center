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

// available: the user's own team-lead.md exists where the spawned claude looks for it (same env).
// projectFile: a project-level team-lead.md that would replace the user's one (the closest to the
// cwd wins in Claude Code), found walking up from cwd; the walk stops before home and `/`.
export function leadAgentStatus(cwd: string, env: NodeJS.ProcessEnv, home: string): LeadAgentStatus {
  const configDir = env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
  const userFile = path.resolve(configDir, 'agents', `${LEAD_AGENT}.md`);
  const available = isFile(userFile);
  const userReal = available ? real(userFile) : null;
  const stop = path.resolve(home);
  let projectFile: string | null = null;
  let dir = path.resolve(cwd);
  while (dir !== stop && path.dirname(dir) !== dir) {
    const f = path.join(dir, '.claude', 'agents', `${LEAD_AGENT}.md`);
    // The user's own file (CLAUDE_CONFIG_DIR inside the project tree) is not an override.
    if (isFile(f) && real(f) !== userReal) { projectFile = f; break; }
    dir = path.dirname(dir);
  }
  return { available, projectFile };
}
