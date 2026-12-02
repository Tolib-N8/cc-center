// .team workspace: hardened reads (symlinks, caps, magic bytes) and the markdown parsers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  safeTeamDir, readCapped, listFiles, parseState, phaseFromState, parseStaffing, countPoints, parseDiscussionLog,
  parseProfile, listDesignImages, designImagePath, readDesignImage,
} from '../electron/services/teamFiles.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ccs-teamfiles-'));
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46]);

// <root>/.team/<slug>/design with a valid png; returns paths.
function workspace(slug = 'run') {
  const root = tmp();
  fs.mkdirSync(path.join(root, '.team', slug, 'design'), { recursive: true });
  const team = safeTeamDir(root); // realpath (macOS tmp lives behind the /var symlink)
  const design = path.join(team, slug, 'design');
  fs.writeFileSync(path.join(design, 'ok.png'), PNG);
  return { root, team, design };
}

// This run's real state.md (copied verbatim).
const REAL_STATE = `task: Integrate the new team workflow (team-lead mode, designer, discussion, staffing, state.md) into CC Center and make a clear, good-looking macOS menu bar menu
slug: menubar-team-v2   phase: implementation (wave 1: T1, T2)
branch: team/menubar-team-v2   base: df786e9   original branch: main
hired: architect, designer, 2-3 dev (backend+frontend), reviewer, qa, security   last update: 2026-12-01
next step: wave 1 developers T1 (backend senior) + T2 (backend middle) in worktrees, then merge
`;

test('parseState: the real state.md of this run', () => {
  const s = parseState(REAL_STATE);
  assert.match(s.task, /^Integrate the new team workflow .* menu bar menu$/);
  assert.equal(s.slug, 'menubar-team-v2');
  assert.equal(s.phase, 'implementation (wave 1: T1, T2)');
  assert.equal(s.branch, 'team/menubar-team-v2');
  assert.equal(s.base, 'df786e9');
  assert.equal(s.originalBranch, 'main');
  assert.equal(s.hired, 'architect, designer, 2-3 dev (backend+frontend), reviewer, qa, security');
  assert.equal(s.updated, '2026-12-01');
  assert.equal(s.nextStep, 'wave 1 developers T1 (backend senior) + T2 (backend middle) in worktrees, then merge');
  assert.equal(phaseFromState(s.phase), 5);
});

test('parseState: markdown decorations, any case, missing keys', () => {
  const s = parseState('# State\n- **Phase:** Discussion\n* TASK: x\n**next step**: ask the user\n');
  assert.equal(s.phase, 'Discussion');
  assert.equal(s.task, 'x');
  assert.equal(s.nextStep, 'ask the user');
  assert.equal(s.branch, null);
  assert.equal(s.hired, null);
  assert.deepEqual(parseState(''), { task: null, slug: null, phase: null, branch: null, base: null, originalBranch: null, hired: null, nextStep: null, updated: null });
  assert.equal(parseState(null).phase, null);
});

test('phaseFromState: keyword table', () => {
  const table = [
    ['architecture', 1], ['discussion', 2], ['staffing', 0], ['Plan checkpoint', 3], ['design checkpoint', 4],
    ['implementation (wave 2)', 5], ['plan approved, starting implementation', 5], ['verification.', 6],
    ['fix loop round 2', 7], ['final checkpoint', 8], ['done', 9], ['Cancelled', 'cancelled'], ['Разработка', 5],
    ['phase 7', 6], ['xyz', null], ['', null], [null, null],
    // extra: SKILL numbering, Russian, checkpoint numbers, precedence
    ['Phase 0', 0], ['phase 1', 0], ['phase 2 — architecture draft', 1], ['phase 9', 8], ['phase 12', null],
    ['CHECKPOINT 1: plan', 3], ['checkpoint 2', 8], ['Согласование плана', 3], ['обсуждение', 2], ['найм', 0],
    ['Проверка', 6], ['исправления', 7], ['результат', 8], ['готово', 9], ['отменено', 'cancelled'], ['ABORTED', 'cancelled'],
    ['design', 4], ['implementation complete', 5], ['merged', 9], ['discussion done, plan checkpoint', 3],
    ['review, then fixes', 6], ['report', 8], ['setup', 0], ['plan draft', 1],
  ];
  for (const [input, want] of table) assert.equal(phaseFromState(input), want, `phaseFromState(${JSON.stringify(input)})`);
});

test('parseStaffing: columns by header name, with and without Task', () => {
  const withoutTask = `project: Medium   task: L
| Role       | Profile                 | Level  | Count | Why |
|------------|-------------------------|--------|-------|-----|
| architect  | —                       | senior | 1     | 3 layers |
| developer  | backend (Electron main) | middle | 1–2   | parsing |
(preliminary)`;
  assert.deepEqual(parseStaffing(withoutTask), [
    { role: 'architect', profile: '', level: 'senior', count: '1', why: '3 layers', task: null },
    { role: 'developer', profile: 'backend (Electron main)', level: 'middle', count: '1–2', why: 'parsing', task: null },
  ]);
  const withTask = `| Why | Task | Role | Level | Profile | Count |
|---|---|---|---|---|---|
| auth change | T2 | developer | senior | backend | 1 |
| review | - | reviewer | - | - | 1 |`;
  assert.deepEqual(parseStaffing(withTask), [
    { role: 'developer', profile: 'backend', level: 'senior', count: '1', why: 'auth change', task: 'T2' },
    { role: 'reviewer', profile: '', level: '', count: '1', why: 'review', task: null },
  ]);
  assert.deepEqual(parseStaffing('| a | b |\n|---|---|\n| 1 | 2 |'), []);
  assert.deepEqual(parseStaffing(null), []);
});

test('countPoints: top-level bullets outside code fences', () => {
  const md = '# Developer\n- agree: x\n  - nested, not counted\n* risk: y\n1. missing z\n12. another\n```\n- in a fence\n```\n---\n**bold** text\n-not a bullet\n';
  assert.equal(countPoints(md), 4);
  assert.equal(countPoints(''), 0);
});

test('parseDiscussionLog: decisions, template rows, no section', () => {
  const plan = `# Plan: x
## Discussion log
Filled by the architect after the team discussion.

| # | Point | Raised by | Decision |
|---|-------|-----------|----------|
| 1 | <concern / suggestion> | developer-backend | accepted: <what changed> |
| 2 | <…> | designer | rejected: <reason> |
| 3 | Waves are right | developer-backend | accepted: kept |
| 4 | Symlinks | security | accepted: anchor = realpath of a non-symlink \`<root>/.team\` |
| 5 | Rebuild while open | developer-backend | rejected: no signal |
| 6 | QA per wave | qa | rejected for now: costly |
| 7 | Шрифт | designer | Принято: да |
| 8 | Цвет | designer | отклонено |
| 9 | Later | qa | open question |

## Risks & open questions
| 10 | not in the log | x | accepted |
`;
  assert.deepEqual(parseDiscussionLog(plan), { accepted: 3, rejected: 3, open: 1 });
  assert.equal(parseDiscussionLog('# Plan\n## Tasks\n'), null);
  assert.deepEqual(parseDiscussionLog('## Discussion log\n'), { accepted: 0, rejected: 0, open: 0 });
});

test('parseProfile: profile, level, mode', () => {
  const block = (body) => `## Your profile\n${body}\n\n## Task card\n# T1: discussion mode parsing, design mode, level: middle\n### frontend-card-heading\n`;
  assert.deepEqual(parseProfile(block('### frontend — React 19\n- Focus: UI\n### level: senior\nThink.')), { profile: 'frontend', level: 'senior', mode: null });
  assert.deepEqual(parseProfile(block('### reviewer-frontend\nYou review.\n### level: middle  (default)')), { profile: 'reviewer-frontend', level: 'middle', mode: null });
  assert.deepEqual(parseProfile(block('### qa-e2e\n- **Focus:** flows')), { profile: 'qa-e2e', level: null, mode: null });
  assert.deepEqual(parseProfile(block('### backend (Electron main, TypeScript)\n### level: middle\n### discussion-mode\nYou are in a plan discussion.')), { profile: 'backend', level: 'middle', mode: 'discussion' });
  // The card text after the block never counts (it may talk about modes and levels).
  assert.deepEqual(parseProfile('Implement T1.\n# T1: discussion mode, level: senior\n### backend'), { profile: null, level: null, mode: null });
  assert.deepEqual(parseProfile(null), { profile: null, level: null, mode: null });
  // Designers, with or without a block.
  assert.equal(parseProfile('You are in `discussion` mode. Write discussion/designer.md', 'designer').mode, 'discussion');
  assert.equal(parseProfile('Work in design mode: design.md + PNG exports.', 'designer').mode, 'design');
  assert.equal(parseProfile('mode: design\nplan: …', 'designer').mode, 'design');
  assert.equal(parseProfile('Run design-qa against the running UI.', 'designer').mode, 'design-qa');
  assert.equal(parseProfile('You are in design-qa mode.', 'designer').mode, 'design-qa');
  assert.equal(parseProfile('mode: discussion', 'designer').mode, 'discussion');
  assert.equal(parseProfile('Make it pretty.', 'designer').mode, null);
  // Non-designers never take a mode from free text.
  assert.equal(parseProfile('You are in discussion mode.', 'developer').mode, null);
});

test('safeTeamDir: real directory only', () => {
  const root = tmp();
  assert.equal(safeTeamDir(root), null);
  assert.equal(safeTeamDir('relative/path'), null);
  assert.equal(safeTeamDir(null), null);
  fs.mkdirSync(path.join(root, '.team'));
  assert.equal(safeTeamDir(root), fs.realpathSync(path.join(root, '.team')));
  const other = tmp();
  fs.mkdirSync(path.join(other, 'elsewhere'));
  const linked = tmp();
  fs.symlinkSync(path.join(other, 'elsewhere'), path.join(linked, '.team'));
  assert.equal(safeTeamDir(linked), null);
  const fileRoot = tmp();
  fs.writeFileSync(path.join(fileRoot, '.team'), 'x');
  assert.equal(safeTeamDir(fileRoot), null);
});

test('readCapped: regular files inside .team, size cap', () => {
  const { root, team } = workspace();
  const dir = path.join(team, 'run');
  fs.writeFileSync(path.join(dir, 'plan.md'), '# Plan: ok');
  assert.equal(readCapped(team, path.join(dir, 'plan.md')), '# Plan: ok');
  // exactly at the cap is fine, one byte over is not
  fs.writeFileSync(path.join(dir, 'big.md'), 'x'.repeat(100));
  assert.equal(readCapped(team, path.join(dir, 'big.md'), 100)?.length, 100);
  assert.equal(readCapped(team, path.join(dir, 'big.md'), 99), null);
  fs.writeFileSync(path.join(dir, 'huge.md'), Buffer.alloc(512 * 1024 + 1, 0x61));
  assert.equal(readCapped(team, path.join(dir, 'huge.md')), null);
  // symlinked state.md pointing outside .team
  const secret = path.join(root, 'secret.txt');
  fs.writeFileSync(secret, 'token');
  fs.symlinkSync(secret, path.join(dir, 'state.md'));
  assert.equal(readCapped(team, path.join(dir, 'state.md')), null);
  // symlink to a file inside .team is still refused (lstat must be a regular file)
  fs.symlinkSync(path.join(dir, 'plan.md'), path.join(dir, 'alias.md'));
  assert.equal(readCapped(team, path.join(dir, 'alias.md')), null);
  // outside path, traversal, missing file, directory
  assert.equal(readCapped(team, secret), null);
  assert.equal(readCapped(team, path.join(dir, '..', '..', 'secret.txt')), null);
  assert.equal(readCapped(team, path.join(dir, 'missing.md')), null);
  assert.equal(readCapped(team, dir), null);
  // a file reached through a symlinked folder that points outside .team
  const outside = tmp();
  fs.writeFileSync(path.join(outside, 'plan.md'), 'outside');
  fs.symlinkSync(outside, path.join(team, 'evil'));
  assert.equal(readCapped(team, path.join(team, 'evil', 'plan.md')), null);
});

test('listFiles: regular non-symlink matches, sorted, capped', () => {
  const { team } = workspace();
  const dir = path.join(team, 'run', 'discussion');
  fs.mkdirSync(dir);
  for (const n of ['qa.md', 'designer.md', 'notes.txt']) fs.writeFileSync(path.join(dir, n), '- x');
  fs.mkdirSync(path.join(dir, 'sub.md'));
  fs.symlinkSync(path.join(dir, 'qa.md'), path.join(dir, 'link.md'));
  assert.deepEqual(listFiles(dir, /\.md$/, 50), ['designer.md', 'qa.md']);
  assert.deepEqual(listFiles(dir, /\.md$/, 1), ['designer.md']);
  assert.deepEqual(listFiles(path.join(dir, 'missing'), /\.md$/, 50), []);
  const linkDir = path.join(team, 'run', 'linked');
  fs.symlinkSync(dir, linkDir);
  assert.deepEqual(listFiles(linkDir, /\.md$/, 50), []);
});

test('design images: valid png and uppercase .JPG become data URLs', () => {
  const { team, design } = workspace();
  fs.writeFileSync(path.join(design, 'Photo 1@2x.JPG'), JPEG);
  fs.writeFileSync(path.join(design, 'notes.md'), '# not an image');
  fs.writeFileSync(path.join(design, 'icon.svg'), '<svg/>');
  assert.deepEqual(listDesignImages(team, 'run'), ['Photo 1@2x.JPG', 'ok.png']);
  assert.equal(readDesignImage(team, 'run', 'ok.png'), `data:image/png;base64,${PNG.toString('base64')}`);
  assert.equal(readDesignImage(team, 'run', 'Photo 1@2x.JPG'), `data:image/jpeg;base64,${JPEG.toString('base64')}`);
  assert.equal(designImagePath(team, 'run', 'ok.png'), path.join(design, 'ok.png'));
  assert.equal(designImagePath(team, 'run', 'Photo 1@2x.JPG'), path.join(design, 'Photo 1@2x.JPG'));
});

test('design images: every unsafe case is null', () => {
  const { root, team, design } = workspace();
  const both = (slug, name) => [readDesignImage(team, slug, name), designImagePath(team, slug, name)];
  const nulls = [null, null];
  // names and slugs
  assert.deepEqual(both('run', '../x.png'), nulls);
  assert.deepEqual(both('run', 'sub/ok.png'), nulls);
  assert.deepEqual(both('run', 'missing.png'), nulls);
  assert.deepEqual(both('..', 'ok.png'), nulls);
  assert.deepEqual(both('.', 'ok.png'), nulls);
  assert.deepEqual(both('run/../run', 'ok.png'), nulls);
  assert.deepEqual(both('a/b', 'ok.png'), nulls);
  assert.deepEqual(both('', 'ok.png'), nulls);
  // svg, wrong magic bytes, too big
  fs.writeFileSync(path.join(design, 'icon.svg'), '<svg/>');
  assert.deepEqual(both('run', 'icon.svg'), nulls);
  fs.writeFileSync(path.join(design, 'fake.png'), Buffer.from('<svg onload=alert(1)>'));
  assert.deepEqual(both('run', 'fake.png'), nulls);
  fs.writeFileSync(path.join(design, 'jpeg-as.png'), JPEG); // magic bytes must agree with the extension
  assert.deepEqual(both('run', 'jpeg-as.png'), nulls);
  fs.writeFileSync(path.join(design, 'png-as.jpg'), PNG);
  assert.deepEqual(both('run', 'png-as.jpg'), nulls);
  const big = Buffer.alloc(4 * 1024 * 1024 + 1);
  PNG.copy(big);
  fs.writeFileSync(path.join(design, 'big.png'), big);
  assert.deepEqual(both('run', 'big.png'), nulls);
  assert.ok(!listDesignImages(team, 'run').includes('big.png'));
  // symlinked file (inside and outside)
  const outsidePng = path.join(root, 'outside.png');
  fs.writeFileSync(outsidePng, PNG);
  fs.symlinkSync(outsidePng, path.join(design, 'linked.png'));
  fs.symlinkSync(path.join(design, 'ok.png'), path.join(design, 'alias.png'));
  assert.deepEqual(both('run', 'linked.png'), nulls);
  assert.deepEqual(both('run', 'alias.png'), nulls);
  assert.ok(!listDesignImages(team, 'run').includes('linked.png'));
  // symlinked design/ dir
  const outsideDir = tmp();
  fs.writeFileSync(path.join(outsideDir, 'ok.png'), PNG);
  fs.mkdirSync(path.join(team, 'run2'));
  fs.symlinkSync(outsideDir, path.join(team, 'run2', 'design'));
  assert.deepEqual(both('run2', 'ok.png'), nulls);
  assert.deepEqual(listDesignImages(team, 'run2'), []);
  // symlinked <slug>/ dir pointing outside .team
  const outsideSlug = tmp();
  fs.mkdirSync(path.join(outsideSlug, 'design'));
  fs.writeFileSync(path.join(outsideSlug, 'design', 'ok.png'), PNG);
  fs.symlinkSync(outsideSlug, path.join(team, 'run3'));
  assert.deepEqual(both('run3', 'ok.png'), nulls);
  assert.deepEqual(listDesignImages(team, 'run3'), []);
  // .team itself a symlink: no anchor at all
  const linkedRoot = tmp();
  fs.symlinkSync(path.join(root, '.team'), path.join(linkedRoot, '.team'));
  assert.equal(safeTeamDir(linkedRoot), null);
});

test('design images: at most 12', () => {
  const { team, design } = workspace();
  for (let i = 0; i < 20; i++) fs.writeFileSync(path.join(design, `s${String(i).padStart(2, '0')}.png`), PNG);
  assert.equal(listDesignImages(team, 'run').length, 12);
});
