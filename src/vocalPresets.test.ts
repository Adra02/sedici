import { describe, expect, it } from 'vitest';
import {
  defaultStudioSettings, makeTrack, normalizeProject, normalizeVocalChain,
  parseLyrics, type Clip, type Project, type Track,
} from './core';
import { VOCAL_PRESETS, VOCAL_PRESET_IDS, applyVocalPreset } from './vocalPresets';
import {
  analyzePitchTrack, autotunePcm, measureLoudness, nearestScaleMidi,
  processVoiceClip, renderStudioMix, type DetectedKey,
} from './studioFx';
import type { Pcm } from './audio';

const SR = 22050;
const KEY: DetectedKey = { root: 9, scale: 'minore', label: 'La minore', confidence: 1, source: 'manuale' };
const clip: Clip = { id: 'c1', sourceId: 'voce', name: 'voce', start: 0, duration: 2.2, sourceStart: 0, fadeIn: 0, fadeOut: 0, active: true };

/** Frase - vuoto - frase, armoniche vocali, leggermente fuori intonazione. */
function phrases(freq = 224, seconds = 2.2, amp = 0.42): Pcm {
  const n = Math.round(seconds * SR);
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const on = (t > 0.1 && t < 0.7) || (t > 1.4 && t < 2.0);
    if (!on) continue;
    const edge = Math.min(1, Math.min(Math.abs(t - 0.1), Math.abs(t - 0.7), Math.abs(t - 1.4), Math.abs(t - 2.0)) / 0.02);
    x[i] = amp * Math.max(0, edge) * (
      Math.sin(2 * Math.PI * freq * t)
      + 0.45 * Math.sin(2 * Math.PI * freq * 2 * t)
      + 0.28 * Math.sin(2 * Math.PI * freq * 3 * t)
      + 0.18 * Math.sin(2 * Math.PI * 6500 * t)
    ) / 1.9;
  }
  return { sampleRate: SR, channels: [x, x.slice()] };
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
function projectWith(track: Track): Project {
  return {
    id: 'p', title: 'x', beatId: 'b', bpm: 140, offset: 0, key: 'La minore',
    text: 'barra uno\nbarra due\n\nbarra tre\nbarra quattro',
    material: { filo: '', immagini: '', direzioni: '', frasi: '', note: '' },
    tracks: [track], beatVolume: 0.9, beatPan: 0,
    studio: { ...defaultStudioSettings(), keyMode: 'manuale', root: 9, scale: 'minore', autotuneScope: 'ritornello' },
    attacks: [], createdAt: 1, updatedAt: 1,
  } as Project;
}
function renderPreset(id: keyof typeof VOCAL_PRESETS, src: Pcm = phrases()): Pcm {
  const track = makeTrack('Voce principale', 'Voce principale');
  track.clips = [clip];
  const project = projectWith(track);
  expect(applyVocalPreset(project, id, track.id)).toBe(true);
  return processVoiceClip({
    source: src, clip, track: project.tracks[0], key: KEY, bpm: 140, offset: 0,
    settings: { ...project.studio, autotuneScope: 'tutto' },
    groups: parseLyrics(project.text).groups,
  }).pcm;
}

describe('preset vocali 2.7 (nomi originali, funzioni tipo Voloco)', () => {
  it('catalogo ampio, nomi originali, catene tutte diverse', () => {
    expect(VOCAL_PRESET_IDS.length).toBeGreaterThanOrEqual(12);
    const labels = VOCAL_PRESET_IDS.map(id => VOCAL_PRESETS[id].label);
    expect(new Set(labels).size).toBe(labels.length);
    for (const banned of ['Hard Tune', 'Natural', 'Clean', 'Modern Rap', 'Big Chorus', 'Talkbox', 'Voloco'])
      expect(labels).not.toContain(banned);
    const chains = VOCAL_PRESET_IDS.map(id => JSON.stringify(VOCAL_PRESETS[id].chain));
    expect(new Set(chains).size).toBe(chains.length);
    // Funzioni richieste presenti con nomi originali.
    for (const id of ['tune-duro', 'naturale-vero', 'pulita-davanti', 'rap-moderno',
      'voce-robot', 'coro-grande', 'talk-funk'] as const)
      expect(VOCAL_PRESETS[id]).toBeTruthy();
    expect(VOCAL_PRESETS['tune-duro'].studio).toMatchObject({ tuneAmount: 1, tuneSpeed: 1 });
    expect(VOCAL_PRESETS['voce-robot'].fx.vocoder).toBeGreaterThan(0.8);
    expect(VOCAL_PRESETS['talk-funk'].fx.talkbox).toBeGreaterThan(0.8);
    expect(VOCAL_PRESETS['coro-grande'].fx.chorus).toBeGreaterThan(0.8);
    expect(VOCAL_PRESETS['naturale-vero'].studio.tuneSpeed).toBeLessThan(0.4);
  });

  it('applica autotune+catena+mix/master, non tocca tonalità/scala/zone, niente layer generati', () => {
    const track = makeTrack('Voce principale', 'Voce principale');
    track.clips = [clip];
    const project = projectWith(track);
    project.studio.production = { ...project.studio.production, doubles: true, sporche: true, harmonies: true };
    expect(applyVocalPreset(project, 'rap-moderno', track.id)).toBe(true);
    expect(project.studio).toMatchObject({
      enabled: true, autotuneEnabled: true, tuneAmount: 0.97, tuneSpeed: 0.9,
      keyMode: 'manuale', root: 9, scale: 'minore', autotuneScope: 'ritornello',
    });
    expect(project.studio.production).toMatchObject({
      clean: true, voiceEffects: true, delay: true, reverb: true,
      balanceDucking: true, mix: true, master: true,
      doubles: false, sporche: false, harmonies: false,
    });
    expect(project.tracks[0].manual).toMatchObject({
      vocalPreset: 'rap-moderno',
      chain: { compRatio: 4.5, echoDivisionBeats: 0.75 },
    });
    // Originale intoccabile: preset rifiutato.
    const original = makeTrack('Originale demo', 'Altra voce');
    original.manual = { generatedKind: 'originale', locked: true };
    expect(applyVocalPreset(projectWith(original), 'tune-duro', original.id)).toBe(false);
  });

  it('catena custom sopravvive a salvataggio/backup e viene limitata', () => {
    const track = makeTrack('Voce principale', 'Voce principale');
    track.clips = [clip];
    const project = projectWith(track);
    applyVocalPreset(project, 'coro-grande', track.id);
    const restored = normalizeProject(structuredClone(project) as never);
    expect(restored.tracks[0].manual?.vocalPreset).toBe('coro-grande');
    expect(restored.tracks[0].manual?.chain).toMatchObject({ reverbDecaySec: 2.6, doublerMix: 0.22 });
    expect(restored.tracks[0].manual?.fx?.chorus).toBeCloseTo(0.85);
    expect(normalizeVocalChain({ compRatio: 99, echoMix: 5, eqHighDb: -99 }))
      .toMatchObject({ compRatio: 12, echoMix: 0.7, eqHighDb: -12 });
    expect(normalizeVocalChain(undefined)).toBeUndefined();
  });

  it('ogni preset suona diverso, livello sano, niente NaN/clipping', () => {
    const rendered = new Map<string, Pcm>();
    for (const id of VOCAL_PRESET_IDS) {
      const out = renderPreset(id);
      rendered.set(id, out);
      expect(Number.isFinite(rms(out)), id).toBe(true);
      expect(rms(out), id).toBeGreaterThan(0.02);
      expect(peak(out), id).toBeLessThan(1.25);
    }
    const ids = [...rendered.keys()];
    for (let i = 0; i < ids.length; i++)
      for (let j = i + 1; j < ids.length; j++)
        expect(diffRms(rendered.get(ids[i])!, rendered.get(ids[j])!),
          `${ids[i]} vs ${ids[j]}`).toBeGreaterThan(0.002);
  }, 120_000);
});

describe('catena custom compressore/EQ/echo/riverbero: misure', () => {
  const withChain = (chain: Record<string, number>): Pcm => {
    const track = makeTrack('Voce principale', 'Voce principale');
    track.clips = [clip];
    const project = projectWith(track);
    applyVocalPreset(project, 'pulita-davanti', track.id);
    project.tracks[0].manual = {
      ...project.tracks[0].manual,
      chain: { ...project.tracks[0].manual!.chain!, ...chain },
    };
    return processVoiceClip({
      source: phrases(), clip, track: project.tracks[0], key: KEY, bpm: 140, offset: 0,
      settings: { ...project.studio, autotuneEnabled: false, autotuneScope: 'tutto' },
      groups: parseLyrics(project.text).groups,
    }).pcm;
  };

  it('echo custom riempie il vuoto, riverbero custom allunga la coda', () => {
    const dry = withChain({ echoMix: 0, reverbMix: 0, spaceFloor: 0 });
    const echo = withChain({ echoMix: 0.55, reverbMix: 0, spaceFloor: 0.7, echoFeedback: 0.45 });
    const verb = withChain({ echoMix: 0, reverbMix: 0.55, spaceFloor: 0.7, reverbDecaySec: 3 });
    expect(rms(echo, 0.75, 1.35)).toBeGreaterThan(rms(dry, 0.75, 1.35) * 2 + 0.002);
    expect(rms(verb, 2.05, 2.6)).toBeGreaterThan(rms(dry, 2.05, 2.6) * 2 + 0.001);
  }, 60_000);

  it('compressore custom riduce la dinamica, EQ custom sposta le alte', () => {
    const loudSoft = phrases(224, 2.2, 0.7);
    // Seconda frase molto più piano: dinamica vera da comprimere.
    for (let i = Math.round(1.4 * SR); i < loudSoft.channels[0].length; i++) {
      loudSoft.channels[0][i] *= 0.18; loudSoft.channels[1][i] *= 0.18;
    }
    const render = (chain: Record<string, number>) => {
      const track = makeTrack('Voce principale', 'Voce principale');
      track.clips = [clip];
      const project = projectWith(track);
      applyVocalPreset(project, 'pulita-davanti', track.id);
      project.tracks[0].manual = { ...project.tracks[0].manual, chain: { ...project.tracks[0].manual!.chain!, ...chain } };
      return processVoiceClip({
        source: loudSoft, clip, track: project.tracks[0], key: KEY, bpm: 140, offset: 0,
        settings: { ...project.studio, autotuneEnabled: false, autotuneScope: 'tutto' },
        groups: parseLyrics(project.text).groups,
      }).pcm;
    };
    const crest = (p: Pcm) => rms(p, 0.15, 0.65) / Math.max(1e-9, rms(p, 1.5, 1.95));
    const soft = render({ compThresholdDb: -8, compRatio: 1.2, compMakeupDb: 0 });
    const hard = render({ compThresholdDb: -28, compRatio: 8, compAttackMs: 1, compMakeupDb: 0 });
    expect(crest(hard)).toBeLessThan(crest(soft));
    const dark = render({ eqHighDb: -12, eqHighMidDb: -8 });
    const bright = render({ eqHighDb: 12, eqHighMidDb: 8 });
    expect(diffRms(dark, bright)).toBeGreaterThan(0.01);
    expect(rms(bright, 0.15, 0.65)).toBeGreaterThan(rms(dark, 0.15, 0.65));
  }, 60_000);
});

describe('Auto-Tune forte: key/scale/amount/retune', () => {
  const tone = (freq: number, seconds = 1.2, vibrato = 0): Pcm => {
    const n = Math.round(seconds * SR);
    const x = new Float32Array(n);
    let phase = 0;
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      const f = freq * (1 + vibrato * Math.sin(2 * Math.PI * 5.5 * t));
      phase += (2 * Math.PI * f) / SR;
      const env = Math.min(1, t / 0.03, (seconds - t) / 0.05);
      x[i] = 0.45 * Math.max(0, env) * (Math.sin(phase) + 0.4 * Math.sin(2 * phase) + 0.2 * Math.sin(3 * phase)) / 1.6;
    }
    return { sampleRate: SR, channels: [x, x.slice()] };
  };
  const medianCentsError = (p: Pcm, targetHz: number) => {
    const track = analyzePitchTrack(p.channels[0], SR);
    const errors: number[] = [];
    for (let f = 0; f < track.frequency.length; f++) {
      const t = (f * track.hop) / SR;
      if (t < 0.25 || t > 1.0 || !(track.frequency[f] > 0) || track.confidence[f] < 0.6) continue;
      errors.push(Math.abs(1200 * Math.log2(track.frequency[f] / targetHz)));
    }
    errors.sort((a, b) => a - b);
    return errors.length ? errors[Math.floor(errors.length / 2)] : Infinity;
  };

  it('scale: nota più vicina sempre dentro la scala scelta', () => {
    for (const scale of ['minore', 'maggiore', 'dorica', 'pentatonica-minore', 'blues'] as const)
      for (let midi = 50; midi <= 80; midi += 0.37) {
        const target = nearestScaleMidi(midi, { root: 9, scale });
        expect(Math.abs(target - midi)).toBeLessThanOrEqual(2.01);
      }
    expect(nearestScaleMidi(69.6, { root: 9, scale: 'minore' })).toBe(69);
  });

  it('retune duro corregge più del naturale (misura cent prima/dopo)', () => {
    const src = tone(455); // ~57 cent sopra La4, in La minore
    const before = medianCentsError(src, 440);
    const hard = autotunePcm(src, { key: KEY, amount: 1, speed: 1 }).pcm;
    const natural = autotunePcm(src, { key: KEY, amount: 0.62, speed: 0.32 }).pcm;
    const hardErr = medianCentsError(hard, 440);
    const naturalErr = medianCentsError(natural, 440);
    expect(before).toBeGreaterThan(35);
    expect(hardErr).toBeLessThan(28);
    expect(hardErr).toBeLessThan(naturalErr);
    expect(rms(hard)).toBeGreaterThan(rms(src) * 0.8); // niente drop
  }, 60_000);

  it('vibrato appiattito dal retune duro, amount 0 = identico', () => {
    const src = tone(440, 1.2, 0.018);
    const hard = autotunePcm(src, { key: KEY, amount: 1, speed: 1 }).pcm;
    expect(medianCentsError(hard, 440)).toBeLessThan(medianCentsError(src, 440));
    const off = autotunePcm(src, { key: KEY, amount: 0, speed: 1 }).pcm;
    expect(diffRms(off, src)).toBe(0);
  }, 60_000);
});

describe('editor senza generazione doppie/sporche/armonie + auto mix/master', () => {
  const beat = (seconds = 3): Pcm => {
    const n = Math.round(seconds * SR);
    const l = new Float32Array(n); const r = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      const kick = (t % 0.4286) < 0.09 ? Math.sin(2 * Math.PI * 55 * t) * 0.55 * Math.exp(-(t % 0.4286) * 28) : 0;
      l[i] = kick + Math.sin(2 * Math.PI * 110 * t) * 0.14;
      r[i] = kick + Math.sin(2 * Math.PI * 110 * t) * 0.12;
    }
    return { sampleRate: SR, channels: [l, r] };
  };
  const mk = (production: Record<string, boolean>) => {
    const track = makeTrack('Voce principale', 'Voce principale');
    track.clips = [{ ...clip, duration: 2.2 }];
    const project = projectWith(track);
    applyVocalPreset(project, 'rap-moderno', track.id);
    project.studio.autotuneScope = 'tutto';
    project.studio.production = { ...project.studio.production, ...production };
    return project;
  };

  it('spunte doppie/sporche/armonie non creano niente nel render editor', async () => {
    const sources = new Map([['voce', phrases()]]);
    const off = await renderStudioMix({ project: mk({ doubles: false, sporche: false, harmonies: false }), beat: beat(), sources, duration: 3, mode: 'mix' });
    const on = await renderStudioMix({ project: mk({ doubles: true, sporche: true, harmonies: true }), beat: beat(), sources, duration: 3, mode: 'mix' });
    expect(diffRms(off.pcm, on.pcm)).toBe(0);
    const stem = await renderStudioMix({ project: mk({ sporche: true }), beat: beat(), sources, duration: 3, mode: 'stem', onlyTrackId: 'generated:sporche' });
    expect(rms(stem.pcm)).toBeLessThan(1e-6); // nessuno stem virtuale creato
  }, 90_000);

  it('traccia già materializzata (Demo) o registrata da lui suona ancora', async () => {
    const project = mk({});
    const sporche = makeTrack('Sporche create', 'Sporche');
    sporche.manual = { generatedKind: 'sporche', locked: false };
    sporche.clips = [{ id: 's1', sourceId: 'sporche-src', name: 'sporche', start: 0.8, duration: 1, sourceStart: 0, fadeIn: 0, fadeOut: 0, active: true }];
    project.tracks.push(sporche);
    const sources = new Map([['voce', phrases()], ['sporche-src', phrases(330, 1)]]);
    const stem = await renderStudioMix({ project, beat: beat(), sources, duration: 3, mode: 'stem', onlyTrackId: 'generated:sporche' });
    expect(rms(stem.pcm)).toBeGreaterThan(0.005);
  }, 90_000);

  it('auto mix/master: voce debole + beat forte -> LUFS e picco professionali', async () => {
    const quiet = phrases(224, 2.2, 0.08);
    const out = await renderStudioMix({
      project: mk({}), beat: beat(), sources: new Map([['voce', quiet]]),
      duration: 3, mode: 'mix',
    });
    const loud = measureLoudness(out.pcm);
    expect(loud.lufs).toBeGreaterThan(-17.5);
    expect(loud.lufs).toBeLessThan(-11.5);
    expect(loud.truePeakDb).toBeLessThanOrEqual(-0.8);
    expect(peak(out.pcm)).toBeLessThanOrEqual(0.95);
    expect(out.quality?.antiDropVeto).toBe(false);
  }, 90_000);
});
