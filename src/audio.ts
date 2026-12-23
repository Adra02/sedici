import type { Clip, Track } from './core';

export type Pcm = { sampleRate: number; channels: Float32Array[] };
export const pcmDuration = (p: Pcm) => (p.channels[0]?.length ?? 0) / p.sampleRate;
export function bufferToPcm(buffer: AudioBuffer): Pcm {
  return { sampleRate: buffer.sampleRate, channels: Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, i) => buffer.getChannelData(i).slice()) };
}
function sampleAt(pcm: Pcm, channel: number, time: number): number {
  const ch = pcm.channels[Math.min(channel, pcm.channels.length - 1)];
  if (!ch) return 0;
  const pos = time * pcm.sampleRate;
  const i = Math.floor(pos); const f = pos - i;
  if (i < 0 || i >= ch.length) return 0;
  return ch[i] * (1 - f) + (ch[i + 1] ?? 0) * f;
}
const panGains = (pan: number) => {
  const angle = ((Math.max(-1, Math.min(1, pan)) + 1) * Math.PI) / 4;
  return [Math.cos(angle), Math.sin(angle)] as const;
};
export type MixOptions = {
  sampleRate?: number; duration: number; beat?: Pcm; beatVolume?: number; beatPan?: number;
  tracks: Track[]; sources: Map<string, Pcm>; includeBeat?: boolean; onlyTrackId?: string; voicesOnly?: boolean;
};
/** Mix grezzo: solo volume, pan, fade, mute/solo e tagli. Nessun effetto o alterazione timbrica. */
export function mixPcm(opts: MixOptions): Pcm {
  const sampleRate = Number.isFinite(opts.sampleRate) && (opts.sampleRate ?? 0) > 0
    ? opts.sampleRate! : opts.beat?.sampleRate || 44100;
  const duration = Number.isFinite(opts.duration) ? Math.min(7200, Math.max(0.01, opts.duration)) : 0.01;
  const frames = Math.max(1, Math.ceil(duration * sampleRate));
  const out: Pcm = { sampleRate, channels: [new Float32Array(frames), new Float32Array(frames)] };
  const add = (pcm: Pcm, start: number, sourceStart: number, duration: number, volume: number, pan: number, fadeIn = 0, fadeOut = 0) => {
    const [gl, gr] = panGains(pan);
    const first = Math.max(0, Math.floor(start * sampleRate));
    const last = Math.min(frames, Math.ceil((start + duration) * sampleRate));
    for (let i = first; i < last; i++) {
      const t = i / sampleRate - start;
      if (t < 0 || t > duration) continue;
      let gain = volume;
      if (fadeIn > 0 && t < fadeIn) gain *= t / fadeIn;
      if (fadeOut > 0 && t > duration - fadeOut) gain *= Math.max(0, (duration - t) / fadeOut);
      const srcT = sourceStart + t;
      const l = sampleAt(pcm, 0, srcT);
      const r = pcm.channels.length > 1 ? sampleAt(pcm, 1, srcT) : l;
      out.channels[0][i] += l * gain * gl;
      out.channels[1][i] += r * gain * gr;
    }
  };
  if (opts.includeBeat !== false && !opts.voicesOnly && !opts.onlyTrackId && opts.beat)
    add(opts.beat, 0, 0, Math.min(duration, pcmDuration(opts.beat)), opts.beatVolume ?? 0.9, opts.beatPan ?? 0);
  const anySolo = opts.tracks.some(t => t.solo);
  for (const track of opts.tracks) {
    if (opts.onlyTrackId && track.id !== opts.onlyTrackId) continue;
    if (!opts.onlyTrackId && (track.muted || (anySolo && !track.solo))) continue;
    for (const clip of track.clips) {
      if (clip.active === false) continue;
      const src = opts.sources.get(clip.sourceId);
      if (src) add(src, clip.start, clip.sourceStart, clip.duration, track.volume, track.pan, clip.fadeIn, clip.fadeOut);
    }
  }
  return out;
}
export function encodeWav(pcm: Pcm): Blob {
  const frames = Math.max(1, pcm.channels[0]?.length ?? 0);
  const header = new ArrayBuffer(44); const v = new DataView(header);
  const str = (off: number, s: string) => [...s].forEach((c, i) => v.setUint8(off + i, c.charCodeAt(0)));
  str(0, 'RIFF'); v.setUint32(4, 36 + frames * 4, true); str(8, 'WAVE'); str(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true);
  v.setUint32(24, pcm.sampleRate, true); v.setUint32(28, pcm.sampleRate * 4, true);
  v.setUint16(32, 4, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, frames * 4, true);
  // Blob a blocchi da 1 secondo: niente ArrayBuffer WAV completo in RAM.
  const parts: BlobPart[] = [header]; const block = Math.max(1, pcm.sampleRate);
  for (let start = 0; start < frames; start += block) {
    const n = Math.min(block, frames - start); const bytes = new Uint8Array(n * 4); const view = new DataView(bytes.buffer);
    for (let i = 0; i < n; i++) for (let ch = 0; ch < 2; ch++) {
      const sample = Math.max(-1, Math.min(1, pcm.channels[Math.min(ch, pcm.channels.length - 1)]?.[start + i] ?? 0));
      view.setInt16((i * 2 + ch) * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
    }
    parts.push(bytes);
  }
  return new Blob(parts, { type: 'audio/wav' });
}
export async function encodeMp3(pcm: Pcm, kbps = 192): Promise<Blob> {
  if (!pcm.channels[0]?.length || !Number.isFinite(pcm.sampleRate) || pcm.sampleRate <= 0)
    throw new Error('Audio vuoto: niente da codificare in MP3.');
  const mod = await import('@breezystack/lamejs');
  const Mp3Encoder = (mod as unknown as { Mp3Encoder: new (ch: number, rate: number, kbps: number) => { encodeBuffer(l: Int16Array, r: Int16Array): Uint8Array; flush(): Uint8Array } }).Mp3Encoder;
  const encoder = new Mp3Encoder(2, pcm.sampleRate, kbps);
  const frames = pcm.channels[0].length; const parts: BlobPart[] = [];
  const left = new Int16Array(1152); const right = new Int16Array(1152);
  for (let start = 0; start < frames; start += 1152) {
    const n = Math.min(1152, frames - start);
    for (let i = 0; i < n; i++) {
      const l = Math.max(-1, Math.min(1, pcm.channels[0][start + i]));
      const r = Math.max(-1, Math.min(1, (pcm.channels[1] ?? pcm.channels[0])[start + i]));
      left[i] = l < 0 ? l * 0x8000 : l * 0x7fff; right[i] = r < 0 ? r * 0x8000 : r * 0x7fff;
    }
    const data = encoder.encodeBuffer(left.subarray(0, n), right.subarray(0, n));
    if (data.length) parts.push(new Uint8Array(data));
    if ((start / 1152) % 256 === 255) await new Promise(resolve => setTimeout(resolve, 0));
  }
  const end = encoder.flush(); if (end.length) parts.push(new Uint8Array(end));
  if (!parts.length) throw new Error('Codifica MP3 non riuscita.');
  return new Blob(parts, { type: 'audio/mpeg' });
}
export const clipEnd = (c: Clip) => c.start + c.duration;

/**
 * Verifica prima di salvare/condividere: audio presente (non silenzio),
 * durata reale e dimensione file coerente col formato. WAV: dimensione
 * esatta da header+campioni. MP3 192 kbps: dimensione attesa dalla
 * durata, con tolleranza per padding/frame. Se non torna, niente
 * consegna di un file vuoto o troncato.
 */
export function assertExportFile(blob: Blob, pcm: Pcm, format: 'wav' | 'mp3'): { duration: number; size: number } {
  const frames = pcm.channels[0]?.length ?? 0;
  const duration = frames / Math.max(1, pcm.sampleRate);
  let peak = 0;
  for (const c of pcm.channels) for (let i = 0; i < c.length; i += 7) peak = Math.max(peak, Math.abs(c[i]));
  if (!frames || duration < 0.25 || peak < 0.0005 || blob.size < 1024)
    throw new Error('File non pronto: audio vuoto o troppo corto. Non scarico un file vuoto: controlla beat e voce, poi riprova.');
  if (format === 'wav') {
    const expected = 44 + frames * 4;
    if (Math.abs(blob.size - expected) > 4)
      throw new Error('File WAV incompleto: non lo consegno. Riprova lo scaricamento.');
  } else {
    const expected = duration * 192_000 / 8;
    if (blob.size < expected * 0.55 || blob.size > expected * 1.6 + 8192)
      throw new Error('File MP3 incompleto o durata non coerente: non lo consegno. Riprova lo scaricamento.');
  }
  return { duration, size: blob.size };
}
