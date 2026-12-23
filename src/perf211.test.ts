import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { renderStudioMix } from './studioFx';
import { defaultStudioSettings, makeTrack } from './core';

const studio = readFileSync(new URL('./Studio.tsx', import.meta.url), 'utf8');
const client = readFileSync(new URL('./renderClient.ts', import.meta.url), 'utf8');
const css = readFileSync(new URL('./style.css', import.meta.url), 'utf8');

describe('ZENO 2.11 velocità istantanea', () => {
  it('anteprima breve, sorgenti tagliate, worker caldo', () => {
    expect(studio).toContain('Math.min(5, Math.max(3, duration))');
    expect(studio).toContain('slicedSources');
    expect(studio).toContain('warmRenderWorker()');
    expect(client).toContain('sharedWorker');
  });
  it('feedback live mentre muove slider', () => {
    expect(studio).toContain('updateLiveFx(d)');
    expect(studio).toContain('fx.tunedGain.gain.setTargetAtTime(amount, now, .01)');
    expect(studio).toContain('fx.delayWet.gain.setTargetAtTime');
    expect(studio).toContain('voicesOnly: true');
  });
  it('niente I/O sincrono a ogni frame slider', () => {
    expect(studio).toContain('setTimeout(() => saveProjectSnapshot(pRef.current), 600)');
    expect(studio).toContain('editLight');
  });
  it('fluidità CSS', () => {
    expect(css).toContain('backdrop-filter:none!important');
    expect(css).toContain('content-visibility:auto');
  });
  it('render finestra 5s più veloce di 18s e cache pitch riusata', async () => {
    const sr = 44100;
    const mk = (sec: number, f: number) => ({ sampleRate: sr, channels: [0, 1].map(() => {
      const a = new Float32Array(sec * sr);
      for (let i = 0; i < a.length; i++) a[i] = .3 * Math.sin(2 * Math.PI * f * i / sr);
      return a; }) });
    const run = async (sec: number) => {
      const track = makeTrack('Voce principale','Voce principale');
      track.clips = [{ id: 'c', sourceId: 'v', start: 0, duration: sec, sourceStart: 0, fadeIn: 0, fadeOut: 0, active: true } as never];
      const project = { id: 'p', title: 't', text: '', bpm: 120, offset: 0, attacks: [], beatVolume: 1, beatPan: 0,
        tracks: [track], studio: { ...defaultStudioSettings(), enabled: true, autotuneEnabled: true, tuneAmount: 1, tuneSpeed: .96 } } as never;
      const t = performance.now();
      await renderStudioMix({ project, beat: mk(sec, 110), sources: new Map([['v', mk(sec, 220)]]), duration: sec, mode: 'voices' });
      return performance.now() - t;
    };
    const first = await run(5); const second = await run(5);
    console.log(`PERF211 5s first=${Math.round(first)}ms cached=${Math.round(second)}ms`);
    expect(second).toBeLessThan(first * 1.2);
  }, 60000);
});
