import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { memoryPlan, isMemoryError } from './memory';
import { encodeWav } from './audio';
import { generateProductionLayers } from './production';
import { defaultProductionSettings } from './core';

describe('crash memoria produzione', () => {
  it('piano sicuro per demo 3:15 e cache ridotta', () => {
    const p = memoryPlan(195, 48000, 4);
    expect(p.safe).toBe(true);
    expect(p.maxCachedRenders).toBe(1);
    expect(p.cacheBytes).toBeLessThanOrEqual(24 * 1024 * 1024);
    expect(p.stereoPcmBytes).toBeGreaterThan(70 * 1024 * 1024);
  });
  it('layer disattivati non allocano PCM completo', () => {
    const sr = 44100; const vocal = { sampleRate: sr, channels: [new Float32Array(sr * 5).fill(.1), new Float32Array(sr * 5).fill(.1)] };
    const s = defaultProductionSettings(true); s.doubles = false; s.harmonies = false; s.sporche = false;
    const layers = generateProductionLayers({ vocal, key: { root: 9, scale: 'minore', label: 'La minore', confidence: 1, source: 'manuale' }, settings: s });
    expect(layers.doubles.channels[0].length).toBe(0);
    expect(layers.harmonies.channels[0].length).toBe(0);
    expect(layers.sporche.channels[0].length).toBe(0);
  });
  it('WAV a blocchi e OOM riconosciuto', async () => {
    const pcm = { sampleRate: 44100, channels: [new Float32Array(44100 * 3), new Float32Array(44100 * 3)] };
    expect(encodeWav(pcm).size).toBe(44 + 44100 * 3 * 4);
    expect(isMemoryError(new RangeError('Array buffer allocation failed'))).toBe(true);
  });
  it('prima produzione solo cliccabile: niente slider/select/percentuali', () => {
    const choices = readFileSync('src/ProductionChoices.tsx', 'utf8');
    const remix = readFileSync('src/Remix.tsx', 'utf8');
    expect(choices).not.toMatch(/type="range"|<select|Math\.round\([^)]*\* 100\)%|Quantità|Quante sporche/);
    const beforeResult = remix.slice(0, remix.indexOf('{result &&'));
    expect(beforeResult).not.toMatch(/type="range"|<select|Intensità Auto-Tune|Volume voce|Volume beat|Tonalità se la sai/);
    expect(choices).toMatch(/Tutto professionale|Trap forte|Personalizzato/);
    expect(remix).toContain('Produci tutto automaticamente');
    expect(remix).not.toMatch(/_layerSources/);
  });
});
