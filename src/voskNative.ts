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
  align(options: { pcmBase64: string; sampleRate: number; grammar: string[] }): Promise<NativeResult>;
  cancel(): Promise<void>;
  addListener(event: 'alignmentProgress', listener: (event: { ratio: number; phase: string }) => void): Promise<{ remove: () => Promise<void> }>;
};
const NativeAlignment = registerPlugin<SediciAlignmentPlugin>('SediciAlignment');

export const alignmentEngineAvailable = () => Capacitor.isNativePlatform();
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
function pcm16Base64(samples: Float32Array): string {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  samples.forEach((sample, i) => {
    const v = Math.max(-1, Math.min(1, sample));
    view.setInt16(i * 2, Math.round(v * 32767), true);
  });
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
  await prepareAlignmentModel();
  const listener = await NativeAlignment.addListener('alignmentProgress', event => {
    args.onProgress?.(Math.min(1, Math.max(0, event.ratio)), event.phase);
  });
  const onAbort = () => { void NativeAlignment.cancel().catch(() => {}); };
  args.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const result = await NativeAlignment.align({
      pcmBase64: pcm16Base64(mono16k(args.pcm)),
      sampleRate: 16000,
      grammar: args.grammar,
    });
    if (args.signal?.aborted) throw new DOMException('Analisi annullata', 'AbortError');
    return result;
  } finally {
    args.signal?.removeEventListener('abort', onAbort);
    await listener.remove().catch(() => {});
  }
}
export async function cancelAlignment() {
  if (alignmentEngineAvailable()) await NativeAlignment.cancel().catch(() => {});
}
