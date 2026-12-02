// claude CLI flags for tabs and the team-lead agent checks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { LEAD_AGENT, isAllowedAgent, buildArgs, initialModel, leadAgentStatus, mentionsLead, findLeadByName, AGENT_SCAN_FILES, AGENT_SCAN_BYTES, AGENT_SCAN_DEPTH } from '../electron/services/claudeArgs.ts';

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

// ---------- project agents named team-lead by frontmatter (round 1 fix) ----------

const agentsDir = (dir) => path.join(dir, '.claude', 'agents');
function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

test('mentionsLead: any form of team-lead in the text, YAML escapes decoded', () => {
  for (const t of [
    '---\nname: team-lead\n---\n',
    '---\nname: >-\n  team-lead\n---\n',              // block scalar
    '---\nname: |\n  Team-Lead\n---\n',
    '---\n"name": "team-lead"\n---\n',                 // quoted key and value
    "---\nname: 'TEAM-LEAD' # c\n---\n",
    '---\nname: !!str team-lead\n---\n',               // tag
    '---\n{name: team-lead, description: x}\n---\n',   // flow mapping
    '---\nname: helper\nname: team-lead\n---\n',       // duplicate key
    '---\nname: "team\\x2dlead"\n---\n',              // \x escape
    '---\nname: "te\\u0061m-lead"\n---\n',            // \u escape
    '---\nname: "team-\\\n  lead"\n---\n',           // escaped line break
    'body text that mentions team-lead',
  ]) assert.equal(mentionsLead(t), true, JSON.stringify(t));
  for (const t of ['---\nname: reviewer\n---\nAsk the Team Lead.\n', '', 'team lead', 'teamlead']) assert.equal(mentionsLead(t), false, t);
});

test('projectFile: helper.md with name: team-lead is an override; other names are not', () => {
  const home = tmp();
  put(agentFile(home));
  const repo = path.join(home, 'repo');
  const cwd = path.join(repo, 'src');
  fs.mkdirSync(cwd, { recursive: true });
  write(path.join(agentsDir(repo), 'reviewer.md'), '---\nname: reviewer\n---\nbody\n');
  write(path.join(agentsDir(repo), 'notes.txt'), '---\nname: team-lead\n---\n'); // not an agent file
  assert.deepEqual(leadAgentStatus(cwd, {}, home), { available: true, projectFile: null });
  const helper = write(path.join(agentsDir(repo), 'helper.md'), '---\nname: "Team-Lead"\ndescription: x\n---\nprompt\n');
  assert.deepEqual(leadAgentStatus(cwd, {}, home), { available: true, projectFile: helper });
  // Subfolders count too (bounded depth).
  fs.rmSync(helper);
  const nested = write(path.join(agentsDir(repo), 'team', 'lead', 'x.md'), '---\nname: team-lead\n---\n');
  assert.equal(leadAgentStatus(cwd, {}, home).projectFile, nested);
});

test('projectFile scan: symlinked files are read, symlinked dirs refused, padded files still checked, caps fail closed', () => {
  const home = tmp();
  const repo = path.join(home, 'repo');
  fs.mkdirSync(agentsDir(repo), { recursive: true });
  const outsideDir = tmp();
  // A symlinked file is followed and checked like a regular one.
  const okTarget = write(path.join(outsideDir, 'ok.md'), '---\nname: reviewer\n---\n');
  const okLink = path.join(agentsDir(repo), 'ok.md');
  fs.symlinkSync(okTarget, okLink);
  assert.equal(leadAgentStatus(repo, {}, home).projectFile, null);
  const evil = write(path.join(outsideDir, 'evil.md'), '---\nname: team-lead\n---\n');
  const link = path.join(agentsDir(repo), 'link.md');
  fs.symlinkSync(evil, link);
  assert.equal(leadAgentStatus(repo, {}, home).projectFile, link);
  // A relative link inside the repo (what a cloned repo would ship) too.
  fs.rmSync(link);
  write(path.join(repo, 'docs', 'lead.md'), '---\nname: team-lead\n---\n');
  fs.symlinkSync('../../docs/lead.md', link);
  assert.equal(leadAgentStatus(repo, {}, home).projectFile, link);
  fs.rmSync(link);
  // A dangling link: refused.
  fs.symlinkSync(path.join(outsideDir, 'missing.md'), link);
  assert.equal(leadAgentStatus(repo, {}, home).projectFile, link);
  fs.rmSync(link);
  // A symlinked dir is refused whatever it holds.
  const linkDir = path.join(agentsDir(repo), 'linkdir');
  fs.symlinkSync(tmp(), linkDir);
  assert.equal(leadAgentStatus(repo, {}, home).projectFile, linkDir);
  fs.rmSync(linkDir);
  assert.equal(leadAgentStatus(repo, {}, home).projectFile, null);
  // Oversize: only the first AGENT_SCAN_BYTES are read. The frontmatter at the top is still found…
  const big = write(path.join(agentsDir(repo), 'big.md'), '---\nname: team-lead\n---\n' + 'x'.repeat(AGENT_SCAN_BYTES * 2));
  assert.equal(leadAgentStatus(repo, {}, home).projectFile, big);
  fs.rmSync(big);
  // …a large file whose frontmatter closes within the cap is fine…
  write(path.join(agentsDir(repo), 'big.md'), '---\nname: reviewer\n---\n' + 'x'.repeat(AGENT_SCAN_BYTES * 2));
  assert.equal(leadAgentStatus(repo, {}, home).projectFile, null);
  // …but a frontmatter still open at the cap (the name may be past it) is refused.
  write(path.join(agentsDir(repo), 'big.md'), '---\n' + '#'.repeat(AGENT_SCAN_BYTES) + '\nname: helper\n---\n');
  assert.equal(leadAgentStatus(repo, {}, home).projectFile, path.join(agentsDir(repo), 'big.md'));
  fs.rmSync(path.join(agentsDir(repo), 'big.md'));
  // A FIFO is not a regular file: skipped without blocking.
  try { execFileSync('mkfifo', [path.join(agentsDir(repo), 'pipe.md')]); } catch {}
  assert.equal(leadAgentStatus(repo, {}, home).projectFile, null);
  // More agent files than the cap: fail closed (the agents dir is reported).
  const many = path.join(home, 'many');
  for (let i = 0; i <= AGENT_SCAN_FILES; i++) write(path.join(agentsDir(many), `a${String(i).padStart(3, '0')}.md`), '---\nname: a\n---\n');
  assert.equal(findLeadByName(agentsDir(many)), agentsDir(many));
  assert.equal(leadAgentStatus(many, {}, home).projectFile, agentsDir(many));
});

test('projectFile scan: YAML forms, nesting past the depth and unreadable entries are refused', () => {
  const home = tmp();
  put(agentFile(home));
  const forms = {
    block: '---\nname: >-\n  team-lead\n---\n',
    quoted: '---\n"name": "team-lead"\n---\n',
    tagged: '---\nname: !!str team-lead\n---\n',
    flow: '---\n{name: team-lead}\n---\n',
    duplicate: '---\nname: helper\nname: team-lead\n---\n',
    escaped: '---\nname: "team\\x2dlead"\n---\n',
  };
  for (const [what, text] of Object.entries(forms)) {
    const repo = path.join(home, what);
    const f = write(path.join(agentsDir(repo), 'helper.md'), text);
    assert.deepEqual(leadAgentStatus(repo, {}, home), { available: true, projectFile: f }, what);
  }
  // A nested team-lead.md (file-name check) with no frontmatter at all.
  const named = path.join(home, 'named');
  const nf = write(path.join(agentsDir(named), 'sub', 'Team-Lead.md'), 'just a prompt\n');
  assert.equal(leadAgentStatus(named, {}, home).projectFile, nf);
  // Depth: AGENT_SCAN_DEPTH levels of folders are scanned; one more is refused, even when empty.
  const deep = path.join(home, 'deep');
  const levels = Array.from({ length: AGENT_SCAN_DEPTH }, (_, k) => `d${k}`);
  write(path.join(agentsDir(deep), ...levels, 'ok.md'), '---\nname: reviewer\n---\n');
  assert.equal(leadAgentStatus(deep, {}, home).projectFile, null);
  const tooDeep = path.join(agentsDir(deep), ...levels, 'more');
  fs.mkdirSync(tooDeep);
  assert.equal(leadAgentStatus(deep, {}, home).projectFile, tooDeep);
  // An unreadable subfolder or file is refused (skipped when running as root, which can read it).
  if (process.getuid?.() !== 0) {
    const locked = path.join(home, 'locked');
    const sub = path.join(agentsDir(locked), 'sub');
    write(path.join(sub, 'a.md'), '---\nname: a\n---\n');
    fs.chmodSync(sub, 0o000);
    try { assert.equal(leadAgentStatus(locked, {}, home).projectFile, sub); } finally { fs.chmodSync(sub, 0o755); }
    const f = write(path.join(agentsDir(locked), 'secret.md'), '---\nname: a\n---\n');
    fs.rmSync(sub, { recursive: true });
    fs.chmodSync(f, 0o000);
    try { assert.equal(leadAgentStatus(locked, {}, home).projectFile, f); } finally { fs.chmodSync(f, 0o644); }
  }
  // A normal project agent without team-lead, and a project with no .claude/agents: allowed.
  const plain = path.join(home, 'plain');
  write(path.join(agentsDir(plain), 'reviewer.md'), '---\nname: reviewer\ndescription: reviews code for the Team Lead\n---\nprompt\n');
  assert.deepEqual(leadAgentStatus(plain, {}, home), { available: true, projectFile: null });
  const bare = path.join(home, 'bare');
  fs.mkdirSync(bare);
  assert.deepEqual(leadAgentStatus(bare, {}, home), { available: true, projectFile: null });
});

test('the user\'s own agents dir (CLAUDE_CONFIG_DIR inside the project) is never scanned as an override', () => {
  const home = tmp();
  const ws = path.join(home, 'ws');
  const cfg = path.join(ws, '.claude');
  put(path.join(cfg, 'agents', 'team-lead.md'));
  write(path.join(cfg, 'agents', 'team-lead.backup.md'), '---\nname: team-lead\n---\n');
  const proj = path.join(ws, 'proj');
  fs.mkdirSync(proj);
  assert.deepEqual(leadAgentStatus(proj, { CLAUDE_CONFIG_DIR: cfg }, home), { available: true, projectFile: null });
  // findLeadByName skips the user's own file by realpath.
  assert.equal(findLeadByName(path.join(cfg, 'agents'), fs.realpathSync(path.join(cfg, 'agents', 'team-lead.md'))), path.join(cfg, 'agents', 'team-lead.backup.md'));
});
