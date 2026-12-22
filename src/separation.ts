import { Capacitor, registerPlugin } from '@capacitor/core';
import { APP_NAME } from './branding';
import type { Pcm } from './audio';
import {
  AttackAnchor, AutotuneScope, ProductionSettings, Project, RecordTarget, StudioPreset, TakeAlignment,
  defaultAttacks, defaultAutotuneTracks, defaultProductionSettings, defaultStudioSettings, emptyMaterial, normalizeProductionSettings,
  makeTrack, normalizeProject, parseLyrics, uid,
} from './core';

export const SEPARATION_MODEL = 'UVR-MDX-NET-Voc_FT.onnx';
export const SEPARATION_MODEL_BYTES = 66_762_490;
export const SEPARATION_MODEL_SHA256 = '534b2070fcc7df514b13ef660dc8cbb328679c2374d04354a5c42bb14ecce111';
export const MDX = {
  sampleRate: 44100, nFft: 7680, hop: 1024, dimF: 3072, dimT: 256,
  compensate: 1.021, chunkFrames: 1024 * 255, overlap: 0.25,
} as const;

export type SeparationQuality = 'rapida' | 'professionale';
export type RemixSettings = {
  quality: SeparationQuality;
  preset: StudioPreset;
  autotuneEnabled: boolean;
  autotuneScope: AutotuneScope;
  tuneAmount: number; tuneSpeed: number; mixMaster: number; space: number;
  voiceBalance: number; beatBalance: number; doubler: boolean; production: ProductionSettings;
};
export const defaultRemixSettings = (): RemixSettings => ({
  quality: 'professionale', preset: 'professionale', autotuneEnabled: true,
  autotuneScope: 'tutto', tuneAmount: 0.92, tuneSpeed: 0.68,
  mixMaster: 0.85, space: 0.45, voiceBalance: 1, beatBalance: 0.92,
  doubler: true, production: defaultProductionSettings(true),
});

export function normalizeRemixSettings(input: unknown): RemixSettings {
  const d = defaultRemixSettings();
  const x = input && typeof input === 'object' ? input as Partial<RemixSettings> : {};
  const num = (v: unknown, fallback: number, min: number, max: number) =>
    Number.isFinite(Number(v)) ? clamp(Number(v), min, max) : fallback;
  return {
    quality: x.quality === 'rapida' ? 'rapida' : 'professionale',
    preset: ['naturale','professionale','trap'].includes(String(x.preset)) ? x.preset as StudioPreset : d.preset,
    autotuneEnabled: typeof x.autotuneEnabled === 'boolean' ? x.autotuneEnabled : d.autotuneEnabled,
    autotuneScope: ['tutto','ritornello','strofe','personalizzato','nessuna'].includes(String(x.autotuneScope)) ? x.autotuneScope as AutotuneScope : d.autotuneScope,
    tuneAmount: num(x.tuneAmount,d.tuneAmount,0,1), tuneSpeed: num(x.tuneSpeed,d.tuneSpeed,0,1),
    mixMaster: num(x.mixMaster,d.mixMaster,0,1), space: num(x.space,d.space,0,1),
    voiceBalance: num(x.voiceBalance,d.voiceBalance,0,2), beatBalance: num(x.beatBalance,d.beatBalance,0,2),
    doubler: typeof x.doubler === 'boolean' ? x.doubler : d.doubler,
    production: normalizeProductionSettings(x.production && typeof x.production === 'object' ? x.production : undefined, true),
  };
}
export type SeparationMetrics = {
  vocalEnergyRatio: number; beatEnergyRatio: number; correlation: number;
  reconstructionError: number; vocalPeak: number; beatPeak: number;
  warnings: string[];
};
export type SeparationResult = {
  vocals: Pcm; beat: Pcm; original441: Pcm; metrics: SeparationMetrics;
  cacheKey: string; chunks: number; reusedChunks: number; engine: string;
};

type NativeSeparation = {
  prepareModel(): Promise<{ ready: boolean; model: string; bytes: number; sha256: string }>;
  begin(options: { jobId: string; cacheKey: string; frames: number; quality: SeparationQuality }): Promise<{ cached: boolean; chunks: number }>;
  writeChunk(options: { jobId: string; offset: number; dataBase64: string }): Promise<void>;
  process(options: { jobId: string }): Promise<{ chunks: number; reusedChunks: number; frames: number; engine: string }>;
  readStemChunk(options: { jobId: string; stem: 'vocals' | 'beat'; offset: number; length: number }): Promise<{ dataBase64: string; bytes: number }>;
  cancel(options?: { jobId?: string }): Promise<void>;
  finish(options: { jobId: string }): Promise<void>;
  addListener(event: 'separationProgress', listener: (e: { ratio: number; phase: string }) => void): Promise<{ remove: () => Promise<void> }>;
};
const Native = registerPlugin<NativeSeparation>('SediciSeparation');
export const separationAvailable = () => Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('SediciSeparation');
export async function prepareSeparationModel() {
  if (!separationAvailable())
    throw new Error(`La separazione beat/voce è disponibile nell’app Android ${APP_NAME}: in anteprima web non invio la traccia online.`);
  return Native.prepareModel();
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
export function validateRemixFile(file: { name: string; size: number; type?: string }, duration?: number) {
  if (!file || !Number.isFinite(file.size) || file.size <= 0) throw new Error('File vuoto o non leggibile.');
  if (file.size > 250 * 1024 * 1024) throw new Error('Traccia oltre 250 MB: esportala più leggera e riprova.');
  const ext = file.name.toLowerCase().split('.').pop() ?? '';
  if (!['wav', 'mp3', 'm4a', 'flac', 'aac', 'ogg', 'opus'].includes(ext) && !file.type?.startsWith('audio/'))
    throw new Error('Formato non riconosciuto: usa WAV, MP3, M4A o FLAC.');
  if (duration !== undefined) {
    if (!Number.isFinite(duration) || duration < 3) throw new Error('Traccia troppo corta: servono almeno 3 secondi.');
    if (duration > 12 * 60) throw new Error('Traccia oltre 12 minuti: dividila per non esaurire la memoria del telefono.');
  }
  return { ext, longTrack: (duration ?? 0) > 8 * 60 };
}

export function chunkStarts(frames: number, chunk = MDX.chunkFrames, overlap = MDX.overlap): number[] {
  if (!Number.isFinite(frames) || frames <= 0) return [];
  const step = Math.max(1, Math.round(chunk * (1 - clamp(overlap, 0, 0.9))));
  const starts: number[] = [];
  for (let s = 0; s < frames; s += step) {
    starts.push(s);
    if (s + chunk >= frames) break;
  }
  return starts;
}
/** Peso raised-cosine: nei tratti sovrapposti la somma resta 1, niente click. */
export function overlapWeight(index: number, chunkLength: number, fade: number, first: boolean, last: boolean): number {
  if (fade <= 0) return 1;
  let w = 1;
  if (!first && index < fade) w *= 0.5 - 0.5 * Math.cos(Math.PI * index / fade);
  if (!last && index >= chunkLength - fade) {
    const x = (index - (chunkLength - fade)) / fade;
    w *= 0.5 + 0.5 * Math.cos(Math.PI * clamp(x, 0, 1));
  }
  return w;
}

export function resampleStereo441(pcm: Pcm): Pcm {
  if (pcm.sampleRate === MDX.sampleRate && pcm.channels.length >= 2) return pcm;
  const chans = pcm.channels.filter(c => c.length);
  if (!chans.length || !Number.isFinite(pcm.sampleRate) || pcm.sampleRate <= 0)
    throw new Error('Audio vuoto: niente da separare.');
  const srcFrames = Math.max(...chans.map(c => c.length));
  const frames = Math.max(1, Math.round(srcFrames * MDX.sampleRate / pcm.sampleRate));
  const out = [new Float32Array(frames), new Float32Array(frames)];
  const ratio = pcm.sampleRate / MDX.sampleRate;
  for (let ch = 0; ch < 2; ch++) {
    const src = chans[Math.min(ch, chans.length - 1)];
    for (let i = 0; i < frames; i++) {
      const pos = i * ratio; const j = Math.floor(pos); const f = pos - j;
      const a = src[j] ?? 0; const b = src[j + 1] ?? a;
      // Piccola media anti-alias in discesa; in salita resta interpolazione pulita.
      out[ch][i] = ratio > 1
        ? (a * (1 - f) + b * f) * 0.76 + ((src[j - 1] ?? a) + (src[j + 2] ?? b)) * 0.12
        : a * (1 - f) + b * f;
    }
  }
  return { sampleRate: MDX.sampleRate, channels: out };
}

export function encodePcm16Stereo(pcm: Pcm): Uint8Array {
  const frames = pcm.channels[0]?.length ?? 0;
  const bytes = new Uint8Array(frames * 4); const view = new DataView(bytes.buffer);
  for (let i = 0; i < frames; i++) for (let ch = 0; ch < 2; ch++) {
    const s = clamp(pcm.channels[Math.min(ch, pcm.channels.length - 1)]?.[i] ?? 0, -1, 1);
    view.setInt16((i * 2 + ch) * 2, Math.round(s * 32767), true);
  }
  return bytes;
}
export function decodePcm16Stereo(bytes: Uint8Array, sampleRate = MDX.sampleRate): Pcm {
  const frames = Math.floor(bytes.length / 4);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const channels = [new Float32Array(frames), new Float32Array(frames)];
  for (let i = 0; i < frames; i++) for (let ch = 0; ch < 2; ch++)
    channels[ch][i] = view.getInt16((i * 2 + ch) * 2, true) / 32768;
  return { sampleRate, channels };
}
export function reconstructBeat(original: Pcm, vocals: Pcm, compensate = MDX.compensate): Pcm {
  const frames = Math.min(original.channels[0]?.length ?? 0, vocals.channels[0]?.length ?? 0);
  const channels = [new Float32Array(frames), new Float32Array(frames)];
  for (let ch = 0; ch < 2; ch++) {
    const o = original.channels[Math.min(ch, original.channels.length - 1)];
    const v = vocals.channels[Math.min(ch, vocals.channels.length - 1)];
    for (let i = 0; i < frames; i++) channels[ch][i] = o[i] - v[i] * compensate;
  }
  return { sampleRate: original.sampleRate, channels };
}
export function separationMetrics(original: Pcm, vocals: Pcm, beat: Pcm): SeparationMetrics {
  const frames = Math.min(original.channels[0]?.length ?? 0, vocals.channels[0]?.length ?? 0, beat.channels[0]?.length ?? 0);
  let eo = 0, ev = 0, eb = 0, cross = 0, residual = 0, vocalPeak = 0, beatPeak = 0;
  for (let ch = 0; ch < 2; ch++) {
    const o = original.channels[Math.min(ch, original.channels.length - 1)];
    const v = vocals.channels[Math.min(ch, vocals.channels.length - 1)];
    const b = beat.channels[Math.min(ch, beat.channels.length - 1)];
    for (let i = 0; i < frames; i++) {
      eo += o[i] * o[i]; ev += v[i] * v[i]; eb += b[i] * b[i]; cross += v[i] * b[i];
      const r = o[i] - (v[i] + b[i]); residual += r * r;
      vocalPeak = Math.max(vocalPeak, Math.abs(v[i])); beatPeak = Math.max(beatPeak, Math.abs(b[i]));
    }
  }
  const vocalEnergyRatio = eo > 0 ? ev / eo : 0;
  const beatEnergyRatio = eo > 0 ? eb / eo : 0;
  const correlation = ev > 0 && eb > 0 ? cross / Math.sqrt(ev * eb) : 0;
  const reconstructionError = eo > 0 ? Math.sqrt(residual / eo) : 1;
  const warnings: string[] = [];
  if (vocalEnergyRatio < 0.02) warnings.push('Voce separata molto debole: forse la traccia è quasi solo beat o la voce è molto effettata.');
  if (vocalEnergyRatio > 0.9) warnings.push('La voce separata contiene quasi tutto: possibile bleed forte del beat nella voce.');
  if (Math.abs(correlation) > 0.72) warnings.push('Voce e beat separati si assomigliano troppo: controlla A/B, possibile separazione difficile.');
  if (vocalPeak > 1.02 || beatPeak > 1.02) warnings.push('Picchi oltre 0 dB negli stem: il master li terrà sotto controllo, ma ascolta eventuali distorsioni.');
  if (!warnings.length) warnings.push('Separazione coerente. Resta possibile un po’ di bleed: gli stem non sono quelli originali dello studio.');
  return { vocalEnergyRatio, beatEnergyRatio, correlation, reconstructionError, vocalPeak, beatPeak, warnings };
}

function bytesBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
function base64Bytes(b64: string): Uint8Array {
  const binary = atob(b64); const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
async function cacheKeyFor(bytes: Uint8Array, quality: SeparationQuality): Promise<string> {
  // Niente copia integrale del PCM solo per aggiungere il suffisso:
  // su tracce lunghe raddoppiava la memoria. Qualità/modello restano
  // parte della chiave cache in forma leggibile e limitata.
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hex = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 56)}-${quality}`;
}

export async function separateTrack(args: {
  pcm: Pcm; quality: SeparationQuality; signal?: AbortSignal;
  onProgress?: (ratio: number, phase: string) => void;
}): Promise<SeparationResult> {
  if (!separationAvailable())
    throw new Error(`La separazione beat/voce è disponibile nell’app Android ${APP_NAME}: in anteprima web non invio la traccia online.`);
  const check = () => { if (args.signal?.aborted) throw new DOMException('Separazione annullata', 'AbortError'); };
  check(); args.onProgress?.(0.02, 'Preparo la traccia a 44,1 kHz');
  const original441 = resampleStereo441(args.pcm);
  const frames = original441.channels[0].length;
  validateRemixFile({ name: 'traccia.wav', size: frames * 4 }, frames / MDX.sampleRate);
  let bytes: Uint8Array | null = encodePcm16Stereo(original441);
  const cacheKey = await cacheKeyFor(bytes!, args.quality);
  const jobId = `${cacheKey.slice(0, 24)}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2,8)}`;
  await prepareSeparationModel(); check();
  let maxProgress = 0;
  const report = (ratio: number, phase: string) => {
    maxProgress = Math.max(maxProgress, clamp(ratio, 0, 1));
    args.onProgress?.(maxProgress, phase);
  };
  let lastProgressAt = Date.now(); let lastPhase = 'Separazione in corso';
  const listener = await Native.addListener('separationProgress', e => {
    lastProgressAt = Date.now(); lastPhase = e.phase; report(e.ratio, e.phase);
  });
  const watchdog = setInterval(() => {
    const silent = Date.now() - lastProgressAt;
    if (silent > 30000) args.onProgress?.(maxProgress,
      `${lastPhase} · blocco lungo (${Math.round(silent / 1000)}s senza avanzamento): checkpoint salvato, continuo senza ripartire`);
  }, 5000);
  const onAbort = () => { void Native.cancel({ jobId }).catch(() => {}); };
  args.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const begun = await Native.begin({ jobId, cacheKey, frames, quality: args.quality });
    if (!begun.cached) {
      const chunkBytes = 512 * 1024; // bridge Capacitor: 5,3x meno chiamate, base64 ~683 KB
      for (let offset = 0; offset < bytes!.length; offset += chunkBytes) {
        check();
        await Native.writeChunk({ jobId, offset, dataBase64: bytesBase64(bytes!.subarray(offset, offset + chunkBytes)) });
        report(0.05 + 0.1 * (offset / bytes!.length), 'Copio la traccia nel motore offline');
      }
    }
    check();
    const processed = await Native.process({ jobId }); check();
    bytes = null; // libera PCM16 completo prima di recuperare gli stem
    const readStem = async (stem: 'vocals' | 'beat', base: number) => {
      const channels = [new Float32Array(frames), new Float32Array(frames)];
      const totalBytes = frames * 4; const chunkBytes = 512 * 1024;
      for (let offset = 0; offset < totalBytes; offset += chunkBytes) {
        check();
        const length = Math.min(chunkBytes, totalBytes - offset);
        const part = await Native.readStemChunk({ jobId, stem, offset, length });
        const decoded = base64Bytes(part.dataBase64);
        if (decoded.length !== length) throw new Error(`Stem ${stem} incompleto dal motore offline.`);
        const view = new DataView(decoded.buffer, decoded.byteOffset, decoded.byteLength);
        const firstFrame = offset / 4;
        for (let i = 0; i < length / 4; i++) for (let ch = 0; ch < 2; ch++)
          channels[ch][firstFrame + i] = view.getInt16((i * 2 + ch) * 2, true) / 32768;
        report(base + 0.05 * (offset / totalBytes), stem === 'vocals' ? 'Recupero la voce separata' : 'Recupero il beat separato');
      }
      return { sampleRate: MDX.sampleRate, channels };
    };
    const vocals = await readStem('vocals', 0.88);
    const beat = await readStem('beat', 0.93);
    report(1, 'Separazione completata');
    return {
      vocals, beat, original441, cacheKey,
      metrics: separationMetrics(original441, vocals, beat),
      chunks: processed.chunks, reusedChunks: processed.reusedChunks, engine: processed.engine,
    };
  } finally {
    clearInterval(watchdog);
    args.signal?.removeEventListener('abort', onAbort);
    await listener.remove().catch(() => {});
    await Native.finish({ jobId }).catch(() => {});
  }
}

export function makeRemixProject(args: {
  title: string; beatId: string; sourceId: string; duration: number;
  bpm: number; keyText?: string; lyrics?: string; settings: RemixSettings;
  attacks?: AttackAnchor[]; target?: RecordTarget; alignment?: TakeAlignment;
}): Project {
  const parsed = parseLyrics(args.lyrics ?? '');
  const hasLyrics = parsed.bars > 0;
  const vocal = makeTrack('Voce separata', 'Voce principale', 0);
  vocal.volume = clamp(args.settings.voiceBalance, 0.2, 1.6);
  vocal.clips = [{
    id: uid(), sourceId: args.sourceId, name: 'Voce separata', start: 0,
    duration: args.duration, sourceStart: 0, fadeIn: 0.005, fadeOut: 0.01,
    active: true, target: args.target, alignment: args.alignment,
  }];
  const tracks = [vocal];
  if (false) {
    const doubler = makeTrack('Doubler automatico', 'Doppia', 1);
    doubler.volume = 0.16;
    doubler.clips = [{ ...vocal.clips[0], id: uid(), name: 'Doubler automatico' }];
    tracks.push(doubler);
  }
  const studio = {
    ...defaultStudioSettings(), enabled: true, preset: args.settings.preset,
    autotuneEnabled: args.settings.autotuneEnabled,
    autotuneScope: hasLyrics ? args.settings.autotuneScope : 'tutto' as AutotuneScope,
    tuneAmount: clamp(args.settings.tuneAmount, 0, 1),
    tuneSpeed: clamp(args.settings.tuneSpeed, 0, 1),
    mixMaster: clamp(args.settings.mixMaster, 0, 1),
    space: clamp(args.settings.space, 0, 1),
    autotuneTracks: { ...defaultAutotuneTracks(), 'Voce principale': true, Doppia: true, Sporche: true, Cori: true },
    production: normalizeProductionSettings(args.settings.production, true),
  };
  return normalizeProject({
    id: uid(), title: args.title || 'Demo pronta', beatId: args.beatId,
    bpm: clamp(args.bpm || 140, 40, 260), offset: 0, key: args.keyText ?? '',
    text: args.lyrics ?? '', material: emptyMaterial(), tracks,
    beatVolume: clamp(args.settings.beatBalance, 0.2, 1.6), beatPan: 0,
    studio, attacks: args.attacks?.length ? args.attacks : defaultAttacks(0),
    createdAt: Date.now(), updatedAt: Date.now(),
  });
}
