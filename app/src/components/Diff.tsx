// Minimal unified-diff renderer with old/new line numbers.
interface Row { kind: 'add' | 'del' | 'ctx' | 'hunk' | 'note'; text: string; a: number | null; b: number | null }

function parse(diff: string): Row[] {
  const rows: Row[] = [];
  let a = 0, b = 0, inHunk = false;
  for (const line of diff.split('\n')) {
    if (line.startsWith('@@')) {
      const m = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/);
      if (m) { a = +m[1]; b = +m[2]; inHunk = true; rows.push({ kind: 'hunk', text: `строка ${b}${m[3].trim() ? '  ' + m[3].trim() : ''}`, a: null, b: null }); }
      continue;
    }
    if (!inHunk) {
      if (line.startsWith('Binary files')) rows.push({ kind: 'note', text: 'Двоичный файл, построчного диффа нет', a: null, b: null });
      continue; // diff/index/---/+++ headers
    }
    if (line.startsWith('+')) rows.push({ kind: 'add', text: line.slice(1), a: null, b: b++ });
    else if (line.startsWith('-')) rows.push({ kind: 'del', text: line.slice(1), a: a++, b: null });
    else if (line.startsWith('\\')) rows.push({ kind: 'note', text: line.slice(2), a: null, b: null });
    else if (line.length || rows.length) rows.push({ kind: 'ctx', text: line.slice(1), a: a++, b: b++ });
  }
  while (rows.length && rows[rows.length - 1].kind === 'ctx' && rows[rows.length - 1].text === '' ) rows.pop();
  return rows;
}

export function Diff({ text }: { text: string }) {
  const rows = parse(text);
  if (!rows.length) return <div className="diff-empty">Изменений в содержимом нет (например, поменялись только права файла).</div>;
  return (
    <div className="diff" role="table" aria-label="Изменения в файле">
      {rows.map((r, i) => (
        <div key={i} className={`dl ${r.kind}`} role="row">
          <span className="ln">{r.a ?? ''}</span>
          <span className="ln">{r.b ?? ''}</span>
          <span className="sg">{r.kind === 'add' ? '+' : r.kind === 'del' ? '−' : ''}</span>
          <span className="tx">{r.text || ' '}</span>
        </div>
      ))}
    </div>
  );
}
