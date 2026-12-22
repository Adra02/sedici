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
  const buffer = new ArrayBuffer(44 + frames * 4);
  const v = new DataView(buffer);
  const str = (off: number, s: string) => [...s].forEach((c, i) => v.setUint8(off + i, c.charCodeAt(0)));
  str(0, 'RIFF'); v.setUint32(4, 36 + frames * 4, true); str(8, 'WAVE'); str(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true);
  v.setUint32(24, pcm.sampleRate, true); v.setUint32(28, pcm.sampleRate * 4, true);
  v.setUint16(32, 4, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, frames * 4, true);
  let off = 44;
  for (let i = 0; i < frames; i++) for (let ch = 0; ch < 2; ch++) {
    const sample = Math.max(-1, Math.min(1, pcm.channels[Math.min(ch, pcm.channels.length - 1)]?.[i] ?? 0));
    v.setInt16(off, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true); off += 2;
  }
  return new Blob([buffer], { type: 'audio/wav' });
}
const toInt16 = (x: Float32Array) => {
  const out = new Int16Array(x.length);
  for (let i = 0; i < x.length; i++) { const s = Math.max(-1, Math.min(1, x[i])); out[i] = s < 0 ? s * 0x8000 : s * 0x7fff; }
  return out;
};
export async function encodeMp3(pcm: Pcm, kbps = 192): Promise<Blob> {
  if (!pcm.channels[0]?.length || !Number.isFinite(pcm.sampleRate) || pcm.sampleRate <= 0)
    throw new Error('Audio vuoto: niente da codificare in MP3.');
  const mod = await import('@breezystack/lamejs');
  const Mp3Encoder = (mod as unknown as { Mp3Encoder: new (ch: number, rate: number, kbps: number) => { encodeBuffer(l: Int16Array, r: Int16Array): Uint8Array; flush(): Uint8Array } }).Mp3Encoder;
  const encoder = new Mp3Encoder(2, pcm.sampleRate, kbps);
  const left = toInt16(pcm.channels[0]); const right = toInt16(pcm.channels[1] ?? pcm.channels[0]);
  const parts: BlobPart[] = [];
  for (let i = 0; i < left.length; i += 1152) {
    const data = encoder.encodeBuffer(left.subarray(i, i + 1152), right.subarray(i, i + 1152));
    if (data.length) parts.push(new Uint8Array(data).buffer as ArrayBuffer);
  }
  const end = encoder.flush();
  if (end.length) parts.push(new Uint8Array(end).buffer as ArrayBuffer);
  if (!parts.length) throw new Error('Codifica MP3 non riuscita.');
  return new Blob(parts, { type: 'audio/mpeg' });
}
export const clipEnd = (c: Clip) => c.start + c.duration;
