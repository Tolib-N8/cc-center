import { Tray, Menu, nativeImage, app } from 'electron';
import * as accounts from './accounts';
import type { AccountsState } from '../shared';

let tray: Tray | null = null;

export function createTray(show: () => void) {
  tray = new Tray(nativeImage.createEmpty());
  tray.setToolTip('CC Center');
  const render = (s: AccountsState) => {
    const act = s.accounts.find((a) => a.active);
    const pct = act?.five ? `${Math.round(act.five.pct)}%` : '—';
    const f = act?.forecast;
    const left = f && f.minutesLeft != null && !f.untilReset && f.minutesLeft < 180
      ? ` ~${f.minutesLeft < 60 ? `${f.minutesLeft}м` : `${Math.floor(f.minutesLeft / 60)}ч${f.minutesLeft % 60 ? `${f.minutesLeft % 60}м` : ''}`}` : '';
    tray!.setTitle(`◐ ${act ? act.name : 'claude'} ${pct}${left}`);
    tray!.setContextMenu(Menu.buildFromTemplate([
      ...s.accounts.map((a) => ({
        label: `${a.name}   ${a.five ? Math.round(a.five.pct) + '%' : '—'} · неделя ${a.week ? Math.round(a.week.pct) + '%' : '—'}`,
        type: 'radio' as const, checked: a.active,
        click: () => { try { accounts.switchTo(a.name); } catch {} },
      })),
      { type: 'separator' },
      { label: 'Обновить лимиты', click: () => accounts.refreshUsage().catch(() => {}) },
      { label: 'Открыть CC Center', click: show },
      { label: 'Выйти', click: () => app.quit() },
    ]));
  };
  render(accounts.accountsState());
  accounts.onAccounts(render);
}
