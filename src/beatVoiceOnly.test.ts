import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { defaultStudioSettings, makeTrack, type Clip, type Project } from './core';
import { renderStudioMix } from './studioFx';
import { mixPcm, type Pcm } from './audio';
import { handleBack, registerBack } from './backNav';

const SR = 22050;
const clip: Clip = { id: 'c1', sourceId: 'voce', name: 'voce', start: 0, duration: 2, sourceStart: 0, fadeIn: 0, fadeOut: 0, active: true };
function beatPcm(): Pcm {
  const n = 2 * SR, l = new Float32Array(n), r = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    l[i] = 0.8 * Math.sin(2 * Math.PI * 55 * t) + 0.3 * Math.sin(2 * Math.PI * 440 * t);
    r[i] = 0.8 * Math.cos(2 * Math.PI * 55 * t) + 0.25 * Math.sin(2 * Math.PI * 660 * t);
  }
  return { sampleRate: SR, channels: [l, r] };
}
function project(): Project {
  const track = makeTrack('Voce principale', 'Voce principale'); track.clips = [clip];
  return {
    id: 'p', title: 'x', beatId: 'b', bpm: 140, offset: 0, key: 'La minore',
    text: 'uno\ndue', material: { filo: '', immagini: '', direzioni: '', frasi: '', note: '' },
    tracks: [track], beatVolume: 1, beatPan: 0,
    studio: { ...defaultStudioSettings(), enabled: true, autotuneEnabled: true, tuneAmount: 1, tuneSpeed: 1, mixMaster: 1, space: 1 },
    attacks: [], createdAt: 1, updatedAt: 1,
  } as Project;
}
const silent: Pcm = { sampleRate: SR, channels: [new Float32Array(2 * SR), new Float32Array(2 * SR)] };

describe('ZENO 2.10 effetti solo voce, beat intoccabile', () => {
  it('voce muta + tutti gli effetti/master accesi: beat bit-identico', async () => {
    const beat = beatPcm();
    const out = await renderStudioMix({
      project: project(), beat, sources: new Map([['voce', silent]]), duration: 2, mode: 'mix',
    });
    expect(out.quality?.beatGainDb).toBe(0);
    for (let ch = 0; ch < 2; ch++)
      for (let i = 0; i < 2 * SR; i++)
        expect(out.pcm.channels[ch][i]).toBe(beat.channels[ch][i]);
  }, 60000);
  it('mixPcm grezzo volume 1 pan 0: beat bit-identico', () => {
    const beat = beatPcm();
    const out = mixPcm({ sampleRate: SR, duration: 2, beat, beatVolume: 1, beatPan: 0, tracks: [], sources: new Map() });
    for (let ch = 0; ch < 2; ch++)
      for (let i = 0; i < 2 * SR; i++) expect(out.channels[ch][i]).toBe(beat.channels[ch][i]);
  });
  it('nessun ducking/gain automatico/master sul mix nel codice render', () => {
    const src = readFileSync(new URL('./studioFx.ts', import.meta.url), 'utf8');
    expect(src).not.toContain('beatScale');
    expect(src).not.toContain('masterPcm(pcm, settings');
    expect(src).toContain('Master/limiter SOLO sul bus voce');
    const sep = readFileSync(new URL('./separation.ts', import.meta.url), 'utf8');
    expect(sep).toContain('beatBalance: 1');
  });
});

describe('ZENO 2.10 indietro sempre funzionante', () => {
  it('stack: chiude prima il più interno, poi risale', () => {
    const order: string[] = [];
    const off1 = registerBack(() => { order.push('schermata'); return true; });
    const off2 = registerBack(() => { order.push('sheet'); return true; });
    expect(handleBack()).toBe(true);
    expect(order).toEqual(['sheet']);
    off2();
    expect(handleBack()).toBe(true);
    expect(order).toEqual(['sheet', 'schermata']);
    off1();
    expect(handleBack()).toBe(false);
  });
  it('handler che non gestisce passa al livello sotto', () => {
    const off1 = registerBack(() => true);
    const off2 = registerBack(() => false);
    expect(handleBack()).toBe(true);
    off1(); off2();
  });
  it('UI: sheet Live indietro chiude, App usa stack prima di chiudere progetto', () => {
    const studio = readFileSync(new URL('./Studio.tsx', import.meta.url), 'utf8');
    expect(studio).toContain('registerBack');
    expect(studio).not.toContain("onClick={() => seek(0)}>⏮");
    const app = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8');
    expect(app.indexOf('handleBack()')).toBeLessThan(app.indexOf('setOpen(undefined)', app.indexOf('onPop')));
  });
});
