#!/usr/bin/env node
import { loadProfiles } from '../src/profiles.js';
import {
  activeProfile, addCurrent, useProfile, nextProfileName, removeProfile, renameProfile, snapshotActive,
} from '../src/switch.js';
import { usageAll, fmtReset } from '../src/usage.js';
import { runHook, installHook, uninstallHook, hookInstalled } from '../src/hook.js';
import { runTui } from '../src/tui.js';
import { bold, dim, green, yellow, red, bar, pctStr } from '../src/ui.js';

const HELP = `${bold('ccs')} — переключатель аккаунтов Claude Code

  ccs                 панель (TUI)
  ccs add <имя>       сохранить текущий логин claude как профиль
  ccs use <имя>       переключиться на профиль
  ccs next            переключиться на следующий профиль
  ccs list            список профилей
  ccs status          активный профиль
  ccs usage           лимиты всех профилей
  ccs rename <a> <b>  переименовать профиль
  ccs rm <имя>        удалить профиль
  ccs setup           установить хук авто-переключения в ~/.claude/settings.json
  ccs uninstall-hook  убрать хук

  ccr [аргументы claude]  запустить claude с авто-переключением при лимите
`;

const need = (v, what) => { if (!v) throw new Error(`usage: ccs ${what}`); return v; };

async function main([cmd, ...rest]) {
  switch (cmd) {
    case undefined:
    case 'ui':
      return runTui();
    case 'hook':
      return runHook();
    case 'add': {
      const p = addCurrent(need(rest[0], 'add <имя>'));
      console.log(green(`Сохранён «${p.name}» — ${p.email}`));
      if (loadProfiles().length === 1) {
        console.log(dim('Теперь в claude сделай /login во второй аккаунт и выполни `ccs add <имя2>`.'));
      }
      return;
    }
    case 'use':
    case 'switch': {
      const p = useProfile(need(rest[0], 'use <имя>'));
      console.log(green(`Активен «${p.name}» — ${p.email}`));
      console.log(dim('Уже открытые сессии claude перезапусти (claude --continue).'));
      return;
    }
    case 'next': {
      const p = useProfile(nextProfileName());
      console.log(green(`Активен «${p.name}» — ${p.email}`));
      return;
    }
    case 'list':
    case 'ls': {
      try { snapshotActive(); } catch {}
      const profiles = loadProfiles();
      const act = activeProfile(profiles);
      if (!profiles.length) return console.log(dim('Профилей нет. Залогинься в claude и выполни `ccs add <имя>`.'));
      for (const p of profiles) {
        console.log(`${p.name === act?.name ? green('●') : dim('○')} ${p.name.padEnd(12)} ${dim(p.email ?? '')} ${dim(p.plan ?? '')}`);
      }
      if (!act) console.log(yellow('Текущий логин claude не сохранён ни в одном профиле.'));
      return;
    }
    case 'status':
    case 'current': {
      const act = activeProfile();
      console.log(act ? `${act.name} ${dim(act.email ?? '')}` : yellow('текущий логин не сохранён'));
      if (!hookInstalled()) console.log(yellow('хук авто-переключения не установлен (ccs setup)'));
      return;
    }
    case 'usage': {
      try { snapshotActive(); } catch {}
      const rows = await usageAll();
      for (const r of rows) {
        const u = r.usage;
        const head = `${r.active ? green('●') : dim('○')} ${r.profile.name.padEnd(12)}`;
        if (u.error) console.log(`${head} ${dim('— ' + u.error)}`);
        else console.log(`${head} 5ч ${bar(u.five?.pct)} ${pctStr(u.five)} ${dim(fmtReset(u.five?.resetsAt).padEnd(6))}  нед ${bar(u.week?.pct, 10)} ${pctStr(u.week)} ${dim(fmtReset(u.week?.resetsAt))}`);
      }
      return;
    }
    case 'rename':
      renameProfile(need(rest[0], 'rename <a> <b>'), need(rest[1], 'rename <a> <b>'));
      return console.log(green('Готово.'));
    case 'rm':
    case 'remove':
      removeProfile(need(rest[0], 'rm <имя>'));
      return console.log(green('Удалено.'));
    case 'setup':
      installHook();
      console.log(green('Хук StopFailure(rate_limit) установлен в ~/.claude/settings.json.'));
      console.log(dim('Запускай claude через `ccr` — при лимите он сам переключит аккаунт и продолжит сессию.'));
      return;
    case 'uninstall-hook':
      uninstallHook();
      return console.log(green('Хук удалён.'));
    case '-h':
    case '--help':
    case 'help':
      return console.log(HELP);
    default:
      console.error(red(`неизвестная команда: ${cmd}`));
      console.log(HELP);
      process.exit(1);
  }
}

main(process.argv.slice(2)).catch((e) => {
  console.error(red(`ccs: ${e.message}`));
  process.exit(1);
});
