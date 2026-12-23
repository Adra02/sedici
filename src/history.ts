import { normalizeProject, type Project } from './core';

/** Storico annulla/ripristina salvato sul telefono, per progetto. */
export const HISTORY_CAP = 15;
export const historyKey = (projectId: string) => `zeno-history-v1:${projectId}`;
type StorageLike = { getItem(k: string): string | null; setItem(k: string, v: string): void };

export function loadHistory(
  projectId: string, storage?: StorageLike,
): { past: Project[]; future: Project[] } {
  try {
    const raw = (storage ?? globalThis.localStorage)?.getItem(historyKey(projectId));
    if (!raw) return { past: [], future: [] };
    const data = JSON.parse(raw) as { past?: unknown[]; future?: unknown[] };
    const clean = (list?: unknown[]) => (Array.isArray(list) ? list : [])
      .slice(-HISTORY_CAP)
      .map(item => normalizeProject(item as Project))
      .filter(p => p.id === projectId);
    return { past: clean(data.past), future: clean(data.future) };
  } catch { return { past: [], future: [] }; }
}

export function saveHistory(
  projectId: string, past: Project[], future: Project[], storage?: StorageLike,
): boolean {
  const store = storage ?? globalThis.localStorage;
  if (!store) return false;
  // Se il telefono è pieno, riduci lo storico invece di perderlo tutto.
  for (const cap of [HISTORY_CAP, 8, 4, 1]) {
    try {
      store.setItem(historyKey(projectId), JSON.stringify({
        past: past.slice(-cap), future: future.slice(0, cap),
      }));
      return true;
    } catch { /* riprova più corto */ }
  }
  return false;
}

/** Snapshot sincrono progetto: sopravvive a kill dentro i 300 ms di debounce IndexedDB. */
export const projectSnapshotKey = (projectId: string) => `zeno-project-snapshot-v1:${projectId}`;
export function saveProjectSnapshot(project: Project, storage?: StorageLike): boolean {
  try {
    (storage ?? globalThis.localStorage)?.setItem(
      projectSnapshotKey(project.id), JSON.stringify(project));
    return true;
  } catch { return false; }
}
/** Snapshot solo se più nuovo del progetto caricato da IndexedDB. */
export function loadNewerProjectSnapshot(
  loaded: Project, storage?: StorageLike,
): Project | undefined {
  try {
    const raw = (storage ?? globalThis.localStorage)?.getItem(projectSnapshotKey(loaded.id));
    if (!raw) return undefined;
    const snapshot = normalizeProject(JSON.parse(raw) as Project);
    return snapshot.id === loaded.id && snapshot.updatedAt > loaded.updatedAt
      ? snapshot : undefined;
  } catch { return undefined; }
}
