import { describe, expect, it } from 'vitest';
import {
  defaultAttacks, defaultStudioSettings, emptyMaterial, parseLyrics,
  type Clip, type Project, type StudioSettings, type Track, type TrackKind,
} from './core';
import { mixPcm, type Pcm } from './audio';
import {
  analyzePitchTrack, autotunePcm, detectKey, masterPcm, measureLoudness,
  parseKeyText, processVoiceClip, renderStudioMix, segmentNotes,
  studioCacheKey, trackChainParams, type DetectedKey,
} from './studioFx';

const SR = 22050;
const A_MINOR: DetectedKey = { root: 9, scale: 'minore', label: 'La minore', confidence: 1, source: 'manuale' };

/** Voce sintetica con armoniche ed envelope morbido. */
function voice(freq: number, seconds: number, amp = 0.4, sr = SR): Pcm {
  const n = Math.round(seconds * sr);
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const env = Math.min(1, i / (sr * 0.03), (n - i) / (sr * 0.03));
    x[i] = amp * env * (
      Math.sin(2 * Math.PI * freq * t)
      + 0.4 * Math.sin(2 * Math.PI * freq * 2 * t)
      + 0.15 * Math.sin(2 * Math.PI * freq * 3 * t)
    ) / 1.55;
  }
  return { sampleRate: sr, channels: [x, x.slice()] };
}
function tone(freq: number, seconds: number, amp = 0.5, sr = SR): Pcm {
  const n = Math.round(seconds * sr);
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = amp * Math.sin((2 * Math.PI * freq * i) / sr);
  return { sampleRate: sr, channels: [x, x.slice()] };
}
function noise(seconds: number, amp = 0.3, sr = SR): Pcm {
  const n = Math.round(seconds * sr);
  const x = new Float32Array(n);
  let seed = 22222;
  for (let i = 0; i < n; i++) {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    x[i] = amp * (seed / 1073741824 - 1);
  }
  return { sampleRate: sr, channels: [x, x.slice()] };
}
/** Frequenza mediana misurata in una finestra (misura indipendente dal render). */
function medianFreq(pcm: Pcm, fromSec: number, toSec: number): number {
  const mono = pcm.channels[0].subarray(
    Math.round(fromSec * pcm.sampleRate), Math.round(toSec * pcm.sampleRate));
  const track = analyzePitchTrack(mono, pcm.sampleRate);
  const freqs = [...track.frequency].filter((f, i) => f > 0 && track.confidence[i] >= 0.6)
    .sort((a, b) => a - b);
  return freqs.length ? freqs[freqs.length >> 1] : 0;
}
const settings = (patch: Partial<StudioSettings> = {}): StudioSettings =>
  ({ ...defaultStudioSettings(), ...patch });
const maxAbs = (pcm: Pcm) => Math.max(...pcm.channels.map(c =>
  c.reduce((m, v) => Math.max(m, Math.abs(v)), 0)));
const rmsOf = (pcm: Pcm) => {
  const c = pcm.channels[0];
  return Math.sqrt(c.reduce((s, v) => s + v * v, 0) / c.length);
};

describe('parseKeyText', () => {
  it('legge italiano e inglese', () => {
    expect(parseKeyText('La minore')).toMatchObject({ root: 9, scale: 'minore', label: 'La minore' });
    expect(parseKeyText('A minor')).toMatchObject({ root: 9, scale: 'minore' });
    expect(parseKeyText('F#m')).toMatchObject({ root: 6, scale: 'minore' });
    expect(parseKeyText('Do# maggiore')).toMatchObject({ root: 1, scale: 'maggiore' });
    expect(parseKeyText('Si bemolle maggiore')).toMatchObject({ root: 10, scale: 'maggiore' });
    expect(parseKeyText('Fa diesis minore')).toMatchObject({ root: 6, scale: 'minore' });
    expect(parseKeyText('Bb major')).toMatchObject({ root: 10, scale: 'maggiore' });
    expect(parseKeyText('Re dorica')).toMatchObject({ root: 2, scale: 'dorica' });
    expect(parseKeyText('Sol minore armonica')).toMatchObject({ root: 7, scale: 'minore-armonica' });
    expect(parseKeyText('tonalità: Mi minore')).toMatchObject({ root: 4, scale: 'minore' });
  });
  it('non inventa tonalità da frasi comuni', () => {
    expect(parseKeyText('')).toBeNull();
    expect(parseKeyText('la canzone è bella')).toBeNull();
    expect(parseKeyText('nessuna tonalità qui')).toBeNull();
  });
});

describe('detectKey', () => {
  it('manuale vince su tutto', () => {
    const key = detectKey({
      beat: tone(261.63, 1), keyText: 'Do maggiore',
      settings: settings({ keyMode: 'manuale', root: 9, scale: 'minore' }),
    });
    expect(key).toMatchObject({ root: 9, scale: 'minore', source: 'manuale', confidence: 1 });
  });
  it('testo valido vince sull’analisi audio', () => {
    const key = detectKey({
      beat: tone(261.63, 1), keyText: 'Fa# minore', settings: settings(),
    });
    expect(key).toMatchObject({ root: 6, scale: 'minore', source: 'testo' });
  });
  it('rileva La minore da beat+voce sintetici', () => {
    // Beat: arpeggio La minore con tonica dominante. Voce: La/Mi.
    const sr = SR; const n = sr * 2;
    const beatX = new Float32Array(n);
    const notes = [110, 130.81, 164.81, 220, 110, 164.81, 196, 220];
    notes.forEach((freq, k) => {
      const start = Math.round((k * n) / notes.length);
      const len = Math.round(n / notes.length);
      for (let i = 0; i < len; i++) {
        const env = Math.min(1, i / 400, (len - i) / 400);
        beatX[start + i] += 0.5 * env * Math.sin((2 * Math.PI * freq * i) / sr)
          + 0.18 * env * Math.sin((4 * Math.PI * freq * i) / sr);
      }
    });
    const beat: Pcm = { sampleRate: sr, channels: [beatX, beatX.slice()] };
    const key = detectKey({ beat, voices: [voice(220, 1), voice(164.81, 1)], settings: settings() });
    expect(key.root).toBe(9);
    expect(key.scale).toBe('minore');
    expect(key.source).toBe('beat+voce');
    expect(key.confidence).toBeGreaterThan(0.45);
  });
  it('senza audio dichiara la scelta conservativa', () => {
    const key = detectKey({ settings: settings() });
    expect(key.source).toBe('conservativa');
    expect(key.confidence).toBeLessThan(0.45);
  });
});

describe('pitch track e segmentazione', () => {
  it('misura una nota e segmenta due note con target in scala', () => {
    const a = voice(455, 0.6); const c = voice(523.25, 0.6);
    const joined: Pcm = {
      sampleRate: SR,
      channels: [Float32Array.from([...a.channels[0], ...c.channels[0]])],
    };
    const track = analyzePitchTrack(joined.channels[0], SR);
    expect(medianFreq(joined, 0.1, 0.5)).toBeGreaterThan(445);
    expect(medianFreq(joined, 0.1, 0.5)).toBeLessThan(465);
    const segments = segmentNotes(track, SR, A_MINOR);
    expect(segments.length).toBeGreaterThanOrEqual(2);
    expect(segments[0].targetMidi).toBe(69); // La4
    expect(segments[segments.length - 1].targetMidi).toBe(72); // Do5
  });
  it('rumore/consonante: confidenza bassa, niente note', () => {
    const n = noise(0.8);
    const track = analyzePitchTrack(n.channels[0], SR);
    const voiced = [...track.confidence].filter(c => c >= 0.6).length;
    expect(voiced / track.confidence.length).toBeLessThan(0.25);
    expect(segmentNotes(track, SR, A_MINOR).length).toBe(0);
  });
});

describe('autotunePcm', () => {
  it('corregge una nota fuori intonazione verso la scala (misura prima/dopo)', () => {
    const src = voice(455, 1); // ~57 cent sopra La4
    const before = medianFreq(src, 0.2, 0.9);
    const { pcm, analysis } = autotunePcm(src, { key: A_MINOR, amount: 0.92, speed: 0.68 });
    const after = medianFreq(pcm, 0.2, 0.9);
    expect(before).toBeGreaterThan(448);
    expect(Math.abs(after - 440)).toBeLessThan(Math.abs(before - 440) * 0.35);
    expect(analysis.notes).toBeGreaterThanOrEqual(1);
    expect(analysis.correctedNotes).toBeGreaterThanOrEqual(1);
    expect(analysis.medianCorrectionCents).toBeGreaterThan(25);
    expect(analysis.voicedRatio).toBeGreaterThan(0.7);
  });
  it('protegge il non intonato: rumore identico campione per campione', () => {
    const src = noise(0.8);
    const { pcm } = autotunePcm(src, { key: A_MINOR, amount: 1, speed: 0.96 });
    expect([...pcm.channels[0]]).toEqual([...src.channels[0]]);
    expect([...pcm.channels[1]]).toEqual([...src.channels[1]]);
  });
  it('amount 0 = identico; originale mai modificato', () => {
    const src = voice(455, 0.7);
    const copy = src.channels[0].slice();
    const { pcm } = autotunePcm(src, { key: A_MINOR, amount: 0, speed: 0.9 });
    expect([...pcm.channels[0]]).toEqual([...copy]);
    autotunePcm(src, { key: A_MINOR, amount: 1, speed: 0.9 });
    expect([...src.channels[0]]).toEqual([...copy]);
  });
  it('zone spente identiche, confine senza click', () => {
    const src = voice(455, 1.2);
    const { pcm } = autotunePcm(src, {
      key: A_MINOR, amount: 1, speed: 0.96,
      autotuneAt: t => t >= 0.6,
    });
    // Lontano dal confine la zona spenta è identica.
    const offEnd = Math.round(0.55 * SR);
    for (let i = 0; i < offEnd; i++) expect(pcm.channels[0][i]).toBe(src.channels[0][i]);
    // Zona accesa corretta.
    expect(Math.abs(medianFreq(pcm, 0.85, 1.15) - 440)).toBeLessThan(6);
    expect(medianFreq(pcm, 0.1, 0.5)).toBeGreaterThan(448);
    // Salto massimo tra campioni al confine limitato (niente click).
    const maxJump = (x: Float32Array, a: number, b: number) => {
      let m = 0;
      for (let i = a + 1; i < b; i++) m = Math.max(m, Math.abs(x[i] - x[i - 1]));
      return m;
    };
    const a = Math.round(0.56 * SR); const b = Math.round(0.64 * SR);
    expect(maxJump(pcm.channels[0], a, b))
      .toBeLessThan(maxJump(src.channels[0], a, b) * 1.6 + 0.01);
  });
  it('nessun boost automatico nel ritornello: stessa correzione in strofa e ritornello', () => {
    const src = voice(455, 1.2);
    const { pcm } = autotunePcm(src, {
      key: A_MINOR, amount: 0.8, speed: 0.6,
      sectionAt: t => (t < 0.6 ? 'Strofa' : 'Ritornello'),
    });
    const verse = medianFreq(pcm, 0.15, 0.55);
    const chorus = medianFreq(pcm, 0.75, 1.15);
    expect(Math.abs(verse - chorus)).toBeLessThan(3);
  });
});

describe('trackChainParams', () => {
  it('parametri diversi e sensati per tipo di traccia', () => {
    const s = settings();
    const lead = trackChainParams('Voce principale', 'Strofa', s);
    const doppia = trackChainParams('Doppia', 'Strofa', s);
    const adlib = trackChainParams('Adlib', 'Strofa', s);
    const cori = trackChainParams('Cori', 'Strofa', s);
    expect(doppia.gainDb).toBeLessThan(lead.gainDb);
    expect(doppia.doublerMix).toBeGreaterThan(lead.doublerMix);
    expect(adlib.delayMix).toBeGreaterThan(lead.delayMix);
    expect(adlib.reverbMix).toBeGreaterThan(lead.reverbMix);
    expect(cori.width).toBeGreaterThan(lead.width);
    for (const p of [lead, doppia, adlib, cori]) {
      expect(p.gateThresholdDb).toBeLessThan(-30);
      expect(p.highpassHz).toBeGreaterThanOrEqual(60);
      expect(p.compRatio).toBeGreaterThan(1);
      expect(p.deesserAmount).toBeGreaterThan(0);
      expect(p.delayDivisionBeats).toBe(0.75);
    }
  });
  it('ritornello: più spazio nel mix (non più Auto-Tune); spettro adatta EQ/de-esser', () => {
    const s = settings();
    const verse = trackChainParams('Voce principale', 'Strofa', s);
    const chorus = trackChainParams('Voce principale', 'Ritornello', s);
    expect(chorus.reverbMix).toBeGreaterThan(verse.reverbMix);
    expect(chorus.doublerMix).toBeGreaterThan(verse.doublerMix);
    const muddy = trackChainParams('Voce principale', 'Strofa', s, {
      rmsDb: -34, peakDb: -2, lowRatio: 0.5, mudRatio: 0.45,
      sibilanceRatio: 0.3, presenceRatio: 0.04, airRatio: 0.01,
    });
    expect(muddy.highpassHz).toBeGreaterThan(verse.highpassHz);
    expect(muddy.mudCutDb).toBeLessThan(verse.mudCutDb);
    expect(muddy.deesserAmount).toBeGreaterThan(verse.deesserAmount);
    // Il recupero di livello non è più un gainDb da RMS grezzo: è il
    // gain staging sul livello attivo in processVoiceClip.
    expect(muddy.gainDb).toBe(verse.gainDb);
    expect(muddy.compThresholdDb).toBeLessThan(verse.compThresholdDb);
  });
});

/* Progetto/clip di prova: bpm 240 → una barra = 1 secondo. */
const TEXT = '[Strofa]\nprima barra\nseconda barra\n\n[Ritornello]\nritornello uno\nritornello due\n';
function makeClip(patch: Partial<Clip> = {}): Clip {
  return {
    id: 'clip1', sourceId: 'src1', name: 'take', start: 0, duration: 2,
    sourceStart: 0, fadeIn: 0, fadeOut: 0, active: true, ...patch,
  };
}
function makeTrack(kind: TrackKind, clips: Clip[], patch: Partial<Track> = {}): Track {
  return {
    id: `track-${kind}`, name: kind, kind, color: '#fff', volume: 0.9, pan: 0,
    muted: false, solo: false, clips, ...patch,
  };
}
function makeProject(patch: Partial<Project> = {}): Project {
  return {
    id: 'p1', title: 'Prova', beatId: 'beat1', bpm: 240, offset: 0, key: 'La minore',
    text: TEXT, material: emptyMaterial(),
    tracks: [makeTrack('Voce principale', [makeClip()])],
    beatVolume: 0.9, beatPan: 0, studio: settings(), attacks: defaultAttacks(), createdAt: 0, updatedAt: 0,
    ...patch,
  };
}
function processClip(studio: StudioSettings, kind: TrackKind = 'Voce principale', seconds = 2) {
  const clip = makeClip({ duration: seconds });
  return processVoiceClip({
    source: voice(455, seconds), clip, track: makeTrack(kind, [clip]),
    settings: studio, key: A_MINOR, bpm: 240, offset: 0,
    groups: parseLyrics(TEXT).groups,
  });
}

describe('processVoiceClip: scope Auto-Tune deciso dall’utente', () => {
  it('tutto acceso: corregge strofa e ritornello, con tail di spazio', () => {
    const { pcm, tail, analysis } = processClip(settings({ enabled: false, autotuneScope: 'tutto' }));
    expect(Math.abs(medianFreq(pcm, 0.15, 0.85) - 440)).toBeLessThan(7);
    expect(Math.abs(medianFreq(pcm, 1.15, 1.85) - 440)).toBeLessThan(7);
    expect(tail).toBe(0); // mix spento: solo Auto-Tune
    expect(analysis.correctedNotes).toBeGreaterThanOrEqual(1);
  });
  it('tutto spento (scope nessuna / autotuneEnabled false): identico', () => {
    for (const studio of [
      settings({ enabled: false, autotuneScope: 'nessuna' }),
      settings({ enabled: false, autotuneEnabled: false, autotuneScope: 'tutto' }),
    ]) {
      const { pcm, analysis } = processClip(studio);
      expect(medianFreq(pcm, 0.15, 0.85)).toBeGreaterThan(448);
      expect(analysis.correctedNotes).toBe(0);
    }
  });
  it('solo ritornello: strofa intatta, ritornello corretto', () => {
    // Barre 1-2 strofa (0-2 s), barre 3-4 ritornello (2-4 s) a 240 BPM.
    const { pcm } = processClip(
      settings({ enabled: false, autotuneScope: 'ritornello' }), 'Voce principale', 4);
    expect(medianFreq(pcm, 0.15, 1.85)).toBeGreaterThan(448);
    expect(Math.abs(medianFreq(pcm, 2.2, 3.85) - 440)).toBeLessThan(7);
  });
  it('ritornello spento / strofe accese (scope strofe)', () => {
    const { pcm } = processClip(
      settings({ enabled: false, autotuneScope: 'strofe' }), 'Voce principale', 4);
    expect(Math.abs(medianFreq(pcm, 0.15, 1.85) - 440)).toBeLessThan(7);
    expect(medianFreq(pcm, 2.2, 3.85)).toBeGreaterThan(448);
  });
  it('singole barre personalizzate on/off', () => {
    const onlyBar2 = processClip(settings({
      enabled: false, autotuneScope: 'personalizzato', autotuneBars: [2],
    }));
    expect(medianFreq(onlyBar2.pcm, 0.15, 0.8)).toBeGreaterThan(448); // barra 1 spenta
    expect(Math.abs(medianFreq(onlyBar2.pcm, 1.2, 1.85) - 440)).toBeLessThan(7); // barra 2 accesa
    const none = processClip(settings({
      enabled: false, autotuneScope: 'personalizzato', autotuneBars: [7, 8],
    }));
    expect(medianFreq(none.pcm, 0.15, 0.85)).toBeGreaterThan(448);
    expect(medianFreq(none.pcm, 1.15, 1.85)).toBeGreaterThan(448);
  });
  it('tipo traccia spento: niente correzione su quella traccia', () => {
    const studio = settings({ enabled: false, autotuneScope: 'tutto' });
    studio.autotuneTracks = { ...studio.autotuneTracks, Doppia: false };
    const { pcm, analysis } = processClip(studio, 'Doppia');
    expect(medianFreq(pcm, 0.15, 0.85)).toBeGreaterThan(448);
    expect(analysis.correctedNotes).toBe(0);
  });
  it('mix acceso: catena + tail ≤2s, durata clip+tail, stereo', () => {
    const { pcm, tail } = processClip(settings({ enabled: true, autotuneEnabled: false }));
    expect(pcm.channels.length).toBe(2);
    expect(tail).toBeGreaterThan(0);
    expect(tail).toBeLessThanOrEqual(2);
    expect(pcm.channels[0].length).toBe(Math.round((2 + tail) * SR));
    // Senza Auto-Tune la nota resta fuori intonazione anche col mix acceso.
    expect(medianFreq(pcm, 0.15, 0.85)).toBeGreaterThan(446);
  });
});

describe('loudness e master', () => {
  it('misura LUFS/true peak sensati e silenzio onesto', () => {
    const m = measureLoudness(tone(440, 2, 0.5));
    expect(m.samplePeakDb).toBeCloseTo(-6.02, 1);
    expect(m.truePeakDb).toBeGreaterThanOrEqual(m.samplePeakDb - 0.01);
    expect(m.truePeakDb).toBeLessThan(-5.5);
    // Seno stereo ampiezza 0,5: energia sommata dei canali ≈ −6,7 LUFS.
    expect(m.lufs).toBeGreaterThan(-8);
    expect(m.lufs).toBeLessThan(-6);
    const silent = measureLoudness({ sampleRate: SR, channels: [new Float32Array(SR)] });
    expect(silent.lufs).toBe(-Infinity);
  });
  it('master: verso −14 LUFS, ceiling circa −1 dBTP, niente clipping', () => {
    // Fondo musicale + transienti sopra lo zero: il limiter deve lavorare.
    const n = SR * 3; const x = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const burst = i % (SR / 2) < SR * 0.006 ? 1.55 : 0.28;
      x[i] = burst * Math.sin((2 * Math.PI * 440 * i) / SR)
        + 0.12 * Math.sin((2 * Math.PI * 110 * i) / SR);
    }
    const hot: Pcm = { sampleRate: SR, channels: [x, x.slice()] };
    const { pcm, before, after } = masterPcm(hot, settings());
    expect(before.truePeakDb).toBeGreaterThan(0);
    expect(after.truePeakDb).toBeLessThanOrEqual(-0.85);
    expect(after.truePeakDb).toBeGreaterThan(-2.2);
    expect(after.lufs).toBeGreaterThan(-15.5);
    expect(after.lufs).toBeLessThan(-12.5);
    expect(maxAbs(pcm)).toBeLessThanOrEqual(0.92);
  });
  it('sorgente debole/silenziosa: non esplode', () => {
    const weak = masterPcm(tone(440, 1, 0.002), settings());
    expect(maxAbs(weak.pcm)).toBeLessThan(0.05);
    const silentIn: Pcm = { sampleRate: SR, channels: [new Float32Array(SR), new Float32Array(SR)] };
    const silent = masterPcm(silentIn, settings());
    expect(maxAbs(silent.pcm)).toBe(0);
    expect(silent.after.lufs).toBe(-Infinity);
  });
});

describe('renderStudioMix', () => {
  const beat = tone(110, 2, 0.35);
  const sources = () => new Map<string, Pcm>([['src1', voice(455, 2)]]);

  it('bypass grezzo vero: identico a mixPcm, tail 0', async () => {
    const project = makeProject({
      studio: settings({ enabled: false, autotuneEnabled: false }),
    });
    const src = sources();
    const result = await renderStudioMix({
      project, beat, sources: src, duration: 2, mode: 'mix',
    });
    const raw = mixPcm({
      sampleRate: SR, duration: 2, beat, beatVolume: 0.9, beatPan: 0,
      tracks: project.tracks, sources: src,
    });
    expect(result.tail).toBe(0);
    expect([...result.pcm.channels[0]]).toEqual([...raw.channels[0]]);
    expect([...result.pcm.channels[1]]).toEqual([...raw.channels[1]]);
    expect(result.loudness.before).toEqual(result.loudness.after);
  });

  it('processato: diverso dal grezzo, durata+tail, master sotto ceiling', async () => {
    const project = makeProject();
    const result = await renderStudioMix({
      project, beat, sources: sources(), duration: 2, mode: 'mix',
    });
    expect(result.tail).toBeGreaterThan(0);
    expect(result.pcm.channels[0].length).toBe(Math.round((2 + result.tail) * SR));
    expect(result.key).toMatchObject({ root: 9, scale: 'minore' });
    expect(result.analysis.correctedNotes).toBeGreaterThanOrEqual(1);
    expect(result.loudness.after.truePeakDb).toBeLessThanOrEqual(-0.85);
    expect(result.loudness.after.lufs).toBeGreaterThan(-17);
    expect(result.loudness.after.lufs).toBeLessThan(-5); // beat intatto: loudness finale segue il beat
  });

  it('Auto-Tune acceso ma mix spento: corregge senza masterizzare', async () => {
    const quiet = new Map<string, Pcm>([['src1', voice(455, 2, 0.06)]]);
    const project = makeProject({
      studio: settings({ enabled: false, autotuneEnabled: true, autotuneScope: 'tutto' }),
      beatVolume: 0,
    });
    const result = await renderStudioMix({
      project, beat, sources: quiet, duration: 2, mode: 'voices',
    });
    expect(Math.abs(medianFreq(result.pcm, 0.2, 0.9) - 440)).toBeLessThan(8);
    expect(result.tail).toBe(0);
    // Nessun master: una voce piano resta piano (niente salto a −14 LUFS).
    expect(result.loudness.after.lufs).toBeLessThan(-20);
    expect(result.loudness.before).toEqual(result.loudness.after);
  });

  it('mix acceso ma Auto-Tune spento: masterizza senza correggere', async () => {
    const project = makeProject({
      studio: settings({ enabled: true, autotuneEnabled: false }),
      beatVolume: 0,
    });
    const result = await renderStudioMix({
      project, beat, sources: sources(), duration: 2, mode: 'voices',
    });
    expect(medianFreq(result.pcm, 0.2, 0.9)).toBeGreaterThan(446);
    expect(result.analysis.correctedNotes).toBe(0);
    expect(result.loudness.after.lufs).toBeGreaterThan(-17);
    expect(result.loudness.after.truePeakDb).toBeLessThanOrEqual(-0.85);
  });

  it('voices senza beat; stem solo traccia scelta con limiter di sicurezza', async () => {
    const loudClip = makeClip({ id: 'c2', sourceId: 'src2' });
    const project = makeProject({
      tracks: [
        makeTrack('Voce principale', [makeClip()]),
        makeTrack('Doppia', [loudClip], { volume: 1.4 }),
      ],
    });
    const src = new Map<string, Pcm>([['src1', voice(440, 2)], ['src2', voice(440, 2, 0.9)]]);
    const voices = await renderStudioMix({
      project, beat: tone(55, 2, 0.9), sources: src, duration: 2, mode: 'voices',
    });
    const stem = await renderStudioMix({
      project, beat, sources: src, duration: 2, mode: 'stem', onlyTrackId: 'track-Doppia',
    });
    expect(rmsOf(voices.pcm)).toBeGreaterThan(0.02);
    expect(stem.loudness.after.truePeakDb).toBeLessThanOrEqual(-0.85);
    // Stem ≠ voices (una sola traccia) e niente loudness master aggressivo.
    expect(Math.abs(rmsOf(stem.pcm) - rmsOf(voices.pcm))).toBeGreaterThan(0.01);
  });

  it('mute/solo rispettati nel render processato', async () => {
    const project = makeProject({
      beatVolume: 0,
      tracks: [makeTrack('Voce principale', [makeClip()], { muted: true })],
    });
    const result = await renderStudioMix({
      project, beat, sources: sources(), duration: 2, mode: 'mix',
    });
    expect(maxAbs(result.pcm)).toBeLessThan(0.001);
  });

  it('progresso monotono fino a 1 e abort', async () => {
    const seen: number[] = [];
    await renderStudioMix({
      project: makeProject(), beat, sources: sources(), duration: 2, mode: 'mix',
      onProgress: p => seen.push(p.ratio),
    });
    expect(seen.length).toBeGreaterThan(2);
    expect(seen[seen.length - 1]).toBe(1);
    expect([...seen].sort((a, b) => a - b)).toEqual(seen);

    const controller = new AbortController();
    controller.abort();
    await expect(renderStudioMix({
      project: makeProject(), beat, sources: sources(), duration: 2, mode: 'mix',
      signal: controller.signal,
    })).rejects.toMatchObject({ name: 'AbortError' });

    const mid = new AbortController();
    await expect(renderStudioMix({
      project: makeProject(), beat, sources: sources(), duration: 2, mode: 'mix',
      signal: mid.signal,
      onProgress: p => { if (p.phase === 'voci') mid.abort(); },
    })).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('regressioni DSP 2.4: cause dei rifiuti', () => {
  it('stem voce debole: pitch rilevato e corretto lo stesso', () => {
    const src = voice(455, 1, 0.018);
    const { pcm, analysis } = autotunePcm(src, { key: A_MINOR, amount: 0.92, speed: 0.8 });
    expect(analysis.voicedRatio).toBeGreaterThan(0.5);
    expect(Math.abs(medianFreq(pcm, 0.2, 0.9) - 440)).toBeLessThan(8);
  });
  it('bleed 808/basso nello stem: YIN segue la voce, non il basso', () => {
    const v = voice(228, 1, 0.3); // ~62 cent sopra La3 (220)
    const x = v.channels[0];
    for (let i = 0; i < x.length; i++)
      x[i] += 0.55 * Math.sin((2 * Math.PI * 55 * i) / SR);
    v.channels[1] = x.slice();
    const track = analyzePitchTrack(x, SR);
    const freqs = [...track.frequency].filter((f, i) => f > 0 && track.confidence[i] >= 0.6)
      .sort((a, b) => a - b);
    const med = freqs[freqs.length >> 1];
    expect(med).toBeGreaterThan(200);
    expect(med).toBeLessThan(260);
  });
  it('voce maschile bassa (98 Hz): pitch ancora rilevato', () => {
    const src = voice(102, 1, 0.4);
    const { pcm } = autotunePcm(src, { key: A_MINOR, amount: 0.92, speed: 0.8 });
    expect(Math.abs(medianFreq(pcm, 0.2, 0.9) - 98)).toBeLessThan(6);
  });
  it('nota già intonata: quasi identica, niente resintesi PSOLA', () => {
    const src = voice(440, 1);
    const { pcm } = autotunePcm(src, { key: A_MINOR, amount: 1, speed: 0.96 });
    let diffE = 0; let dryE = 0;
    for (let i = Math.round(SR * 0.15); i < SR * 0.9; i++) {
      diffE += (pcm.channels[0][i] - src.channels[0][i]) ** 2;
      dryE += src.channels[0][i] ** 2;
    }
    expect(Math.sqrt(diffE / dryE)).toBeLessThan(0.12);
  });
  it('correzione forte senza calo di volume (compensazione PSOLA)', () => {
    const src = voice(460, 1.2, 0.42); // tra La e Si bemolle -> La in La minore
    const { pcm } = autotunePcm(src, { key: A_MINOR, amount: 1, speed: 0.9 });
    const rmsWin = (p: Pcm) => {
      const c = p.channels[0].subarray(Math.round(SR * 0.3), Math.round(SR * 1.0));
      return Math.sqrt(c.reduce((s, v) => s + v * v, 0) / c.length);
    };
    const ratio = rmsWin(pcm) / rmsWin(src);
    expect(ratio).toBeGreaterThan(0.82);
    expect(ratio).toBeLessThan(1.22);
    expect(Math.abs(medianFreq(pcm, 0.3, 1.0) - 440)).toBeLessThan(10);
  });
  it('throw: delay/reverb vivono nel vuoto, non sopra la frase', () => {
    const sr = SR; const n = Math.round(2.4 * sr);
    const x = new Float32Array(n);
    const burst = (a: number, b: number) => {
      for (let i = Math.round(a * sr); i < Math.round(b * sr); i++) {
        const env = Math.min(1, (i / sr - a) / 0.03, (b - i / sr) / 0.05);
        x[i] = 0.4 * env * (Math.sin(2 * Math.PI * 220 * i / sr)
          + 0.35 * Math.sin(4 * Math.PI * 220 * i / sr));
      }
    };
    burst(0, 0.8); burst(1.6, 2.4);
    const src: Pcm = { sampleRate: sr, channels: [x, x.slice()] };
    const clip = makeClip({ duration: 2.4 });
    const run = (spaceOn: boolean) => processVoiceClip({
      source: src, clip, track: makeTrack('Voce principale', [clip]),
      settings: settings({
        enabled: true, autotuneEnabled: false,
        production: {
          ...defaultStudioSettings().production,
          clean: false, voiceEffects: false, mix: true,
          delay: spaceOn, reverb: spaceOn,
        },
      }),
      key: A_MINOR, bpm: 120, offset: 0, groups: parseLyrics(TEXT).groups,
    }).pcm;
    const on = run(true); const off = run(false);
    const diffRms = (a: number, b: number) => {
      let e = 0; let count = 0;
      for (let i = Math.round(a * sr); i < Math.round(b * sr); i++) {
        e += (on.channels[0][i] - off.channels[0][i]) ** 2; count++;
      }
      return Math.sqrt(e / count);
    };
    // Nel vuoto (0,95-1,5) la coda si sente; sopra la frase (0,15-0,6) no.
    expect(diffRms(0.95, 1.5)).toBeGreaterThan(diffRms(0.15, 0.6) * 2.5);
    expect(diffRms(0.95, 1.5)).toBeGreaterThan(0.004);
  });
  it('gain staging: lead debole portata davanti senza clipping', () => {
    const clip = makeClip({ duration: 2 });
    const { pcm } = processVoiceClip({
      source: voice(440, 2, 0.025), clip,
      track: makeTrack('Voce principale', [clip]),
      settings: settings({ enabled: true, autotuneEnabled: false }),
      key: A_MINOR, bpm: 240, offset: 0, groups: parseLyrics(TEXT).groups,
    });
    // Input RMS ~0,011: staging + catena devono portarla davanti (>3x),
    // tail inclusa nel calcolo.
    expect(rmsOf(pcm)).toBeGreaterThan(0.035);
    expect(maxAbs(pcm)).toBeLessThan(0.98);
  });
  it('master: budget limiter, niente schiacciamento per i -14 LUFS', () => {
    const n = SR * 4; const x = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const burst = i % SR < SR * 0.01 ? 1.3 : 0.05;
      x[i] = burst * Math.sin((2 * Math.PI * 440 * i) / SR);
    }
    const { after, limiterGrDb } = masterPcm(
      { sampleRate: SR, channels: [x, x.slice()] }, settings());
    expect(limiterGrDb).toBeLessThanOrEqual(3.6);
    expect(after.truePeakDb).toBeLessThanOrEqual(-0.85);
  });
  it('render: beat dominante NON toccato (2.10), metriche qualità presenti', async () => {
    const project = makeProject({ beatVolume: 1 });
    const result = await renderStudioMix({
      project, beat: tone(110, 2, 0.85), sources: new Map([['src1', voice(440, 2, 0.3)]]),
      duration: 2, mode: 'mix',
    });
    expect(result.quality).toBeDefined();
    expect(result.quality!.beatGainDb).toBe(0);
    expect(result.quality!.limiterGrDb).toBeLessThanOrEqual(3.6);
    expect(Number.isFinite(result.quality!.pumpingDb)).toBe(true);
  });
});

describe('studioCacheKey', () => {
  it('stabile a parità di input, cambia a ogni modifica rilevante', () => {
    const base = makeProject();
    const keyOf = (project: Project, mode = 'mix', onlyTrackId?: string) =>
      studioCacheKey({ project, mode, onlyTrackId, sourceIds: ['src1'] });
    const k0 = keyOf(base);
    expect(keyOf(structuredClone(base))).toBe(k0);
    expect(keyOf(base, 'voices')).not.toBe(k0);
    expect(keyOf(base, 'stem', 'track-Voce principale')).not.toBe(k0);

    const variants: Project[] = [
      { ...base, studio: settings({ tuneAmount: 0.5 }) },
      { ...base, studio: settings({ enabled: false }) },
      { ...base, studio: settings({ autotuneEnabled: false }) },
      { ...base, studio: settings({ autotuneScope: 'ritornello' }) },
      { ...base, studio: settings({ autotuneScope: 'personalizzato', autotuneBars: [2] }) },
      { ...base, bpm: 120 },
      { ...base, offset: 0.5 },
      { ...base, key: 'Do maggiore' },
      { ...base, text: `${TEXT}\naltra barra\n` },
      { ...base, beatVolume: 0.5 },
      { ...base, beatPan: -0.4 },
      { ...base, tracks: [makeTrack('Doppia', [makeClip()])] },
      { ...base, tracks: [makeTrack('Voce principale', [makeClip()], { volume: 0.5 })] },
      { ...base, tracks: [makeTrack('Voce principale', [makeClip()], { muted: true })] },
      { ...base, tracks: [makeTrack('Voce principale', [makeClip({ start: 0.25 })])] },
      { ...base, tracks: [makeTrack('Voce principale', [makeClip({ fadeIn: 0.1 })])] },
      { ...base, tracks: [makeTrack('Voce principale', [makeClip({ active: false })])] },
      { ...base, tracks: [makeTrack('Voce principale', [makeClip({ sourceStart: 0.3 })])] },
    ];
    const studio = settings();
    studio.autotuneTracks = { ...studio.autotuneTracks, Adlib: false };
    variants.push({ ...base, studio });
    for (const v of variants) expect(keyOf(v)).not.toBe(k0);
    expect(studioCacheKey({ project: base, mode: 'mix', sourceIds: ['src2'] })).not.toBe(k0);
  });
});
