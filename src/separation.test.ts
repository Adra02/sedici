import { describe, expect, it } from 'vitest';
import type { Pcm } from './audio';
import { encodeMp3, encodeWav } from './audio';
import { renderStudioMix } from './studioFx';
import {
  MDX, chunkStarts, decodePcm16Stereo, defaultRemixSettings, encodePcm16Stereo,
  makeRemixProject, overlapWeight, reconstructBeat, resampleStereo441,
  separationMetrics, validateRemixFile,
} from './separation';

const sr = 44100;
function syntheticMix(seconds = 8) {
  const n = seconds * sr;
  const beat = [new Float32Array(n), new Float32Array(n)];
  const vocals = [new Float32Array(n), new Float32Array(n)];
  const mix = [new Float32Array(n), new Float32Array(n)];
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const kick = Math.exp(-((t % 0.5) * 18)) * Math.sin(2 * Math.PI * 55 * t);
    const bass = 0.16 * Math.sin(2 * Math.PI * 110 * t);
    beat[0][i] = 0.55 * kick + bass;
    beat[1][i] = 0.5 * kick + bass * 0.9;
    const voiced = t > 1 && t < 7 ? 0.32 * Math.sin(2 * Math.PI * 455 * t) : 0;
    vocals[0][i] = voiced;
    vocals[1][i] = voiced * 0.92;
    mix[0][i] = beat[0][i] + vocals[0][i];
    mix[1][i] = beat[1][i] + vocals[1][i];
  }
  return {
    beat: { sampleRate: sr, channels: beat } as Pcm,
    vocals: { sampleRate: sr, channels: vocals } as Pcm,
    mix: { sampleRate: sr, channels: mix } as Pcm,
  };
}
const rms = (x: Float32Array) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);
const maxJump = (x: Float32Array) => {
  let m = 0;
  for (let i = 1; i < x.length; i++) m = Math.max(m, Math.abs(x[i] - x[i - 1]));
  return m;
};

describe('Traccia pronta / separazione MDX', () => {
  it('parametri MDX ufficiali, blocchi sovrapposti e pesi senza click', () => {
    expect(MDX).toMatchObject({ sampleRate: 44100, nFft: 7680, hop: 1024, dimF: 3072, dimT: 256, compensate: 1.021 });
    const starts = chunkStarts(sr * 20);
    expect(starts[0]).toBe(0);
    expect(starts.at(-1)! + MDX.chunkFrames).toBeGreaterThanOrEqual(sr * 20);
    const fade = Math.round(MDX.chunkFrames * MDX.overlap);
    for (const at of [0, fade / 4, fade / 2, fade * 0.9, fade - 1]) {
      const previous = overlapWeight(MDX.chunkFrames - fade + at, MDX.chunkFrames, fade, false, false);
      const next = overlapWeight(at, MDX.chunkFrames, fade, false, false);
      expect(previous + next).toBeCloseTo(1, 6);
    }
    // Overlap-add di una sinusoide nota: nessun salto anomalo ai confini.
    const source = Float32Array.from({ length: sr * 14 }, (_, i) => 0.4 * Math.sin(2 * Math.PI * 220 * i / sr));
    const acc = new Float32Array(source.length); const weights = new Float32Array(source.length);
    const chunkStarts14 = chunkStarts(source.length);
    chunkStarts14.forEach((start, index) => {
      const length = Math.min(MDX.chunkFrames, source.length - start);
      for (let i = 0; i < length; i++) {
        const w = overlapWeight(i, MDX.chunkFrames, fade, index === 0, index === chunkStarts14.length - 1);
        acc[start + i] += source[start + i] * w;
        weights[start + i] += w;
      }
    });
    const rebuilt = Float32Array.from(acc, (v, i) => v / Math.max(1e-6, weights[i]));
    expect(maxJump(rebuilt)).toBeLessThan(0.02);
    expect(rms(Float32Array.from(rebuilt, (v, i) => v - source[i]))).toBeLessThan(1e-5);
  });

  it('mix sintetico noto: ricostruzione beat, metriche e bleed rilevato', () => {
    const { mix, vocals, beat } = syntheticMix();
    const reconstructed = reconstructBeat(mix, vocals);
    const error = rms(Float32Array.from(reconstructed.channels[0], (v, i) => v - beat.channels[0][i]));
    // compensate 1.021 lascia volutamente circa 2,1% della voce nel beat UVR.
    expect(error).toBeLessThan(rms(vocals.channels[0]) * 0.03);
    const metrics = separationMetrics(mix, vocals, reconstructed);
    expect(metrics.vocalEnergyRatio).toBeGreaterThan(0.05);
    expect(metrics.vocalEnergyRatio).toBeLessThan(0.8);
    expect(metrics.reconstructionError).toBeLessThan(0.03);
    const bad = separationMetrics(mix, mix, beat);
    expect(bad.warnings.join(' ')).toMatch(/bleed|assomigliano/);
  });

  it('PCM16 chunk round-trip, resample 48k e validazione file corrotti/lunghi', () => {
    const { mix } = syntheticMix(3);
    const decoded = decodePcm16Stereo(encodePcm16Stereo(mix));
    expect(decoded.channels[0].length).toBe(mix.channels[0].length);
    expect(Math.abs(decoded.channels[0][1000] - mix.channels[0][1000])).toBeLessThan(0.0001);
    const at48 = resampleStereo441({ sampleRate: 48000, channels: [new Float32Array(48000).fill(0.2)] });
    expect(at48.sampleRate).toBe(44100);
    expect(at48.channels[0].length).toBe(44100);
    expect(at48.channels[1][100]).toBeCloseTo(0.2, 3);
    expect(() => validateRemixFile({ name: 'x.txt', size: 10, type: 'text/plain' })).toThrow(/Formato/);
    expect(() => validateRemixFile({ name: 'x.wav', size: 0 })).toThrow(/vuoto/);
    expect(() => validateRemixFile({ name: 'x.wav', size: 10 }, 13 * 60)).toThrow(/12 minuti/);
    expect(validateRemixFile({ name: 'x.flac', size: 10 }, 9 * 60).longTrack).toBe(true);
  });

  it('remix completo: Auto-Tune solo voce, beat non pitchato, export WAV/MP3', async () => {
    const { beat, vocals } = syntheticMix(6);
    const settings = { ...defaultRemixSettings(), autotuneScope: 'tutto' as const, doubler: false };
    const sourceId = 'voce-separata-test';
    const project = makeRemixProject({
      title: 'Test remix', beatId: 'beat-separato', sourceId, duration: 6,
      bpm: 120, keyText: 'La minore', settings,
    });
    expect(project.tracks).toHaveLength(1);
    expect(project.tracks[0].kind).toBe('Voce principale');
    expect(project.studio.enabled).toBe(true);
    expect(project.studio.autotuneEnabled).toBe(true);
    const rendered = await renderStudioMix({
      project, beat, sources: new Map([[sourceId, vocals]]), duration: 6, mode: 'mix',
    });
    expect(rendered.pcm.channels[0].length).toBeGreaterThanOrEqual(6 * sr);
    expect(rendered.analysis.correctedNotes).toBeGreaterThan(0);
    expect(rendered.loudness.after.truePeakDb).toBeLessThanOrEqual(-0.8);
    const wav = encodeWav(rendered.pcm);
    const mp3 = await encodeMp3(rendered.pcm);
    expect(wav.size).toBeGreaterThan(6 * sr * 4);
    expect(mp3.size).toBeGreaterThan(50_000);
    // Il beat da solo, senza voce, non deve ricevere correzione di pitch:
    // render voices vuoto/muto resta silenzio e il beat resta sorgente separata.
    const silentProject = makeRemixProject({
      title: 'Solo beat', beatId: 'beat-separato', sourceId, duration: 2,
      bpm: 120, keyText: 'La minore', settings,
    });
    silentProject.tracks[0].muted = true;
    const beatOnly = await renderStudioMix({
      project: silentProject, beat, sources: new Map([[sourceId, vocals]]), duration: 2, mode: 'mix',
    });
    expect(beatOnly.analysis.correctedNotes).toBe(0);
    expect(rms(beatOnly.pcm.channels[0])).toBeGreaterThan(0.03);
  }, 30_000);
});
