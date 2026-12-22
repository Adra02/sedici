import { expect, test } from 'vitest';
import {
  Beat, Project, assistantSuggestions, barAt, buildRhymeIndex, duplicateProject, emptyMaterial, estimateBpm,
  filterBeats, filterProjects, makeBackup, parseBackup, parseImportedText, peaks, phonetic, rhyme, rhymeKey,
  searchRhymes, section, syllables, toText,
} from './core';
import { ENGLISH_RAP_WORDS } from './rimario';

const project = (): Project => ({
  id: 'p1', title: 'Prova', beatId: 'b1', bpm: 140, offset: 0, key: 'La minore',
  sections: [section('Strofa')], material: { ...emptyMaterial(), immagini: 'luci del porto' },
  createdAt: 1, updatedAt: 2,
});
const beat = (): Beat => ({
  id: 'b1', name: 'beat.mp3', blob: new Blob(['fake-audio'], { type: 'audio/mpeg' }), duration: 120,
  bpm: 140, confidence: 0.8, peaks: [0.5], favorite: true, folder: 'Trap', tags: ['dark'], createdAt: 3,
});

test('BPM di un click sintetico a 140', () => {
  const rate = 44100, x = new Float32Array(rate * 20);
  for (let t = 0; t < x.length; t += (rate * 60) / 140) for (let i = 0; i < 400; i++) x[Math.floor(t) + i] = 1 - i / 400;
  expect(Math.abs(estimateBpm(x, rate).bpm - 140)).toBeLessThanOrEqual(1.5);
  expect(peaks(x).length).toBe(240);
});
test('silenzio: confidenza zero', () => expect(estimateBpm(new Float32Array(44100), 44100).confidence).toBe(0));
test('sillabe, barre e testo', () => {
  expect(syllables('parole in rima')).toBe(6);
  expect(syllables('poeta')).toBe(3);
  expect(barAt(4, 120, 0)).toBe(3);
  expect(toText(project())).toContain('[Strofa]');
});
test('rime italiane per suono, non solo grafia', () => {
  expect(rhyme('per la strada')).toBe(rhyme('dove vada'));
  expect(rhymeKey('cuore')).toBe(rhymeKey('amore'));
  expect(phonetic('ghetto')).toBe('geto');
  expect(rhymeKey('notte')).toBe(rhymeKey('botte'));
});
test('rimario: inglesismi rap per pronuncia e filtri', () => {
  const index = buildRhymeIndex(['cuore', 'amore', 'strada', 'vada', 'notte'], ENGLISH_RAP_WORDS);
  const night = searchRhymes(index, 'night');
  expect(night.exact.map(e => e.word)).toContain('light');
  expect(night.exact.map(e => e.word)).toContain('flight');
  const noEnglish = searchRhymes(index, 'night', { includeEnglish: false });
  expect(noEnglish.exact.every(e => !e.english)).toBe(true);
  const cuore = searchRhymes(index, 'cuore');
  expect(cuore.exact.map(e => e.word)).toContain('amore');
  const two = searchRhymes(index, 'cuore', { syllables: 2 });
  expect(two.exact.every(e => e.syllables === 2)).toBe(true);
  expect(index.length).toBeGreaterThan(400);
});
test('import testo: sezioni e quartine con anteprima strutturata', () => {
  const parsed = parseImportedText('[Strofa]\nuno\ndue\ntre\nquattro\ncinque\n\nRitornello:\nsei\nsette');
  expect(parsed.map(s => s.name)).toEqual(['Strofa', 'Ritornello']);
  expect(parsed[0].quartine).toHaveLength(2);
  expect(parsed[0].quartine[1]).toEqual(['cinque', '', '', '']);
  expect(parsed[1].quartine[0].slice(0, 2)).toEqual(['sei', 'sette']);
  expect(parseImportedText('solo una barra')[0].name).toBe('Strofa');
});
test('assistente locale usa materiale e misura, senza fingere AI', () => {
  const p = project();
  p.sections[0].quartine[0] = ['corro nella notte', 'cerco la mia strada', '', ''];
  const s = assistantSuggestions(p, 'corro nella notte', ['botte', 'lotte']);
  expect(s.map(x => x.title)).toContain('Dal materiale del brano');
  expect(s.find(x => x.title.startsWith('Rime'))?.body).toContain('botte');
  expect(s.map(x => x.body).join(' ')).toContain('luci del porto');
});
test('backup progetto+beat: giro completo e validazione', async () => {
  const backup = await makeBackup(project(), beat());
  const restored = parseBackup(JSON.stringify(backup));
  expect(restored.project.title).toBe('Prova');
  expect(restored.project.id).not.toBe('p1');
  expect(restored.beat.id).toBe('b1');
  expect(await restored.beat.blob.text()).toBe('fake-audio');
  expect(() => parseBackup('{"format":"altro"}')).toThrow('backup Sedici');
});
test('filtri libreria, ricerca progetti e duplicazione', () => {
  const beats = [beat(), { ...beat(), id: 'b2', name: 'drill.wav', favorite: false, folder: 'Drill', tags: ['uk'], bpm: 142 }];
  expect(filterBeats(beats, 'dark', 'Tutte', false).map(b => b.id)).toEqual(['b1']);
  expect(filterBeats(beats, '', 'Drill', false).map(b => b.id)).toEqual(['b2']);
  expect(filterBeats(beats, '', 'Tutte', true).map(b => b.id)).toEqual(['b1']);
  const copy = duplicateProject(project());
  expect(copy.id).not.toBe('p1');
  expect(copy.title).toContain('copia');
  expect(filterProjects([project(), copy], 'copia')).toHaveLength(1);
});
