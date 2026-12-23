import { describe, expect, it } from 'vitest';
import { antiDropGate, calibrateLayer, layerGate, monoPhaseGate, placementGate, scaleGate, stemRoute } from './qualityGate';
import type { Pcm } from './audio';

const tone = (gain: number, sec = 2, sr = 8000, phase = 0): Pcm => ({
  sampleRate: sr,
  channels: [0, 1].map(ch => Float32Array.from({ length: sec * sr }, (_, i) =>
    gain * Math.sin(2 * Math.PI * 220 * i / sr + (ch ? phase : 0)))),
});

describe('gate severi produzione', () => {
  it('veto anti-drop sezione e finestra 0,5s', () => {
    const ref = tone(0.4, 4);
    const out = tone(0.4, 4);
    out.channels.forEach(c => { for (let i = 16000; i < c.length; i++) c[i] *= 0.55; });
    const gate = antiDropGate(ref, out, [
      { label: 'ritornello 2', start: 0, end: 2 },
      { label: 'ritornello 3', start: 2, end: 4 },
    ]);
    expect(gate.veto).toBe(true);
    expect(gate.worst.label).toBe('ritornello 3');
    expect(gate.worst.deltaDb).toBeLessThan(-4);
  });
  it('layer inudibile calibrato verso target, layer coprente abbassato', () => {
    const lead = tone(0.4);
    const quiet = tone(0.004);
    expect(layerGate(lead, quiet, 'doppie').audible).toBe(false);
    const fixed = calibrateLayer(lead, quiet, 'doppie');
    expect(layerGate(lead, fixed, 'doppie').belowDb).toBeGreaterThan(5.5);
    expect(layerGate(lead, fixed, 'doppie').belowDb).toBeLessThan(8.5);
    const loud = calibrateLayer(lead, tone(0.38), 'sporche');
    expect(layerGate(lead, loud, 'sporche').covering).toBe(false);
  });
  it('scala incerta non forzata; manuale vince', () => {
    expect(scaleGate({ confidence: 0.4, source: 'beat' }).action).toBe('cromatica-prudente');
    expect(scaleGate({ confidence: 0.4, source: 'manuale' }).action).toBe('scala');
    expect(scaleGate({ confidence: 0.8, source: 'beat+voce' }).uncertain).toBe(false);
  });
  it('routing stem mischiato/bleed severo', () => {
    expect(stemRoute({ correlation: 0.1, reconstructionError: 0.05 }).route).toBe('pulito');
    expect(stemRoute({ correlation: 0.55 }).blocked).toContain('armonie');
    expect(stemRoute({ correlation: 0.55 }).blocked).not.toContain('doppie');
    expect(stemRoute({ correlation: 0.9 }).route).toBe('bleed-severo');
    expect(stemRoute({ correlation: 0.9 }).blocked).not.toContain('sporche generate');
    expect(stemRoute({
      correlation: 0.1, reconstructionError: 0.05, vocalEnergyRatio: 0.4,
      warnings: ['Separazione coerente. Resta possibile un po’ di bleed: gli stem non sono quelli originali dello studio.'],
    }).route).toBe('pulito');
  });
  it('placement fine frase e fase mono', () => {
    expect(placementGate({ phraseEnd: 1, nextPhraseStart: 1.5, duration: 3 }).throwAllowed).toBe(true);
    expect(placementGate({ phraseEnd: 1, nextPhraseStart: 1.05, duration: 3 }).throwAllowed).toBe(false);
    expect(monoPhaseGate(tone(0.3, 1, 8000, Math.PI)).veto).toBe(true);
    expect(monoPhaseGate(tone(0.3)).veto).toBe(false);
  });
});
