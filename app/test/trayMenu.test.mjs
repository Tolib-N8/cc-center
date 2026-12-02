import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  sanitize, cleanLabel, buildTrayMenu, trayTitle, trayTooltip, trayAttention, menuKey,
  dispatchTrayAction, createThrottle,
} from '../electron/services/trayMenu.ts';

const acct = (over = {}) => ({
  name: 'work', uuid: 'u1', email: 'secret.person@example.com', plan: 'max', active: true,
  five: { pct: 72.4, locked: false, resetsAt: '2026-12-01T15:40:00Z' },
  week: { pct: 41, locked: false, resetsAt: '2026-12-04T07:00:00Z' },
  forecast: { minutesLeft: 40, untilReset: false, ratePerHour: 10 },
  error: null, ...over,
});
const tab = (i, over = {}) => ({ id: `t${i}`, title: `tab ${i}`, status: 'working', statusText: '', agent: null, team: null, ...over });
const perm = (over = {}) => ({ id: 'p1', tabId: 't1', tabTitle: 'tab 1', toolName: 'Bash', summary: 'npm test', alwaysLabel: null, at: 1, exact: true, ...over });
const base = (over = {}) => ({ accounts: [], activeName: null, tabs: [], perms: [], queue: [], now: 0, ...over });
const q = (n) => Array.from({ length: n }, (_, i) => ({ id: `q${i}`, status: 'waiting' }));

function walk(items, fn) {
  for (const it of items) { fn(it); if (it.submenu) walk(it.submenu, fn); }
}
function checkShape(items) {
  assert.ok(items.length > 0);
  assert.notEqual(items[0].kind, 'separator');
  assert.notEqual(items[items.length - 1].kind, 'separator');
  for (let i = 1; i < items.length; i++) assert.ok(!(items[i].kind === 'separator' && items[i - 1].kind === 'separator'));
  for (const it of items) {
    if (it.kind === 'header') assert.equal(it.enabled, false);
    if (it.submenu) checkShape(it.submenu);
  }
}

test('sanitize and cleanLabel', () => {
  assert.equal(cleanLabel('a‮b​c\x07d\ne'), 'abcd e');
  assert.match(cleanLabel('ANTHROPIC_API_KEY=abc'), /•••/);
  assert.ok(!cleanLabel('ANTHROPIC_API_KEY=abc').includes('abc'));
  assert.ok(!cleanLabel('Bearer xyz.abc').includes('xyz'));
  assert.ok(!cleanLabel('x sk-ant-api03-AAAA_bbb y').includes('AAAA'));
  assert.ok(!cleanLabel('ghp_abcdefghijklmnop').includes('abcdef'));
  assert.ok(!cleanLabel('AKIAABCDEFGHIJKLMNOP').includes('ABCDEFGH'));
  assert.equal(sanitize('ok text').redacted, false);
  assert.equal(sanitize('Bearer abc').redacted, true);
  const t = cleanLabel('x'.repeat(100), 10);
  assert.equal(Array.from(t).length, 10);
  assert.ok(t.endsWith('…'));
});

test('empty tab title gets a label', () => {
  const m = buildTrayMenu(base({ tabs: [tab(1, { title: '' })] }));
  assert.ok(m.some((i) => i.label && i.label.includes('без названия')));
});

test('empty input', () => {
  const m = buildTrayMenu(base());
  assert.deepEqual(m.map((i) => i.label ?? i.kind), ['Новый агент…', 'Открыть CC Center', 'separator', 'Выйти']);
});

test('matrix', () => {
  for (const withAcct of [false, true])
    for (const np of [0, 1])
      for (const nq of [0, 1])
        for (const nt of [0, 3, 8])
          for (const team of [false, true])
            for (const queue of [0, 3]) {
              const tabs = Array.from({ length: nt }, (_, i) => tab(i + 1, {
                team: team ? { running: 1, total: 2, phase: 'Разработка', title: 'x' } : null,
                ...(nq && i === 0 ? { status: 'waiting', statusText: 'вопрос: Ок?' } : {}),
              }));
              const input = base({
                accounts: withAcct ? [acct(), acct({ name: 'b', active: false, error: 'boom' })] : [],
                activeName: withAcct ? 'work' : null,
                tabs, perms: np ? [perm()] : [], queue: q(queue),
              });
              const m = buildTrayMenu(input);
              checkShape(m);
              walk(m, (it) => {
                if (it.action?.kind === 'perm') assert.ok(['allow', 'deny'].includes(it.action.decision));
              });
              const labels = m.map((i) => i.label);
              assert.equal(labels.some((l) => l?.startsWith('Агенты')), nt > 0);
              assert.equal(labels.some((l) => l?.startsWith('Ждут ответа')), np + (nt > 0 ? nq : 0) > 0);
              assert.equal(labels.some((l) => l?.startsWith('Очередь')), queue > 0);
              assert.equal(labels.includes('Обновить лимиты'), withAcct);
              assert.ok(!JSON.stringify(m).includes('@example.com'));
            }
});

test('dispatch ignores unknown perm decisions', () => {
  const calls = [];
  const h = new Proxy({}, { get: (_, k) => (...a) => calls.push([k, ...a]) });
  dispatchTrayAction({ kind: 'perm', id: 'p', decision: 'always' }, h);
  assert.equal(calls.length, 0);
  dispatchTrayAction({ kind: 'perm', id: 'p', decision: 'allow' }, h);
  assert.deepEqual(calls, [['answer', 'p', 'allow']]);
});

function permSub(summary, over = {}) {
  const m = buildTrayMenu(base({ perms: [perm({ summary, ...over })], tabs: [tab(1, { status: 'waiting', statusText: 'разрешение: Bash' })] }));
  return m.find((i) => i.submenu?.some((s) => s.action?.kind === 'perm')).submenu;
}

test('permission submenu', () => {
  const ok = permSub('npm test');
  assert.deepEqual(ok.map((s) => s.label ?? s.kind), ['npm test', 'separator', 'Отказать', 'Разрешить', 'separator', 'Открыть в CC Center']);
  assert.equal(ok[0].enabled, false);
  for (const bad of ['word '.repeat(60).trim(), 'x'.repeat(400), 'echo ghp_abcdefghijklmnop12']) {
    const s = permSub(bad);
    assert.ok(!s.some((i) => i.label === 'Разрешить'), bad.slice(0, 10));
    assert.ok(s.some((i) => i.label === 'Отказать'));
    const open = s[s.length - 1];
    assert.equal(open.label, 'Открыть в CC Center');
    assert.equal(open.sublabel, 'разрешить можно только там');
    const ctx = s.filter((i) => i.enabled === false);
    assert.ok(ctx.length <= 4 && ctx.every((i) => Array.from(i.label).length <= 70));
  }
});

test('waiting tab with permission is listed once; question tab only focuses', () => {
  const m = buildTrayMenu(base({
    perms: [perm()],
    tabs: [tab(1, { status: 'waiting', statusText: 'разрешение: Bash' }), tab(2, { status: 'waiting', statusText: 'вопрос: Ок?' })],
  }));
  const i = m.findIndex((x) => x.label === 'Ждут ответа · 2');
  assert.ok(i >= 0);
  const rows = m.slice(i + 1, m.findIndex((x, j) => j > i && x.kind === 'separator'));
  assert.equal(rows.length, 2);
  assert.equal(rows[1].action.kind, 'focusTab');
  assert.equal(rows[1].submenu, undefined);
  assert.equal(rows[1].label, 'tab 2: Ок?');
});

test('agents cap, team submenu, lead sublabel, glyph and word', () => {
  const tabs = Array.from({ length: 8 }, (_, i) => tab(i + 1));
  tabs[0] = tab(1, { agent: 'team-lead', team: { running: 2, total: 5, phase: 'Разработка', title: 't' } });
  const m = buildTrayMenu(base({ tabs }));
  const i = m.findIndex((x) => x.label === 'Агенты · 8');
  assert.ok(i >= 0);
  const rows = m.slice(i + 1, m.findIndex((x, j) => j > i && x.kind === 'separator'));
  assert.equal(rows.length, 7);
  assert.equal(rows[6].label, 'Ещё 2…');
  assert.equal(rows[6].action.kind, 'show');
  assert.equal(rows[0].label, '● tab 1 — работает');
  assert.equal(rows[0].sublabel, 'главный программист · команда 2/5 · Разработка');
  assert.deepEqual(rows[0].submenu.map((s) => s.action.kind), ['focusTab', 'openTeam']);
  assert.equal(rows[1].action.kind, 'focusTab');
});

test('accounts radio', () => {
  const m = buildTrayMenu(base({ accounts: [acct(), acct({ name: 'b', active: false, error: 'boom\nbad' })], activeName: 'work', queue: q(1) }));
  const sub = m.find((x) => x.label === 'Аккаунты').submenu;
  assert.equal(sub.filter((s) => s.checked).length, 1);
  assert.equal(sub[1].enabled, false);
  assert.equal(sub[1].sublabel, 'ошибка: boom bad');
  assert.ok(m.some((x) => x.label === 'Очередь: 1 ждёт…'));
});

test('title', () => {
  const t = (five, f) => trayTitle(base({ accounts: [acct({ five, forecast: f })], activeName: 'work' }));
  const five = { pct: 72.4, locked: false, resetsAt: null };
  assert.equal(t(five, null), '72%');
  assert.equal(t(five, { minutesLeft: 40, untilReset: false, ratePerHour: 1 }), '72% · ~40м');
  assert.equal(t(five, { minutesLeft: 59, untilReset: false, ratePerHour: 1 }), '72% · ~59м');
  for (const ml of [60, 0, null]) assert.equal(t(five, { minutesLeft: ml, untilReset: false, ratePerHour: 1 }), '72%');
  assert.equal(t(five, { minutesLeft: 40, untilReset: true, ratePerHour: 1 }), '72%');
  assert.equal(t(null, null), '');
  assert.equal(trayTitle(base()), '');
});

test('tooltip and attention', () => {
  const input = base({
    accounts: [acct()], activeName: 'work', perms: [perm()],
    tabs: [tab(1), tab(2), tab(3, { status: 'waiting', statusText: 'ждёт тебя' })],
  });
  assert.equal(trayTooltip(input), 'CC Center — work · 5 ч 72% · ждут ответа: 2 · работают: 2');
  assert.equal(trayAttention(input), true);
  assert.equal(trayTooltip(base({ accounts: [acct()], activeName: 'work', tabs: [tab(1), tab(2)] })), 'CC Center — work · 5 ч 72% · работают: 2');
  assert.equal(trayTooltip(base()), 'CC Center');
  assert.equal(trayAttention(base()), false);
});

test('menuKey ignores undisplayed data', () => {
  const a = base({ tabs: [{ ...tab(1), usage: { tokens: 1 } }] });
  const b = base({ tabs: [{ ...tab(1), usage: { tokens: 999 } }] });
  assert.equal(menuKey(buildTrayMenu(a)), menuKey(buildTrayMenu(b)));
});

test('throttle', () => {
  let now = 0;
  const timers = [];
  const t = {
    now: () => now,
    setTimeout: (fn, ms) => { timers.push({ fn, at: now + ms }); return timers.length; },
    clearTimeout: () => {},
  };
  let runs = 0;
  const th = createThrottle(() => { runs++; }, 1000, t);
  for (let i = 0; i < 5; i++) { now = i * 20; th(); }
  assert.equal(runs, 1);
  now = 1000;
  timers.splice(0).forEach((x) => x.fn());
  assert.equal(runs, 2);
  now = 2500;
  th();
  assert.equal(runs, 3);
});

// ---------- Разрешить only for exact summaries of whitelisted tools (round 1 fix) ----------

test('Разрешить: only exact + Bash/Read/WebSearch with whitelisted keys; everything else → Отказать + Открыть', async () => {
  const { permissionSummary } = await import('../../src/hook.js');
  const home = process.env.HOME || '/Users/someone';
  const fromHook = (toolName, input) => ({ toolName, ...permissionSummary(toolName, input) });
  const hasAllow = (s) => s.some((i) => i.label === 'Разрешить');
  const denyOnly = (s, what) => {
    assert.ok(!hasAllow(s), what);
    assert.ok(s.some((i) => i.label === 'Отказать'), what);
    const open = s[s.length - 1];
    assert.equal(open.label, 'Открыть в CC Center', what);
    assert.equal(open.sublabel, 'разрешить можно только там', what);
  };
  // Exact short Bash from the hook → Разрешить.
  const ok = fromHook('Bash', { command: 'npm test' });
  assert.equal(ok.exact, true);
  assert.ok(hasAllow(permSub(ok.summary, ok)));
  for (const [tool, input] of [['Read', { file_path: '/etc/hosts' }], ['Read', { file_path: '/etc/hosts', offset: 10, limit: 50 }],
    ['Bash', { command: 'npm test', description: 'Run tests' }], ['WebSearch', { query: 'node pty' }]]) {
    const p = fromHook(tool, input);
    assert.equal(p.exact, true, tool);
    assert.ok(hasAllow(permSub(p.summary, p)), tool);
  }
  const cases = {
    'multi-line Bash': fromHook('Bash', { command: 'grep -r TODO src\nnode scripts/x.js' }),
    'Bash with tab': fromHook('Bash', { command: 'echo a\tb' }),
    'Bash with CR': fromHook('Bash', { command: 'ls\rrm -rf x' }),
    'Bash, doubled space': fromHook('Bash', { command: 'echo  a' }),
    'Write': fromHook('Write', { file_path: '/tmp/x.sh', content: 'rm -rf ~' }),
    'Edit': fromHook('Edit', { file_path: '/tmp/x.js', old_string: 'a', new_string: 'b' }),
    'MCP tool': fromHook('mcp__srv__do', { query: 'x' }),
    '$HOME-rewritten path': fromHook('Read', { file_path: `${home}/notes.txt` }),
    'Grep with a hidden path': fromHook('Grep', { pattern: 'password', path: '/etc' }),
    'Grep': fromHook('Grep', { pattern: 'TODO' }),
    'Glob': fromHook('Glob', { pattern: '**/*.ts' }),
    'WebFetch': fromHook('WebFetch', { url: 'https://example.com', prompt: 'x' }),
    'Bash outside the sandbox': fromHook('Bash', { command: 'ls', dangerouslyDisableSandbox: true }),
    'Bash in the background': fromHook('Bash', { command: 'ls', run_in_background: true }),
    // The tray's own whitelist, even if a hook marked these exact.
    'Grep marked exact': { toolName: 'Grep', summary: 'TODO', exact: true },
    'WebFetch marked exact': { toolName: 'WebFetch', summary: 'https://example.com', exact: true },
    'old hook (no exact)': { toolName: 'Bash', summary: 'npm test', exact: undefined },
    'exact=false': { toolName: 'Bash', summary: 'npm test', exact: false },
    'exact as a string': { toolName: 'Bash', summary: 'npm test', exact: 'true' },
  };
  for (const [what, p] of Object.entries(cases)) denyOnly(permSub(p.summary, p), what);
  // The rewrite really happened (so the case above is about it, not about the tool).
  assert.equal(cases['$HOME-rewritten path'].summary, '~/notes.txt');
});
