// The message an agent gets from the live preview. Pure: used by the renderer and by tests.
import type { PreviewElement, PreviewError } from '../../electron/shared';

/** The message an agent gets when the user points at something in the preview. */
export function composeAsk(o: { ask: string; url: string; element?: PreviewElement | null; shots?: { element?: string | null; page?: string | null }; errors?: PreviewError[] }): string {
  const lines: string[] = [];
  lines.push(`Правка по живому превью (страница ${o.url}).`);
  const el = o.element;
  if (el) {
    const what = [`<${el.tag}>`, el.text ? `«${el.text.slice(0, 120)}»` : '', el.role ? `role=${el.role}` : '', el.testid ? `data-testid=${el.testid}` : '']
      .filter(Boolean).join(' ');
    lines.push(`Элемент: ${what}. Селектор: \`${el.selector}\`.`);
    if (el.nearby) lines.push(`Рядом на экране: «${el.nearby.slice(0, 200)}».`);
  }
  const shots = [o.shots?.element ? `элемент — ${o.shots.element}` : '', o.shots?.page ? `вся страница — ${o.shots.page}` : ''].filter(Boolean);
  if (shots.length) lines.push(`Скриншоты (открой их инструментом Read): ${shots.join('; ')}.`);
  if (o.errors?.length) {
    lines.push('Ошибки на странице:');
    for (const e of o.errors.slice(0, 15)) lines.push(`- ${e.kind === 'network' ? 'запрос' : 'консоль'}: ${e.text.slice(0, 300)}${e.count > 1 ? ` (×${e.count})` : ''}`);
  }
  lines.push('');
  lines.push(o.ask.trim() ? `Просьба: ${o.ask.trim()}` : 'Просьба: разберись, почему на странице эти ошибки, и исправь причину.');
  lines.push('');
  lines.push('Найди это место в коде по тексту, селектору и скриншоту, сделай правку и убедись, что страница работает (превью обновится само).');
  return lines.join('\n');
}
