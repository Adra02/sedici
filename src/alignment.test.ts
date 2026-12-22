import { describe, expect, test } from 'vitest';
import { normalizeProject, parseLyrics } from './core';
import {
  applyAlignmentToAttacks, confirmAlignment, defaultRecordTarget, emptyVoiceTraining,
  forcedAlignTake, grammarForTarget, learnFromConfirmedAlignment, normalizeWord, parseVoiceTraining,
  targetForBars, targetMatchesParsed, wordSimilarity, type AsrWord,
} from './alignment';
import { buildTimeline } from './attacks';
import type { Pcm } from './audio';

const TEXT = `[Strofa]
corro nella notte senza paura
cash in tasca e cuore in tempesta

[Ritornello]
resto vero quando cade il sole
resto vero quando cade il sole

[Strofa 2]
torno a casa con la testa alta
senza catene sopra la strada

[Ritornello 2]
resto vero quando cade il sole
resto vero quando cade il sole`;
const wordsAt = (line: string, start: number, step = 0.24, conf = 0.94): AsrWord[] =>
  line.split(/\s+/).map((word, i) => ({ word, start: start + i * step, end: start + i * step + step * 0.82, conf }));
function voicePcm(phrases: [number, number][], duration = 34): Pcm {
  const sr = 16000; const x = new Float32Array(duration * sr);
  for (const [start, end] of phrases) {
    for (let i = Math.floor(start * sr); i < Math.min(x.length, end * sr); i++) {
      const t = i / sr;
      x[i] = 0.28 * Math.sin(2 * Math.PI * 145 * t) + 0.12 * Math.sin(2 * Math.PI * 290 * t);
    }
  }
  return { sampleRate: sr, channels: [x, x.slice()] };
}

describe('forced alignment testo noto', () => {
  test('intro lunga, pausa e ritornello ripetuto: occorrenze distinte, nessuna barra scalata', () => {
    const parsed = parseLyrics(TEXT);
    const target = targetForBars(parsed, [1, 2, 3, 4, 5, 6, 7, 8]);
    const asr = [
      ...wordsAt('corro nella notte senza paura', 18),
      ...wordsAt('cash in tasca e cuore in tempesta', 20),
      ...wordsAt('resto vero quando cade il sole', 24),
      ...wordsAt('resto vero quando cade il sole', 26),
      ...wordsAt('torno a casa con la testa alta', 29),
      ...wordsAt('senza catene sopra la strada', 31),
      ...wordsAt('resto vero quando cade il sole', 33),
      ...wordsAt('resto vero quando cade il sole', 35),
    ];
    const result = forcedAlignTake({
      parsed, target, asrWords: asr, clipStart: 0, clipDuration: 38, bpm: 120,
      beatAttack: 2, voicePcm: voicePcm([[18, 21.8], [24, 27.8], [29, 32.5], [33, 36.8]], 38),
    });
    expect(result.bars.map(b => b.bar)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(result.bars[0].start).toBeCloseTo(18, 1);
    expect(result.bars[2].start).toBeCloseTo(24, 1);
    expect(result.bars[6].start).toBeCloseTo(33, 1);
    expect(result.conflicts).toEqual([]); expect(result.status).toBe('pronta');
    const attacks = applyAlignmentToAttacks([], parsed, result);
    const timeline = buildTimeline(parsed, 120, attacks, 2, result.bars);
    expect(timeline.bars[0].start).toBeCloseTo(18, 1);
    expect(timeline.bars[6].start).toBeCloseTo(33, 1);
  });

  test('regressione Piano piano: Vosk legacy text/confidence e token malformati non crashano', () => {
    const parsed = parseLyrics('[Ritornello]\npiano piano senza fretta');
    const target = targetForBars(parsed, [1]);
    const legacy = [
      { text: 'piano', start: 1, end: 1.3, confidence: 0.95 },
      { text: 'piano', start: 1.35, end: 1.65, confidence: 0.94 },
      { word: undefined, start: 1.7, end: 1.8, conf: 0.9 },
      { word: null, text: 'senza', start: 1.85, end: 2.1, confidence: '0.93' },
      { word: 123, start: 2.15, end: 2.2, conf: null },
      null, undefined, { text: { bad: true }, start: 'x', end: 2.4 },
      { text: 'fretta', start: 2.45, end: 2.8, confidence: 0.92 },
    ] as never[];
    expect(normalizeWord(undefined)).toBe('');
    expect(wordSimilarity('piano', undefined as never)).toBe(0);
    const result = forcedAlignTake({ parsed, target, asrWords: legacy, clipStart: 0, clipDuration: 4,
      bpm: 120, voicePcm: voicePcm([[1, 2.8]], 4), unknownWords: [undefined, null, 42, 'ok'] as never[] });
    expect(result.bars[0].coverage).toBe(1);
    expect(result.bars[0].words.map(w => w.heard)).toEqual(['piano', 'piano', 'senza', 'fretta']);
    expect(result.unknownWords).toContain('ok');
  });

  test('target parziale e pickup: collega solo barre scelte', () => {
    const parsed = parseLyrics(TEXT);
    const target = targetForBars(parsed, [3, 4]);
    expect(target.label).toContain('Ritornello');
    const result = forcedAlignTake({
      parsed, target, clipStart: 10, clipDuration: 6, bpm: 140,
      asrWords: [...wordsAt('resto vero quando cade il sole', 0.7), ...wordsAt('resto vero quando cade il sole', 2.4)],
      voicePcm: voicePcm([[0.7, 4.2]], 6),
    });
    expect(result.bars.map(b => b.bar)).toEqual([3, 4]);
    expect(result.bars[0].start).toBeCloseTo(10.7, 1);
    expect(grammarForTarget(parsed, target)).toContain('[unk]');
  });

  test('conflitto ASR/onset e parole mancanti: blocca, non applica attacchi', () => {
    const parsed = parseLyrics(TEXT);
    const target = targetForBars(parsed, [1]);
    const result = forcedAlignTake({
      parsed, target, clipStart: 0, clipDuration: 8, bpm: 120, beatAttack: 0,
      asrWords: wordsAt('corro notte', 1, 0.3, 0.35),
      voicePcm: voicePcm([[5, 7]], 8),
    });
    expect(result.status).toBe('da-confermare');
    expect(result.bars[0].conflicts.length).toBeGreaterThan(0);
    const attacks = applyAlignmentToAttacks([], parsed, result);
    expect(attacks.some(a => a.kind === 'barra')).toBe(false);
  });

  test('allenamento personale: pronuncia slang prima debole poi agganciata', () => {
    const parsed = parseLyrics('[Strofa]\ncash flow nella notte');
    const target = targetForBars(parsed, [1]);
    const asr = wordsAt('ches flo nella notte', 1);
    const before = forcedAlignTake({ parsed, target, asrWords: asr, clipStart: 0, clipDuration: 4, bpm: 120, voicePcm: voicePcm([[1, 2.2]], 4) });
    const confirmed = confirmAlignment(before, { 1: { start: 1, end: 2.1 } });
    const profile = learnFromConfirmedAlignment(emptyVoiceTraining(), before, confirmed);
    expect(wordSimilarity('cash', 'ches', profile)).toBeGreaterThan(0.95);
    const after = forcedAlignTake({ parsed, target, asrWords: asr, clipStart: 0, clipDuration: 4, bpm: 120, voicePcm: voicePcm([[1, 2.2]], 4), training: profile });
    expect(after.bars[0].coverage).toBe(1);
    expect(parseVoiceTraining(JSON.stringify(profile)).pronunciations.length).toBeGreaterThan(0);
  });

  test('default target sezione, migrazione clip target/allineamento e backup dati', () => {
    const parsed = parseLyrics(TEXT);
    expect(defaultRecordTarget(parsed, 3).bars).toEqual([3, 4]);
    const snapshot = targetForBars(parsed, [3, 4]);
    expect(snapshot.textHash).toBeTruthy();
    expect(targetMatchesParsed(parsed, snapshot)).toBe(true);
    expect(targetMatchesParsed(parseLyrics(TEXT.replace('resto vero', 'testo cambiato')), snapshot)).toBe(false);
    const project = normalizeProject({
      id: 'p', title: 'P', beatId: 'b', bpm: 120, offset: 0, key: '', text: TEXT,
      tracks: [{
        id: 't', name: 'Voce', kind: 'Voce principale', color: '#d7dae0', volume: 1, pan: 0, muted: false, solo: false,
        clips: [{
          id: 'c', sourceId: 's', name: 'Take', start: 18, duration: 4, sourceStart: 0, fadeIn: 0, fadeOut: 0,
          target: targetForBars(parsed, [3, 4]),
          alignment: {
            status: 'confermata', engine: 'Vosk', model: 'it', createdAt: 1, targetBars: [3, 4],
            confidence: 1, conflicts: [], recognizedWords: 12, expectedWords: 12, unknownWords: [],
            bars: [{ bar: 3, section: 'Ritornello', groupIndex: 1, text: 'resto vero', start: 18, end: 20, confidence: 1, coverage: 1, status: 'confermata', words: [], conflicts: [] }],
          },
        }],
      }],
    } as never);
    expect(project.tracks[0].clips[0].target?.bars).toEqual([3, 4]);
    expect(project.tracks[0].clips[0].alignment?.bars[0].start).toBe(18);
  });
});
