// `ccr` — runs claude; when a turn fails with rate_limit (via the StopFailure
// hook) it switches to another account and resumes the same session.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { RUN_DIR, ensureDir } from './paths.js';
import { loadProfiles } from './profiles.js';
import { activeProfile, useProfile, snapshotActive } from './switch.js';
import { usageAll, blockedUntil, fmtReset } from './usage.js';
import { buildResumeArgs, pickNext } from './autoswitch.js';
import { hookInstalled } from './hook.js';
import { bold, dim, green, yellow, red } from './ui.js';

const CLAUDE = process.env.CCS_CLAUDE_BIN || 'claude';
function restoreTerminal() {
  if (!process.stdout.isTTY) return;
  // leave alt screen, show cursor, disable mouse/bracketed paste modes claude may have set
  process.stdout.write('\x1b[?1049l\x1b[?25h\x1b[?1000l\x1b[?1002l\x1b[?1006l\x1b[?2004l\x1b[0m\n');
  spawnSync('stty', ['sane'], { stdio: 'inherit' });
}

function runClaude(args, signalFile, cwd) {
  return new Promise((resolve) => {
    try { fs.rmSync(signalFile, { force: true }); } catch {}
    const child = spawn(CLAUDE, args, { stdio: 'inherit', cwd: cwd && fs.existsSync(cwd) ? cwd : undefined, env: { ...process.env, CCS_SIGNAL_FILE: signalFile } });
    let payload = null, killTimer = null;
    const poll = setInterval(() => {
      if (payload || !fs.existsSync(signalFile)) return;
      try { payload = JSON.parse(fs.readFileSync(signalFile, 'utf8')); } catch { payload = {}; }
      fs.rmSync(signalFile, { force: true });
      child.kill('SIGTERM');
      killTimer = setTimeout(() => child.kill('SIGKILL'), 4000);
    }, 300);
    child.on('error', (e) => {
      clearInterval(poll);
      console.error(red(`ccr: cannot start ${CLAUDE}: ${e.message}`));
      resolve({ code: 127, payload: null });
    });
    child.on('exit', (code, sig) => {
      clearInterval(poll); clearTimeout(killTimer);
      resolve({ code: code ?? (sig ? 1 : 0), payload });
    });
  });
}

export async function runWrapper(args) {
  if (!hookInstalled()) {
    console.error(yellow('ccr: хук не установлен — авто-переключение не сработает. Выполни: ccs setup'));
  }
  ensureDir(RUN_DIR);
  const signalFile = path.join(RUN_DIR, `${process.pid}.json`);
  // Ctrl+C belongs to claude; the wrapper must survive it.
  process.on('SIGINT', () => {});
  process.on('SIGHUP', () => process.exit(129));
  process.on('exit', () => { try { fs.rmSync(signalFile, { force: true }); } catch {} });

  // Before the first launch: if the active account is already blocked, move off it.
  if (loadProfiles().length > 1 && process.env.CCS_PRESELECT !== '0') {
    const all = await usageAll().catch(() => []);
    const act = all.find((r) => r.active);
    if (act && blockedUntil(act.usage)) {
      const next = await pickNext(act.profile.name).catch(() => ({}));
      if (next.name) {
        useProfile(next.name);
        console.error(green(`ccr: «${act.profile.name}» на лимите → запускаю на «${next.name}»`));
      }
    }
  }

  const history = [];
  let curArgs = args, curCwd;
  for (;;) {
    const { code, payload } = await runClaude(curArgs, signalFile, curCwd);
    if (!payload) process.exit(code);
    restoreTerminal();

    const now = Date.now();
    history.push(now);
    const recent = history.filter((t) => now - t < 15 * 60_000).length;
    const maxSwitches = Math.max(2, loadProfiles().length * 2);
    if (recent > maxSwitches) {
      console.error(red(`ccr: ${recent} переключений за 15 минут — останавливаюсь, чтобы не зациклиться.`));
      process.exit(1);
    }

    try { snapshotActive(); } catch {}
    const from = activeProfile()?.name ?? '?';
    const next = await pickNext(from);
    if (!next.name) {
      const when = next.earliest ? ` Ближайший сброс через ${fmtReset(next.earliest)} (${next.earliest.toLocaleTimeString()}).` : '';
      console.error(red(`ccr: лимит на «${from}», свободных аккаунтов нет.${when}`));
      console.error(dim(`   Продолжить позже: ccr --resume ${payload.session_id ?? ''}`));
      process.exit(1);
    }
    useProfile(next.name);
    const p = loadProfiles().find((x) => x.name === next.name);
    console.error(bold(green(`\ncc: лимит на «${from}» → переключился на «${next.name}» (${p?.email ?? ''}), продолжаю сессию…\n`)));
    curArgs = buildResumeArgs(args, payload.session_id);
    curCwd = payload.cwd;
  }
}
