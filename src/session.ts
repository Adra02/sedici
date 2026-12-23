// Sessione ZENO 2.2.3: snapshot sincrono in localStorage (sopravvive a
// cambio app, schermo spento e processo ucciso) + job audio in IndexedDB.
// localStorage è scelto apposta: pagehide/visibilitychange non possono
// aspettare una transazione IndexedDB prima che Android congeli la WebView.
export type AppTab = 'beat' | 'progetti' | 'remix';
export type ProductionJobStatus = 'in-corso' | 'da-confermare' | 'pronta' | 'errore' | 'annullata';
export type ProductionJob = {
  id: string; kind: 'demo' | 'studio-export' | 'studio-render' | 'allineamento' | 'registrazione';
  title: string; status: ProductionJobStatus; phase: string; ratio: number;
  startedAt: number; updatedAt: number; projectId?: string; demoName?: string;
  settings?: unknown; lyrics?: string; keyText?: string; error?: string;
  resultProjectId?: string; notifiedAt?: number; onlineJobId?: string;
  onlineWatchStatus?: 'watching' | 'done' | 'error';
};
export type StudioSession = {
  tab?: string; writeView?: string; tool?: string; cursorLine?: number;
  selectionStart?: number; selectionEnd?: number; textareaScrollTop?: number;
  focusGroup?: number; playhead?: number; wasPlaying?: boolean;
  loop?: { start: number; end: number; label: string };
  metro?: boolean; metroVol?: number; countdown?: boolean;
  selectedTrack?: string; selectedClip?: string; zoom?: number;
  showAllTracks?: boolean; snapOn?: boolean; punchIn?: number; punchOut?: number; punchLabel?: string; editorPanel?: string; restartPoint?: number; exportName?: string;
  monitor?: boolean; importText?: string; rhymeQuery?: string;
  includeEnglish?: boolean; rhymeSyllables?: number; selectedAttack?: string;
  shiftFollowing?: boolean; attackZoom?: number; abMode?: string;
  scrollY?: number; scrollByTab?: Record<string, number>;
  recordTarget?: unknown; alignmentCorrections?: Record<number, { start: number; end: number }>;
};
export type RemixSession = {
  settings?: unknown; lyrics?: string; keyText?: string; scrollY?: number;
  demoName?: string; demoDuration?: number; job?: ProductionJob;
  alignmentCorrections?: Record<number, { start: number; end: number }>;
  audioTimes?: Record<string, number>;
  result?: { projectId?: string; savedProjectId?: string; title?: string; selectedPreset?: string; at: number };
};
export type ZenoSession = {
  version: 1; savedAt: number;
  app: { tab: AppTab; openProjectId?: string; beatQuery: string; folder: string; onlyFav: boolean; projectQuery: string; scrollY: number };
  studio: Record<string, StudioSession>;
  remix: RemixSession;
  notificationTarget?: { tab?: AppTab; projectId?: string; at: number };
};
const KEY = 'zeno-session-v1';
const BACKUP_KEY = 'zeno-session-v1-backup';
export const emptySession = (): ZenoSession => ({
  version: 1, savedAt: 0,
  app: { tab: 'beat', beatQuery: '', folder: 'Tutte', onlyFav: false, projectQuery: '', scrollY: 0 },
  studio: {}, remix: {},
});
const obj = (v: unknown): Record<string, any> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, any> : {};
const num = (v: unknown, fallback = 0) => Number.isFinite(Number(v)) ? Number(v) : fallback;
const str = (v: unknown, fallback = '') => typeof v === 'string' ? v : fallback;
export function normalizeSession(raw: unknown): ZenoSession {
  const r = obj(raw); const app = obj(r.app); const base = emptySession();
  const tab = ['beat', 'progetti', 'remix'].includes(app.tab) ? app.tab as AppTab : base.app.tab;
  return {
    version: 1, savedAt: num(r.savedAt),
    app: {
      tab, openProjectId: typeof app.openProjectId === 'string' ? app.openProjectId : undefined,
      beatQuery: str(app.beatQuery), folder: str(app.folder, 'Tutte') || 'Tutte',
      onlyFav: app.onlyFav === true, projectQuery: str(app.projectQuery),
      scrollY: Math.max(0, num(app.scrollY)),
    },
    studio: obj(r.studio) as Record<string, StudioSession>,
    remix: obj(r.remix) as RemixSession,
    notificationTarget: obj(r.notificationTarget).at ? obj(r.notificationTarget) as ZenoSession['notificationTarget'] : undefined,
  };
}
let memory: ZenoSession | undefined;
export function loadSession(storage: Pick<Storage, 'getItem'> | undefined = safeStorage()): ZenoSession {
  if (memory && !storage) return memory;
  for (const key of [KEY, BACKUP_KEY]) {
    try {
      const raw = storage?.getItem(key);
      if (raw) { memory = normalizeSession(JSON.parse(raw)); return memory; }
    } catch { /* prova la copia di riserva */ }
  }
  memory = emptySession(); return memory;
}
function safeStorage(): Storage | undefined {
  try { return typeof localStorage !== 'undefined' ? localStorage : undefined; } catch { return undefined; }
}
export function saveSession(next: ZenoSession, storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = safeStorage()): ZenoSession {
  const clean = normalizeSession({ ...next, savedAt: Date.now() });
  memory = clean;
  if (storage) {
    try {
      const previous = storage.getItem(KEY);
      if (previous) storage.setItem(BACKUP_KEY, previous);
      storage.setItem(KEY, JSON.stringify(clean));
    } catch { /* quota: la copia in memoria + IndexedDB progetti restano */ }
  }
  return clean;
}
export function patchSession(patch: (draft: ZenoSession) => void): ZenoSession {
  const draft = structuredClone(loadSession()); patch(draft); return saveSession(draft);
}
export function patchAppSession(patch: Partial<ZenoSession['app']>): ZenoSession {
  return patchSession(d => { d.app = { ...d.app, ...patch }; });
}
export function patchStudioSession(projectId: string, patch: StudioSession): ZenoSession {
  return patchSession(d => { d.studio[projectId] = { ...(d.studio[projectId] ?? {}), ...patch }; });
}
export function patchRemixSession(patch: RemixSession): ZenoSession {
  return patchSession(d => { d.remix = { ...d.remix, ...patch }; });
}
export function shouldResumeJob(job?: ProductionJob): boolean {
  return !!job && (job.status === 'in-corso' || job.status === 'errore');
}
/** Applica al job salvato lo stato del watcher nativo online (background):
 * done resta "in-corso" finché JS non ha scaricato e salvato il risultato,
 * così la ripresa dopo processo ucciso scarica invece di ricominciare. */
export function applyOnlineWatchState(job: ProductionJob, watch?: {
  jobId?: string; status?: string; phase?: string; ratio?: number;
  error?: string; updatedAt?: number;
}): ProductionJob {
  if (!watch?.status) return job;
  const base = { ...job, onlineJobId: watch.jobId ?? job.onlineJobId, updatedAt: watch.updatedAt || Date.now() };
  if (watch.status === 'done') {
    return { ...base, onlineWatchStatus: 'done', phase: watch.phase || 'Traccia pronta da scaricare', ratio: 1 };
  }
  if (watch.status === 'error') {
    return { ...base, onlineWatchStatus: 'error', status: 'errore',
      phase: 'Produzione online interrotta', error: watch.error ?? job.error };
  }
  return { ...jobProgress(base, watch.phase || job.phase, watch.ratio ?? job.ratio),
    onlineWatchStatus: 'watching' };
}
export function jobProgress(job: ProductionJob, phase: string, ratio: number): ProductionJob {
  return { ...job, phase, ratio: Math.max(job.ratio || 0, Math.min(1, Math.max(0, ratio))), updatedAt: Date.now(), status: 'in-corso' };
}
export function installSessionFlush(flush: () => void): () => void {
  const onVisibility = () => { if (document.hidden) flush(); };
  const onPageHide = () => flush();
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pagehide', onPageHide);
  window.addEventListener('beforeunload', onPageHide);
  return () => {
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pagehide', onPageHide);
    window.removeEventListener('beforeunload', onPageHide);
  };
}
