// git service on a throwaway repository (Node runs the .ts directly via type stripping).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as git from '../electron/services/git.ts';

const sh = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' } });
const trashed = [];
const trash = async (p) => { trashed.push(p); fs.rmSync(p); };

function repo() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ccs-git-')));
  sh(dir, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\ntwo\n');
  fs.writeFileSync(path.join(dir, 'gone.txt'), 'bye\n');
  sh(dir, 'add', '-A'); sh(dir, 'commit', '-qm', 'init');
  return dir;
}

test('changes, diff, revert, commit', async () => {
  const dir = repo();
  process.env.GIT_AUTHOR_NAME = 't'; process.env.GIT_AUTHOR_EMAIL = 't@example.invalid';
  process.env.GIT_COMMITTER_NAME = 't'; process.env.GIT_COMMITTER_EMAIL = 't@example.invalid';
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\nTWO\nthree\n');
  fs.rmSync(path.join(dir, 'gone.txt'));
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'new.ts'), 'x\ny\n');

  const c = await git.changes(path.join(dir, 'src')); // from a subfolder too
  assert.equal(c.isRepo, true);
  assert.equal(c.branch, 'main');
  assert.deepEqual(c.files.map((f) => [f.path, f.status, f.added, f.removed]),
    [['a.txt', 'modified', 2, 1], ['gone.txt', 'deleted', 0, 1], ['src/new.ts', 'new', 2, 0]]);
  assert.equal(c.worktree, null);

  const d = await git.fileDiff(dir, c.files[0]);
  assert.match(d, /^-two$/m); assert.match(d, /^\+TWO$/m);
  assert.match(await git.fileDiff(dir, c.files[2]), /^\+x$/m);

  await git.revertFile(dir, c.files[1], trash); // deleted → restored
  await git.revertFile(dir, c.files[2], trash); // new → trash
  assert.equal(fs.readFileSync(path.join(dir, 'gone.txt'), 'utf8'), 'bye\n');
  assert.deepEqual(trashed, [path.join(dir, 'src', 'new.ts')]);
  assert.deepEqual((await git.changes(dir)).files.map((f) => f.path), ['a.txt']);

  await assert.rejects(git.commitAll(dir, '  '), /сообщение/);
  await git.commitAll(dir, 'change a');
  assert.equal((await git.changes(dir)).files.length, 0);
  assert.match(sh(dir, 'log', '-1', '--format=%s'), /change a/);

  const notRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'ccs-nogit-'));
  assert.equal((await git.changes(notRepo)).isRepo, false);
});

test('worktree: refuse while dirty, merge, remove', async () => {
  const dir = repo();
  const wt = path.join(path.dirname(dir), path.basename(dir) + '-wt');
  sh(dir, 'worktree', 'add', '-q', '-b', 'feat', wt);
  fs.writeFileSync(path.join(wt, 'feat.txt'), 'feature\n');

  const c = await git.changes(wt);
  assert.deepEqual(c.worktree, { mainPath: dir, branch: 'feat', baseBranch: 'main' });
  await assert.rejects(git.mergeWorktree(wt), /незакоммиченные/);
  await assert.rejects(git.removeWorktree(wt), /незакоммиченные/);

  await git.commitAll(wt, 'add feature');
  assert.match(await git.mergeWorktree(wt), /feat.*main/);
  assert.ok(fs.existsSync(path.join(dir, 'feat.txt')), 'merged into main');
  assert.equal(await git.removeWorktree(wt), dir);
  assert.ok(!fs.existsSync(wt));
  assert.match(sh(dir, 'branch', '--list', 'feat'), /feat/, 'branch is kept');
});
