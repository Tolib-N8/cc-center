// Worker thread: indexes ~/.claude/projects transcripts, searches and reads them.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { parentPort } from 'node:worker_threads';
import type { SessionMeta, TranscriptItem, SearchHit } from '../shared';

const ROOT = process.env.CCS_CLAUDE_PROJECTS || path.join(os.homedir(), '.claude', 'projects');
const CACHE = path.join(process.env.CCS_HOME || path.join(os.homedir(), '.cc-center'), 'sessions-index.json');
const CACHE_VERSION = 2;

function textOf(content: any): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((c) => c?.type === 'text' && typeof c.text === 'string').map((c) => c.text).join('\n');
}

// Prompts that are really slash-command plumbing or injected context.
const isNoise = (t: string) => !t.trim() || /^<(command-|local-command|system-reminder|bash-|task-notification)/.test(t.trim());

async function* lines(file: string) {
  const rl = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line) continue;
    try { yield JSON.parse(line); } catch {}
  }
}

async function indexFile(file: string): Promise<SessionMeta | null> {
  const m: SessionMeta = {
    sessionId: path.basename(file, '.jsonl'), file, project: '', title: '', firstPrompt: '', gitBranch: null,
    startedAt: 0, updatedAt: 0, userMessages: 0, assistantMessages: 0, models: {},
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, accountUuid: null, daily: {},
  };
  const seen = new Set<string>();
  for await (const d of lines(file)) {
    const ts = d.timestamp ? Date.parse(d.timestamp) : 0;
    if (ts) { if (!m.startedAt || ts < m.startedAt) m.startedAt = ts; if (ts > m.updatedAt) m.updatedAt = ts; }
    if (d.cwd && !m.project) m.project = d.cwd;
    if (d.gitBranch && !m.gitBranch) m.gitBranch = d.gitBranch;
    if (d.accountUuid && !m.accountUuid) m.accountUuid = d.accountUuid;
    if (d.type === 'ai-title' && d.aiTitle) m.title = d.aiTitle;
    if (d.isSidechain) continue;
    if (d.type === 'user' && !d.isMeta) {
      const t = textOf(d.message?.content);
      if (!isNoise(t)) { m.userMessages++; if (!m.firstPrompt) m.firstPrompt = t.slice(0, 400); }
    } else if (d.type === 'assistant' && d.message) {
      const id = d.message.id ?? d.uuid;
      if (seen.has(id)) continue; // one API message is split over several lines
      seen.add(id);
      m.assistantMessages++;
      const model = d.message.model ?? 'unknown';
      if (model === '<synthetic>') continue;
      m.models[model] = (m.models[model] ?? 0) + 1;
      const u = d.message.usage ?? {};
      m.tokens.input += u.input_tokens ?? 0;
      m.tokens.output += u.output_tokens ?? 0;
      m.tokens.cacheRead += u.cache_read_input_tokens ?? 0;
      m.tokens.cacheWrite += u.cache_creation_input_tokens ?? 0;
      if (ts) {
        const day = new Date(ts).toISOString().slice(0, 10);
        const bucket = (m.daily[day] ??= {});
        bucket[model] = (bucket[model] ?? 0) + (u.input_tokens ?? 0) + (u.output_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
      }
    }
  }
  if (!m.userMessages && !m.assistantMessages) return null;
  if (!m.title) m.title = m.firstPrompt.split('\n')[0].slice(0, 120) || 'Без названия';
  return m;
}

function listFiles(): string[] {
  const out: string[] = [];
  let dirs: string[] = [];
  try { dirs = fs.readdirSync(ROOT); } catch { return out; }
  for (const d of dirs) {
    const full = path.join(ROOT, d);
    let entries: string[] = [];
    try { entries = fs.readdirSync(full); } catch { continue; }
    for (const e of entries) if (e.endsWith('.jsonl')) out.push(path.join(full, e));
  }
  return out;
}

type Cache = { v: number; files: Record<string, { mtime: number; size: number; meta: SessionMeta | null }> };

async function index(): Promise<SessionMeta[]> {
  let cache: Cache = { v: CACHE_VERSION, files: {} };
  try { const c = JSON.parse(fs.readFileSync(CACHE, 'utf8')); if (c.v === CACHE_VERSION) cache = c; } catch {}
  const next: Cache = { v: CACHE_VERSION, files: {} };
  for (const f of listFiles()) {
    let st: fs.Stats;
    try { st = fs.statSync(f); } catch { continue; }
    const hit = cache.files[f];
    if (hit && hit.mtime === st.mtimeMs && hit.size === st.size) { next.files[f] = hit; continue; }
    try { next.files[f] = { mtime: st.mtimeMs, size: st.size, meta: await indexFile(f) }; } catch {}
  }
  try {
    fs.mkdirSync(path.dirname(CACHE), { recursive: true });
    fs.writeFileSync(CACHE + '.tmp', JSON.stringify(next));
    fs.renameSync(CACHE + '.tmp', CACHE);
  } catch {}
  return Object.values(next.files).map((x) => x.meta).filter((m): m is SessionMeta => !!m)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

async function search(q: string, files: string[]): Promise<SearchHit[]> {
  const needle = q.toLowerCase();
  const hits: SearchHit[] = [];
  for (const f of files) {
    for await (const d of lines(f)) {
      if (d.type !== 'user' && d.type !== 'assistant') continue;
      const t = textOf(d.message?.content);
      const i = t.toLowerCase().indexOf(needle);
      if (i >= 0) {
        const s = Math.max(0, i - 60);
        hits.push({ sessionId: path.basename(f, '.jsonl'), snippet: (s ? '…' : '') + t.slice(s, i + needle.length + 100).replace(/\s+/g, ' ') });
        break;
      }
    }
    if (hits.length >= 200) break;
  }
  return hits;
}

async function transcript(file: string): Promise<TranscriptItem[]> {
  const items: TranscriptItem[] = [];
  const seen = new Set<string>();
  for await (const d of lines(file)) {
    if (d.isSidechain || d.isMeta) continue;
    const at = d.timestamp ? Date.parse(d.timestamp) : null;
    const content = d.message?.content;
    if (d.type === 'user') {
      const t = textOf(content);
      if (!isNoise(t)) items.push({ role: 'user', text: t, at });
    } else if (d.type === 'assistant') {
      const key = `${d.message?.id}:${d.uuid}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const t = textOf(content);
      if (t.trim()) items.push({ role: 'assistant', text: t, at });
      if (Array.isArray(content)) {
        for (const c of content) {
          if (c?.type !== 'tool_use') continue;
          const inp = c.input ?? {};
          const arg = inp.command ?? inp.file_path ?? inp.pattern ?? inp.description ?? inp.url ?? '';
          items.push({ role: 'tool', text: `${c.name}${arg ? ': ' + String(arg).slice(0, 200) : ''}`, at });
        }
      }
    }
    if (items.length > 3000) break;
  }
  return items;
}

parentPort!.on('message', async (msg: any) => {
  try {
    let result: any;
    if (msg.type === 'index') result = await index();
    else if (msg.type === 'search') result = await search(msg.q, msg.files);
    else if (msg.type === 'transcript') result = await transcript(msg.file);
    parentPort!.postMessage({ id: msg.id, result });
  } catch (e: any) {
    parentPort!.postMessage({ id: msg.id, error: e.message });
  }
});
