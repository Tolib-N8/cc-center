import readline from 'node:readline';
import { loadProfiles } from './profiles.js';
import { activeProfile, useProfile, addCurrent, removeProfile, snapshotActive } from './switch.js';
import { usageFor, fmtReset } from './usage.js';
import { bold, dim, red, green, yellow, cyan, inv, bar, pctStr } from './ui.js';

export async function runTui() {
  if (!process.stdin.isTTY) throw new Error('the panel needs an interactive terminal');
  const out = process.stdout;
  let sel = 0, msg = '', input = null, confirmDel = false;
  const usage = new Map();
  let loading = false;

  const state = () => {
    const profiles = loadProfiles();
    return { profiles, active: activeProfile(profiles) };
  };

  async function refresh() {
    loading = true; render();
    try { snapshotActive(); } catch {}
    const { profiles, active } = state();
    await Promise.all(profiles.map(async (p) => usage.set(p.name, await usageFor(p, p.name === active?.name))));
    loading = false; render();
  }

  function render() {
    const { profiles, active } = state();
    if (sel >= profiles.length) sel = Math.max(0, profiles.length - 1);
    const L = [];
    L.push(bold(' cc-center') + dim(' · аккаунты Claude Code') + (loading ? yellow('  обновляю…') : ''));
    L.push('');
    if (!profiles.length) {
      L.push(dim('  Профилей пока нет. Залогинься в claude и нажми ') + bold('a') + dim(', чтобы сохранить аккаунт.'));
    }
    const w = Math.max(8, ...profiles.map((p) => p.name.length));
    const ew = Math.max(10, ...profiles.map((p) => (p.email ?? '').length));
    profiles.forEach((p, i) => {
      const u = usage.get(p.name);
      const isAct = p.name === active?.name;
      const mark = isAct ? green('●') : dim('○');
      let line = ` ${mark} ${p.name.padEnd(w)}  ${dim((p.email ?? '').padEnd(ew))}  `;
      if (!u) line += dim('…');
      else if (u.error) line += dim(`— ${u.error}`);
      else {
        line += `5ч ${bar(u.five?.pct)} ${pctStr(u.five)} ${dim(fmtReset(u.five?.resetsAt).padEnd(6))}  `;
        line += `нед ${bar(u.week?.pct, 10)} ${pctStr(u.week)} ${dim(fmtReset(u.week?.resetsAt))}`;
      }
      L.push(i === sel ? inv(line) : line);
    });
    if (!active && profiles.length) L.push('', yellow('  Текущий логин claude не сохранён — нажми a, чтобы добавить его.'));
    L.push('');
    if (input !== null) L.push(cyan('  Имя профиля: ') + input + '▌' + dim('   (Enter — сохранить, Esc — отмена)'));
    else if (confirmDel) L.push(red(`  Удалить «${profiles[sel]?.name}»? y/n`));
    else L.push(dim('  ↑↓ выбор · Enter переключить · a добавить текущий · d удалить · r обновить · q выход'));
    if (msg) L.push('', '  ' + msg);
    out.write('\x1b[H\x1b[2J' + L.join('\n') + '\n');
  }

  function done() {
    process.stdin.setRawMode(false);
    out.write('\x1b[?25h\x1b[?1049l');
    process.exit(0);
  }

  readline.emitKeypressEvents(process.stdin);
  process.stdin.setRawMode(true);
  out.write('\x1b[?1049h\x1b[?25l');
  out.on('resize', render);

  process.stdin.on('keypress', async (str, key = {}) => {
    const { profiles } = state();
    if (key.ctrl && key.name === 'c') return done();
    if (input !== null) {
      if (key.name === 'escape') input = null;
      else if (key.name === 'return') {
        const name = input.trim(); input = null;
        try { const p = addCurrent(name); msg = green(`Сохранён «${p.name}» (${p.email}).`); refresh(); }
        catch (e) { msg = red(e.message); }
      } else if (key.name === 'backspace') input = input.slice(0, -1);
      else if (str && /^[\w.@-]$/.test(str)) input += str;
      return render();
    }
    if (confirmDel) {
      confirmDel = false;
      if (str === 'y') { try { removeProfile(profiles[sel].name); msg = 'Удалено.'; } catch (e) { msg = red(e.message); } }
      return render();
    }
    msg = '';
    if (key.name === 'up' || str === 'k') sel = Math.max(0, sel - 1);
    else if (key.name === 'down' || str === 'j') sel = Math.min(profiles.length - 1, sel + 1);
    else if (key.name === 'return' && profiles[sel]) {
      try { const p = useProfile(profiles[sel].name); msg = green(`Активен «${p.name}». Новые запуски claude пойдут с него.`); }
      catch (e) { msg = red(e.message); }
    } else if (str === 'a') input = '';
    else if (str === 'd' && profiles[sel]) confirmDel = true;
    else if (str === 'r') return refresh();
    else if (str === 'q' || key.name === 'escape') return done();
    render();
  });

  render();
  refresh();
}
