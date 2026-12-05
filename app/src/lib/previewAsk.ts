// The message an agent gets from the live preview. Pure: used by the renderer and by tests.
import type { PreviewElement, PreviewError } from '../../electron/shared';

/** The message an agent gets when the user points at something in the preview. */
export function composeAsk(o: { ask: string; url?: string | null; device?: string | null; element?: PreviewElement | null; shots?: { element?: string | null; page?: string | null; marked?: string | null }; source?: 'preview' | 'image'; errors?: PreviewError[] }): string {
  const lines: string[] = [];
  if (o.source === 'image') lines.push('Правка по скриншоту (с телефона, из приложения или с сайта).');
  else lines.push(`Правка по живому превью (страница ${o.url}).`);
  if (o.device) lines.push(`Смотрели в мобильном виде: ${o.device}. Правка нужна именно для этой ширины экрана: не сломай вид на компьютере.`);
  const el = o.element;
  if (el) {
    const what = [`<${el.tag}>`, el.text ? `«${el.text.slice(0, 120)}»` : '', el.role ? `role=${el.role}` : '', el.testid ? `data-testid=${el.testid}` : '']
      .filter(Boolean).join(' ');
    lines.push(`Элемент: ${what}. Селектор: \`${el.selector}\`.`);
    if (el.nearby) lines.push(`Рядом на экране: «${el.nearby.slice(0, 200)}».`);
  }
  const shots = [o.shots?.element ? `элемент — ${o.shots.element}` : '', o.shots?.page ? `вся страница — ${o.shots.page}` : ''].filter(Boolean);
  if (o.shots?.marked) lines.push(`Скриншот, на котором место отмечено красным маркером (открой его инструментом Read и смотри, что обведено): ${o.shots.marked}.`);
  if (shots.length) lines.push(`${o.shots?.marked ? 'Ещё скриншоты' : 'Скриншоты (открой их инструментом Read)'}: ${shots.join('; ')}.`);
  if (o.errors?.length) {
    lines.push('Ошибки на странице:');
    for (const e of o.errors.slice(0, 15)) lines.push(`- ${e.kind === 'network' ? 'запрос' : 'консоль'}: ${e.text.slice(0, 300)}${e.count > 1 ? ` (×${e.count})` : ''}`);
  }
  lines.push('');
  lines.push(o.ask.trim() ? `Просьба: ${o.ask.trim()}` : 'Просьба: разберись, почему на странице эти ошибки, и исправь причину.');
  lines.push('');
  lines.push(o.source === 'image'
    ? 'Найди это место в коде по скриншоту и отметкам, сделай правку и проверь результат.'
    : 'Найди это место в коде по тексту, селектору и скриншоту, сделай правку и убедись, что страница работает (превью обновится само).');
  return lines.join('\n');
}
