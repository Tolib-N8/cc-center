import fs from 'node:fs';
import path from 'node:path';
import { CCS_DIR, writeJsonAtomic } from '../../../src/paths.js';
import { CLAUDE_JSON } from '../../../src/paths.js';
import type { AppState, Preset, Project } from '../shared';

const FILE = path.join(CCS_DIR, 'app.json');

const DEFAULT_PRESETS: Preset[] = [
  { id: 'default', name: 'Обычный', model: '', effort: '', permissionMode: '', appendSystemPrompt: '' },
  { id: 'fast', name: 'Быстро', model: 'sonnet', effort: 'low', permissionMode: '', appendSystemPrompt: '' },
  { id: 'deep', name: 'Глубоко', model: 'opus', effort: 'max', permissionMode: 'plan', appendSystemPrompt: '' },
  { id: 'autopilot', name: 'Автопилот', model: '', effort: 'high', permissionMode: 'auto', appendSystemPrompt: '' },
];

const DEFAULT_SNIPPETS = [
  { id: 's1', title: 'Ревью изменений', text: 'Посмотри git diff и найди баги, проблемы с безопасностью и места, которые стоит упростить.' },
  { id: 's2', title: 'Написать тесты', text: 'Напиши тесты для кода, который мы только что изменили, и запусти их.' },
  { id: 's3', title: 'Объясни проект', text: 'Кратко объясни структуру этого проекта: основные модули, как их запускать и тестировать.' },
  { id: 's4', title: 'Коммит', text: 'Сделай коммит текущих изменений с понятным сообщением.' },
];

function importProjects(): Project[] {
  try {
    const d = JSON.parse(fs.readFileSync(CLAUDE_JSON, 'utf8'));
    return Object.keys(d.projects ?? {})
      .filter((p) => p.startsWith('/') && !p.startsWith('/private/') && !p.startsWith('/tmp') && fs.existsSync(p))
      .map((p) => ({ path: p, name: path.basename(p) || p, pinned: false }));
  } catch {
    return [];
  }
}

let state: AppState | null = null;

export function getState(): AppState {
  if (state) return state;
  let saved: Partial<AppState> = {};
  try { saved = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch {}
  state = {
    projects: saved.projects ?? importProjects(),
    presets: saved.presets?.length ? saved.presets : DEFAULT_PRESETS,
    snippets: saved.snippets ?? DEFAULT_SNIPPETS,
    settings: {
      autoSwitch: true, notifications: true, defaultPresetId: 'default',
      answerPermissionsInApp: true, switchAt: 90, queueParallel: 2, quickHotkey: 'Command+Shift+Space',
      autoReview: true, reviewModel: 'sonnet',
      ...(saved.settings ?? {}),
    },
  };
  if (!saved.projects) save();
  return state;
}

export function save() {
  if (state) writeJsonAtomic(FILE, state);
}

export function update(patch: Partial<AppState>): AppState {
  state = { ...getState(), ...patch };
  save();
  return state;
}

export function touchProject(cwd: string) {
  const s = getState();
  let p = s.projects.find((x) => x.path === cwd);
  if (!p) { p = { path: cwd, name: path.basename(cwd) || cwd, pinned: false }; s.projects.push(p); }
  p.lastOpened = Date.now();
  save();
}

export function presetById(id?: string): Preset {
  const s = getState();
  return s.presets.find((p) => p.id === id) ?? s.presets.find((p) => p.id === s.settings.defaultPresetId) ?? s.presets[0];
}
