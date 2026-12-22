import { describe, expect, test } from 'vitest';
import {
  defaultBeatEdit, defaultStudioSettings, emptyMaterial, type Clip, type Project, type Track,
} from './core';
import type { Pcm } from './audio';
import {
  analyzeFinalExport, analyzeTakePcm, autoBackupRotation, backupReminder,
  beatEditSegments, chooseTakeInProject, editedBeatDuration, editedBeatPeaks,
  groupComparableTakes, isBeatEditActive, mapEditedTimeToSource,
  mapSourceTimeToEdited, mixVersionCacheDiscriminator, mixVersionSettings,
  parseSharedAudioPayload, renderEditedBeatPcm, sharedAudioDestination,
  transformTimeForBeatEditChange,
} from './enhancements';

const pcm = (values: number[], sampleRate = 1000): Pcm => ({
  sampleRate,
  channels: [Float32Array.from(values), Float32Array.from(values)],
});
const tone = (seconds: number, amp = 0.5, sampleRate = 8000): Pcm => ({
  sampleRate,
  channels: [0, 1].map(() => Float32Array.from(
    { length: Math.round(seconds * sampleRate) },
    (_, i) => amp * Math.sin((2 * Math.PI * 220 * i) / sampleRate),
  )),
});
const clip = (partial: Partial<Clip>): Clip => ({
  id: 'c1', sourceId: 's1', name: 'Take', start: 0, duration: 2,
  sourceStart: 0, fadeIn: 0, fadeOut: 0, active: true, ...partial,
});
const track = (id: string, clips: Clip[]): Track => ({
  id, name: id, kind: 'Voce principale', color: '#d7dae0', volume: 0.9,
  pan: 0, muted: false, solo: false, clips,
});
const project = (tracks: Track[]): Project => ({
  id: 'p1', title: 'Prova', beatId: 'b1', bpm: 140, offset: 0, key: '',
  text: '[Strofa]\nbarra', material: emptyMaterial(), tracks,
  beatVolume: 0.9, beatPan: 0, studio: defaultStudioSettings(),
  attacks: [], createdAt: 1, updatedAt: 2,
});

describe('beat edit: segmenti, durata, attivo', () => {
  test('default: un segmento base, non attivo', () => {
    expect(beatEditSegments(defaultBeatEdit(), 10)).toEqual([
      { sourceStart: 0, sourceEnd: 10, editedStart: 0, duration: 10, kind: 'base' },
    ]);
    expect(editedBeatDuration(undefined, 10)).toBe(10);
    expect(isBeatEditActive(defaultBeatEdit(), 10)).toBe(false);
    expect(isBeatEditActive(undefined, 10)).toBe(false);
    expect(beatEditSegments(defaultBeatEdit(), 0)).toEqual([]);
    expect(editedBeatDuration(defaultBeatEdit(), 0)).toBe(0);
  });

  test('trim + repeat: copie extra inserite dopo la fine della sezione', () => {
    const edit = { trimStart: 2, trimEnd: 12, repeatStart: 4, repeatEnd: 6, repeatCount: 2, fadeIn: 0, fadeOut: 0 };
    expect(beatEditSegments(edit, 20)).toEqual([
      { sourceStart: 2, sourceEnd: 6, editedStart: 0, duration: 4, kind: 'base' },
      { sourceStart: 4, sourceEnd: 6, editedStart: 4, duration: 2, kind: 'repeat' },
      { sourceStart: 4, sourceEnd: 6, editedStart: 6, duration: 2, kind: 'repeat' },
      { sourceStart: 6, sourceEnd: 12, editedStart: 8, duration: 6, kind: 'base' },
    ]);
    expect(editedBeatDuration(edit, 20)).toBe(14);
    expect(isBeatEditActive(edit, 20)).toBe(true);
  });

  test('repeat fuori trim: conta solo intersezione, fuori del tutto niente repeat', () => {
    const partial = { trimStart: 5, trimEnd: 10, repeatStart: 0, repeatEnd: 7, repeatCount: 1, fadeIn: 0, fadeOut: 0 };
    expect(beatEditSegments(partial, 20)).toEqual([
      { sourceStart: 5, sourceEnd: 7, editedStart: 0, duration: 2, kind: 'base' },
      { sourceStart: 5, sourceEnd: 7, editedStart: 2, duration: 2, kind: 'repeat' },
      { sourceStart: 7, sourceEnd: 10, editedStart: 4, duration: 3, kind: 'base' },
    ]);
    const beyondEnd = { trimStart: 0, trimEnd: 8, repeatStart: 6, repeatEnd: 30, repeatCount: 1, fadeIn: 0, fadeOut: 0 };
    expect(beatEditSegments(beyondEnd, 20).map(s => [s.sourceStart, s.sourceEnd, s.kind])).toEqual([
      [0, 8, 'base'], [6, 8, 'repeat'],
    ]);
    const outside = { trimStart: 5, trimEnd: 10, repeatStart: 12, repeatEnd: 14, repeatCount: 3, fadeIn: 0, fadeOut: 0 };
    expect(beatEditSegments(outside, 20)).toEqual([
      { sourceStart: 5, sourceEnd: 10, editedStart: 0, duration: 5, kind: 'base' },
    ]);
  });

  test('solo fade = attivo; trim che copre tutto = non attivo', () => {
    expect(isBeatEditActive({ ...defaultBeatEdit(), fadeIn: 1 }, 10)).toBe(true);
    expect(isBeatEditActive({ ...defaultBeatEdit(), fadeOut: 0.5 }, 10)).toBe(true);
    expect(isBeatEditActive({ ...defaultBeatEdit(), trimEnd: 10 }, 10)).toBe(false);
    expect(isBeatEditActive({ ...defaultBeatEdit(), trimStart: 1 }, 10)).toBe(true);
  });
});

describe('beat edit: render PCM', () => {
  test('trim e repeat copiano i campioni giusti, originale intatto, mono preservato', () => {
    const beat: Pcm = { sampleRate: 10, channels: [Float32Array.from({ length: 20 }, (_, i) => i / 100)] };
    const before = [...beat.channels[0]];
    const out = renderEditedBeatPcm(beat, {
      trimStart: 0.2, trimEnd: 1.2, repeatStart: 0.4, repeatEnd: 0.6, repeatCount: 1, fadeIn: 0, fadeOut: 0,
    });
    expect(out.channels).toHaveLength(1);
    expect(out.channels[0]).toHaveLength(12); // 1.0s base + 0.2s repeat a 10 Hz
    // Lontano dai giunti (crossfade max 5ms = frazione di campione qui) i valori sono quelli sorgente.
    expect(out.channels[0][0]).toBeCloseTo(0.02, 6);
    expect(out.channels[0][2]).toBeCloseTo(0.04, 6);
    expect(out.channels[0][11]).toBeCloseTo(0.11, 6);
    expect([...beat.channels[0]]).toEqual(before);
  });

  test('fade globali: inizio e fine a zero, centro pieno', () => {
    const beat = pcm(new Array(1000).fill(1));
    const out = renderEditedBeatPcm(beat, { ...defaultBeatEdit(), fadeIn: 0.2, fadeOut: 0.2 });
    expect(out.channels[0][0]).toBe(0);
    expect(out.channels[0][100]).toBeCloseTo(0.5, 3);
    expect(out.channels[0][500]).toBeCloseTo(1, 6);
    expect(out.channels[0][999]).toBeCloseTo(0.005, 3);
  });

  test('crossfade ai giunti repeat: niente salto secco, durata invariata', () => {
    // Rampa crescente: senza crossfade il giunto repeat salta da ~0.6 a 0.4.
    const beat: Pcm = {
      sampleRate: 1000,
      channels: [Float32Array.from({ length: 1000 }, (_, i) => i / 1000)],
    };
    const out = renderEditedBeatPcm(beat, {
      trimStart: 0, trimEnd: 1, repeatStart: 0.4, repeatEnd: 0.6, repeatCount: 1, fadeIn: 0, fadeOut: 0,
    });
    expect(out.channels[0]).toHaveLength(1200);
    let maxJump = 0;
    for (let i = 595; i < 610; i++)
      maxJump = Math.max(maxJump, Math.abs(out.channels[0][i] - out.channels[0][i - 1]));
    expect(maxJump).toBeLessThan(0.05); // salto naturale sarebbe ~0.2
    expect(out.channels[0][700]).toBeCloseTo(0.5, 2); // dentro la copia repeat
  });

  test('beat vuoto: PCM vuoto senza crash', () => {
    const out = renderEditedBeatPcm({ sampleRate: 44100, channels: [] }, defaultBeatEdit());
    expect(out.channels[0]).toHaveLength(0);
  });
});

describe('beat edit: mapping tempi', () => {
  const edit = { trimStart: 2, trimEnd: 12, repeatStart: 4, repeatEnd: 6, repeatCount: 2, fadeIn: 0, fadeOut: 0 };

  test('editato → sorgente, incluse copie repeat e clamp', () => {
    expect(mapEditedTimeToSource(edit, 20, 0)).toBe(2);
    expect(mapEditedTimeToSource(edit, 20, 3)).toBe(5);
    expect(mapEditedTimeToSource(edit, 20, 5)).toBe(5); // prima copia repeat
    expect(mapEditedTimeToSource(edit, 20, 7)).toBe(5); // seconda copia
    expect(mapEditedTimeToSource(edit, 20, 10)).toBe(8);
    expect(mapEditedTimeToSource(edit, 20, 999)).toBe(12);
    expect(mapEditedTimeToSource(edit, 20, -5)).toBe(2);
  });

  test('sorgente → editato: prima occorrenza, null fuori trim, dopo repeat shifta', () => {
    expect(mapSourceTimeToEdited(edit, 20, 5)).toBe(3); // base, non copia
    expect(mapSourceTimeToEdited(edit, 20, 8)).toBe(10); // 6 + 4 di repeat
    expect(mapSourceTimeToEdited(edit, 20, 6)).toBe(8); // inizio materiale dopo repeat
    expect(mapSourceTimeToEdited(edit, 20, 12)).toBe(14);
    expect(mapSourceTimeToEdited(edit, 20, 1)).toBeNull();
    expect(mapSourceTimeToEdited(edit, 20, 13)).toBeNull();
  });

  test('transform tra edit: shift dopo repeat, null se tagliato, copia torna alla base', () => {
    const plain = { trimStart: 2, trimEnd: 12, repeatCount: 0, fadeIn: 0, fadeOut: 0 };
    // Da senza repeat a con repeat: tempo dopo la sezione shifta di 4s.
    expect(transformTimeForBeatEditChange(plain, edit, 20, 6)).toBe(10);
    // Prima della sezione: invariato.
    expect(transformTimeForBeatEditChange(plain, edit, 20, 1)).toBe(1);
    // Da con repeat a senza: tempo dentro una copia torna alla base.
    expect(transformTimeForBeatEditChange(edit, plain, 20, 5)).toBe(3);
    expect(transformTimeForBeatEditChange(edit, plain, 20, 10)).toBe(6);
    // Nuovo trim taglia via il punto: null.
    const tighter = { trimStart: 8, trimEnd: 12, repeatCount: 0, fadeIn: 0, fadeOut: 0 };
    expect(transformTimeForBeatEditChange(plain, tighter, 20, 1)).toBeNull();
    expect(transformTimeForBeatEditChange(plain, tighter, 20, 7)).toBe(1);
    // Fuori dalla vecchia timeline: null.
    expect(transformTimeForBeatEditChange(plain, edit, 20, 999)).toBeNull();
    expect(transformTimeForBeatEditChange(plain, edit, 20, -1)).toBeNull();
  });
});

describe('beat edit: peaks', () => {
  test('peak editati seguono trim e repeat', () => {
    const sourcePeaks = [0.1, 0.2, 0.9, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 1];
    const edit = { trimStart: 2, trimEnd: 6, repeatStart: 2, repeatEnd: 4, repeatCount: 1, fadeIn: 0, fadeOut: 0 };
    // Durata editata 6s su sorgente 10s: [2..4 base][2..4 repeat][4..6 base]
    const peaks = editedBeatPeaks(sourcePeaks, edit, 10, 6);
    expect(peaks).toHaveLength(6);
    expect(peaks[0]).toBeCloseTo(0.9, 6);
    expect(peaks[2]).toBeCloseTo(0.9, 6); // copia repeat
    expect(peaks[4]).toBeCloseTo(0.4, 6);
    expect(editedBeatPeaks([], edit, 10, 4)).toEqual([0, 0, 0, 0]);
    expect(editedBeatPeaks(sourcePeaks, defaultBeatEdit(), 10)).toHaveLength(240);
  });

  test('fade abbassa i peak ai bordi', () => {
    const peaks = editedBeatPeaks(new Array(10).fill(1), { ...defaultBeatEdit(), fadeIn: 5 }, 10, 10);
    expect(peaks[0]).toBeLessThan(0.2);
    expect(peaks[9]).toBeCloseTo(1, 6);
  });
});

describe('analisi take', () => {
  test('misura solo la porzione della clip: picco, clipping, silenzio, prima voce', () => {
    const values = new Array(3000).fill(0);
    values[1500] = 1; // clipping dentro la clip
    for (let i = 1600; i < 2000; i++) values[i] = 0.5;
    values[100] = 1; // fuori clip: non conta
    const analysis = analyzeTakePcm(pcm(values), clip({ sourceStart: 1, duration: 1 }));
    expect(analysis.peakDb).toBeCloseTo(0, 6);
    expect(analysis.clippingSamples).toBe(2); // due canali
    expect(analysis.clippingRatio).toBeCloseTo(2 / 2000, 9);
    expect(analysis.silenceRatio).toBeCloseTo(0.599, 3);
    expect(analysis.firstVoiceOffset).toBeCloseTo(0.5, 6);
    expect(analysis.rmsDb).toBeLessThan(0);
  });

  test('take muta: -Infinity onesto, nessuna voce', () => {
    const analysis = analyzeTakePcm(pcm(new Array(1000).fill(0)), clip({}));
    expect(analysis.peakDb).toBe(-Infinity);
    expect(analysis.rmsDb).toBe(-Infinity);
    expect(analysis.silenceRatio).toBe(1);
    expect(analysis.firstVoiceOffset).toBeUndefined();
    expect(analyzeTakePcm(pcm([]), clip({})).silenceRatio).toBe(1);
  });
});

describe('take confrontabili e scelta', () => {
  const target = (bars: number[], label: string) => ({
    bars, groupIndexes: [0], section: 'Strofa', label, origin: 'utente' as const,
  });
  const fixture = () => project([
    track('t1', [
      clip({ id: 'a', start: 4, target: target([5, 6, 7, 8], 'Strofa barre 5–8') }),
      clip({ id: 'b', start: 4, target: target([8, 7, 6, 5], 'Strofa barre 5–8'), active: false }),
      clip({ id: 'c', start: 0, target: target([1, 2], 'Intro') }), // sola: fuori
      clip({ id: 'd', start: 10, takeGroup: 'ritornello' }),
      clip({ id: 'e', start: 10, takeGroup: 'ritornello', active: false }),
      clip({ id: 'f', start: 20 }), // senza firma: fuori
    ]),
    track('t2', [
      clip({ id: 'g', start: 4, target: target([5, 6, 7, 8], 'Strofa barre 5–8') }), // altra traccia
    ]),
  ]);

  test('gruppi per traccia + firma barre o takeGroup, almeno 2, ordinati', () => {
    const groups = groupComparableTakes(fixture());
    expect(groups).toHaveLength(2);
    expect(groups[0].trackId).toBe('t1');
    expect(groups[0].label).toBe('Strofa barre 5–8');
    expect(groups[0].clips.map(c => c.id)).toEqual(['a', 'b']);
    expect(groups[1].label).toBe('ritornello');
    expect(groups[1].clips.map(c => c.id)).toEqual(['d', 'e']);
  });

  test('target vince su takeGroup', () => {
    const p = project([track('t1', [
      clip({ id: 'a', target: target([1, 2], 'A'), takeGroup: 'x' }),
      clip({ id: 'b', target: target([3, 4], 'B'), takeGroup: 'x' }),
    ])]);
    expect(groupComparableTakes(p)).toEqual([]);
  });

  test('scelta: attiva solo la scelta nel gruppo, resto invariato, originale intatto', () => {
    const p = fixture();
    const chosen = chooseTakeInProject(p, 't1', ['a', 'b'], 'b');
    const clips = Object.fromEntries(chosen.tracks[0].clips.map(c => [c.id, c.active]));
    expect(clips).toMatchObject({ a: false, b: true, c: true, d: true, e: false, f: true });
    expect(chosen.tracks[1].clips[0].active).toBe(true);
    expect(chosen.updatedAt).toBe(p.updatedAt);
    expect(p.tracks[0].clips.find(c => c.id === 'a')!.active).toBe(true); // originale intatto
    // Scelta fuori gruppo o traccia inesistente: clone invariato.
    expect(chooseTakeInProject(p, 't1', ['a'], 'b')).toEqual(p);
    expect(chooseTakeInProject(p, 'nope', ['a', 'b'], 'b')).toEqual(p);
  });
});

describe('versioni mix', () => {
  test('preset e slider del preset, preserva interruttori/scope/barre/tracce/tonalità', () => {
    const settings = {
      ...defaultStudioSettings(),
      enabled: false, autotuneEnabled: false, autotuneScope: 'ritornello' as const,
      autotuneBars: [5, 6], keyMode: 'manuale' as const, root: 3, scale: 'dorica' as const,
      tuneAmount: 0.1,
    };
    settings.autotuneTracks.Adlib = false;
    const version = mixVersionSettings(settings, 'trap');
    expect(version.preset).toBe('trap');
    expect(version.tuneAmount).toBe(0.1); // le versioni mix non cambiano l'Auto-Tune scelto
    expect(version.mixMaster).toBe(0.92);
    expect(version.enabled).toBe(false);
    expect(version.autotuneEnabled).toBe(false);
    expect(version.autotuneScope).toBe('ritornello');
    expect(version.autotuneBars).toEqual([5, 6]);
    expect(version.autotuneTracks.Adlib).toBe(false);
    expect(version.keyMode).toBe('manuale');
    expect(version.root).toBe(3);
    expect(version.scale).toBe('dorica');
    expect(settings.preset).toBe('professionale'); // input intatto
  });

  test('discriminator stabile, diverso per preset/slider/scope', () => {
    const settings = defaultStudioSettings();
    const base = mixVersionCacheDiscriminator(settings, 'naturale');
    expect(mixVersionCacheDiscriminator({ ...settings }, 'naturale')).toBe(base);
    expect(mixVersionCacheDiscriminator(settings, 'trap')).not.toBe(base);
    expect(mixVersionCacheDiscriminator({ ...settings, space: 0.9 }, 'naturale')).not.toBe(base);
    expect(mixVersionCacheDiscriminator({ ...settings, autotuneScope: 'strofe' }, 'naturale')).not.toBe(base);
    expect(mixVersionCacheDiscriminator({ ...settings, autotuneBars: [3] }, 'naturale')).not.toBe(base);
    expect(mixVersionCacheDiscriminator({ ...settings, enabled: false }, 'naturale')).not.toBe(base);
  });
});

describe('controllo finale export', () => {
  test('silenzio: LUFS -Infinity, problema in parole semplici', () => {
    const result = analyzeFinalExport({ mix: tone(1, 0) });
    expect(result.lufs).toBe(-Infinity);
    expect(result.truePeakDb).toBe(-Infinity);
    expect(result.leadingSilence).toBeCloseTo(1, 6);
    expect(result.issues[0]).toMatchObject({ level: 'problema', code: 'silenzio' });
  });

  test('clipping e sorgenti mancanti sono problemi', () => {
    const loud = pcm(new Array(8000).fill(1), 8000);
    const result = analyzeFinalExport({ mix: loud, missingSources: ['take strofa.wav'] });
    const codes = result.issues.map(i => [i.level, i.code]);
    expect(codes).toContainEqual(['problema', 'sorgenti-mancanti']);
    expect(codes).toContainEqual(['problema', 'clipping']);
    expect(result.clippingSamples).toBe(16000);
    expect(result.issues.find(i => i.code === 'sorgenti-mancanti')!.detail).toContain('take strofa.wav');
  });

  test('brano normale: pronto, rapporto voce/beat calcolato', () => {
    const result = analyzeFinalExport({
      mix: tone(2, 0.4), voices: tone(2, 0.4), beat: tone(2, 0.2), expectedDuration: 2,
    });
    expect(Number.isFinite(result.lufs)).toBe(true);
    expect(result.voiceBeatRatioDb).toBeCloseTo(6.02, 1);
    expect(result.issues.some(i => i.level === 'problema')).toBe(false);
    expect(result.issues[0].code).toBe('pronto');
  });

  test('silenzio iniziale lungo, voce coperta e durata corta segnalati', () => {
    const values = [...new Array(24000).fill(0), ...Array.from({ length: 8000 }, (_, i) => 0.4 * Math.sin(i / 10))];
    const result = analyzeFinalExport({
      mix: pcm(values, 8000), voices: tone(1, 0.05), beat: tone(1, 0.5), expectedDuration: 20,
    });
    const codes = result.issues.map(i => i.code);
    expect(codes).toContain('silenzio-iniziale');
    expect(codes).toContain('voce-coperta');
    expect(codes).toContain('durata-troppo-corta');
    expect(result.leadingSilence).toBeCloseTo(3, 2);
  });

  test('voce muta con beat presente: problema voce-assente', () => {
    const result = analyzeFinalExport({ mix: tone(1, 0.4), voices: tone(1, 0), beat: tone(1, 0.3) });
    expect(result.issues.map(i => i.code)).toContain('voce-assente');
    expect(result.voiceBeatRatioDb).toBeUndefined();
  });
});

describe('rotazione backup automatici', () => {
  const rec = (id: string, projectId: string, at: number, bytes = 100) => ({ id, projectId, at, bytes });

  test('limite per progetto: tiene i più recenti di ognuno', () => {
    const records = [rec('a1', 'a', 1), rec('a2', 'a', 2), rec('a3', 'a', 3), rec('b1', 'b', 1)];
    const { keep, remove } = autoBackupRotation(records, { maxPerProject: 2, maxTotalBytes: Infinity });
    expect(keep.map(r => r.id)).toEqual(['a2', 'a3', 'b1']);
    expect(remove.map(r => r.id)).toEqual(['a1']);
  });

  test('limite totale: via i più vecchi non-ultimi, ultimo di progetto protetto', () => {
    const records = [rec('a1', 'a', 1), rec('a2', 'a', 10), rec('b1', 'b', 2), rec('b2', 'b', 3)];
    const { keep, remove } = autoBackupRotation(records, { maxPerProject: 10, maxTotalBytes: 200 });
    // 400 → 200 rimuovendo a1 e b1; restano gli ultimi di a e b.
    expect(keep.map(r => r.id).sort()).toEqual(['a2', 'b2']);
    expect(remove.map(r => r.id).sort()).toEqual(['a1', 'b1']);
  });

  test('limite totale impossibile: cede il più vecchio tra gli ultimi, mai l’ultimo in assoluto', () => {
    const records = [rec('a1', 'a', 10), rec('b1', 'b', 1), rec('c1', 'c', 5)];
    const { keep } = autoBackupRotation(records, { maxPerProject: 5, maxTotalBytes: 100 });
    expect(keep.map(r => r.id)).toEqual(['a1']);
    const impossible = autoBackupRotation([rec('a1', 'a', 10, 500)], { maxPerProject: 5, maxTotalBytes: 100 });
    expect(impossible.keep.map(r => r.id)).toEqual(['a1']); // meglio un backup grande che nessuno
    expect(impossible.remove).toEqual([]);
  });

  test('maxPerProject 0 tiene comunque l’ultimo; bytes assenti valgono 0', () => {
    const records = [{ id: 'a1', projectId: 'a', at: 1 }, { id: 'a2', projectId: 'a', at: 2 }];
    const { keep, remove } = autoBackupRotation(records, { maxPerProject: 0, maxTotalBytes: 0 });
    expect(keep.map(r => r.id)).toEqual(['a2']);
    expect(remove.map(r => r.id)).toEqual(['a1']);
  });
});

describe('promemoria backup', () => {
  const day = 86_400_000;
  const now = 100 * day;
  test('mai fatto + lavoro = dovuto; senza lavoro no', () => {
    expect(backupReminder(null, now, true)).toMatchObject({ due: true, days: null });
    expect(backupReminder(null, now, false).due).toBe(false);
    expect(backupReminder(0, now, true).due).toBe(true);
  });
  test('dopo 7 giorni dovuto, prima no, messaggio con i giorni', () => {
    expect(backupReminder(now - 7 * day, now, true)).toMatchObject({ due: true, days: 7 });
    expect(backupReminder(now - 6 * day, now, true)).toMatchObject({ due: false, days: 6 });
    expect(backupReminder(now, now, true).message).toContain('oggi');
    expect(backupReminder(now - day, now, true).message).toContain('1 giorno');
    expect(backupReminder(now - 30 * day, now, false).due).toBe(false);
  });
});

describe('audio condiviso', () => {
  test('parser: valida mime/estensione, dimensione, nomi senza percorso, max 20', () => {
    const parsed = parseSharedAudioPayload([
      { id: '1', name: '/storage/emulated/0/Download/beat trap.mp3', mime: 'audio/mpeg', size: 1000 },
      { name: 'C:\\Users\\x\\voce.wav', type: 'application/octet-stream', size: 2000 },
      { name: 'foto.mp3', mime: 'image/png', size: 100 }, // mime non audio: rifiutato
      { name: 'documento.pdf', mime: 'application/pdf', size: 100 },
      { name: 'enorme.mp3', mime: 'audio/mpeg', size: 251 * 1024 * 1024 },
      { name: 'negativo.mp3', mime: 'audio/mpeg', size: -5 },
      { mime: 'audio/mp4', size: 500 },
      'spazzatura',
      null,
    ]);
    expect(parsed.map(p => p.name)).toEqual(['beat trap.mp3', 'voce.wav', 'Audio condiviso.m4a']);
    expect(parsed[0]).toEqual({ id: '1', name: 'beat trap.mp3', mime: 'audio/mpeg', size: 1000 });
    expect(parsed[1].id).toBe('shared-2');

    const many = Array.from({ length: 30 }, (_, i) => ({ name: `a${i}.mp3`, mime: 'audio/mpeg', size: 1 }));
    expect(parseSharedAudioPayload(many)).toHaveLength(20);
    expect(parseSharedAudioPayload({ files: many.slice(0, 2) })).toHaveLength(2);
    expect(parseSharedAudioPayload({ name: 'uno.flac', size: 10 })).toHaveLength(1);
    expect(parseSharedAudioPayload('no')).toEqual([]);
    expect(parseSharedAudioPayload(undefined)).toEqual([]);
    // Duplicati per id scartati; esattamente 250MB ok.
    expect(parseSharedAudioPayload([
      { id: 'x', name: 'a.mp3', mime: 'audio/mpeg', size: 250 * 1024 * 1024 },
      { id: 'x', name: 'b.mp3', mime: 'audio/mpeg', size: 1 },
    ])).toHaveLength(1);
  });

  test('destinazione prudente: beat, remix, conflitti e dubbio = chiedi', () => {
    expect(sharedAudioDestination('Dark Trap Beat 140bpm.mp3')).toBe('beat');
    expect(sharedAudioDestination('piano instrumental.wav')).toBe('beat');
    expect(sharedAudioDestination('Drake type beat.mp3')).toBe('beat');
    expect(sharedAudioDestination('brano finale MIX.wav')).toBe('remix');
    expect(sharedAudioDestination('canzone master.mp3')).toBe('remix');
    expect(sharedAudioDestination('traccia completa.mp3')).toBe('remix');
    expect(sharedAudioDestination('vocal+beat.mp3')).toBe('remix');
    expect(sharedAudioDestination('voce e beat insieme.mp3')).toBe('remix');
    expect(sharedAudioDestination('beat mix.mp3')).toBe('chiedi'); // conflitto
    expect(sharedAudioDestination('registrazione 12.m4a')).toBe('chiedi');
    expect(sharedAudioDestination('audio.mp3', 'audio/mpeg')).toBe('chiedi');
  });
});
