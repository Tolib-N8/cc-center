// Does a tab wait for the user's decision? Shared by the tray, the team banner and the decision chip,
// so all three decide the same way. No imports: the renderer imports this file too.

export interface Decision { kind: 'question' | 'plan'; text: string }

export const PLAN_DECISION_TEXT = 'План готов. Прими или отклони его в терминале';

export function decisionOf(status: string, statusText: string): Decision | null {
  if (status !== 'waiting') return null;
  const t = (statusText ?? '').trim();
  const q = /^вопрос:\s*(.*)$/s.exec(t);
  if (q) return { kind: 'question', text: q[1].trim() };
  if (/^план ждёт/.test(t)) return { kind: 'plan', text: PLAN_DECISION_TEXT };
  return null;
}
