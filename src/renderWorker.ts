/**
 * Worker di render ZENO 2.6: tutto il DSP (Auto-Tune, plugin, mix,
 * master, layer) gira fuori dal thread UI. La UI resta libera per
 * play/pausa e slider mentre il render lavora in background.
 * Cancellazione vera: il client termina il worker (latest-wins),
 * non aspetta che il DSP arrivi a un checkpoint.
 */
import { renderStudioMix } from './studioFx';
import type { Pcm } from './audio';
import type { Project } from './core';

type WirePcm = { sampleRate: number; channels: Float32Array[] };
type Job = {
  id: number; project: Project; beat: WirePcm | null;
  sources: [string, WirePcm][]; duration: number;
  mode: 'mix' | 'voices' | 'stem'; onlyTrackId?: string;
};

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<Job>) => void) | null;
  postMessage: (msg: unknown, transfer?: Transferable[]) => void;
};

scope.onmessage = async (e) => {
  const job = e.data;
  try {
    const sources = new Map<string, Pcm>(job.sources);
    const result = await renderStudioMix({
      project: job.project, beat: job.beat, sources,
      duration: job.duration, mode: job.mode, onlyTrackId: job.onlyTrackId,
      onProgress: progress => scope.postMessage({ id: job.id, type: 'progress', progress }),
    });
    const channels = result.pcm.channels.map(c =>
      c.byteOffset === 0 && c.byteLength === c.buffer.byteLength ? c : c.slice());
    scope.postMessage({
      id: job.id, type: 'done',
      result: {
        ...result,
        pcm: { sampleRate: result.pcm.sampleRate, channels },
      },
    }, channels.map(c => c.buffer as ArrayBuffer));
  } catch (err) {
    const error = err as Error;
    scope.postMessage({
      id: job.id, type: 'error',
      name: error?.name ?? 'Error', message: error?.message ?? String(err),
    });
  }
};
