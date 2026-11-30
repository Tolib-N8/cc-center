import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { SessionMeta, SearchHit, TranscriptItem } from '../shared';

let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
let latest: SessionMeta[] = [];

function call<T>(msg: object): Promise<T> {
  if (!worker) {
    worker = new Worker(fileURLToPath(new URL('./sessionsWorker.js', import.meta.url)));
    worker.on('message', (m) => {
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      if (m.error) p.reject(new Error(String(m.error))); else p.resolve(m.result);
    });
    worker.on('error', (e) => { for (const p of pending.values()) p.reject(e as Error); pending.clear(); worker = null; });
  }
  const id = ++seq;
  return new Promise<T>((resolve, reject) => { pending.set(id, { resolve, reject }); worker!.postMessage({ ...msg, id }); });
}

export async function listSessions(): Promise<SessionMeta[]> {
  latest = await call<SessionMeta[]>({ type: 'index' });
  return latest;
}

export const cachedSessions = () => latest;

export function searchSessions(q: string): Promise<SearchHit[]> {
  return call<SearchHit[]>({ type: 'search', q, files: latest.map((s) => s.file) });
}

export function readTranscript(sessionId: string): Promise<TranscriptItem[]> {
  const s = latest.find((x) => x.sessionId === sessionId);
  if (!s) return Promise.resolve([]);
  return call<TranscriptItem[]>({ type: 'transcript', file: s.file });
}
