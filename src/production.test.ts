import { describe, expect, it } from 'vitest';
import { defaultProductionSettings, defaultStudioSettings, makeTrack, normalizeProject, type Project } from './core';
import { generateProductionLayers, makeDoubles, makeHarmonies, makeSporche, pcmPeak, pcmRms } from './production';
import { renderStudioMix } from './studioFx';
import { encodeMp3, encodeWav, type Pcm } from './audio';

const sr = 44100;
function vocal(seconds = 8): Pcm {
  const n = Math.round(seconds * sr);
  const ch = new Float32Array(n);
  const notes = [220, 261.63, 329.63, 440, 392, 329.63, 261.63, 220];
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const phrase = Math.floor(t / 1.4);
    const local = t - phrase * 1.4;
    if (local > 1.05) continue;
    const f = notes[phrase % notes.length] * 1.01;
    const env = Math.min(1, local / .04, (1.05 - local) / .08);
    ch[i] = env * .42 * (Math.sin(2*Math.PI*f*t) + .35*Math.sin(4*Math.PI*f*t) + .12*Math.sin(6*Math.PI*f*t));
  }
  return { sampleRate: sr, channels: [ch, ch.slice()] };
}
function beat(seconds = 8): Pcm {
  const n = Math.round(seconds * sr); const l = new Float32Array(n); const r = new Float32Array(n);
  for (let i=0;i<n;i++){ const t=i/sr; const kick=(t%0.5)<.09?Math.sin(2*Math.PI*55*t)*.5*Math.exp(-(t%0.5)*28):0;
    const bass=Math.sin(2*Math.PI*110*t)*.12; l[i]=kick+bass; r[i]=kick+bass*.9; }
  return { sampleRate: sr, channels: [l,r] };
}
const key = { root: 9, scale: 'minore' as const, label: 'La minore', confidence: .95, source: 'manuale' as const };

describe('produzione demo: doppie, sporche, armonie', () => {
  it('doppie L/R presenti, stereo e non identiche alla voce', () => {
    const v = vocal(); const d = makeDoubles(v, .8, .9);
    expect(pcmRms(d)).toBeGreaterThan(.02);
    let diff = 0; for (let i=0;i<d.channels[0].length;i++) diff += Math.abs(d.channels[0][i]-d.channels[1][i]);
    expect(diff / d.channels[0].length).toBeGreaterThan(.005);
    expect(d.channels[0]).not.toEqual(v.channels[0]);
  });
  it('sporche sempre create se spunta attiva, anche senza testo; off = silenzio', () => {
    const v = vocal();
    const on = makeSporche({ vocal: v, amount: 'normali', bpm: 120 });
    expect(on.events.length).toBeGreaterThanOrEqual(3);
    expect(pcmRms(on.pcm)).toBeGreaterThan(.003);
    expect(pcmPeak(on.pcm)).toBeGreaterThan(.03);
    const layers = generateProductionLayers({ vocal: v, key, bpm: 120,
      settings: { ...defaultProductionSettings(true), sporche: false, doubles: false, harmonies: false } });
    expect(pcmRms(layers.sporche)).toBe(0);
    expect(() => makeSporche({ vocal: { sampleRate: sr, channels: [new Float32Array(sr)] }, amount: 'tante' })).toThrow(/non consegno/);
  });
  it('armonie presenti e diverse dalla principale', () => {
    const v = vocal(); const h = makeHarmonies(v, key, .7);
    expect(pcmRms(h)).toBeGreaterThan(.005);
    let diff=0; for(let i=0;i<h.channels[0].length;i++) diff+=Math.abs(h.channels[0][i]-v.channels[0][i]);
    expect(diff/h.channels[0].length).toBeGreaterThan(.01);
  });

  it('Piano piano: stem mischiato e voce debole saltano solo armonie, doppie/sporche/mix/master completano', async () => {
    const weak = vocal(4);
    weak.channels = weak.channels.map(ch => Float32Array.from(ch, v => v * 0.012));
    const settings = { ...defaultProductionSettings(true), doubles: true, sporche: true, harmonies: true };
    const layers = generateProductionLayers({
      vocal: weak, key, settings, bpm: 120,
      stemMetrics: {
        correlation: 0.58, reconstructionError: 0.31, vocalEnergyRatio: 0.018,
        vocalPeak: pcmPeak(weak), warnings: ['Voce separata molto debole: forse la traccia è quasi solo beat o la voce è molto effettata.'],
      },
    });
    expect(layers.skipped).toContain('armonie');
    expect(layers.effectiveSettings?.harmonies).toBe(false);
    expect(pcmRms(layers.harmonies)).toBe(0);
    expect(pcmRms(layers.doubles)).toBeGreaterThan(0);
    expect(layers.sporcheEvents.length).toBeGreaterThan(0);
    expect(pcmPeak(layers.sporche)).toBeGreaterThanOrEqual(0.03);
    expect(pcmRms(layers.sporche)).toBeGreaterThan(0.001);
    expect(layers.warnings?.join(' ')).toMatch(/Armonie saltate/);
    expect(layers.warnings?.join(' ')).toMatch(/sporche/);

    const mk = (name: string, kind: 'Voce principale'|'Doppia'|'Sporche', sourceId: string, generatedKind?: 'doppie'|'sporche') => {
      const t = makeTrack(name, kind); t.manual = generatedKind ? { generatedKind, locked: false } : undefined;
      t.clips = [{ id: `${sourceId}-clip`, sourceId, name, start: 0, duration: 4, sourceStart: 0, fadeIn: .005, fadeOut: .01, active: true }];
      return t;
    };
    const project: Project = normalizeProject({
      id: 'piano-piano-gate', title: 'Piano piano', beatId: 'beat-test', bpm: 120, offset: 0, key: 'La minore',
      text: '[Ritornello]\npiano piano\npiano piano',
      material: { filo:'', immagini:'', direzioni:'', frasi:'', note:'' },
      tracks: [mk('Voce principale','Voce principale','voce'), mk('Doppie L/R','Doppia','doppie','doppie'),
        mk('Sporche create','Sporche','sporche','sporche')],
      beatVolume: .9, beatPan: 0,
      studio: { ...defaultStudioSettings(), production: layers.effectiveSettings },
      attacks: [], createdAt: 1, updatedAt: 1,
    } as never);
    const rendered = await renderStudioMix({
      project, beat: beat(4), duration: 4, mode: 'mix',
      sources: new Map([['voce', weak], ['doppie', layers.doubles], ['sporche', layers.sporche]]),
    });
    expect(Number.isFinite(rendered.loudness.after.lufs)).toBe(true);
    expect(pcmPeak(rendered.pcm)).toBeLessThanOrEqual(0.92);
    expect(pcmRms(rendered.pcm)).toBeGreaterThan(0.01);
  }, 60_000);

  it('bleed severo non blocca sporche spuntate; avviso bleed generico non salta armonie pulite', () => {
    const v = vocal(4);
    const severe = generateProductionLayers({
      vocal: v, key, bpm: 120,
      settings: { ...defaultProductionSettings(true), doubles: true, sporche: true, harmonies: true },
      stemMetrics: { correlation: 0.9, reconstructionError: 0.5, vocalEnergyRatio: 0.01, vocalPeak: 0.4 },
    });
    expect(severe.route).toBe('bleed-severo');
    expect(severe.skipped).toContain('armonie');
    expect(severe.sporcheEvents.length).toBeGreaterThan(0);
    expect(pcmPeak(severe.sporche)).toBeGreaterThanOrEqual(0.03);

    const clean = generateProductionLayers({
      vocal: v, key, bpm: 120,
      settings: { ...defaultProductionSettings(true), doubles: false, sporche: false, harmonies: true },
      stemMetrics: {
        correlation: 0.1, reconstructionError: 0.05, vocalEnergyRatio: 0.4, vocalPeak: 0.4,
        warnings: ['Separazione coerente. Resta possibile un po’ di bleed: gli stem non sono quelli originali dello studio.'],
      },
    });
    expect(clean.route).toBe('pulito');
    expect(clean.skipped).not.toContain('armonie');
    expect(pcmRms(clean.harmonies)).toBeGreaterThan(0.001);
  }, 60_000);

  it('2.7 editor: senza voce principale le spunte layer non creano né bloccano niente', async () => {
    const mkProject = (production: ReturnType<typeof defaultProductionSettings>): Project => normalizeProject({
      id: 'no-main', title: 'Senza voce', beatId: 'beat', bpm: 120, offset: 0, key: 'La minore',
      text: '[Strofa]\nbarra', material: { filo:'', immagini:'', direzioni:'', frasi:'', note:'' },
      tracks: [], beatVolume: .9, beatPan: 0,
      studio: { ...defaultStudioSettings(), autotuneEnabled: false, production },
      attacks: [], createdAt: 1, updatedAt: 1,
    } as never);
    const optional = await renderStudioMix({
      project: mkProject({ ...defaultProductionSettings(true), doubles: true, harmonies: true, sporche: false }),
      beat: beat(2), sources: new Map(), duration: 2, mode: 'mix',
    });
    expect(pcmRms(optional.pcm)).toBeGreaterThan(0);
    // Generazione layer solo Demo pronta: nell'editor niente warning
    // "saltate" e niente errore sporche, suona solo il beat.
    const sporcheOn = await renderStudioMix({
      project: mkProject({ ...defaultProductionSettings(true), doubles: false, harmonies: false, sporche: true }),
      beat: beat(2), sources: new Map(), duration: 2, mode: 'mix',
    });
    expect(pcmRms(sporcheOn.pcm)).toBeGreaterThan(0);
  }, 60_000);

  it('demo completa -> progetto modificabile -> modifica sporche/doppie/autotune/volume -> export diverso, altre tracce intatte', async () => {
    const v = vocal(); const b = beat();
    const settings = defaultProductionSettings(true);
    const layers = generateProductionLayers({ vocal: v, key, settings, bpm: 120 });
    const mk = (name: string, kind: 'Voce principale'|'Doppia'|'Sporche'|'Cori', sourceId: string, generatedKind?: 'doppie'|'sporche'|'armonie') => {
      const t = makeTrack(name, kind); t.manual = generatedKind ? { generatedKind, locked: false } : undefined;
      t.clips = [{ id: `${sourceId}-clip`, sourceId, name, start: 0, duration: 8, sourceStart: 0, fadeIn: .005, fadeOut: .01, active: true }];
      return t;
    };
    const project: Project = normalizeProject({
      id: 'demo-test', title: 'Demo test', beatId: 'beat-test', bpm: 120, offset: 0, key: 'La minore',
      text: '[Strofa]\nprima barra\nseconda barra\n\n[Ritornello]\nbarra che torna\nbarra che torna',
      material: { filo:'', immagini:'', direzioni:'', frasi:'', note:'' },
      tracks: [mk('Voce principale','Voce principale','voce'), mk('Doppie L/R','Doppia','doppie','doppie'),
        mk('Sporche create','Sporche','sporche','sporche'), mk('Armonie / Cori','Cori','armonie','armonie')],
      beatVolume: .9, beatPan: 0, studio: { ...defaultStudioSettings(), production: settings },
      attacks: [], createdAt: 1, updatedAt: 1,
    } as never);
    const sources = new Map([['voce', v], ['doppie', layers.doubles], ['sporche', layers.sporche], ['armonie', layers.harmonies]]);
    const first = await renderStudioMix({ project, beat: b, sources, duration: 8, mode: 'mix' });
    expect(first.loudness.after.truePeakDb).toBeLessThanOrEqual(-.8);
    expect(first.loudness.after.lufs).toBeGreaterThan(-16);
    expect(encodeWav(first.pcm).size).toBeGreaterThan(8*sr*4);
    expect((await encodeMp3(first.pcm)).size).toBeGreaterThan(50_000);
    const edited = structuredClone(project);
    const sporcheBefore = structuredClone(edited.tracks[2]);
    edited.tracks[1].volume = .25; edited.tracks[1].manual = { ...edited.tracks[1].manual, locked: true, width: .2 };
    edited.tracks[2].clips[0].start = .25; edited.tracks[2].manual = { ...edited.tracks[2].manual, locked: true, delay: .9 };
    edited.studio.tuneAmount = .35;
    const second = await renderStudioMix({ project: edited, beat: b, sources, duration: 8, mode: 'mix' });
    let diff=0; for(let i=0;i<first.pcm.channels[0].length;i++) diff+=Math.abs(first.pcm.channels[0][i]-second.pcm.channels[0][i]);
    expect(diff/first.pcm.channels[0].length).toBeGreaterThan(.001);
    expect(edited.tracks[0]).toEqual(project.tracks[0]);
    expect(edited.tracks[3]).toEqual(project.tracks[3]);
    expect(sporcheBefore.manual?.locked).toBe(false);
    expect(edited.tracks[2].manual?.locked).toBe(true);
  }, 60_000);
  it('ogni spunta DSP cambia davvero il render on/off', async () => {
    const v = vocal(4); const b = beat(4);
    const baseSettings = { ...defaultProductionSettings(true), doubles:false, sporche:false, harmonies:false };
    const mkProject = (production = baseSettings, autotune = true): Project => normalizeProject({
      id:'gate', title:'Gate', beatId:'beat', bpm:120, offset:0, key:'La minore', text:'[Strofa]\nbarra uno\nbarra due',
      material:{filo:'',immagini:'',direzioni:'',frasi:'',note:''},
      tracks:[{ ...makeTrack('Voce principale','Voce principale'), clips:[{id:'c',sourceId:'voce',name:'Voce',start:0,duration:4,sourceStart:0,fadeIn:0,fadeOut:0,active:true}] }],
      beatVolume:.9, beatPan:0, studio:{...defaultStudioSettings(), autotuneEnabled:autotune, production}, attacks:[], createdAt:1, updatedAt:1,
    } as never);
    const render = (p: Project) => renderStudioMix({ project:p, beat:b, sources:new Map([['voce',v]]), duration:4, mode:'mix' });
    const base = await render(mkProject());
    const variants: [string, Project][] = [
      ['clean off', mkProject({...baseSettings, clean:false})],
      ['effects off', mkProject({...baseSettings, voiceEffects:false})],
      ['delay off', mkProject({...baseSettings, delay:false})],
      ['reverb off', mkProject({...baseSettings, reverb:false})],
      ['ducking off', mkProject({...baseSettings, balanceDucking:false})],
      ['mix off', mkProject({...baseSettings, mix:false})],
      ['master off', mkProject({...baseSettings, master:false})],
      ['autotune off', mkProject(baseSettings, false)],
    ];
    for (const [name, project] of variants) {
      const out = await render(project);
      let diff=0; const n=Math.min(base.pcm.channels[0].length,out.pcm.channels[0].length);
      for(let i=0;i<n;i++) diff+=Math.abs(base.pcm.channels[0][i]-out.pcm.channels[0][i]);
      expect(diff/n, name).toBeGreaterThan(.00005);
    }
    // 2.7: doppie/sporche/armonie NON si generano nell'editor.
    for (const [name, project] of [
      ['doubles on', mkProject({...baseSettings, doubles:true})],
      ['sporche on', mkProject({...baseSettings, sporche:true})],
      ['harmonies on', mkProject({...baseSettings, harmonies:true})],
    ] as [string, Project][]) {
      const out = await render(project);
      let diff=0; const n=Math.min(base.pcm.channels[0].length,out.pcm.channels[0].length);
      for(let i=0;i<n;i++) diff+=Math.abs(base.pcm.channels[0][i]-out.pcm.channels[0][i]);
      expect(diff/n, name).toBe(0);
    }
  }, 90_000);
});

describe('giro 2: spunte indipendenti, mute/solo, stem e sicurezza', () => {
  const mkProject = (mutate?: (p: Project) => void): Project => {
    const main = makeTrack('Voce principale', 'Voce principale');
    main.clips = [{ id: 'main-clip', sourceId: 'voce', name: 'Voce', start: 0, duration: 4, sourceStart: 0, fadeIn: 0, fadeOut: 0, active: true }];
    const project = normalizeProject({
      id: 'giro2', title: 'Giro 2', beatId: 'beat', bpm: 120, offset: 0, key: 'La minore',
      text: '[Strofa]\nbarra uno\nbarra due\n\n[Ritornello]\nbarra che torna\nbarra che torna',
      material: { filo: '', immagini: '', direzioni: '', frasi: '', note: '' },
      tracks: [main], beatVolume: .9, beatPan: 0,
      studio: {
        ...defaultStudioSettings(), autotuneEnabled: false,
        production: { ...defaultProductionSettings(true), doubles: false, sporche: false, harmonies: false },
      },
      attacks: [], createdAt: 1, updatedAt: 1,
    } as never);
    mutate?.(project);
    return project;
  };
  const diffRms = (a: Pcm, b: Pcm) => {
    const n = Math.min(a.channels[0].length, b.channels[0].length);
    let sum = 0;
    for (let ch = 0; ch < 2; ch++) for (let i = 0; i < n; i++) {
      const d = (a.channels[ch]?.[i] ?? 0) - (b.channels[ch]?.[i] ?? 0);
      sum += d * d;
    }
    return Math.sqrt(sum / Math.max(1, n * 2));
  };

  it('mix/master spenti non spengono pulizia, effetti, delay e riverbero scelti', async () => {
    const v = vocal(4); const b = beat(4);
    const sources = new Map([['voce', v]]);
    const allOff = mkProject(p => {
      p.studio.production = { ...p.studio.production, clean: false, voiceEffects: false, delay: false, reverb: false, mix: false, master: false, balanceDucking: false };
    });
    const chosen = mkProject(p => {
      p.studio.production = { ...p.studio.production, clean: true, voiceEffects: true, delay: true, reverb: true, mix: false, master: false, balanceDucking: false };
    });
    const raw = await renderStudioMix({ project: allOff, beat: b, sources, duration: 4, mode: 'mix' });
    const processed = await renderStudioMix({ project: chosen, beat: b, sources, duration: 4, mode: 'mix' });
    expect(diffRms(raw.pcm, processed.pcm)).toBeGreaterThan(.0005);
    expect(processed.pcm.channels[0].length).toBeGreaterThan(raw.pcm.channels[0].length);
  }, 60_000);

  it('master spento: limiter di sicurezza evita clipping senza loudness master', async () => {
    const loud = vocal(4);
    loud.channels = loud.channels.map(ch => ch.map(x => x * 3));
    const project = mkProject(p => {
      p.beatVolume = 1.4;
      p.studio.production = { ...p.studio.production, master: false, mix: true };
    });
    const out = await renderStudioMix({ project, beat: beat(4), sources: new Map([['voce', loud]]), duration: 4, mode: 'mix' });
    expect(out.loudness.after.truePeakDb).toBeLessThanOrEqual(-.8);
    expect(pcmPeak(out.pcm)).toBeLessThanOrEqual(.92);
  }, 60_000);

  it('2.7 editor: nessuna generazione virtuale sporche/doppie/armonie nel render', async () => {
    const v = vocal(4); const b = beat(4);
    const project = mkProject(p => {
      const empty = makeTrack('Sporche create', 'Sporche');
      empty.manual = { generatedKind: 'sporche', locked: false, touched: [] };
      empty.clips = [];
      p.tracks.push(empty);
      p.studio.production = { ...p.studio.production, sporche: true, doubles: true, harmonies: true, mix: true, master: false };
    });
    // Stem virtuale non più creato: silenzio, non sporche inventate.
    const stem = await renderStudioMix({
      project, beat: b, sources: new Map([['voce', v]]), duration: 4,
      mode: 'stem', onlyTrackId: 'generated:sporche',
    });
    expect(pcmRms(stem.pcm)).toBeLessThan(1e-6);
    expect(pcmPeak(stem.pcm)).toBeLessThan(1e-6);
  }, 60_000);

  it('stem Originale demo resta esatto anche con produzione accesa', async () => {
    const v = vocal(4); const original = beat(4);
    const project = mkProject(p => {
      const track = makeTrack('Originale demo', 'Altra voce');
      track.muted = true;
      track.manual = { generatedKind: 'originale', locked: true, touched: [] };
      track.clips = [{ id: 'orig-clip', sourceId: 'originale', name: 'Originale demo', start: 0, duration: 4, sourceStart: 0, fadeIn: 0, fadeOut: 0, active: true }];
      p.tracks.push(track);
      p.studio.autotuneEnabled = true;
    });
    const stem = await renderStudioMix({
      project, beat: beat(4), sources: new Map([['voce', v], ['originale', original]]),
      duration: 4, mode: 'stem', onlyTrackId: project.tracks[1].id,
    });
    expect(diffRms(stem.pcm, original)).toBeLessThan(1e-6);
  }, 60_000);

  it('adlib valorizzati anche con effetti voce generali spenti; slider manuale toccato accende il suo delay', async () => {
    const v = vocal(4); const b = beat(4);
    const withAdlib = (enhance: boolean) => mkProject(p => {
      const adlib = makeTrack('Adlib', 'Adlib');
      adlib.clips = [{ id: 'adlib-clip', sourceId: 'voce', name: 'Adlib', start: .25, duration: 3.5, sourceStart: 0, fadeIn: 0, fadeOut: 0, active: true }];
      p.tracks.push(adlib);
      p.studio.production = { ...p.studio.production, voiceEffects: false, clean: false, delay: false, reverb: false, mix: false, master: false, balanceDucking: false, adlibEnhance: enhance };
    });
    const sources = new Map([['voce', v]]);
    const plain = await renderStudioMix({ project: withAdlib(false), beat: b, sources, duration: 4, mode: 'mix' });
    const enhanced = await renderStudioMix({ project: withAdlib(true), beat: b, sources, duration: 4, mode: 'mix' });
    expect(diffRms(plain.pcm, enhanced.pcm)).toBeGreaterThan(.0005);

    const manualDelay = mkProject(p => {
      p.tracks[0].manual = { delay: .95, touched: ['delay'] };
      p.studio.production = { ...p.studio.production, clean: false, voiceEffects: false, delay: false, reverb: false, mix: false, master: false, balanceDucking: false };
    });
    const noDelay = mkProject(p => {
      p.studio.production = { ...p.studio.production, clean: false, voiceEffects: false, delay: false, reverb: false, mix: false, master: false, balanceDucking: false };
    });
    const dry = await renderStudioMix({ project: noDelay, beat: b, sources, duration: 4, mode: 'mix' });
    const wet = await renderStudioMix({ project: manualDelay, beat: b, sources, duration: 4, mode: 'mix' });
    expect(diffRms(dry.pcm, wet.pcm)).toBeGreaterThan(.0002);
  }, 90_000);

  it('doppie compatibili in mono: la somma L+R non cancella la voce', () => {
    const v = vocal(4); const d = makeDoubles(v, .8, .9);
    let mono = 0; let side = 0;
    for (let i = 0; i < d.channels[0].length; i++) {
      const mid = (d.channels[0][i] + d.channels[1][i]) / 2;
      const diff = (d.channels[0][i] - d.channels[1][i]) / 2;
      mono += mid * mid; side += diff * diff;
    }
    expect(Math.sqrt(mono / d.channels[0].length)).toBeGreaterThan(.01);
    expect(side).toBeLessThan(mono * 1.5);
  });

  it('sporche: nel vuoto gain pieno, sovrapposte pannate e ridotte; metriche layer', () => {
    const v = vocal(8);
    const on = makeSporche({ vocal: v, amount: 'normali', bpm: 120 });
    expect(on.events.length).toBeGreaterThanOrEqual(3);
    for (const e of on.events) {
      expect([1, 0.5, 0.62]).toContain(e.gain ?? 1);
      if ((e.gain ?? 1) === 1) expect(e.label).not.toContain('pannata prudente');
      expect(e.echoSec).toBeGreaterThanOrEqual(0.16);
      expect(e.echoSec).toBeLessThanOrEqual(0.45);
    }
    const layers = generateProductionLayers({ vocal: v, key, bpm: 120,
      settings: { ...defaultProductionSettings(true), doubles: true, sporche: true, harmonies: true } });
    expect(layers.metrics.doublesBelowDb).toBeGreaterThan(4.5);
    expect(layers.metrics.doublesBelowDb).toBeLessThan(10);
    expect(layers.metrics.sporcheBelowDb).toBeGreaterThan(3);
    expect(layers.metrics.sporcheBelowDb).toBeLessThan(10.5);
    expect(layers.metrics.harmoniesBelowDb).toBeGreaterThan(4.5);
    expect(layers.metrics.harmoniesBelowDb).toBeLessThan(11);
    expect(layers.metrics.doublesMonoLossDb).toBeGreaterThan(-4);
  });
});
