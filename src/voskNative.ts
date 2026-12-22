import { Capacitor, registerPlugin } from '@capacitor/core';
import { APP_NAME } from './branding';
import type { AsrWord } from './alignment';
import type { Pcm } from './audio';

type NativeResult = {
  words: AsrWord[]; text: string; unknownWords: string[];
  engine: string; model: string;
};
type SediciAlignmentPlugin = {
  prepareModel(): Promise<{ ready: boolean; model: string; bytes: number }>;
  alignBegin(options: { jobId: string; sampleRate: number; grammar: string[]; totalBytes: number }): Promise<void>;
  alignWrite(options: { offset: number; dataBase64: string }): Promise<void>;
  alignFinish(options: { jobId: string }): Promise<NativeResult>;
  cancel(options?: { jobId?: string }): Promise<void>;
  addListener(event: 'alignmentProgress', listener: (event: { ratio: number; phase: string }) => void): Promise<{ remove: () => Promise<void> }>;
};
const NativeAlignment = registerPlugin<SediciAlignmentPlugin>('SediciAlignment');

export const alignmentEngineAvailable = () => Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('SediciAlignment');
export async function prepareAlignmentModel() {
  if (!alignmentEngineAvailable())
    throw new Error(`Il riconoscimento parole offline è disponibile nell’app Android ${APP_NAME}: in anteprima web non invio la voce online.`);
  return NativeAlignment.prepareModel();
}
function mono16k(pcm: Pcm): Float32Array {
  const sr = pcm.sampleRate || 44100;
  const chans = pcm.channels.filter(c => c.length);
  const n = Math.max(0, ...chans.map(c => c.length));
  const mono = new Float32Array(n);
  for (const c of chans) for (let i = 0; i < c.length; i++) mono[i] += c[i] / chans.length;
  if (sr === 16000) return mono;
  const out = new Float32Array(Math.floor(n * 16000 / sr));
  const ratio = sr / 16000;
  for (let i = 0; i < out.length; i++) {
    const pos = i * ratio; const j = Math.floor(pos); const f = pos - j;
    // Media mobile leggera anti-alias quando si scende da 44,1/48 kHz.
    const a = mono[j] ?? 0; const b = mono[j + 1] ?? a; const c = mono[j + 2] ?? b;
    out[i] = (a * (1 - f) + b * f) * 0.72 + c * 0.14 + a * 0.14;
  }
  return out;
}
export const ALIGNMENT_CHUNK_BYTES = 96 * 1024;
function pcm16Bytes(samples: Float32Array): Uint8Array {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  samples.forEach((sample, i) => {
    const v = Math.max(-1, Math.min(1, sample));
    view.setInt16(i * 2, Math.round(v * 32767), true);
  });
  return bytes;
}
function bytesBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
export async function recognizeTargetWords(args: {
  pcm: Pcm; grammar: string[]; signal?: AbortSignal;
  onProgress?: (ratio: number, phase: string) => void;
}): Promise<NativeResult> {
  if (!alignmentEngineAvailable())
    throw new Error(`Il riconoscimento parole offline è disponibile nell’app Android ${APP_NAME}: in anteprima web non invio la voce online.`);
  if (args.signal?.aborted) throw new DOMException('Analisi annullata', 'AbortError');
  const jobId = `align-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const onAbort = () => { void NativeAlignment.cancel({ jobId }).catch(() => {}); };
  args.signal?.addEventListener('abort', onAbort, { once: true });
  let listener: {remove:()=>Promise<void>} | undefined;
  try {
    await prepareAlignmentModel();
    if (args.signal?.aborted) throw new DOMException('Analisi annullata', 'AbortError');
    listener = await NativeAlignment.addListener('alignmentProgress', event => { args.onProgress?.(Math.min(1, Math.max(0, event.ratio)), event.phase); });
    const bytes = pcm16Bytes(mono16k(args.pcm));
    await NativeAlignment.alignBegin({ jobId, sampleRate: 16000, grammar: args.grammar, totalBytes: bytes.length });
    for (let offset = 0; offset < bytes.length; offset += ALIGNMENT_CHUNK_BYTES) {
      if (args.signal?.aborted) throw new DOMException('Analisi annullata', 'AbortError');
      await NativeAlignment.alignWrite({ offset, dataBase64: bytesBase64(bytes.subarray(offset, offset + ALIGNMENT_CHUNK_BYTES)) });
      args.onProgress?.(0.05 + 0.1 * (offset / Math.max(1, bytes.length)), 'Copio la voce nel motore offline');
    }
    const result = await NativeAlignment.alignFinish({ jobId });
    if (args.signal?.aborted) throw new DOMException('Analisi annullata', 'AbortError');
    return result;
  } finally {
    args.signal?.removeEventListener('abort', onAbort);
    await listener?.remove().catch(() => {});
  }
}
export async function cancelAlignment() {
  if (alignmentEngineAvailable()) await NativeAlignment.cancel().catch(() => {});
}
