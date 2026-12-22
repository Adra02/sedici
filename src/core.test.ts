import { expect, test } from 'vitest';
import {
  AudioSource, Beat, Project, assistantSuggestions, autotuneActiveAt, barAt, buildRhymeIndex, defaultTracks, duplicateProject,
  defaultAttacks, defaultStudioSettings, emptyMaterial, estimateBpm, filterBeats, filterProjects, groupLabel, groupLoopRange, makeBackup,
  normalizeProject, parseBackup, parseLyrics, peaks, phonetic, replaceLastWordOnLine, rhyme, rhymeKey,
  searchRhymes, snapTime, splitClip, syllables, toText, trimClip,
} from './core';
import { encodeMp3, encodeWav, mixPcm, type Pcm } from './audio';
import { ENGLISH_RAP_WORDS } from './rimario';

const project = (): Project => ({
  id: 'p1', title: 'Prova', beatId: 'b1', bpm: 140, offset: 0, key: 'La minore',
  text: '[Strofa]\ncorro nella notte\ncerco la mia strada\n\n[Ritornello]\nresto qui',
  material: { ...emptyMaterial(), immagini: 'luci del porto' }, tracks: defaultTracks(),
  beatVolume: 0.9, beatPan: 0, studio: defaultStudioSettings(), attacks: defaultAttacks(), createdAt: 1, updatedAt: 2,
});
const beat = (): Beat => ({
  id: 'b1', name: 'beat.mp3', blob: new Blob(['fake-audio'], { type: 'audio/mpeg' }), duration: 120,
  bpm: 140, confidence: 0.8, peaks: [0.5], favorite: true, folder: 'Trap', tags: ['dark'], createdAt: 3,
});
const source = (): AudioSource => ({
  id: 's1', projectId: 'p1', name: 'take.wav', blob: new Blob(['voice'], { type: 'audio/wav' }),
  duration: 2, peaks: [0.4], createdAt: 4,
});

test('esempio obbligatorio: terzina + quartina + coppia, barre 1-9', () => {
  const text = `[Strofa]
prima barra
seconda barra
terza barra

quarta barra
quinta barra
sesta barra
settima barra

[Ritornello]
ottava barra
nona barra`;
  const parsed = parseLyrics(text);
  expect(parsed.bars).toBe(9);
  expect(parsed.groups.map(g => [g.section, g.label, g.startBar, g.endBar])).toEqual([
    ['Strofa', 'Terzina', 1, 3], ['Strofa', 'Quartina', 4, 7], ['Ritornello', 'Coppia', 8, 9],
  ]);
  expect(parsed.groups.flatMap(g => g.lines.map(l => l.barNumber))).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  expect(groupLoopRange(parsed.groups[0], 120, 0)).toEqual({ start: 0, end: 6, bars: 3 });
  expect(groupLoopRange(parsed.groups[1], 120, 0)).toEqual({ start: 6, end: 14, bars: 4 });
});

test('riconosce il ritornello perché è la parte che si ripete, senza intestazioni', () => {
  const chorus = 'resto sveglio nella notte\ncerco luce nelle strade\nse mi perdo torno a casa\ncon il cuore che non cade';
  const parsed = parseLyrics(`prima strofa uno\nprima strofa due\nprima strofa tre\nprima strofa quattro\n\n${chorus}\n\nseconda strofa uno\nseconda strofa due\nseconda strofa tre\nseconda strofa quattro\n\n${chorus}`);
  expect(parsed.groups.map(g => g.section)).toEqual(['Strofa', 'Ritornello', 'Strofa 2', 'Ritornello 2']);
});

test('riconosce un ritornello di due quartine anche con piccola variazione finale', () => {
  const first = 'torno sempre nello stesso posto\ncon le tasche piene di sogni\nse la notte chiama rispondo\nnon mi fermo fino a domani\n\nquesta strada mi conosce\nogni passo lascia un segno\nse cado mi rialzo forte\nporto il fuoco dentro al petto';
  const second = first.replace('porto il fuoco dentro al petto', 'porto ancora il fuoco in petto!');
  const parsed = parseLyrics(`verso uno\nverso due\nverso tre\nverso quattro\n\n${first}\n\naltro verso uno\naltro verso due\naltro verso tre\naltro verso quattro\n\n${second}`);
  expect(parsed.groups.map(g => g.section)).toEqual([
    'Strofa', 'Ritornello', 'Ritornello', 'Strofa 2', 'Ritornello 2', 'Ritornello 2',
  ]);
  // Una singola frase/adlib ripetuta non basta per inventare un ritornello.
  expect(parseLyrics('yeah\n\nverso uno\nverso due\n\nyeah').groups.map(g => g.section))
    .toEqual(['Testo', 'Testo', 'Testo']);
});

test('gruppi 1-8, righe vuote multiple, CRLF e intestazioni non contano', () => {
  for (let n = 1; n <= 8; n++) {
    const parsed = parseLyrics(Array.from({ length: n }, (_, i) => `barra ${i + 1}`).join('\n'));
    expect(parsed.groups).toHaveLength(1);
    expect(parsed.groups[0].lines).toHaveLength(n);
    expect(parsed.groups[0].label).toBe(groupLabel(n));
  }
  const parsed = parseLyrics('\r\n\r\nStrofa:\r\nuno\r\n\r\n\r\ndue\r\ntre\r\n\r\nRitornello 2:\r\nquattro\r\n');
  expect(parsed.bars).toBe(4);
  expect(parsed.groups.map(g => [g.section, g.label, g.startBar, g.endBar])).toEqual([
    ['Strofa', 'Singola', 1, 1], ['Strofa', 'Coppia', 2, 3], ['Ritornello 2', 'Singola', 4, 4],
  ]);
});

test('roundtrip testo: nessuna barra salta, scala, duplica o sparisce', () => {
  let seed = 42;
  const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  for (let trial = 0; trial < 300; trial++) {
    const groups: string[][] = [];
    const groupCount = 1 + Math.floor(rnd() * 5);
    for (let g = 0; g < groupCount; g++) {
      const size = 1 + Math.floor(rnd() * 8);
      groups.push(Array.from({ length: size }, (_, i) => `prova ${trial} gruppo ${g} barra ${i}`));
    }
    const text = `[Strofa]\n${groups.map(g => g.join('\n')).join('\n\n')}`;
    const parsed = parseLyrics(text);
    expect(parsed.groups.map(g => g.lines.map(l => l.text))).toEqual(groups);
    expect(parsed.groups.flatMap(g => g.lines.map(l => l.barNumber)))
      .toEqual(Array.from({ length: parsed.bars }, (_, i) => i + 1));
    expect(parseLyrics(text).groups.map(g => g.lines.length)).toEqual(groups.map(g => g.length));
  }
  expect(replaceLastWordOnLine('uno due\n\ntre quattro', 2, 'notte')).toBe('uno due\n\ntre notte');
});

test('migrazione progetto 1.0.0 senza perdere barre', () => {
  const migrated = normalizeProject({
    id: 'old', title: 'Vecchio', beatId: 'b1', bpm: 130, offset: 0.2, key: '',
    sections: [
      { id: 'a', name: 'Strofa', quartine: [['uno', 'due', 'tre', ''], ['quattro', '', '', '']] },
      { id: 'b', name: 'Ritornello', quartine: [['cinque', 'sei', '', '']] },
    ],
  } as never);
  const parsed = parseLyrics(migrated.text);
  expect(parsed.groups.map(g => [g.section, g.label, g.lines.map(l => l.text)])).toEqual([
    ['Strofa', 'Terzina', ['uno', 'due', 'tre']],
    ['Strofa', 'Singola', ['quattro']],
    ['Ritornello', 'Coppia', ['cinque', 'sei']],
  ]);
  expect(migrated.tracks).toHaveLength(12);
});

test('BPM sintetico, sillabe e barra corrente', () => {
  const rate = 44100, x = new Float32Array(rate * 20);
  for (let t = 0; t < x.length; t += (rate * 60) / 140) for (let i = 0; i < 400; i++) x[Math.floor(t) + i] = 1 - i / 400;
  expect(Math.abs(estimateBpm(x, rate).bpm - 140)).toBeLessThanOrEqual(1.5);
  expect(estimateBpm(new Float32Array(44100), 44100).confidence).toBe(0);
  expect(peaks(x)).toHaveLength(240);
  expect(syllables('parole in rima')).toBe(6);
  expect(barAt(4, 120, 0)).toBe(3);
  expect(toText(project())).toContain('[Strofa]');
});

test('rime e rimario per suono, inglesismi e filtri', () => {
  expect(rhyme('per la strada')).toBe(rhyme('dove vada'));
  expect(rhymeKey('cuore')).toBe(rhymeKey('amore'));
  expect(phonetic('ghetto')).toBe('geto');
  const index = buildRhymeIndex(['cuore', 'amore', 'strada', 'vada', 'notte'], ENGLISH_RAP_WORDS);
  expect(searchRhymes(index, 'night').exact.map(e => e.word)).toEqual(expect.arrayContaining(['light', 'flight']));
  expect(searchRhymes(index, 'night', { includeEnglish: false }).exact.every(e => !e.english)).toBe(true);
  expect(searchRhymes(index, 'cuore', { syllables: 2 }).exact.every(e => e.syllables === 2)).toBe(true);
  expect(index.length).toBeGreaterThan(400);
});

test('assistente locale onesto usa materiale e gruppi liberi', () => {
  const s = assistantSuggestions(project(), 'corro nella notte', ['botte', 'lotte']);
  expect(s.map(x => x.title)).toContain('Dal materiale del brano');
  expect(s.map(x => x.body).join(' ')).toContain('luci del porto');
  expect(s.map(x => x.body).join(' ')).toContain('nessuna quartina è forzata');
});

test('clip non distruttive: split, trim e snap', () => {
  const clip = { id: 'c1', sourceId: 's1', name: 'take', start: 2, duration: 4, sourceStart: 1, fadeIn: 0, fadeOut: 0 };
  const parts = splitClip(clip, 4);
  expect(parts.map(c => [c.start, c.duration, c.sourceStart])).toEqual([[2, 2, 1], [4, 2, 3]]);
  expect(trimClip(clip, 'start', 0.5, 10)).toMatchObject({ start: 2.5, duration: 3.5, sourceStart: 1.5 });
  expect(trimClip(clip, 'end', -1, 10).duration).toBe(3);
  expect(snapTime(2.24, 120, 0, 'beat')).toBe(2);
  expect(snapTime(3.1, 120, 0, 'bar')).toBe(4);
});

test('mix sintetico: mute, solo, volume, pan, fade e stem', () => {
  const p = project();
  p.tracks = p.tracks.slice(0, 2);
  p.tracks[0].clips = [{ id: 'c1', sourceId: 's1', name: 'voce', start: 0, duration: 1, sourceStart: 0, fadeIn: 0, fadeOut: 0 }];
  p.tracks[1].clips = [{ id: 'c2', sourceId: 's1', name: 'doppia', start: 0, duration: 1, sourceStart: 0, fadeIn: 0, fadeOut: 0 }];
  const voice: Pcm = { sampleRate: 10, channels: [new Float32Array(10).fill(0.5)] };
  const sources = new Map([['s1', voice]]);
  const both = mixPcm({ duration: 1, tracks: p.tracks, sources, voicesOnly: true, sampleRate: 10 });
  expect(both.channels[0][0]).toBeCloseTo(0.636, 2);
  p.tracks[1].muted = true;
  expect(mixPcm({ duration: 1, tracks: p.tracks, sources, voicesOnly: true, sampleRate: 10 }).channels[0][0]).toBeCloseTo(0.318, 2);
  p.tracks[1].muted = false; p.tracks[1].solo = true; p.tracks[1].pan = -1;
  const solo = mixPcm({ duration: 1, tracks: p.tracks, sources, voicesOnly: true, sampleRate: 10 });
  expect(solo.channels[0][0]).toBeCloseTo(0.45, 2);
  expect(solo.channels[1][0]).toBeCloseTo(0);
  const stem = mixPcm({ duration: 1, tracks: p.tracks, sources, onlyTrackId: p.tracks[0].id, sampleRate: 10 });
  expect(stem.channels[0][0]).toBeCloseTo(0.318, 2);
  p.tracks[0].clips[0].active = false;
  expect(mixPcm({ duration: 1, tracks: p.tracks, sources, onlyTrackId: p.tracks[0].id, sampleRate: 10 }).channels[0][0]).toBe(0);
  p.tracks[0].clips[0].active = true;
  p.tracks[0].clips[0].fadeIn = 1;
  expect(mixPcm({ duration: 1, tracks: p.tracks, sources, onlyTrackId: p.tracks[0].id, sampleRate: 10 }).channels[0][0]).toBeCloseTo(0);
});

test('export WAV e MP3 reali da PCM sintetico', async () => {
  const pcm: Pcm = { sampleRate: 44100, channels: [new Float32Array(44100), new Float32Array(44100)] };
  for (let i = 0; i < 44100; i++) pcm.channels[0][i] = pcm.channels[1][i] = Math.sin(i / 20) * 0.3;
  const wav = encodeWav(pcm);
  expect(wav.type).toBe('audio/wav');
  expect(wav.size).toBe(44 + 44100 * 4);
  expect(new TextDecoder().decode(new Uint8Array(await wav.arrayBuffer()).slice(0, 4))).toBe('RIFF');
  const mp3 = await encodeMp3(pcm);
  expect(mp3.type).toBe('audio/mpeg');
  expect(mp3.size).toBeGreaterThan(1000);
});

test('backup v2 con registrazioni e backup v1 leggibile, senza sovrascrivere', async () => {
  const p = project();
  p.tracks[0].clips = [{ id: 'c1', sourceId: 's1', name: 'take', start: 1, duration: 2, sourceStart: 0, fadeIn: 0.1, fadeOut: 0.2 }];
  const backup = await makeBackup(p, beat(), [source()]);
  expect(backup.version).toBe(2);
  const restored = parseBackup(JSON.stringify(backup));
  expect(restored.project.id).not.toBe('p1');
  expect(restored.project.text).toBe(p.text);
  expect(restored.sources).toHaveLength(1);
  expect(restored.project.tracks[0].clips[0].sourceId).toBe(restored.sources[0].id);
  expect(await restored.sources[0].blob.text()).toBe('voice');
  const v1 = {
    format: 'sedici-backup', version: 1, exportedAt: '2026-12-22',
    project: { id: 'old', title: 'Vecchio', beatId: 'b1', bpm: 130, offset: 0, key: '', sections: [{ name: 'Strofa', quartine: [['uno', 'due', 'tre', '']] }] },
    beat: { ...beat(), blob: undefined, mime: 'audio/mpeg', base64: btoa('fake-audio') },
  };
  const old = parseBackup(JSON.stringify(v1));
  expect(parseLyrics(old.project.text).groups[0].label).toBe('Terzina');
  expect(old.sources).toEqual([]);
  expect(() => parseBackup('{"format":"altro"}')).toThrow('backup Sedici');
});

test('filtri libreria, ricerca progetti e duplicazione con tracce', () => {
  const beats = [beat(), { ...beat(), id: 'b2', name: 'drill.wav', favorite: false, folder: 'Drill', tags: ['uk'], bpm: 142 }];
  expect(filterBeats(beats, 'dark', 'Tutte', false).map(b => b.id)).toEqual(['b1']);
  expect(filterBeats(beats, '', 'Drill', false).map(b => b.id)).toEqual(['b2']);
  const copy = duplicateProject(project());
  expect(copy.id).not.toBe('p1');
  expect(copy.tracks[0].id).not.toBe(project().tracks[0].id);
  expect(filterProjects([project(), copy], 'copia')).toHaveLength(1);
  expect(defaultTracks()).toHaveLength(12);
});


test('Studio automatico: default attivo, impostazioni manuali in backup e migrazione', async () => {
  const p = project();
  expect(p.studio.enabled).toBe(true);
  expect(p.studio.preset).toBe('professionale');
  p.studio = { ...p.studio, preset: 'trap', autotuneScope: 'personalizzato', autotuneBars: [2, 5, 6], autotuneTracks: { ...p.studio.autotuneTracks, Adlib: false }, tuneAmount: 0.83, tuneSpeed: 0.91, mixMaster: 0.77, space: 0.66, keyMode: 'manuale', root: 6, scale: 'minore-armonica' };
  const restored = parseBackup(JSON.stringify(await makeBackup(p, beat(), [])));
  expect(restored.project.studio).toEqual(p.studio);
  const legacy = normalizeProject({ id: 'x', title: 'X', beatId: 'b1', bpm: 140, offset: 0, key: '', text: 'barra' });
  expect(legacy.studio).toEqual(defaultStudioSettings());
  const malformed = normalizeProject({ ...p, studio: { ...p.studio, tuneAmount: 9, root: 19 } });
  expect(malformed.studio.tuneAmount).toBe(1);
  expect(malformed.studio.root).toBe(7);
});


test('Auto-Tune: decide Alessandro dove accenderlo, separato da mix/master', () => {
  const base = defaultStudioSettings();
  expect(autotuneActiveAt(base, 'Ritornello', 9)).toBe(true);
  expect(autotuneActiveAt({ ...base, autotuneEnabled: false }, 'Ritornello', 9)).toBe(false);
  expect(autotuneActiveAt({ ...base, autotuneScope: 'ritornello' }, 'Strofa', 1)).toBe(false);
  expect(autotuneActiveAt({ ...base, autotuneScope: 'ritornello' }, 'Ritornello 2', 17)).toBe(true);
  expect(autotuneActiveAt({ ...base, autotuneScope: 'strofe' }, 'Ritornello', 9)).toBe(false);
  expect(autotuneActiveAt({ ...base, autotuneScope: 'strofe' }, 'Strofa 2', 13)).toBe(true);
  const custom = { ...base, autotuneScope: 'personalizzato' as const, autotuneBars: [3, 9] };
  expect([1, 3, 9, 10].map(bar => autotuneActiveAt(custom, 'Ritornello', bar))).toEqual([false, true, true, false]);
  expect(autotuneActiveAt({ ...base, autotuneScope: 'nessuna' }, 'Strofa', 1)).toBe(false);
  expect(autotuneActiveAt({ ...base, autotuneTracks: { ...base.autotuneTracks, Sporche: false } }, 'Strofa', 1, 'Sporche')).toBe(false);
  // Mix/master spenti non spengono la scelta Auto-Tune, e viceversa.
  expect(autotuneActiveAt({ ...base, enabled: false }, 'Strofa', 1)).toBe(true);
});
