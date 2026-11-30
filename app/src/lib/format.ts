export function fmtReset(iso: string | null | undefined): string {
  if (!iso) return '';
  const mins = Math.round((Date.parse(iso) - Date.now()) / 60000);
  if (mins <= 0) return 'сейчас';
  if (mins < 60) return `${mins} мин`;
  const h = Math.floor(mins / 60);
  if (h < 48) return `${h} ч ${mins % 60} мин`;
  return `${Math.round(h / 24)} дн`;
}

export function fmtAgo(ms: number): string {
  const d = (Date.now() - ms) / 1000;
  if (d < 60) return 'только что';
  if (d < 3600) return `${Math.floor(d / 60)} мин назад`;
  if (d < 86400) return `${Math.floor(d / 3600)} ч назад`;
  if (d < 86400 * 7) return `${Math.floor(d / 86400)} дн назад`;
  return new Date(ms).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
}

export function fmtTokens(n: number): string {
  if (n >= 1e9) return (n / 1e9).toFixed(1).replace(/\.0$/, '') + ' млрд';
  if (n >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, '') + ' млн';
  if (n >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, '') + ' тыс';
  return String(n);
}

export const baseName = (p: string) => p.split('/').filter(Boolean).pop() ?? p;
export const shortPath = (p: string) => p.replace(/^\/Users\/[^/]+/, '~');

export const MODELS = [
  { value: '', label: 'По умолчанию' },
  { value: 'fable', label: 'Fable' },
  { value: 'opus', label: 'Opus' },
  { value: 'sonnet', label: 'Sonnet' },
  { value: 'haiku', label: 'Haiku' },
];
export const EFFORTS = [
  { value: '', label: 'Авто' }, { value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' }, { value: 'xhigh', label: 'X-High' }, { value: 'max', label: 'Max' },
];
export const MODES = [
  { value: '', label: 'По умолчанию' }, { value: 'manual', label: 'Спрашивать всё' },
  { value: 'acceptEdits', label: 'Принимать правки' }, { value: 'auto', label: 'Авто' },
  { value: 'plan', label: 'План' }, { value: 'bypassPermissions', label: 'Без проверок' },
];
export const STATUS_TEXT: Record<string, string> = {
  starting: 'запускается', ready: 'готов', working: 'работает', waiting: 'ждёт тебя', done: 'ответил',
  error: 'ошибка', switching: 'переключает аккаунт', paused: 'ждёт сброса лимита', exited: 'завершён',
};
export const labelOf = (list: { value: string; label: string }[], v: string) => list.find((x) => x.value === v)?.label ?? v;

// "≈ 40 мин до лимита" / "хватит до сброса" for an account's 5h window
export function forecastText(f: { minutesLeft: number | null; untilReset: boolean } | null | undefined): { text: string; hot: boolean } | null {
  if (!f || f.minutesLeft == null) return null;
  if (f.minutesLeft === 0) return { text: 'лимит исчерпан', hot: true };
  if (f.untilReset) return { text: 'хватит до сброса лимита', hot: false };
  const m = f.minutesLeft;
  const t = m < 60 ? `${m} мин` : `${Math.floor(m / 60)} ч ${m % 60 ? `${m % 60} мин` : ''}`.trim();
  return { text: `≈ ${t} до лимита`, hot: m <= 45 };
}
