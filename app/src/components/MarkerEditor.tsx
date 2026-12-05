// Draw on a screenshot (marker or box), then send it to the agent with a few words.
import { useEffect, useRef, useState } from 'react';
import { Highlighter, Square, Undo2, Trash2, Send, X } from 'lucide-react';

type Tool = 'pen' | 'rect';
interface Stroke { tool: Tool; color: string; points: [number, number][] }
const COLORS = ['#ff2d2d', '#ffd400', '#18c964'];

function draw(ctx: CanvasRenderingContext2D, strokes: Stroke[], width: number) {
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  for (const s of strokes) {
    ctx.strokeStyle = s.color;
    ctx.lineWidth = width;
    if (s.tool === 'rect' && s.points.length > 1) {
      const [a, b] = [s.points[0], s.points[s.points.length - 1]];
      ctx.strokeRect(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));
    } else if (s.points.length) {
      ctx.globalAlpha = 0.85;
      ctx.beginPath();
      ctx.moveTo(s.points[0][0], s.points[0][1]);
      for (const p of s.points.slice(1)) ctx.lineTo(p[0], p[1]);
      if (s.points.length === 1) ctx.lineTo(s.points[0][0] + 0.1, s.points[0][1]);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
  }
}

export function MarkerEditor({ src, title, hint, onSend, onCancel }: {
  src: string;                       // data URL
  title: string;
  hint?: string;
  onSend: (markedDataUrl: string, ask: string, marked: boolean) => Promise<boolean>;
  onCancel: () => void;
}) {
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [strokes, setStrokes] = useState<Stroke[]>([]);
  const [tool, setTool] = useState<Tool>('pen');
  const [color, setColor] = useState(COLORS[0]);
  const [ask, setAsk] = useState('');
  const [busy, setBusy] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawing = useRef<Stroke | null>(null);

  useEffect(() => { const i = new Image(); i.onload = () => setImg(i); i.src = src; }, [src]);
  const lineWidth = img ? Math.max(4, Math.round(img.naturalWidth / 160)) : 4;

  // The canvas works in image pixels; CSS scales it to fit.
  useEffect(() => {
    const c = canvas.current;
    if (!c || !img) return;
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(img, 0, 0);
    draw(ctx, drawing.current ? [...strokes, drawing.current] : strokes, lineWidth);
  });

  const at = (e: React.PointerEvent): [number, number] => {
    const r = canvas.current!.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * canvas.current!.width, ((e.clientY - r.top) / r.height) * canvas.current!.height];
  };
  const [, force] = useState(0);
  const down = (e: React.PointerEvent) => { canvas.current!.setPointerCapture(e.pointerId); drawing.current = { tool, color, points: [at(e)] }; force((n) => n + 1); };
  const move = (e: React.PointerEvent) => {
    if (!drawing.current) return;
    const p = at(e);
    if (drawing.current.tool === 'rect') drawing.current.points = [drawing.current.points[0], p];
    else drawing.current.points.push(p);
    force((n) => n + 1);
  };
  const up = () => { if (drawing.current) { const s = drawing.current; drawing.current = null; setStrokes((x) => [...x, s]); } };

  const send = async () => {
    if (!canvas.current || busy) return;
    setBusy(true);
    const ok = await onSend(canvas.current.toDataURL('image/png'), ask, strokes.length > 0);
    setBusy(false);
    if (!ok) return;
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onCancel(); }
      else if (e.metaKey && e.key.toLowerCase() === 'z' && !(e.target instanceof HTMLTextAreaElement)) { e.preventDefault(); setStrokes((x) => x.slice(0, -1)); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onCancel]);

  return (
    <div className="mk-overlay" role="dialog" aria-label={title}>
      <div className="mk-box">
        <div className="mk-head">
          <b>{title}</b>
          <span className="muted mk-hint">{hint ?? 'Обведи маркером или рамкой место, о котором речь'}</span>
          <span style={{ flex: 1 }} />
          <div className="mk-tools">
            <button className={`icon-btn${tool === 'pen' ? ' on' : ''}`} title="Маркер" onClick={() => setTool('pen')}><Highlighter size={15} /></button>
            <button className={`icon-btn${tool === 'rect' ? ' on' : ''}`} title="Рамка" onClick={() => setTool('rect')}><Square size={15} /></button>
            {COLORS.map((c) => <button key={c} className={`mk-color${color === c ? ' on' : ''}`} style={{ background: c }} title="Цвет" onClick={() => setColor(c)} />)}
            <button className="icon-btn" title="Отменить (⌘Z)" disabled={!strokes.length} onClick={() => setStrokes((x) => x.slice(0, -1))}><Undo2 size={15} /></button>
            <button className="icon-btn" title="Стереть всё" disabled={!strokes.length} onClick={() => setStrokes([])}><Trash2 size={15} /></button>
          </div>
          <button className="icon-btn" title="Закрыть (Esc)" onClick={onCancel}><X size={16} /></button>
        </div>
        <div className="mk-stage">
          {img ? <canvas ref={canvas} className="mk-canvas" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} /> : <div className="muted">Загружаю картинку…</div>}
        </div>
        <div className="mk-foot">
          <textarea className="input" autoFocus rows={2} value={ask} onChange={(e) => setAsk(e.target.value)}
            placeholder="Что тут не так и как должно быть? Например: «на телефоне кнопка уезжает за край, сделай её на всю ширину»"
            onKeyDown={(e) => { if (e.key === 'Enter' && e.metaKey) { e.preventDefault(); void send(); } }} />
          <div className="mk-actions">
            <span className="muted pv-small">{strokes.length ? `Отметок: ${strokes.length}` : 'Можно и без отметок'}</span>
            <span style={{ flex: 1 }} />
            <button className="btn ghost" onClick={onCancel}>Отмена</button>
            <button className="btn primary" disabled={busy || !img || !ask.trim()} onClick={send} title="⌘⏎"><Send size={13} /> Отправить агенту</button>
          </div>
        </div>
      </div>
    </div>
  );
}
