// Git view of a tab's working folder: what the agent changed, diffs, revert/commit,
// and finishing a worktree. Every call uses execFile with an argument array (no shell).
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import type { GitChanges, GitFile } from '../shared';

interface Out { stdout: string; stderr: string; code: number }

function git(cwd: string, args: string[], okCodes = [0]): Promise<Out> {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0' } },
      (err, stdout, stderr) => {
        const code = err ? (typeof (err as any).code === 'number' ? (err as any).code : 1) : 0;
        if (okCodes.includes(code)) resolve({ stdout, stderr, code });
        else reject(new Error((stderr || err?.message || 'git failed').trim().split('\n').slice(-3).join('\n')));
      });
  });
}

const lineCount = (file: string) => {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > 2 * 1024 * 1024) return 0;
    const buf = fs.readFileSync(file);
    if (buf.includes(0)) return 0; // binary
    return buf.toString('utf8').split('\n').length - (buf.at(-1) === 10 ? 1 : 0);
  } catch { return 0; }
};

async function root(cwd: string): Promise<string | null> {
  try { return (await git(cwd, ['rev-parse', '--show-toplevel'])).stdout.trim(); } catch { return null; }
}

async function worktrees(dir: string) {
  const out = (await git(dir, ['worktree', 'list', '--porcelain'])).stdout;
  return out.split('\n\n').filter(Boolean).map((block) => {
    const get = (k: string) => block.split('\n').find((l) => l.startsWith(k + ' '))?.slice(k.length + 1) ?? null;
    return { path: get('worktree')!, branch: get('branch')?.replace(/^refs\/heads\//, '') ?? null };
  });
}

export async function changes(cwd: string): Promise<GitChanges> {
  const dir = fs.existsSync(cwd) ? await root(cwd) : null;
  if (!dir) return { isRepo: false, root: null, branch: null, files: [], worktree: null };
  const [branchOut, statusOut, numOut, wts] = await Promise.all([
    git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => ({ stdout: '' })),
    git(dir, ['status', '--porcelain=v1', '-z', '--untracked-files=all']),
    git(dir, ['diff', '--numstat', '-z', 'HEAD']).catch(() => ({ stdout: '' })), // no commits yet → no numbers
    worktrees(dir).catch(() => []),
  ]);
  // numstat -z: "added\tremoved\tpath\0" or for renames "added\tremoved\t\0old\0new\0"
  const nums = new Map<string, [number, number]>();
  const parts = numOut.stdout.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const m = parts[i].match(/^(\d+|-)\t(\d+|-)\t(.*)$/);
    if (!m) continue;
    const n: [number, number] = [m[1] === '-' ? 0 : +m[1], m[2] === '-' ? 0 : +m[2]];
    if (m[3]) nums.set(m[3], n); else { nums.set(parts[i + 2], n); i += 2; }
  }
  const files: GitFile[] = [];
  const st = statusOut.stdout.split('\0');
  for (let i = 0; i < st.length; i++) {
    const e = st[i];
    if (e.length < 4) continue;
    const xy = e.slice(0, 2), p = e.slice(3);
    let from: string | null = null;
    if (xy[0] === 'R' || xy[0] === 'C') { from = st[i + 1]; i++; }
    const untracked = xy === '??';
    const [added, removed] = untracked ? [lineCount(path.join(dir, p)), 0] : nums.get(p) ?? [0, 0];
    const status: GitFile['status'] = untracked ? 'new' : xy.includes('D') ? 'deleted' : xy.includes('A') ? 'added' : from ? 'renamed' : 'modified';
    files.push({ path: p, from, status, xy, added, removed });
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  const main = wts[0];
  const here = wts.find((w) => path.resolve(w.path) === path.resolve(dir));
  return {
    isRepo: true, root: dir, branch: branchOut.stdout.trim() || null, files,
    worktree: main && here && path.resolve(main.path) !== path.resolve(dir)
      ? { mainPath: main.path, branch: here.branch, baseBranch: main.branch }
      : null,
  };
}

export async function fileDiff(dir: string, f: GitFile): Promise<string> {
  const out = f.status === 'new'
    ? await git(dir, ['diff', '--no-index', '--no-color', '--', '/dev/null', f.path], [0, 1])
    : await git(dir, ['diff', '--no-color', '-M', 'HEAD', '--', ...(f.from ? [f.from] : []), f.path]);
  const text = out.stdout;
  return text.length > 400_000 ? text.slice(0, 400_000) + '\n… дифф обрезан …\n' : text;
}

type Trash = (absPath: string) => Promise<void>;

// Put a file back as it is in HEAD. New files go to the Trash (the app passes
// shell.trashItem), never rm.
export async function revertFile(dir: string, f: GitFile, trash: Trash) {
  if (f.status === 'new') { await trash(path.join(dir, f.path)); return; }
  if (f.status === 'added') {
    await git(dir, ['rm', '--cached', '-q', '--', f.path]);
    if (fs.existsSync(path.join(dir, f.path))) await trash(path.join(dir, f.path));
    return;
  }
  if (f.from) {
    await git(dir, ['restore', '--source=HEAD', '--staged', '--worktree', '--', f.from]);
    await git(dir, ['rm', '--cached', '-q', '--ignore-unmatch', '--', f.path]);
    if (fs.existsSync(path.join(dir, f.path))) await trash(path.join(dir, f.path));
    return;
  }
  await git(dir, ['restore', '--source=HEAD', '--staged', '--worktree', '--', f.path]);
}

export async function commitAll(dir: string, message: string) {
  if (!message.trim()) throw new Error('Напиши сообщение коммита');
  await git(dir, ['add', '-A']);
  const out = await git(dir, ['commit', '-q', '-m', message.trim()]);
  return out.stdout.trim();
}

const dirty = async (dir: string) => (await git(dir, ['status', '--porcelain'])).stdout.trim().length > 0;

// Merge the worktree's branch into the branch checked out in the main worktree.
export async function mergeWorktree(dir: string) {
  const c = await changes(dir);
  if (!c.worktree?.branch) throw new Error('Эта папка не отдельный worktree');
  if (c.files.length) throw new Error('В worktree есть незакоммиченные изменения. Сначала закоммить их.');
  if (await dirty(c.worktree.mainPath)) throw new Error(`В основной папке (${c.worktree.baseBranch ?? 'main'}) есть незакоммиченные изменения.`);
  try {
    await git(c.worktree.mainPath, ['merge', '--no-ff', '--no-edit', c.worktree.branch]);
  } catch (e) {
    await git(c.worktree.mainPath, ['merge', '--abort']).catch(() => {});
    throw new Error(`Не получилось влить без конфликтов, слияние отменено. ${(e as Error).message}`);
  }
  return `«${c.worktree.branch}» влита в «${c.worktree.baseBranch ?? 'основную ветку'}»`;
}

// Remove the worktree folder (the branch stays). Refuses with uncommitted work.
export async function removeWorktree(dir: string) {
  const c = await changes(dir);
  if (!c.worktree) throw new Error('Эта папка не отдельный worktree');
  if (c.files.length) throw new Error('В worktree есть незакоммиченные изменения. Закоммить или откати их.');
  await git(c.worktree.mainPath, ['worktree', 'remove', dir]);
  return c.worktree.mainPath;
}
