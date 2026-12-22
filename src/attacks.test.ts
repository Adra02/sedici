import { describe, expect, test } from 'vitest';
import {
  AttackAnchor, defaultAttacks, defaultStudioSettings, emptyMaterial, defaultTracks,
  normalizeAttacks, normalizeProject, parseLyrics, type Project,
} from './core';
import {
  analyzeBeatAttack, analyzeVoicePhrases, buildTimeline, clearAttack,
  mergeAutomaticAttacks, metronomeTimes, moveAttack, proposeAutomaticAttacks,
  sectionTimelineRange, snapToTimeline, timelineBarAt,
} from './attacks';
import type { Pcm } from './audio';

const SR = 22050;
function pcm(seconds: number): { pcm: Pcm; x: Float32Array } {
  const x = new Float32Array(Math.round(seconds * SR));
  return { pcm: { sampleRate: SR, channels: [x, x.slice()] }, x };
}
function kick(x: Float32Array, at: number, amp = 0.9) {
  const start = Math.round(at * SR);
  for (let i = 0; i < SR * 0.16 && start + i < x.length; i++) {
    const t = i / SR;
    x[start + i] += amp * Math.sin(2 * Math.PI * (58 + 70 * Math.exp(-t * 35)) * t) * Math.exp(-t * 18);
  }
}
function hat(x: Float32Array, at: number, amp = 0.16) {
  const start = Math.round(at * SR);
  let seed = 12345;
  for (let i = 0; i < SR * 0.045 && start + i < x.length; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    x[start + i] += amp * ((seed / 2 ** 32) * 2 - 1) * Math.exp(-i / (SR * 0.012));
  }
}
function beatGrid(x: Float32Array, from: number, seconds: number, bpm = 120, amp = 0.9) {
  const beat = 60 / bpm;
  for (let t = from; t < from + seconds; t += beat) {
    kick(x, t, amp);
    hat(x, t + beat / 2, amp * 0.18);
  }
}
function voiceTone(x: Float32Array, from: number, seconds: number, hz = 196, amp = 0.42) {
  const start = Math.round(from * SR);
  for (let i = 0; i < seconds * SR && start + i < x.length; i++) {
    const t = i / SR;
    const env = Math.min(1, i / (SR * 0.025), (seconds * SR - i) / (SR * 0.05));
    x[start + i] += amp * env * (
      Math.sin(2 * Math.PI * hz * t)
      + 0.42 * Math.sin(2 * Math.PI * hz * 2 * t)
      + 0.16 * Math.sin(2 * Math.PI * hz * 3 * t)
    );
  }
}
function breath(x: Float32Array, from: number, seconds = 0.35) {
  const start = Math.round(from * SR); let seed = 999;
  let lp = 0;
  for (let i = 0; i < seconds * SR && start + i < x.length; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const noise = (seed / 2 ** 32) * 2 - 1;
    lp += 0.08 * (noise - lp);
    x[start + i] += 0.11 * (noise - lp);
  }
}
const TEXT = '[Strofa]\nuno\ndue\ntre\nquattro\n\n[Ritornello]\nritorno uno\nritorno due\nritorno tre\nritorno quattro\n\n[Strofa 2]\nancora uno\nancora due\nancora tre\nancora quattro';
function project(patch: Partial<Project> = {}): Project {
  return {
    id: 'p', title: 'Prova', beatId: 'b', bpm: 120, offset: 0, key: '',
    text: TEXT, material: emptyMaterial(), tracks: defaultTracks(),
    beatVolume: 0.9, beatPan: 0, studio: defaultStudioSettings(),
    attacks: defaultAttacks(), createdAt: 0, updatedAt: 0, ...patch,
  };
}
const anchor = (patch: Partial<AttackAnchor>): AttackAnchor => ({
  id: 'a', kind: 'gruppo', groupIndex: 0, time: 0, origin: 'automatico',
  confidence: 0.9, locked: false, ...patch,
});

describe('timeline attacchi: la strofa non parte col beat per scontato', () => {
  test('strofa dopo 8 barre, pausa prima ritornello e seguenti coerenti', () => {
    const parsed = parseLyrics(TEXT); // 120 BPM: barra 2 s, quartina 8 s
    const timeline = buildTimeline(parsed, 120, [
      anchor({ id: 'beat', kind: 'beat', groupIndex: undefined, time: 0 }),
      anchor({ id: 'g0', groupIndex: 0, time: 16 }),
      anchor({ id: 'g1', groupIndex: 1, time: 28 }), // 4 s di pausa dopo strofa
    ]);
    expect(timeline.groups.map(g => [g.start, g.end])).toEqual([[16, 24], [28, 36], [36, 44]]);
    expect(timelineBarAt(timeline, 15.9)).toBeUndefined();
    expect(timelineBarAt(timeline, 16.1)?.bar).toBe(1);
    expect(timelineBarAt(timeline, 25)).toBeUndefined(); // pausa: nessuna barra
    expect(timelineBarAt(timeline, 28.1)?.section).toBe('Ritornello');
    expect(sectionTimelineRange(timeline, 1)).toMatchObject({ start: 28, end: 36, bars: 4 });
    expect(snapToTimeline(27.8, timeline)).toBe(28);
    expect(metronomeTimes(timeline, 27.4, 29).some(m => Math.abs(m.time - 28) < 0.01 && m.accent)).toBe(true);
  });

  test('pickup e singola barra manuale non spostano le altre', () => {
    const parsed = parseLyrics(TEXT);
    const base = [
      anchor({ id: 'beat', kind: 'beat', groupIndex: undefined, time: 2 }),
      anchor({ id: 'g0', groupIndex: 0, time: 10 }),
    ];
    const moved = moveAttack(base, parsed, 120, { kind: 'barra', bar: 3 }, 13.5, false);
    const timeline = buildTimeline(parsed, 120, moved);
    expect(timeline.bars.slice(0, 5).map(b => b.start)).toEqual([10, 12, 13.5, 16, 18]);
    expect(moved.find(a => a.kind === 'barra')).toMatchObject({ origin: 'manuale', locked: true, confidence: 1 });
  });

  test('sposta solo sezione oppure anche seguenti, scelta esplicita', () => {
    const parsed = parseLyrics(TEXT);
    const base = [
      anchor({ id: 'beat', kind: 'beat', groupIndex: undefined, time: 0 }),
      anchor({ id: 'g0', groupIndex: 0, time: 8 }),
      anchor({ id: 'g1', groupIndex: 1, time: 16 }),
      anchor({ id: 'g2', groupIndex: 2, time: 24 }),
    ];
    const only = buildTimeline(parsed, 120,
      moveAttack(base, parsed, 120, { kind: 'gruppo', groupIndex: 1 }, 18, false));
    expect(only.groups.map(g => g.start)).toEqual([8, 18, 24]);
    const following = buildTimeline(parsed, 120,
      moveAttack(base, parsed, 120, { kind: 'gruppo', groupIndex: 1 }, 18, true));
    expect(following.groups.map(g => g.start)).toEqual([8, 18, 26]);
  });

  test('manuale/bloccato vince sull automatico; clear permette riproposta', () => {
    const manual = [anchor({ time: 12, origin: 'manuale', locked: true, confidence: 1 })];
    const merged = mergeAutomaticAttacks(manual, [anchor({ time: 4, confidence: 0.99 })]);
    expect(merged.find(a => a.kind === 'gruppo')?.time).toBe(12);
    const cleared = clearAttack(merged, { kind: 'gruppo', groupIndex: 0 });
    expect(cleared.some(a => a.kind === 'gruppo')).toBe(false);
    expect(mergeAutomaticAttacks(cleared, [anchor({ time: 4 })])
      .find(a => a.kind === 'gruppo')?.time).toBe(4);
  });

  test('migrazione offset legacy e normalizzazione dati corrotti/duplicati', () => {
    const migrated = normalizeProject({
      id: 'old', title: 'Vecchio', beatId: 'b', bpm: 120, offset: 3.25, key: '', text: TEXT,
    } as never);
    expect(migrated.offset).toBe(3.25);
    expect(migrated.attacks[0]).toMatchObject({ kind: 'beat', time: 3.25, origin: 'manuale', locked: true });
    const normalized = normalizeAttacks([
      { kind: 'gruppo', groupIndex: 0, time: 8, origin: 'automatico', confidence: 2 },
      { kind: 'gruppo', groupIndex: 0, time: 9, origin: 'manuale', confidence: 0.2 },
      { kind: 'barra', bar: -4, time: -2, origin: 'boh', confidence: 'x' },
      null, { kind: 'altro', time: 1 },
    ]);
    expect(normalized.find(a => a.kind === 'gruppo')).toMatchObject({ time: 9, origin: 'manuale', locked: true });
    expect(normalized.find(a => a.kind === 'barra')).toMatchObject({ bar: 1, time: 0, origin: 'predefinito' });
  });

  test('senza voce: provvisorio ma dichiarato incerto', () => {
    const timeline = buildTimeline(parseLyrics(TEXT), 120, defaultAttacks());
    expect(timeline.groups[0].start).toBe(0);
    expect(timeline.groups[0].uncertain).toBe(true);
    expect(timeline.uncertain).toBe(true);
  });
});

describe('riconoscimento automatico beat e voce', () => {
  test('silenzio + tag quieta + drop ritardato', () => {
    const { pcm: beat, x } = pcm(28);
    // Tag/intro leggera a 1 s, drop pieno a 9 s (120 BPM).
    hat(x, 1, 0.12); hat(x, 1.5, 0.1); voiceTone(x, 1, 0.7, 330, 0.05);
    beatGrid(x, 9, 16, 120, 0.95);
    const result = analyzeBeatAttack(beat, 120);
    expect(Math.abs(result.time - 9)).toBeLessThan(0.22);
    expect(result.firstSound).toBeLessThan(2);
    expect(result.candidates.length).toBeGreaterThan(0);
  });

  test('fade-in graduale: candidato presente ma confidenza prudente', () => {
    const { pcm: beat, x } = pcm(28);
    for (let bar = 0; bar < 8; bar++) beatGrid(x, bar * 2, 2, 120, 0.12 + bar * 0.1);
    const result = analyzeBeatAttack(beat, 120);
    expect(result.time).toBeGreaterThanOrEqual(0);
    expect(result.confidence).toBeLessThan(0.92);
    expect(result.candidates.length).toBeGreaterThan(1);
  });

  test('pickup prima dell 1 non diventa automaticamente il drop', () => {
    const { pcm: beat, x } = pcm(26);
    hat(x, 7.5, 0.28); kick(x, 7.5, 0.25);
    beatGrid(x, 8, 16, 120, 0.95);
    const result = analyzeBeatAttack(beat, 120);
    expect(Math.abs(result.time - 8)).toBeLessThan(0.22);
  });

  test('voce con respiro e rumore prima: attacco sulla voce sostenuta', () => {
    const { pcm: voice, x } = pcm(8);
    breath(x, 0.4, 0.45);
    hat(x, 1.1, 0.2);
    voiceTone(x, 2.0, 2.4, 196, 0.45);
    const result = analyzeVoicePhrases(voice);
    expect(result.time).toBeDefined();
    expect(Math.abs(result.time! - 2)).toBeLessThan(0.24);
    expect(result.phrases).toHaveLength(1);
  });

  test('proposta completa: intro 8 barre, pausa ritornello, adlib ignorato', () => {
    const parsed = parseLyrics(TEXT);
    const beatData = pcm(48); beatGrid(beatData.x, 0, 46, 120, 0.9);
    const voiceData = pcm(34);
    voiceTone(voiceData.x, 0, 7.6, 196, 0.42); // strofa nella clip
    voiceTone(voiceData.x, 12, 7.6, 220, 0.44); // pausa 4,4 s, poi ritornello
    voiceTone(voiceData.x, 20, 7.6, 185, 0.42);
    const adlib = pcm(4); voiceTone(adlib.x, 0, 0.8, 330, 0.5);
    const proposal = proposeAutomaticAttacks({
      project: project(), parsed, beatPcm: beatData.pcm,
      voices: [
        { trackKind: 'Adlib', clipStart: 4, sourceStart: 0, duration: 1, pcm: adlib.pcm },
        { trackKind: 'Voce principale', clipStart: 16, sourceStart: 0, duration: 28, pcm: voiceData.pcm },
      ],
    });
    const byKind = (kind: string, groupIndex?: number) =>
      proposal.anchors.find(a => a.kind === kind && a.groupIndex === groupIndex);
    expect(Math.abs(byKind('beat')!.time)).toBeLessThan(0.25);
    expect(Math.abs(byKind('voce')!.time - 16)).toBeLessThan(0.3);
    expect(Math.abs(byKind('gruppo', 0)!.time - 16)).toBeLessThan(0.3);
    expect(Math.abs(byKind('gruppo', 1)!.time - 28)).toBeLessThan(0.35);
    expect(byKind('gruppo', 1)!.confidence).toBeGreaterThan(0.5);
  });

  test('silenzio: confidenza bassa, nessuna certezza inventata', () => {
    const { pcm: silent } = pcm(4);
    expect(analyzeBeatAttack(silent, 120)).toMatchObject({ uncertain: true });
    expect(analyzeBeatAttack(silent, 120).confidence).toBeLessThan(0.2);
    expect(analyzeVoicePhrases(silent).time).toBeUndefined();
  });
});
