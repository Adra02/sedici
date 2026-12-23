import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  PLUGIN_PRESETS, defaultPluginFx, defaultStudioSettings, normalizePluginFx,
  normalizeProject, parseLyrics, type Clip, type PluginFx, type Track,
} from './core';
import { processVoiceClip, type DetectedKey } from './studioFx';
import type { Pcm } from './audio';

const SR = 22050;
const KEY: DetectedKey = { root: 9, scale: 'minore', label: 'La minore', confidence: 1, source: 'manuale' };

/** Frase - vuoto - frase: throw/backverb/stutter devono vivere nei vuoti. */
function phrases(freq = 220, seconds = 2.2): Pcm {
  const n = Math.round(seconds * SR);
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const on = (t > 0.1 && t < 0.7) || (t > 1.4 && t < 2.0);
    if (!on) continue;
    const edge = Math.min(1, Math.min(Math.abs(t - 0.1), Math.abs(t - 0.7), Math.abs(t - 1.4), Math.abs(t - 2.0)) / 0.02);
    x[i] = 0.42 * Math.max(0, edge) * (
      Math.sin(2 * Math.PI * freq * t)
      + 0.45 * Math.sin(2 * Math.PI * freq * 2 * t)
      + 0.3 * Math.sin(2 * Math.PI * freq * 9 * t)
      + 0.2 * Math.sin(2 * Math.PI * 6500 * t)
    ) / 1.9;
  }
  return { sampleRate: SR, channels: [x, x.slice()] };
}
const clip: Clip = { id: 'c1', sourceId: 's1', name: 'voce', start: 0, duration: 2.2, sourceStart: 0, fadeIn: 0, fadeOut: 0, active: true };
function run(fx?: Partial<PluginFx>, src: Pcm = phrases()): Pcm {
  const track: Track = {
    id: 't1', name: 'Voce principale', kind: 'Voce principale', color: '#fff',
    volume: 0.9, pan: 0, muted: false, solo: false, clips: [clip],
    manual: fx ? { fx: { ...defaultPluginFx(), ...fx } } : undefined,
  };
  return processVoiceClip({
    source: src, clip, track, key: KEY, bpm: 120, offset: 0,
    settings: { ...defaultStudioSettings(), autotuneEnabled: false },
    groups: parseLyrics('barra uno\nbarra due\n\nbarra tre\nbarra quattro').groups,
  }).pcm;
}
const rms = (p: Pcm, from = 0, to = 99) => {
  const c = p.channels[0].subarray(Math.round(from * SR), Math.min(p.channels[0].length, Math.round(to * SR)));
  return c.length ? Math.sqrt(c.reduce((s, v) => s + v * v, 0) / c.length) : 0;
};
const peak = (p: Pcm) => Math.max(...p.channels.map(c => c.reduce((m, v) => Math.max(m, Math.abs(v)), 0)));
const diffRms = (a: Pcm, b: Pcm) => {
  const n = Math.min(a.channels[0].length, b.channels[0].length);
  let s = 0;
  for (let i = 0; i < n; i++) { const d = a.channels[0][i] - b.channels[0][i]; s += d * d; }
  return Math.sqrt(s / n);
};

describe('plugin effetti 2.5', () => {
  const base = run();
  it('default sicuri: preset Pulita = catena invariata, niente drop', () => {
    const pulita = run({ ...PLUGIN_PRESETS.pulita.fx });
    expect(diffRms(base, pulita)).toBeLessThan(0.002);
    expect(rms(pulita)).toBeGreaterThan(rms(base) * 0.95);
    expect(defaultPluginFx()).toMatchObject({ backverb: 0, stutter: 0, chorus: 0, distortion: 0, radio: 0, octave: 0, pitch: 0.5, formant: 0.5 });
    expect(normalizePluginFx({ pitch: 9, radio: -2 })).toMatchObject({ pitch: 1, radio: 0 });
    for (const preset of Object.values(PLUGIN_PRESETS))
      for (const v of Object.values(preset.fx)) { expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThanOrEqual(1); }
  });
  it('ogni plugin cambia davvero il render, con tetto anti-guerra', () => {
    const cases: [string, Partial<PluginFx>][] = [
      ['throw', { throw: 1 }], ['backverb', { backverb: 1 }], ['stutter', { stutter: 1 }],
      ['doubler', { doubler: 1 }], ['chorus', { chorus: 1 }], ['distortion', { distortion: 1 }],
      ['radio', { radio: 1 }], ['octave', { octave: 1 }], ['formant giù', { formant: 0 }],
      ['formant su', { formant: 1 }], ['pitch giù', { pitch: 0 }], ['pitch su', { pitch: 1 }],
      ['eq', { eq: 1 }], ['compressor', { compressor: 1 }],
      ['vocoder', { vocoder: 1 }], ['flanger', { flanger: 1 }], ['phaser', { phaser: 1 }],
      ['tremolo', { tremolo: 1 }], ['reverse', { reverse: 1 }], ['halfSpeed', { halfSpeed: 1 }],
      ['eqLow', { eqLow: 1 }], ['eqHigh', { eqHigh: 0 }], ['compRatio', { compRatio: 1 }],
      ['harmThird', { harmThird: 1 }], ['harmFifth', { harmFifth: 1 }],
      ['harmOctaveUp', { harmOctaveUp: 1 }], ['harmBelow', { harmBelow: 1 }],
      ['delayType', { delayType: 1, throw: 1 }], ['reverbType', { reverbType: 1, throw: 1 }],
      ['presence', { presence: 1 }], ['air', { air: 1 }], ['satPro', { satPro: 1 }],
['width', { width: 1 }],
    ];
    for (const [name, fx] of cases) {
      const out = run(fx);
      expect(diffRms(base, out), name).toBeGreaterThan(0.004);
      expect(peak(out), name).toBeLessThan(1.6);
      expect(rms(out), name).toBeGreaterThan(rms(base) * 0.55); // niente drop
      expect(rms(out), name).toBeLessThan(rms(base) * 1.9); // niente guerra
    }
  }, 30000);
  it('de-esser a max riduce davvero le sibilanti', () => {
    const n = Math.round(2.2 * SR); const x = new Float32Array(n);
    let seed = 999;
    for (let i = 0; i < n; i++) {
      const t = i / SR; seed = (seed * 1103515245 + 12345) % 2147483648;
      const noise = seed / 1073741824 - 1;
      x[i] = (t > 0.1 && t < 2.0) ? 0.25 * Math.sin(2 * Math.PI * 220 * t) + 0.3 * noise * Math.sin(2 * Math.PI * 7000 * t) : 0;
    }
    const src: Pcm = { sampleRate: SR, channels: [x, x.slice()] };
    expect(diffRms(run({ deesser: 0.5 }, src), run({ deesser: 1 }, src))).toBeGreaterThan(0.003);
    const hf = (pcm: Pcm) => { const c = pcm.channels[0]; let e = 0;
      for (let i = 1; i < c.length; i++) e += (c[i] - c[i - 1]) ** 2; return Math.sqrt(e / c.length); };
    expect(hf(run({ deesser: 1 }, src))).toBeLessThan(hf(run({ deesser: 0 }, src)));
  });
  it('gate a max pulisce il rumore nei vuoti senza tagliare la frase', () => {
    const n = Math.round(2.2 * SR); const x = new Float32Array(n);
    let seed = 4242;
    for (let i = 0; i < n; i++) {
      const t = i / SR; seed = (seed * 1103515245 + 12345) % 2147483648;
      const noise = (seed / 1073741824 - 1) * 0.006;
      x[i] = noise + ((t > 0.1 && t < 0.7) || (t > 1.4 && t < 2.0)
        ? 0.4 * Math.sin(2 * Math.PI * 220 * t) : 0);
    }
    const src: Pcm = { sampleRate: SR, channels: [x, x.slice()] };
    expect(rms(run({ gate: 1, throw: 0 }, src), 0.9, 1.3)).toBeLessThan(rms(run({ gate: 0, throw: 0 }, src), 0.9, 1.3) * 0.7);
    expect(rms(run({ gate: 1, throw: 0 }, src), 0.2, 0.6)).toBeGreaterThan(rms(run({ gate: 0, throw: 0 }, src), 0.2, 0.6) * 0.8);
  });
  it('backverb e stutter vivono nei vuoti, throw si spegne davvero', () => {
    const gap = (p: Pcm) => rms(p, 0.85, 1.3);
    expect(gap(run({ backverb: 1 }))).toBeGreaterThan(gap(base) * 1.5);
    expect(gap(run({ stutter: 1 }))).toBeGreaterThan(gap(base) * 1.5);
    expect(gap(run({ throw: 0 }))).toBeLessThan(gap(run({ throw: 1 })));
  });
  it('fx e punch sopravvivono a normalizzazione progetto (salvataggio/backup/worker)', () => {
    const project = normalizeProject({
      id: 'p', title: 'x', beatId: 'b', bpm: 120, offset: 0, key: '', text: 'barra',
      tracks: [{
        id: 't', name: 'Doppia registrata 1', kind: 'Doppia', color: '#b7ff2e', volume: 0.8, pan: -0.3,
        muted: false, solo: false,
        clips: [{ ...clip, punchOf: 'take1', punchBackup: true, active: false }],
        manual: { fx: { ...defaultPluginFx(), radio: 0.8, pitch: 0.4 }, fxPreset: 'telefonica', tuneAmount: 0.7, touched: ['tuneAmount'] },
      }],
    } as never);
    expect(project.tracks[0].manual?.fx).toMatchObject({ radio: 0.8, pitch: 0.4 });
    expect(project.tracks[0].manual?.fxPreset).toBe('telefonica');
    expect(project.tracks[0].clips[0]).toMatchObject({ punchOf: 'take1', punchBackup: true, active: false });
  });
  it('UI plugin/punch/doppie registrate collegata, worker sullo stesso render', () => {
    const studio = readFileSync('src/Studio.tsx', 'utf8') + readFileSync('src/core.ts', 'utf8');
    for (const label of ['Throw delay/reverb', 'Backverb', 'Stutter', 'Doubler', 'Chorus',
      'Distorsione / saturazione', 'Radio / telefono', 'Ottava sotto', 'Formante', 'Pitch',
      'EQ', 'Compressore', 'De-esser', 'Gate', 'Larghezza', 'Preset plugin',
      'Punch-in scelto', 'Singola barra', 'Ripristina originale', 'Riascolta punch',
      'Doppia registrata', 'Sporche registrate', 'applyPunchTake', 'restorePunchOriginal',
      'Riparti dal punto scelto', 'Registra dal punto', 'Punch dal punto', 'Niente loop automatico',
      'pari volume, un tocco', 'Nome traccia', 'Testo sempre visibile', 'lyrics-live-scroll',
      'Preset pronti professionali', 'Trap professionale', 'Melodic', 'Dark', 'R&B',
      'Vocoder / voce robot', 'Armonizzatore completo', 'Cambio voce', 'Grafico note Auto-Tune',
      'Delay BPM', 'Ping-pong lungo', 'Cattedrale', 'Mix/Master',
      'Presenza professionale', 'Aria professionale', 'Saturazione professionale',
      'Master spinta loudness', 'Master tetto limiter', 'pentatonica-minore', 'blues'])
      expect(studio, label).toContain(label);
    const worker = readFileSync('online/worker/produce.ts', 'utf8');
    expect(worker).toContain('renderStudioMix'); // stesso motore plugin online
  });
});

import { applyUserPreset, captureUserPreset, loadPhonePresets, mergeUserPresets, savePhonePresets } from './userPresets';
import { normalizeUserPresets, type Project } from './core';

describe('preset suoi Auto-Tune+plugin+effetti', () => {
  it('salva, applica subito, persiste progetto e telefono, elimina', () => {
    const track: Track = {
      id: 't1', name: 'Armonie registrate L', kind: 'Cori', color: '#fff',
      volume: 0.75, pan: -0.7, muted: false, solo: false, clips: [],
      manual: { fx: { ...defaultPluginFx(), chorus: 0.6, throw: 0.8 }, tuneAmount: 0.8, delay: 0.7 },
    };
    const project = {
      id: 'p', title: 'x', beatId: 'b', bpm: 120, offset: 0, key: '', text: 'barra',
      material: { filo: '', immagini: '', direzioni: '', frasi: '', note: '' },
      tracks: [track], beatVolume: 0.9, beatPan: 0,
      studio: { ...defaultStudioSettings(), tuneAmount: 1, tuneSpeed: 0.96, space: 0.58 },
      attacks: [], createdAt: 1, updatedAt: 1,
    } as Project;
    const preset = captureUserPreset('Trap mia', project, track);
    expect(preset).toMatchObject({ name: 'Trap mia', studio: { tuneAmount: 1, tuneSpeed: 0.96 }, fx: { chorus: 0.6 } });
    // Persistenza progetto via normalizzazione (salvataggio/backup).
    const restored = normalizeProject({ ...project, userPresets: [preset] } as never);
    expect(restored.userPresets?.[0]).toMatchObject({ name: 'Trap mia', fx: { chorus: 0.6, throw: 0.8 } });
    // Persistenza telefono via storage.
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } };
    savePhonePresets([preset], storage);
    expect(loadPhonePresets(storage)[0].name).toBe('Trap mia');
    expect(mergeUserPresets(restored.userPresets, loadPhonePresets(storage))).toHaveLength(1);
    // Applica su altra traccia: studio + plugin + manual insieme.
    const draft = structuredClone(project);
    draft.studio = defaultStudioSettings();
    draft.tracks[0].manual = undefined;
    applyUserPreset(draft, preset, 't1');
    expect(draft.studio).toMatchObject({ tuneAmount: 1, tuneSpeed: 0.96, enabled: true });
    expect((draft.tracks[0].manual as { fx?: unknown } | undefined)?.fx).toMatchObject({ chorus: 0.6, throw: 0.8 });
    expect((draft.tracks[0].manual as { tuneAmount?: number } | undefined)?.tuneAmount).toBe(0.8);
    // Elimina = fuori da entrambe le copie; nome vuoto scartato.
    expect(normalizeUserPresets([{ ...preset, name: '  ' }])).toHaveLength(0);
    savePhonePresets([], storage);
    expect(loadPhonePresets(storage)).toHaveLength(0);
    const studio = readFileSync('src/Studio.tsx', 'utf8');
    for (const label of ['I miei preset', 'Salva preset', 'Armonie registrate', 'Coppia L/R', 'Pan armonie'])
      expect(studio, label).toContain(label);
  });
});
