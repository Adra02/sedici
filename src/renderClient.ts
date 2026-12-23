/**
 * Client render background ZENO 2.6.
 * - Web Worker dedicato per job: UI mai bloccata dal DSP.
 * - Abort = terminate() immediato del worker: cancellazione reale,
 *   anche in mezzo a un loop DSP lungo (latest-wins sugli slider).
 * - PCM copiato e trasferito (transferable): gli originali in cache
 *   non vengono mai staccati né modificati.
 * - Se il Worker non è disponibile/crasha, chi chiama ripiega sul
 *   render inline con yield frequenti (stesso risultato).
 */
import type { Pcm } from './audio';
import type { Project } from './core';
import type { RenderProgress, renderStudioMix } from './studioFx';

export type StudioRenderResult = Awaited<ReturnType<typeof renderStudioMix>>;
export type StudioRenderArgs = {
  project: Project; beat: Pcm | null; sources: Map<string, Pcm>;
  duration: number; mode: 'mix' | 'voices' | 'stem'; onlyTrackId?: string;
};

export class WorkerUnavailableError extends Error {
  constructor(message = 'Web Worker non disponibile in questa WebView.') {
    super(message); this.name = 'WorkerUnavailableError';
  }
}

const abortError = () => {
  const e = new Error('Render annullato.');
  e.name = 'AbortError';
  return e;
};

let workerBroken = false;
let nextId = 1;
let sharedWorker: Worker | undefined;
let sharedCtor: unknown;
let queue: Promise<unknown> = Promise.resolve();
const spawnWorker = () => { if (sharedCtor !== Worker) { sharedWorker = undefined; sharedCtor = Worker; } sharedWorker ??= new Worker(new URL('./renderWorker.ts', import.meta.url), { type: 'module' }); return sharedWorker; };
/** Worker caldo: niente spawn+parse DSP a ogni slider. */
export const warmRenderWorker = () => { try { if (!workerBroken && typeof Worker !== 'undefined') spawnWorker(); } catch { workerBroken = true; } };

/** Solo per test/diagnosi: il fallback inline resta sempre possibile. */
export const renderWorkerBroken = () => workerBroken;

const wire = (pcm: Pcm, transfer: Transferable[]) => ({
  sampleRate: pcm.sampleRate,
  channels: pcm.channels.map(c => {
    const copy = c.slice();
    transfer.push(copy.buffer as ArrayBuffer);
    return copy;
  }),
});

function renderInWorkerNow(
  args: StudioRenderArgs,
  signal?: AbortSignal,
  onProgress?: (p: RenderProgress) => void,
): Promise<StudioRenderResult> {
  if (workerBroken || typeof Worker === 'undefined')
    return Promise.reject(new WorkerUnavailableError());
  if (signal?.aborted) return Promise.reject(abortError());
  let worker: Worker;
  try { worker = spawnWorker();
  } catch (e) {
    workerBroken = true;
    return Promise.reject(new WorkerUnavailableError((e as Error)?.message));
  }
  const id = nextId++;
  // Solo le sorgenti davvero referenziate dalle clip: niente copie
  // inutili di take vecchie/mute che il render non leggerà.
  const needed = new Set(args.project.tracks.flatMap(t => t.clips.map(c => c.sourceId)));
  const transfer: Transferable[] = [];
  const payload = {
    id, project: args.project,
    beat: args.beat ? wire(args.beat, transfer) : null,
    sources: [...args.sources.entries()]
      .filter(([sourceId]) => needed.has(sourceId))
      .map(([sourceId, pcm]) => [sourceId, wire(pcm, transfer)] as const),
    duration: args.duration, mode: args.mode, onlyTrackId: args.onlyTrackId,
  };
  return new Promise<StudioRenderResult>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      fn();
    };
    const onAbort = () => { if (sharedWorker === worker) sharedWorker = undefined; try { worker.terminate(); } catch {} warmRenderWorker(); finish(() => reject(abortError())); };
    signal?.addEventListener('abort', onAbort, { once: true });
    worker.onmessage = (e: MessageEvent) => {
      const msg = e.data as {
        id: number; type: string; progress?: RenderProgress;
        result?: StudioRenderResult; name?: string; message?: string;
      };
      if (!msg || msg.id !== id) return;
      if (msg.type === 'progress' && msg.progress) onProgress?.(msg.progress);
      else if (msg.type === 'done' && msg.result) finish(() => resolve(msg.result!));
      else if (msg.type === 'error') finish(() => {
        const err = new Error(msg.message ?? 'Render non riuscito.');
        err.name = msg.name ?? 'Error';
        reject(err);
      });
    };
    worker.onerror = (e) => {
      // Worker rotto (chunk non caricato, WebView vecchia): da ora
      // fallback inline, senza riprovare a ogni slider.
      workerBroken = true;
      finish(() => reject(new WorkerUnavailableError(e.message || undefined)));
    };
    try {
      worker.postMessage(payload, transfer);
    } catch (e) {
      workerBroken = true;
      finish(() => reject(new WorkerUnavailableError((e as Error)?.message)));
    }
  });
}

export function renderInWorker(args: StudioRenderArgs, signal?: AbortSignal, onProgress?: (p: RenderProgress) => void): Promise<StudioRenderResult> {
  warmRenderWorker();
  signal?.addEventListener('abort', () => {
    if (sharedWorker) { try { sharedWorker.terminate(); } catch {} sharedWorker = undefined; warmRenderWorker(); }
  }, { once: true });
  const run = () => renderInWorkerNow(args, signal, onProgress);
  const result = queue.then(run, run);
  queue = result.catch(() => {});
  return result;
}
