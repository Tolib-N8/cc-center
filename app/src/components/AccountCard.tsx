import type { AccountInfo } from '../lib/api';
import { Gauge } from './Gauge';
import { fmtReset, forecastText } from '../lib/format';

export function AccountCard({ a, onClick, big }: { a: AccountInfo; onClick?: () => void; big?: boolean }) {
  const reset = a.five?.resetsAt && a.five.pct >= 60 ? `сброс 5ч через ${fmtReset(a.five.resetsAt)}` : '';
  return (
    <div
      className={`acct${a.active ? ' active' : ''}${big ? ' acct-big card' : ''}`}
      onClick={onClick}
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
      onKeyDown={(e) => { if (onClick && (e.key === 'Enter' || e.key === ' ')) onClick(); }}
      title={a.active ? 'Активный аккаунт' : `Переключиться на «${a.name}»`}
    >
      <div className="acct-top">
        <span className="acct-name">{a.name}</span>
        <span className="acct-mail">{a.email}</span>
        {a.plan ? <span className="acct-plan">{a.plan}</span> : null}
      </div>
      {a.error && !a.five ? (
        <div className="acct-err">Лимиты недоступны: {a.error}</div>
      ) : (
        <>
          <Gauge label="5 ч" w={a.five} big={big} />
          <Gauge label="неделя" w={a.week} big={big} />
        </>
      )}
      {(() => {
        const f = forecastText(a.forecast);
        return f ? <div className={`acct-fc${f.hot ? ' hot' : ''}`} title="Прогноз по расходу за последний час">{f.text}</div> : null;
      })()}
      {!big && reset ? <div className="acct-err" style={{ marginTop: 5 }}>{reset}</div> : null}
    </div>
  );
}
