import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TranscriptTail } from '../electron/services/transcriptTail.ts';

const line = (o) => JSON.stringify(o) + '\n';
const asst = (id, text, usage) => line({ type: 'assistant', message: { id, model: 'claude-opus-5-5', content: [{ type: 'text', text }], usage } });

test('counts tokens once per API message, reads incrementally', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ccs-tail-')), 's.jsonl');
  const u = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 20 };
  fs.writeFileSync(f, line({ type: 'user', message: { content: 'сделай X' } }) + asst('m1', 'Начинаю', u) + asst('m1', 'Начинаю', u));
  const t = new TranscriptTail(f);
  assert.equal(t.update(), true);
  assert.deepEqual(t.stats, { input: 10, output: 5, cacheRead: 100, cacheWrite: 20, turns: 1, lastText: 'Начинаю' });
  assert.equal(t.update(), false, 'nothing new');

  // tool result is not a turn; a half-written line waits for its end
  const half = asst('m2', 'Готово', u);
  fs.appendFileSync(f, line({ type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } }) + half.slice(0, 20));
  t.update();
  assert.equal(t.stats.turns, 1);
  assert.equal(t.stats.output, 5);
  fs.appendFileSync(f, half.slice(20) + line({ type: 'assistant', isSidechain: true, message: { id: 'x', usage: { output_tokens: 999 } } }));
  t.update();
  assert.equal(t.stats.output, 10);
  assert.equal(t.stats.lastText, 'Готово');
});
