// claude CLI flags for tabs and the team-lead agent checks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LEAD_AGENT, isAllowedAgent, buildArgs, initialModel, leadAgentStatus } from '../electron/services/claudeArgs.ts';

const base = (over = {}) => ({ agent: null, model: '', effort: '', permissionMode: '', appendSystemPrompt: '', ...over });

test('buildArgs keeps the old flag order', () => {
  const full = base({ model: 'opus', effort: 'high', permissionMode: 'acceptEdits', appendSystemPrompt: 'be brief' });
  assert.deepEqual(buildArgs({ ...full, worktree: 'feat', prompt: 'hi' }), [
    '--model', 'opus', '--effort', 'high', '--permission-mode', 'acceptEdits', '--append-system-prompt', 'be brief',
    '--worktree', 'feat', 'hi',
  ]);
  assert.deepEqual(buildArgs({ ...full, resume: 'sess-1', prompt: 'go on' }), [
    '--model', 'opus', '--effort', 'high', '--permission-mode', 'acceptEdits', '--append-system-prompt', 'be brief',
    '--resume', 'sess-1', 'go on',
  ]);
  assert.deepEqual(buildArgs(base()), []);
  assert.deepEqual(buildArgs(base({ worktree: '' })), ['--worktree']);        // '' = auto-named
  assert.deepEqual(buildArgs(base({ worktree: null, resume: null, prompt: null })), []);
  assert.deepEqual(buildArgs(base({ prompt: '' })), []);
});

test('--agent team-lead comes first for new, resume and restart spawns', () => {
  const agent = base({ agent: 'team-lead', effort: 'high' });
  assert.deepEqual(buildArgs({ ...agent, worktree: null, prompt: 'task' }), ['--agent', 'team-lead', '--effort', 'high', 'task']);
  assert.deepEqual(buildArgs({ ...agent, resume: 'sess-1' }), ['--agent', 'team-lead', '--effort', 'high', '--resume', 'sess-1']);
  assert.deepEqual(buildArgs({ ...agent, resume: null, prompt: null }), ['--agent', 'team-lead', '--effort', 'high']);
  assert.equal(LEAD_AGENT, 'team-lead');
});

test('disallowed agent values are dropped', () => {
  for (const bad of ['team-lead; rm -rf ~', '../x', 'Explore', '', null, undefined, 'Team-Lead', ' team-lead', 42, {}]) {
    assert.equal(isAllowedAgent(bad), false, String(bad));
    const a = buildArgs(base({ agent: bad, model: 'sonnet' }));
    assert.ok(!a.includes('--agent'), String(bad));
    assert.deepEqual(a, ['--model', 'sonnet']);
  }
  assert.equal(isAllowedAgent('team-lead'), true);
});

test('agent tabs drop the preset model; an explicit toolbar model still passes --model', () => {
  // New agent tab from a preset with a model: the agent's own model wins.
  const model = initialModel('team-lead', 'opus');
  assert.equal(model, '');
  assert.deepEqual(buildArgs(base({ agent: 'team-lead', model, effort: 'high' })), ['--agent', 'team-lead', '--effort', 'high']);
  // The user picked a model in the tab toolbar later: it is passed.
  assert.deepEqual(buildArgs(base({ agent: 'team-lead', model: 'sonnet', resume: 's' })),
    ['--agent', 'team-lead', '--model', 'sonnet', '--resume', 's']);
  // Plain tabs keep the preset model.
  assert.equal(initialModel(null, 'opus'), 'opus');
  assert.equal(initialModel('Explore', 'opus'), 'opus');
});

// ---------- leadAgentStatus ----------

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ccs-lead-')));
function put(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '---\nname: team-lead\n---\n');
  return file;
}
const agentFile = (dir) => path.join(dir, '.claude', 'agents', 'team-lead.md');

test('available follows ~/.claude or CLAUDE_CONFIG_DIR', () => {
  const home = tmp();
  const proj = path.join(home, 'proj');
  fs.mkdirSync(proj);
  assert.deepEqual(leadAgentStatus(proj, {}, home), { available: false, projectFile: null });
  put(agentFile(home));
  assert.deepEqual(leadAgentStatus(proj, {}, home), { available: true, projectFile: null });
  // A config dir from the env replaces ~/.claude.
  const cfg = path.join(tmp(), 'cfg');
  assert.equal(leadAgentStatus(proj, { CLAUDE_CONFIG_DIR: cfg }, home).available, false);
  put(path.join(cfg, 'agents', 'team-lead.md'));
  assert.equal(leadAgentStatus(proj, { CLAUDE_CONFIG_DIR: cfg }, home).available, true);
  // A directory with that name is not the agent.
  const cfg2 = path.join(tmp(), 'cfg2');
  fs.mkdirSync(path.join(cfg2, 'agents', 'team-lead.md'), { recursive: true });
  assert.equal(leadAgentStatus(proj, { CLAUDE_CONFIG_DIR: cfg2 }, home).available, false);
});

test('projectFile: in the cwd, in a parent, and the walk stops at home', () => {
  const home = tmp();
  put(agentFile(home));
  const deep = path.join(home, 'work', 'repo', 'pkg', 'src');
  fs.mkdirSync(deep, { recursive: true });
  assert.equal(leadAgentStatus(deep, {}, home).projectFile, null);

  const inParent = put(agentFile(path.join(home, 'work', 'repo')));
  assert.deepEqual(leadAgentStatus(deep, {}, home), { available: true, projectFile: inParent });

  // The closest one wins.
  const inCwd = put(agentFile(deep));
  assert.equal(leadAgentStatus(deep, {}, home).projectFile, inCwd);
  assert.equal(leadAgentStatus(path.join(home, 'work', 'repo'), {}, home).projectFile, inParent);

  // home/.claude/agents is never a project file, even when it is not the user's config dir.
  const cfg = path.join(tmp(), 'cfg');
  const other = path.join(home, 'other');
  fs.mkdirSync(other);
  assert.deepEqual(leadAgentStatus(other, { CLAUDE_CONFIG_DIR: cfg }, home), { available: false, projectFile: null });
  assert.equal(leadAgentStatus(home, { CLAUDE_CONFIG_DIR: cfg }, home).projectFile, null);
});

test('the user file itself (CLAUDE_CONFIG_DIR inside the project tree) is not an override', () => {
  const home = tmp();
  const ws = path.join(home, 'ws');
  const cfg = path.join(ws, '.claude');
  put(path.join(cfg, 'agents', 'team-lead.md'));
  const proj = path.join(ws, 'proj');
  fs.mkdirSync(proj);
  assert.deepEqual(leadAgentStatus(proj, { CLAUDE_CONFIG_DIR: cfg }, home), { available: true, projectFile: null });
  // Without that env the same file is a project-level override.
  assert.equal(leadAgentStatus(proj, {}, home).projectFile, path.join(cfg, 'agents', 'team-lead.md'));
});
