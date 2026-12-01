import { ShieldQuestion } from 'lucide-react';
import { answerPerm, set } from '../lib/store';
import { roleLabel } from './team/parts';
import type { PermissionInfo } from '../lib/api';

// One permission request from an agent. `inline` = the banner above the active
// terminal (adds "answer in terminal"); otherwise the compact sidebar card.
export function PermissionCard({ p, inline }: { p: PermissionInfo; inline?: boolean }) {
  const open = () => set({ view: 'agents', activeTab: p.tabId });
  return (
    <div className={`perm${inline ? ' perm-inline' : ''}`}>
      <div className="perm-head" onClick={inline ? undefined : open} role={inline ? undefined : 'button'} title={inline ? undefined : 'Открыть вкладку'}>
        <ShieldQuestion size={14} />
        {inline ? <span>{p.agentType ? `${roleLabel(p.agentType)} просит разрешение` : 'Claude просит разрешение'}</span> : <span className="perm-tab">{p.tabTitle}{p.agentType ? ` · ${roleLabel(p.agentType)}` : ''}</span>}
        <span className="perm-tool">{p.toolName}</span>
      </div>
      <div className="perm-what" title={p.summary}>{p.summary || 'без подробностей'}</div>
      <div className="perm-actions">
        <button className="btn primary" onClick={() => answerPerm(p.id, 'allow')} title={inline ? '⌘⏎' : undefined}>Разрешить</button>
        {p.alwaysLabel ? (
          <button className="btn" onClick={() => answerPerm(p.id, 'always')} title={`Больше не спрашивать: ${p.alwaysLabel}`}>Всегда</button>
        ) : null}
        <button className="btn ghost danger" onClick={() => answerPerm(p.id, 'deny')}>Отказать</button>
        {inline ? (
          <button className="btn ghost" onClick={() => answerPerm(p.id, 'terminal')} title="Убрать карточку: ответить можно и в самом терминале">Скрыть</button>
        ) : null}
      </div>
      {inline ? (
        <div className="perm-note">
          {p.alwaysLabel ? `«Всегда» больше не будет спрашивать: ${p.alwaysLabel}. ` : ''}Тот же вопрос есть в терминале, отвечать можно там или здесь.
        </div>
      ) : null}
    </div>
  );
}
