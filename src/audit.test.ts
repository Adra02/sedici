import { describe, expect, it } from 'vitest';
import {
  defaultAttacks, defaultStudioSettings, defaultTracks, estimateBpm, makeBackup,
  normalizeBeat, normalizeProject, parseBackup, peaks, trimClip, type Beat, type Project,
} from './core';
import { analyzePitchTrack, renderStudioMix } from './studioFx';
import type { Pcm } from './audio';

const beat = (): Beat => ({
  id: 'beat-1', name: 'Beat', blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/wav' }),
  duration: 32, bpm: 120, confidence: 0.9, peaks: [0.2, 0.8], favorite: false,
  folder: 'Senza cartella', tags: [], createdAt: 1,
});
const project = (): Project => normalizeProject({
  id: 'p1', title: 'Prova', beatId: 'beat-1', bpm: 120, offset: 0, key: 'La minore',
  text: 'prima barra\nseconda barra\n\nritornello uno\nritornello due',
  material: { filo: '', immagini: '', direzioni: '', frasi: '', note: '' },
  tracks: defaultTracks(), beatVolume: 0.9, beatPan: 0,
  studio: defaultStudioSettings(), attacks: defaultAttacks(), createdAt: 1, updatedAt: 1,
});

describe('audit dati corrotti e backup', () => {
  it('normalizza progetto corrotto senza crash, ID duplicati o valori impossibili', () => {
    const p = normalizeProject({
      id: '', title: 42, beatId: null, bpm: Number.NaN, offset: -5, key: {},
      text: null, sections: [{ name: null, quartine: [[null, 'barra vera'], 'rotto'] }],
      material: { filo: 3, note: 'ok' },
      tracks: [
        { id: 'same', name: null, kind: 'Boh', color: 'red', volume: 99, pan: -99, clips: [
          { id: 'clip', sourceId: 's1', start: -2, duration: 99999, sourceStart: Number.NaN, fadeIn: 99999 },
          { id: 'clip', sourceId: 's2', start: 1, duration: 2 },
          { sourceId: '' },
        ] },
        { id: 'same', name: 'Seconda', kind: 'Adlib', clips: 'rotto' },
      ],
      studio: { enabled: 'si', amount: 99 },
      attacks: [{ kind: 'gruppo', groupIndex: 0, time: 'x' }],
    } as never);
    expect(p.id).toBeTruthy();
    expect(p.title).toBe('Senza titolo');
    expect(p.text).toContain('barra vera');
    expect(new Set(p.tracks.map(t => t.id)).size).toBe(p.tracks.length);
    expect(new Set(p.tracks.flatMap(t => t.clips.map(c => c.id))).size).toBe(2);
    expect(p.tracks[0].volume).toBeLessThanOrEqual(1.5);
    expect(p.tracks[0].clips[0].duration).toBeLessThanOrEqual(3600);
    expect(p.material.note).toBe('ok');
    expect(p.attacks.some(a => a.kind === 'beat')).toBe(true);
  });

  it('normalizza beat corrotto e audio vuoto', () => {
    const b = normalizeBeat({ ...beat(), name: '', bpm: Number.NaN, peaks: [Number.NaN, 4, -2], tags: [1, 'ok'] } as never);
    expect(b.name).toBe('Beat senza nome');
    expect(b.bpm).toBe(140);
    expect(b.peaks).toEqual([0, 1, 0]);
    expect(b.tags).toEqual(['ok']);
    expect(peaks(new Float32Array())).toEqual([0]);
    expect(estimateBpm(new Float32Array(), 44100)).toEqual({ bpm: 140, confidence: 0 });
    expect(trimClip({ id: 'c', sourceId: 's', name: 'c', start: 0, duration: 2, sourceStart: 3, fadeIn: 0, fadeOut: 0 }, 'end', 1, Number.NaN).duration).toBe(2);
  });

  it('backup conserva attacchi manuali/bloccati/candidati e rimappa sorgenti', async () => {
    const p = project();
    p.attacks = [
      { id: 'beat', kind: 'beat', time: 1.5, origin: 'manuale', confidence: 1, locked: true, candidates: [0.5] },
      { id: 'g0', kind: 'gruppo', groupIndex: 0, time: 17.5, origin: 'manuale', confidence: 1, locked: true, section: 'Strofa' },
      { id: 'g1', kind: 'gruppo', groupIndex: 1, time: 25.5, origin: 'automatico', confidence: 0.42, locked: false, section: 'Ritornello' },
    ];
    p.offset = 1.5;
    p.tracks[0].clips = [{ id: 'c1', sourceId: 's1', name: 'Voce', start: 17.5, duration: 4, sourceStart: 0, fadeIn: 0, fadeOut: 0 }];
    const backup = await makeBackup(p, beat(), [{
      id: 's1', projectId: p.id, name: 'Voce', blob: new Blob([new Uint8Array([9, 8, 7])]),
      duration: 4, peaks: [0.5], createdAt: 2,
    }]);
    const parsed = parseBackup(JSON.stringify(backup));
    expect(parsed.project.attacks).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'beat', time: 1.5, origin: 'manuale', locked: true }),
      expect.objectContaining({ kind: 'gruppo', groupIndex: 0, time: 17.5, origin: 'manuale', locked: true }),
      expect.objectContaining({ kind: 'gruppo', groupIndex: 1, time: 25.5, confidence: 0.42 }),
    ]));
    expect(parsed.project.offset).toBe(1.5);
    expect(parsed.sources).toHaveLength(1);
    expect(parsed.project.tracks[0].clips[0].sourceId).toBe(parsed.sources[0].id);
    expect(parsed.project.id).not.toBe(p.id);
  });

  it('rifiuta backup JSON/base64 corrotti, duplicati e sorgenti mancanti', async () => {
    expect(() => parseBackup('{rotto')).toThrow(/JSON/);
    const p = project();
    p.tracks[0].clips = [{ id: 'c1', sourceId: 'manca', name: 'Voce', start: 0, duration: 1, sourceStart: 0, fadeIn: 0, fadeOut: 0 }];
    await expect(makeBackup(p, beat(), [])).rejects.toThrow(/manca una registrazione/);
    const corrupt = await makeBackup(project(), beat(), []);
    corrupt.beat.base64 = '!!!';
    expect(() => parseBackup(JSON.stringify(corrupt))).toThrow(/corrotto/);
  });
});

describe('integrazione attacchi + Auto-Tune', () => {
  it('corregge solo la barra scelta dopo intro lunga, non la barra precedente né la pausa', async () => {
    const sr = 22050;
    const seconds = 16;
    const voice = new Float32Array(sr * seconds);
    // Voce presente solo da 8s: barra 1 = 8–10s, barra 2 = 10–12s.
    for (let i = sr * 8; i < sr * 12; i++) {
      const t = (i - sr * 8) / sr;
      voice[i] = 0.35 * Math.sin(2 * Math.PI * 214 * t)
        + 0.12 * Math.sin(2 * Math.PI * 428 * t);
    }
    const pcm: Pcm = { sampleRate: sr, channels: [voice] };
    const p = project();
    p.text = 'prima barra\nseconda barra';
    p.attacks = [
      { id: 'beat', kind: 'beat', time: 0, origin: 'manuale', confidence: 1, locked: true },
      { id: 'g0', kind: 'gruppo', groupIndex: 0, time: 8, origin: 'manuale', confidence: 1, locked: true, section: 'Strofa' },
    ];
    p.tracks[0].clips = [{ id: 'c1', sourceId: 's1', name: 'Voce', start: 0, duration: seconds, sourceStart: 0, fadeIn: 0, fadeOut: 0 }];
    p.studio = {
      ...defaultStudioSettings(), enabled: false, autotuneEnabled: true,
      autotuneScope: 'personalizzato', autotuneBars: [2],
      tuneAmount: 1, tuneSpeed: 1, mixMaster: 0, space: 0,
      keyMode: 'manuale', root: 9, scale: 'minore',
    };
    const rendered = await renderStudioMix({
      project: p, beat: { sampleRate: sr, channels: [new Float32Array(sr * seconds)] },
      sources: new Map([['s1', pcm]]), duration: seconds, mode: 'voices',
    });
    const track = analyzePitchTrack(rendered.pcm.channels[0], sr);
    const medianFreq = (from: number, to: number) => {
      const values: number[] = [];
      for (let f = Math.floor(from * 100); f < to * 100; f++)
        if (track.frequency[f] > 0 && track.confidence[f] > 0.6) values.push(track.frequency[f]);
      values.sort((a, b) => a - b);
      return values[Math.floor(values.length / 2)] ?? 0;
    };
    expect(medianFreq(8.4, 9.6)).toBeLessThan(217); // barra 1 non selezionata: resta ~214 Hz
    expect(medianFreq(10.4, 11.6)).toBeGreaterThan(218); // barra 2: tirata verso La 220 Hz
    expect(rendered.analysis.correctedNotes).toBeGreaterThan(0);
  }, 30000);
});

describe('regressioni audit 2.2.1', () => {
  it('scope ritornello riconosce Hook/Chorus e target default resta contiguo', async () => {
    const { autotuneActiveAt, parseLyrics } = await import('./core');
    const { defaultRecordTarget, grammarForTarget, targetForBars } = await import('./alignment');
    const s = { ...defaultStudioSettings(), autotuneScope: 'ritornello' as const };
    expect(autotuneActiveAt(s, 'Hook', 1)).toBe(true);
    expect(autotuneActiveAt(s, 'Chorus 2', 1)).toBe(true);
    const parsed = parseLyrics('[Strofa]\nalfa beta\ngamma delta\n\n[Ritornello]\ntorna il ritornello\n\n[Strofa]\nultima uno\nultima due');
    expect(defaultRecordTarget(parsed, 1).bars).toEqual([1, 2]);
    const grammar = grammarForTarget(parsed, targetForBars(parsed, [1, 2, 3, 4, 5]));
    expect(grammar).toContain('[unk]');
    expect(grammar.indexOf('alfa')).toBeLessThan(grammar.indexOf('alfa beta'));
  });
  it('manuale vince su alignment confermata e unlock manuale persiste', async () => {
    const { normalizeAttacks, parseLyrics } = await import('./core');
    const { buildTimeline } = await import('./attacks');
    const parsed = parseLyrics('[Strofa]\nprima\nseconda');
    const timeline = buildTimeline(parsed, 120, [
      { id:'b', kind:'beat', time:0, origin:'manuale', confidence:1, locked:true },
      { id:'m', kind:'barra', bar:1, time:20, origin:'manuale', confidence:1, locked:false },
    ], 0, [{ bar:1, section:'Strofa', groupIndex:0, text:'prima', start:10, end:12, confidence:1, coverage:1, status:'confermata', words:[], conflicts:[] }]);
    expect(timeline.bars[0].start).toBe(20);
    expect(normalizeAttacks([{kind:'gruppo',groupIndex:0,time:3,origin:'manuale',confidence:1,locked:false}]).find(a=>a.kind==='gruppo')?.locked).toBe(false);
  });
  it('cache Studio cambia con beatEdit e alignment; mix version preserva Auto-Tune', async () => {
    const { studioCacheKey } = await import('./studioFx');
    const { mixVersionSettings } = await import('./enhancements');
    const p = project();
    const a = studioCacheKey({ project:p, mode:'mix', sourceIds:[] });
    const b = studioCacheKey({ project:{...p, beatEdit:{trimStart:0,repeatCount:0,fadeIn:5,fadeOut:0}}, mode:'mix', sourceIds:[] });
    expect(b).not.toBe(a);
    const tuned = { ...defaultStudioSettings(), tuneAmount:0.31, tuneSpeed:0.22 };
    const mix = mixVersionSettings(tuned, 'trap');
    expect(mix.tuneAmount).toBe(0.31); expect(mix.tuneSpeed).toBe(0.22);
  });
  it('[yeah] resta barra e split non crea take alternative', async () => {
    const { parseLyrics, splitClip } = await import('./core');
    expect(parseLyrics('[yeah]\nbarra vera').bars).toBe(2);
    const parts = splitClip({id:'c',sourceId:'s',name:'take',start:0,duration:4,sourceStart:0,fadeIn:1,fadeOut:1,takeGroup:'g'},2);
    expect(parts.every(x=>!x.takeGroup)).toBe(true);
    expect(parts[1].fadeIn).toBe(0);
  });
});

describe('editor UI: niente avvisi tecnici, pannelli reali', () => {
  it('Studio/Remix non mostrano alignment da confermare né input secondi tecnici', async () => {
    const { readFileSync } = await import('node:fs');
    const studio = readFileSync('src/Studio.tsx', 'utf8');
    const remix = readFileSync('src/Remix.tsx', 'utf8');
    const css = readFileSync('src/style.css', 'utf8');
    for (const src of [studio, remix]) {
      expect(src).not.toContain('parole agganciate');
      expect(src).not.toContain('Testo collegato:');
      expect(src).not.toContain('Inizio (s)');
      expect(src).not.toContain('Inizio (secondi)');
      expect(src).not.toContain('Fine (secondi)');
      expect(src).not.toContain('serve la tua conferma');
      expect(src).not.toContain('Attacco incerto');
      expect(src).not.toContain('alignment-result');
      expect(src).not.toContain('confirmAndRender');
      expect(src).not.toContain('confirmSelectedAlignment');
      // I dati alignment restano interni per Auto-Tune/sporche.
      expect(src).toContain('forcedAlignTake');
      expect(src).toContain("b.status !== 'da-confermare'");
    }
    // Pannelli touch evidenti, tutti collegati a settings/manual reali.
    for (const label of ['Auto-Tune', 'Voce', 'Effetti', 'Armonie', 'Mix/Master'])
      expect(studio).toContain(`'${label}'`);
    for (const label of ['Doppie', 'Sporche', 'Delay', 'Riverbero', 'Mix', 'Master'])
      expect(studio).toContain(label);
    for (const field of ['doublesAmount', 'doublesWidth', 'harmoniesAmount',
      'sporcheAmount', 'balanceDucking', 'finalCheck', 'tuneAmount', 'tuneSpeed',
      'mixMaster', 'space', 'beatVolume', 'beatPan'])
      expect(studio).toContain(field);
    for (const manual of ['clean', 'presence', 'compression', 'saturation',
      'delay', 'reverb', 'width', 'tuneAmount'])
      expect(studio).toContain(`manualSlider('${manual}'`);
    expect(studio).toContain('↩ Annulla');
    expect(studio).toContain('↪ Ripristina');
    expect(studio).toContain('A · Come ho scelto');
    expect(studio).toContain('B · Tutto grezzo');
    expect(studio).toContain("exportAudio('mix-wav')");
    expect(studio).toContain("exportAudio('stems')");
    // Overflow mobile 320/390: nav scorrevole e griglie che non sforano.
    expect(css).toContain('.editor-nav{display:flex');
    expect(css).toContain('overflow-x:auto');
    expect(css).toContain('grid-template-columns:repeat(2,minmax(0,1fr))');
    expect(css).toContain('@media(max-width:360px)');
    expect(css).not.toContain('alignment-result');
  });
});
