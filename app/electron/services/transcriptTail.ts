// Incremental reader of one transcript (.jsonl): tokens used so far, turns, tool calls,
// what the agent did last and its last words. Only new bytes are read on each call.
// Works for the main session and for subagent transcripts (sidechain: true).
import fs from 'node:fs';

export interface LiveStats {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  turns: number;          // user prompts (not tool results, not meta)
  toolCalls: number;
  lastTool: string;       // e.g. "Edit src/cache.js"
  lastText: string;       // tail of the last assistant text
  firstPrompt: string;    // first user message (subagents: the task prompt), capped (sidechain 16000, else 4000)
  cwd: string;            // working folder seen in the transcript (worktree for subagents)
  lastAt: number;         // timestamp of the last line, ms
}

export type ToolCat = 'read' | 'edit' | 'run' | 'web' | 'other';
export function toolCategory(name: string): ToolCat {
  if (/^(Read|Grep|Glob|LS|NotebookRead)$/.test(name)) return 'read';
  if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(name)) return 'edit';
  if (/^(Bash|BashOutput|KillShell|PowerShell)$/.test(name)) return 'run';
  if (/^(WebFetch|WebSearch)$/.test(name)) return 'web';
  return 'other';
}

// One step of an agent's work, for the timeline and the feed.
export interface TailEvent {
  i: number;              // running index (stable across reads; old events may be dropped)
  at: number;
  kind: 'tool' | 'text' | 'prompt';
  label: string;          // tool: "Edit ~/x.js"; text/prompt: the text (capped)
  id?: string;            // tool_use id
  msg?: string;           // API message id (tools started in one message run in parallel)
  name?: string;          // tool name
  cat?: ToolCat;
  input?: Record<string, unknown>; // lead mode: the bits we need (subagent_type, description, questions, slug); never the prompt
  end?: number;
  error?: boolean;
  result?: string;        // start of the tool result
}
export type EventMode = false | 'all' | 'lead';
const MAX_EVENTS = 2000;
const LEAD_TOOLS = new Set(['Agent', 'Task', 'AskUserQuestion', 'ExitPlanMode']);
const PROMPT_CAP = 4000;
const SIDECHAIN_PROMPT_CAP = 16000; // developer prompts paste the whole card before the .team/<slug>/ path

// The workspace slug rule: ".../.team/<slug>/...", "mkdir -p .team/<slug>". An identical copy of
// teamBoard.ts's rule (no cross-import). File names directly under .team are not slugs.
const SLUG_IN_TEXT = /\.team\/([A-Za-z0-9][A-Za-z0-9._-]*)(?=$|[\/\s"'`)\]};,:])/g;
const NOT_SLUG = /\.(?:md|json|txt|png|jpg|jpeg|svg)$/i;
function slugsIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(SLUG_IN_TEXT)) if (!NOT_SLUG.test(m[1]) && !out.includes(m[1])) out.push(m[1]);
  return out;
}
// Tool input fields that can name a workspace path (content: only its start).
const SIGHT_FIELDS = ['file_path', 'path', 'command', 'prompt', 'pattern'] as const;
const CONTENT_SCAN = 2000;
function inputSlugs(input: any): string[] {
  if (!input || typeof input !== 'object') return [];
  const texts: string[] = SIGHT_FIELDS.map((k) => input[k]).filter((v): v is string => typeof v === 'string');
  if (typeof input.content === 'string') texts.push(input.content.slice(0, CONTENT_SCAN));
  return slugsIn(texts.join('\n'));
}
const resultText = (c: unknown): string => {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((b: any) => (typeof b === 'string' ? b : b?.text ?? '')).join('\n');
  return '';
};
const tidy = (t: string, n: number) => {
  const home = process.env.HOME;
  let x = home ? t.split(home + '/').join('~/') : t;
  x = x.trim();
  return x.length > n ? x.slice(0, n) + '…' : x;
};

const empty = (): LiveStats => ({
  input: 0, output: 0, cacheRead: 0, cacheWrite: 0, turns: 0, toolCalls: 0,
  lastTool: '', lastText: '', firstPrompt: '', cwd: '', lastAt: 0,
});

const textOf = (content: unknown): string => {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((b: any) => b?.type === 'text' && typeof b.text === 'string').map((b: any) => b.text).join('\n');
};

// "Edit src/cache.js", "Bash npm test", "Grep TODO" — short and without the home path.
export function describeTool(name: string, input: any, cwd = ''): string {
  const i = input && typeof input === 'object' ? input : {};
  let arg = i.file_path ?? i.notebook_path ?? i.command ?? i.pattern ?? i.url ?? i.query ?? i.description ?? i.path ?? '';
  if (typeof arg !== 'string') arg = '';
  if (cwd) arg = arg.split(cwd + '/').join(''); // paths inside the agent's folder: relative
  const home = process.env.HOME;
  if (home) arg = arg.split(home + '/').join('~/');
  arg = arg.replace(/\s+/g, ' ').trim();
  return (arg ? `${name} ${arg}` : name).slice(0, 160);
}

export class TranscriptTail {
  private offset = 0;
  private partial = '';
  private seen = new Set<string>();
  private seenTools = new Set<string>();
  stats: LiveStats = empty();
  events: TailEvent[] = [];
  private nextI = 0;
  private byTool = new Map<string, TailEvent>();
  // Lead mode: the first time each .team slug appears in any tool input (a run exists from then on).
  slugs = new Map<string, number>();

  readonly file: string;
  readonly sidechain: boolean; // true for subagent transcripts (every line is a sidechain)
  readonly mode: EventMode;    // collect events: all steps (subagents) or only lead markers
  constructor(file: string, sidechain = false, mode: EventMode = false) { this.file = file; this.sidechain = sidechain; this.mode = mode; }

  private push(e: Omit<TailEvent, 'i'>) {
    const ev = { ...e, i: this.nextI++ } as TailEvent;
    this.events.push(ev);
    if (ev.id) this.byTool.set(ev.id, ev);
    if (this.events.length > MAX_EVENTS) {
      const old = this.events.shift()!;
      if (old.id) this.byTool.delete(old.id);
    }
  }

  // Returns true when something changed.
  update(): boolean {
    let size = 0;
    try { size = fs.statSync(this.file).size; } catch { return false; }
    if (size < this.offset) { // rewritten: start over
      this.offset = 0; this.partial = ''; this.seen.clear(); this.seenTools.clear();
      this.stats = empty(); this.events = []; this.byTool.clear(); this.nextI = 0; this.slugs.clear();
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
    if (d.isSidechain && !this.sidechain) return;
    const s = this.stats;
    if (d.timestamp) { const t = Date.parse(d.timestamp); if (t) s.lastAt = t; }
    if (d.cwd && !s.cwd) s.cwd = d.cwd;
    const at = d.timestamp ? Date.parse(d.timestamp) || 0 : 0;
    if (d.type === 'user' && !d.isMeta) {
      const c = d.message?.content;
      const isToolResult = Array.isArray(c) && c.some((b: any) => b?.type === 'tool_result');
      const text = textOf(c);
      if (this.mode && Array.isArray(c)) {
        for (const b of c) {
          if (b?.type !== 'tool_result') continue;
          const ev = this.byTool.get(b.tool_use_id);
          if (!ev) continue;
          ev.end = at || ev.end;
          ev.error = !!b.is_error;
          ev.result = tidy(resultText(b.content), 400);
        }
      }
      if (this.mode && !isToolResult && text.trim()) {
        const isTeam = /<command-name>\/team<\/command-name>/.test(text) || /^\/team\b/.test(text.trim());
        if (this.mode === 'all' ? !s.firstPrompt : isTeam) {
          this.push({ at, kind: 'prompt', label: isTeam ? tidy((text.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1] ?? text.replace(/<[^>]+>/g, ' ').replace(/^\s*\/?team\b/, '')).replace(/\s+/g, ' '), 300) : tidy(text, 4000), name: isTeam ? 'team' : undefined });
        }
      }
      if (!isToolResult && text.trim() && !s.firstPrompt) s.firstPrompt = text.slice(0, this.sidechain ? SIDECHAIN_PROMPT_CAP : PROMPT_CAP);
      if (!isToolResult && text.trim() && !text.startsWith('<')) s.turns++;
    } else if (d.type === 'assistant' && d.message) {
      const content = Array.isArray(d.message.content) ? d.message.content : [];
      for (const b of content) {
        if (this.mode === 'all' && b?.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
          const last = this.events[this.events.length - 1];
          if (last?.kind === 'text' && last.msg === d.message.id) { if (!last.label.includes(b.text.trim())) last.label = tidy(`${last.label}\n${b.text}`, 3000); }
          else this.push({ at, kind: 'text', msg: d.message.id, label: tidy(b.text, 3000) });
        }
        if (b?.type === 'tool_use' && b.id && !this.seenTools.has(b.id)) {
          this.seenTools.add(b.id);
          s.toolCalls++;
          s.lastTool = describeTool(b.name, b.input, s.cwd);
          if (this.mode === 'all' && b.name === 'SubagentHandback' && typeof b.input?.message === 'string') {
            // The agent's final report to the lead.
            s.lastText = b.input.message.slice(-600);
            this.push({ at, kind: 'text', name: 'handback', msg: d.message.id, label: tidy(b.input.message, 6000) });
          } else if (this.mode === 'all') {
            this.push({ at, kind: 'tool', id: b.id, msg: d.message.id, name: b.name, cat: toolCategory(b.name), label: s.lastTool });
          } else if (this.mode === 'lead') {
            if (at) for (const slug of inputSlugs(b.input)) if (!this.slugs.has(slug)) this.slugs.set(slug, at);
            const isMerge = b.name === 'Bash' && /\bgit\s+merge\b/.test(String(b.input?.command ?? ''));
            if (LEAD_TOOLS.has(b.name) || isMerge) {
              const i = b.input ?? {};
              this.push({ at, kind: 'tool', id: b.id, msg: d.message.id, name: isMerge ? 'merge' : b.name, cat: toolCategory(b.name), label: s.lastTool,
                input: { subagent_type: i.subagent_type, description: i.description, questions: Array.isArray(i.questions) ? i.questions.map((q: any) => q?.question) : undefined, command: isMerge ? String(i.command).slice(0, 300) : undefined,
                  slug: b.name === 'Agent' || b.name === 'Task' ? slugsIn(typeof i.prompt === 'string' ? i.prompt : '')[0] : undefined } });
            }
          }
        }
      }
      const text = textOf(d.message.content).trim();
      if (text) s.lastText = text.slice(-600);

      const id = d.message.id ?? d.uuid;
      if (!id || this.seen.has(id)) return; // one API message spans several lines
      this.seen.add(id);
      if (d.message.model === '<synthetic>') return;
      const u = d.message.usage ?? {};
      s.input += u.input_tokens ?? 0;
      s.output += u.output_tokens ?? 0;
      s.cacheRead += u.cache_read_input_tokens ?? 0;
      s.cacheWrite += u.cache_creation_input_tokens ?? 0;
    }
  }
}
