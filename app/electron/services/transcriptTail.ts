// Incremental reader of one session transcript (.jsonl): tokens used so far, number of
// turns and the agent's last words. Only new bytes are read on each call.
import fs from 'node:fs';

export interface LiveStats {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  turns: number;          // user prompts (not tool results, not meta)
  lastText: string;       // tail of the last assistant text
}

const textOf = (content: unknown): string => {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((b: any) => b?.type === 'text' && typeof b.text === 'string').map((b: any) => b.text).join('\n');
};

export class TranscriptTail {
  private offset = 0;
  private partial = '';
  private seen = new Set<string>();
  stats: LiveStats = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, turns: 0, lastText: '' };

  readonly file: string;
  constructor(file: string) { this.file = file; }

  // Returns true when something changed.
  update(): boolean {
    let size = 0;
    try { size = fs.statSync(this.file).size; } catch { return false; }
    if (size < this.offset) { // rewritten: start over
      this.offset = 0; this.partial = ''; this.seen.clear();
      this.stats = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, turns: 0, lastText: '' };
    }
    if (size === this.offset) return false;
    const fd = fs.openSync(this.file, 'r');
    try {
      const buf = Buffer.alloc(size - this.offset);
      fs.readSync(fd, buf, 0, buf.length, this.offset);
      this.offset = size;
      const lines = (this.partial + buf.toString('utf8')).split('\n');
      this.partial = lines.pop() ?? '';
      for (const line of lines) this.line(line);
    } finally {
      fs.closeSync(fd);
    }
    return true;
  }

  private line(line: string) {
    if (!line.trim()) return;
    let d: any;
    try { d = JSON.parse(line); } catch { return; }
    if (d.isSidechain) return;
    if (d.type === 'user' && !d.isMeta) {
      const c = d.message?.content;
      const isToolResult = Array.isArray(c) && c.some((b: any) => b?.type === 'tool_result');
      if (!isToolResult && textOf(c).trim() && !textOf(c).startsWith('<')) this.stats.turns++;
    } else if (d.type === 'assistant' && d.message) {
      const text = textOf(d.message.content).trim();
      if (text) this.stats.lastText = text.slice(-600);
      const id = d.message.id ?? d.uuid;
      if (!id || this.seen.has(id)) return; // one API message spans several lines
      this.seen.add(id);
      if (d.message.model === '<synthetic>') return;
      const u = d.message.usage ?? {};
      this.stats.input += u.input_tokens ?? 0;
      this.stats.output += u.output_tokens ?? 0;
      this.stats.cacheRead += u.cache_read_input_tokens ?? 0;
      this.stats.cacheWrite += u.cache_creation_input_tokens ?? 0;
    }
  }
}
