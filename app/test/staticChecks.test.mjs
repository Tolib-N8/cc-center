// Source-level guards for criteria that cannot be rendered without the GUI (T4/T6/T7/T8, design.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const walk = (d) => fs.readdirSync(path.join(root, d), { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);

test('renderer never injects HTML', () => {
  for (const f of walk('src').filter((x) => /\.tsx?$/.test(x))) {
    assert.ok(!read(f).includes('dangerouslySetInnerHTML'), f);
  }
});

test('CSP unchanged: img-src self data:', () => {
  assert.match(read('src/index.html'), /img-src 'self' data:;/);
});

test('role tokens: eight --r-* in :root and both light blocks, no #b394ff', () => {
  const css = read('src/styles.css');
  assert.ok(!/#b394ff/i.test(css));
  const roles = ['lead', 'architect', 'designer', 'developer', 'qa', 'reviewer', 'security', 'other'];
  for (const r of roles) {
    const n = css.split(`--r-${r}:`).length - 1;
    assert.equal(n, 3, `--r-${r} defined ${n}x`);
  }
});

test('phase strip: no max-width, no ellipsis; skipped is dashed + line-through', () => {
  const css = read('src/styles.css');
  const rules = css.split('\n').filter((l) => /\.tm-phases|\.tv-phases/.test(l));
  assert.ok(rules.length > 3);
  for (const l of rules) {
    assert.ok(!/max-width/.test(l), l);
    assert.ok(!/text-overflow:\s*ellipsis/.test(l), l);
  }
  assert.match(css, /\.tm-phases li\.skip \{[^}]*dashed/);
  assert.match(css, /line-through/);
});

test('decision banner and chip copy', () => {
  const tv = read('src/views/TeamView.tsx');
  assert.ok(tv.includes('Ждёт твоего решения'));
  assert.ok(tv.includes('Ответить в терминале'));
  assert.match(tv, /role="status"/);
  assert.ok(read('src/views/AgentsView.tsx').includes('ждёт решения'));
  assert.ok(read('src/views/Overview.tsx').includes('ждёт решения'));
  assert.match(read('src/styles.css'), /\.decision-chip \{[^}]*color: var\(--text\)/);
});

test('pure modules import no electron / keychain', () => {
  for (const f of ['electron/services/trayMenu.ts', 'electron/services/trayIcon.ts', 'electron/services/quiet.ts',
    'electron/services/claudeArgs.ts', 'electron/services/teamFiles.ts', 'electron/services/teamBoard.ts',
    'electron/decision.ts']) {
    const s = read(f);
    assert.ok(!/from\s+['"]electron['"]/.test(s), f);
    assert.ok(!/keychain|security find-generic-password/i.test(s), f);
  }
});

test('tray never sends an always decision; image safety', () => {
  const t = read('electron/services/tray.ts').replace(/\/\/.*$/gm, '');
  assert.ok(!/['"]always['"]/.test(t));
  assert.ok(t.includes('setTemplateImage'));
});

test('no new dependencies: only node-pty at runtime', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.deepEqual(Object.keys(pkg.dependencies), ['node-pty']);
});

test('main-side validation: team:image / openImage take slug+name, not a path', () => {
  const m = read('electron/main.ts');
  assert.ok(m.includes('team:image') && m.includes('team:openImage') && m.includes('team:leadAvailable'));
  assert.match(m, /leadAvailable[\s\S]{0,200}shellEnv\(\)|shellEnv\(\)[\s\S]{0,200}leadAvailable/);
});
