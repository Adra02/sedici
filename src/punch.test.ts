import { describe, expect, it } from 'vitest';
import { parseLyrics, type Clip, type Track } from './core';
import { buildTimeline } from './attacks';
import {
  applyPunchTake, isRecordedTrack, punchRangeForBar, punchRangeForBars,
  punchRangeForGroup, restorePunchOriginal, trackOriginLabel,
} from './punch';

const trackWith = (clips: Clip[], patch: Partial<Track> = {}): Track => ({
  id: 't1', name: 'Voce principale', kind: 'Voce principale', color: '#fff',
  volume: 0.9, pan: 0, muted: false, solo: false, clips, ...patch,
});
const original: Clip = {
  id: 'orig', sourceId: 's1', name: 'take originale', start: 0, duration: 8,
  sourceStart: 0, fadeIn: 0, fadeOut: 0, active: true,
};
const punchTake = (): Clip => ({
  id: 'punch1', sourceId: 's2', name: 'punch', start: 2, duration: 2,
  sourceStart: 0, fadeIn: 0, fadeOut: 0, active: true,
});

describe('punch-in scelto', () => {
  it('registra solo la parte: originale diviso con crossfade, backup inattivo', () => {
    const track = trackWith([structuredClone(original)]);
    const replaced = applyPunchTake(track, punchTake(), { start: 2, end: 4, label: 'Barra 2' });
    expect(replaced).toBe(1);
    const active = track.clips.filter(c => c.active !== false);
    const backup = track.clips.find(c => c.punchBackup);
    expect(backup).toMatchObject({ active: false, start: 0, duration: 8, punchOf: 'punch1' });
    const take = active.find(c => c.id === 'punch1')!;
    expect(take).toMatchObject({ start: 2, duration: 2 });
    expect(take.fadeIn).toBeCloseTo(0.04);
    expect(take.fadeOut).toBeCloseTo(0.04);
    const left = active.find(c => c.id === 'orig')!;
    const right = active.find(c => c.start > 3.9)!;
    // Crossfade sovrapposto ai bordi: niente buco, niente doppia voce piena.
    expect(left.start + left.duration).toBeCloseTo(2.04);
    expect(left.fadeOut).toBeCloseTo(0.04);
    expect(right.start).toBeCloseTo(3.96);
    expect(right.sourceStart).toBeCloseTo(3.96);
    expect(right.fadeIn).toBeCloseTo(0.04);
    expect(right.start + right.duration).toBeCloseTo(8);
  });
  it('ripristina originale intero e toglie take e pezzi', () => {
    const track = trackWith([structuredClone(original)]);
    applyPunchTake(track, punchTake(), { start: 2, end: 4, label: 'Barra 2' });
    expect(restorePunchOriginal(track, 'punch1')).toBe(true);
    expect(track.clips).toHaveLength(1);
    expect(track.clips[0]).toMatchObject({ start: 0, duration: 8, active: true, name: 'take originale' });
    expect(track.clips[0].punchOf).toBeUndefined();
    expect(restorePunchOriginal(track, 'inesistente')).toBe(false);
  });
  it('punch su traccia vuota e su doppia registrata: nessuna clip inventata', () => {
    const doppia = trackWith([], { kind: 'Doppia', name: 'Doppia registrata 1' });
    expect(applyPunchTake(doppia, punchTake(), { start: 2, end: 4, label: 'Barra 2' })).toBe(0);
    expect(doppia.clips).toHaveLength(1);
    expect(isRecordedTrack(doppia)).toBe(true);
    expect(trackOriginLabel(doppia)).toBe('Doppia registrata da te');
    expect(trackOriginLabel(trackWith([], { kind: 'Sporche' }))).toBe('Sporche registrate da te');
    expect(trackOriginLabel(trackWith([], { kind: 'Doppia', manual: { generatedKind: 'doppie' } })))
      .toBe('Doppie create da ZENO');
    expect(trackOriginLabel(trackWith([], { kind: 'Sporche', manual: { generatedKind: 'sporche' } })))
      .toBe('Sporche create da ZENO');
  });
  it('selezione barra, barre e parte dalla timeline reale', () => {
    const parsed = parseLyrics('uno\ndue\n\ntre\nquattro');
    const timeline = buildTimeline(parsed, 120, [], 0);
    const bar2 = punchRangeForBar(timeline, 2)!;
    expect(bar2.end).toBeGreaterThan(bar2.start);
    expect(bar2.label).toContain('Barra 2');
    const bars = punchRangeForBars(timeline, 2, 3)!;
    expect(bars.start).toBeCloseTo(bar2.start);
    expect(bars.end).toBeGreaterThan(bar2.end);
    const group = punchRangeForGroup(timeline, 1)!;
    expect(group.label).toContain('barre 3–4');
    expect(punchRangeForBar(timeline, 99)).toBeUndefined();
  });
});

import { clampBpm, tapBpm } from './tempo';
import { normalizeProject } from './core';
describe('BPM/tonalità manuali', () => {
  it('tap tempo e slider con limiti, manuale salvato nel progetto', () => {
    expect(tapBpm([0, 500, 1000, 1500])).toBe(120);
    expect(tapBpm([0, 500])).toBeUndefined();
    expect(clampBpm(999)).toBe(240);
    expect(clampBpm(10)).toBe(40);
    const project = normalizeProject({
      id: 'p', title: 'x', beatId: 'b', bpm: 132.5, bpmManual: true, offset: 0,
      key: 'La minore', text: 'barra', tracks: [],
      studio: { keyMode: 'manuale', root: 9, scale: 'minore' },
    } as never);
    expect(project).toMatchObject({ bpm: 132.5, bpmManual: true });
    expect(project.studio).toMatchObject({ keyMode: 'manuale', root: 9, scale: 'minore' });
  });
});

import { loadHistory, saveHistory } from './history';
describe('storico annulla/ripristina salvato', () => {
  it('persiste per progetto con tetto e validazione', () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } };
    const proj = (title: string) => normalizeProject({
      id: 'p1', title, beatId: 'b', bpm: 120, offset: 0, key: '', text: 'barra', tracks: [],
    } as never);
    const past = Array.from({ length: 20 }, (_, i) => proj(`v${i}`));
    expect(saveHistory('p1', past, [proj('future')], storage)).toBe(true);
    const loaded = loadHistory('p1', storage);
    expect(loaded.past).toHaveLength(15);
    expect(loaded.past.at(-1)?.title).toBe('v19');
    expect(loaded.future[0]?.title).toBe('future');
    expect(loadHistory('altro', storage)).toEqual({ past: [], future: [] });
  });
});

import { loadNewerProjectSnapshot, saveProjectSnapshot } from './history';
describe('salvataggio automatico e ripresa esatta', () => {
  it('snapshot sincrono più nuovo vince su IndexedDB, vecchio ignorato', () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } };
    const base = normalizeProject({
      id: 'p1', title: 'x', beatId: 'b', bpm: 120, offset: 0, key: '', text: 'vecchio',
      tracks: [], createdAt: 1, updatedAt: 100,
    } as never);
    const newer = { ...base, text: 'testo nuovo', bpm: 132, bpmManual: true, updatedAt: 200 };
    expect(saveProjectSnapshot(newer, storage)).toBe(true);
    expect(loadNewerProjectSnapshot(base, storage)).toMatchObject({ text: 'testo nuovo', bpm: 132, bpmManual: true });
    expect(loadNewerProjectSnapshot({ ...base, updatedAt: 300 }, storage)).toBeUndefined();
  });
});
