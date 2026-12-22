/**
 * Funzioni pure di supporto ZENO 2.2.0 NOIR: editing non distruttivo del
 * beat, confronto take, versioni mix, controllo finale, rotazione backup e
 * audio condiviso. Nessun accesso a rete, disco o DOM: tutto è testabile
 * offline e gli originali non vengono mai modificati.
 */
import {
  STUDIO_PRESETS, TRACK_KINDS, normalizeBeatEdit, normalizeStudioSettings,
  type BeatEdit, type Clip, type Project, type StudioPreset, type StudioSettings,
} from './core';
import { pcmDuration, type Pcm } from './audio';
import { measureLoudness } from './studioFx';

const EPS = 1e-9;
const finite = (v: unknown, fallback: number) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const linToDb = (v: number) => (v > 0 ? 20 * Math.log10(v) : -Infinity);

/* ------------------------------------------------------------------ */
/* Editing del beat: trim, repeat, fade                                */
/* ------------------------------------------------------------------ */

export type BeatEditSegment = {
  sourceStart: number; sourceEnd: number;
  editedStart: number; duration: number;
  kind: 'base' | 'repeat';
};

/**
 * Segmenti della timeline editata, in ordine.
 *
 * Regole (documentate perché l'UI deve poterle spiegare in parole semplici):
 * - La base è il trim [trimStart, trimEnd] (trimEnd assente = fine beat).
 * - La sezione da ripetere è l'INTERSEZIONE tra [repeatStart, repeatEnd] e
 *   il trim: la parte fuori dal trim viene tagliata via, non reinserita.
 *   Se l'intersezione è vuota (repeat tutto fuori dal trim) non c'è repeat.
 * - Le `repeatCount` copie extra sono inserite subito dopo la fine
 *   (clampata) della sezione ripetuta; poi la base continua da lì.
 */
export function beatEditSegments(
  edit: BeatEdit | undefined | null,
  sourceDuration: number,
): BeatEditSegment[] {
  const dur = finite(sourceDuration, 0);
  if (dur <= 0) return [];
  const e = normalizeBeatEdit(edit ?? undefined, dur);
  const trimStart = clamp(e.trimStart, 0, dur);
  const trimEnd = clamp(e.trimEnd ?? dur, 0, dur);
  if (trimEnd - trimStart <= EPS) return [];

  const repeatStart = e.repeatStart === undefined ? undefined : Math.max(trimStart, e.repeatStart);
  const repeatEnd = e.repeatEnd === undefined ? undefined : Math.min(trimEnd, e.repeatEnd);
  const hasRepeat = e.repeatCount > 0
    && repeatStart !== undefined && repeatEnd !== undefined
    && repeatEnd - repeatStart > EPS;

  const segments: BeatEditSegment[] = [];
  let edited = 0;
  const push = (sourceStart: number, sourceEnd: number, kind: 'base' | 'repeat') => {
    const duration = sourceEnd - sourceStart;
    if (duration <= EPS) return;
    segments.push({ sourceStart, sourceEnd, editedStart: edited, duration, kind });
    edited += duration;
  };

  if (!hasRepeat) {
    push(trimStart, trimEnd, 'base');
    return segments;
  }
  push(trimStart, repeatEnd!, 'base');
  for (let i = 0; i < e.repeatCount; i++) push(repeatStart!, repeatEnd!, 'repeat');
  push(repeatEnd!, trimEnd, 'base');
  return segments;
}

export function editedBeatDuration(edit: BeatEdit | undefined | null, sourceDuration: number): number {
  return beatEditSegments(edit, sourceDuration).reduce((sum, s) => sum + s.duration, 0);
}

/** True se l'edit cambia davvero qualcosa (trim, repeat effettivo o fade). */
export function isBeatEditActive(edit: BeatEdit | undefined | null, sourceDuration: number): boolean {
  if (!edit) return false;
  const dur = finite(sourceDuration, 0);
  if (dur <= 0) return false;
  const e = normalizeBeatEdit(edit, dur);
  if (e.fadeIn > EPS || e.fadeOut > EPS) return true;
  const segments = beatEditSegments(e, dur);
  if (segments.some(s => s.kind === 'repeat')) return true;
  const only = segments[0];
  return !only || only.sourceStart > EPS || only.sourceEnd < dur - EPS;
}

/**
 * Render PCM del beat editato: trim + copie repeat + fade globali.
 * Ai giunti che toccano un repeat applica un crossfade brevissimo
 * (max 10 ms, centrato sul giunto, usando la continuazione naturale dei
 * due lati) per evitare click senza cambiare la durata. L'originale non
 * viene toccato; numero di canali preservato (mono resta mono).
 */
export function renderEditedBeatPcm(beat: Pcm, edit: BeatEdit | undefined | null): Pcm {
  const sampleRate = Number.isFinite(beat.sampleRate) && beat.sampleRate > 0 ? beat.sampleRate : 44100;
  const channelCount = Math.max(1, beat.channels.length);
  const sourceDuration = pcmDuration({ sampleRate, channels: beat.channels });
  const segments = beatEditSegments(edit, sourceDuration);
  const totalDuration = segments.reduce((sum, s) => sum + s.duration, 0);
  const frames = Math.round(totalDuration * sampleRate);
  const out: Pcm = {
    sampleRate,
    channels: Array.from({ length: channelCount }, () => new Float32Array(frames)),
  };
  if (!frames || !segments.length) return out;

  const srcAt = (channel: number, sourceTime: number): number => {
    const ch = beat.channels[Math.min(channel, beat.channels.length - 1)];
    if (!ch) return 0;
    const i = Math.round(sourceTime * sampleRate);
    return i >= 0 && i < ch.length ? ch[i] : 0;
  };

  for (const seg of segments) {
    const first = Math.round(seg.editedStart * sampleRate);
    const last = Math.min(frames, Math.round((seg.editedStart + seg.duration) * sampleRate));
    for (let ch = 0; ch < channelCount; ch++) {
      const src = beat.channels[Math.min(ch, beat.channels.length - 1)];
      if (!src) continue;
      const srcFirst = Math.round(seg.sourceStart * sampleRate);
      const count = Math.min(last - first, src.length - srcFirst);
      if (count > 0 && srcFirst >= 0) out.channels[ch].set(src.subarray(srcFirst, srcFirst + count), first);
    }
  }

  // Crossfade ai giunti repeat: finestra centrata sul giunto, miscela tra
  // la continuazione del lato sinistro e quella del lato destro.
  for (let i = 0; i + 1 < segments.length; i++) {
    const left = segments[i];
    const right = segments[i + 1];
    if (left.kind !== 'repeat' && right.kind !== 'repeat') continue;
    const joint = left.editedStart + left.duration;
    const half = Math.min(0.005, left.duration / 2, right.duration / 2);
    if (half <= EPS) continue;
    const first = Math.max(0, Math.floor((joint - half) * sampleRate));
    const last = Math.min(frames, Math.ceil((joint + half) * sampleRate));
    for (let f = first; f < last; f++) {
      const t = f / sampleRate;
      const x = clamp((t - (joint - half)) / (2 * half), 0, 1);
      const w = x * x * (3 - 2 * x); // smoothstep
      const leftSource = left.sourceEnd + (t - joint);
      const rightSource = right.sourceStart + (t - joint);
      for (let ch = 0; ch < channelCount; ch++)
        out.channels[ch][f] = srcAt(ch, leftSource) * (1 - w) + srcAt(ch, rightSource) * w;
    }
  }

  // Fade globali (lineari), clampati alla durata editata.
  const e = normalizeBeatEdit(edit ?? undefined, sourceDuration);
  const fadeIn = Math.min(e.fadeIn, totalDuration);
  const fadeOut = Math.min(e.fadeOut, totalDuration);
  if (fadeIn > EPS || fadeOut > EPS) {
    for (let f = 0; f < frames; f++) {
      const t = f / sampleRate;
      let gain = 1;
      if (fadeIn > EPS && t < fadeIn) gain *= t / fadeIn;
      if (fadeOut > EPS && t > totalDuration - fadeOut)
        gain *= Math.max(0, (totalDuration - t) / fadeOut);
      if (gain !== 1) for (const ch of out.channels) ch[f] *= gain;
    }
  }
  return out;
}

/**
 * Tempo editato → tempo sorgente. Fuori range viene clampato alla timeline
 * editata (un playhead è sempre dentro). A un giunto esatto vince il
 * segmento che finisce lì: l'attacco a fine repeat resta a fine repeat.
 */
export function mapEditedTimeToSource(
  edit: BeatEdit | undefined | null,
  sourceDuration: number,
  editedTime: number,
): number {
  const segments = beatEditSegments(edit, sourceDuration);
  if (!segments.length) return 0;
  const total = segments.reduce((sum, s) => sum + s.duration, 0);
  const t = clamp(finite(editedTime, 0), 0, total);
  if (t <= EPS) return segments[0].sourceStart;
  for (const seg of segments)
    if (t <= seg.editedStart + seg.duration + EPS)
      return seg.sourceStart + clamp(t - seg.editedStart, 0, seg.duration);
  const last = segments[segments.length - 1];
  return last.sourceEnd;
}

/**
 * Tempo sorgente → tempo editato, PRIMA occorrenza (la base, mai una copia
 * repeat). `null` se il tempo cade fuori dal trim, cioè è stato tagliato.
 * Il punto esatto di fine sezione repeat mappa dopo le copie inserite:
 * è l'inizio del materiale che segue.
 */
export function mapSourceTimeToEdited(
  edit: BeatEdit | undefined | null,
  sourceDuration: number,
  sourceTime: number,
): number | null {
  const segments = beatEditSegments(edit, sourceDuration);
  if (!segments.length || !Number.isFinite(sourceTime)) return null;
  const trimStart = segments[0].sourceStart;
  const trimEnd = Math.max(...segments.filter(s => s.kind === 'base').map(s => s.sourceEnd));
  if (sourceTime < trimStart - EPS || sourceTime > trimEnd + EPS) return null;
  const total = segments.reduce((sum, s) => sum + s.duration, 0);
  if (sourceTime >= trimEnd - EPS) return total;
  for (const seg of segments) {
    if (seg.kind !== 'base') continue;
    if (sourceTime >= seg.sourceStart - EPS && sourceTime < seg.sourceEnd - EPS)
      return seg.editedStart + (sourceTime - seg.sourceStart);
  }
  return null;
}

/**
 * Porta un tempo dalla timeline del vecchio edit a quella del nuovo.
 * `null` se quel punto del beat nel nuovo edit è stato tagliato via.
 * I tempi dopo un repeat inserito shiftano della durata delle copie;
 * un tempo dentro una copia repeat torna alla prima occorrenza (la base).
 */
export function transformTimeForBeatEditChange(
  oldEdit: BeatEdit | undefined | null,
  newEdit: BeatEdit | undefined | null,
  sourceDuration: number,
  timeInOldEdited: number,
): number | null {
  if (!Number.isFinite(timeInOldEdited)) return null;
  const oldTotal = editedBeatDuration(oldEdit, sourceDuration);
  if (timeInOldEdited < -EPS || timeInOldEdited > oldTotal + EPS) return null;
  const source = mapEditedTimeToSource(oldEdit, sourceDuration, timeInOldEdited);
  return mapSourceTimeToEdited(newEdit, sourceDuration, source);
}

/**
 * Peak della timeline editata ricampionati dai peak sorgente (uniformi su
 * `sourceDuration`). Ogni bin prende il massimo dei peak sorgente che
 * tocca, scalato dal fade globale al centro del bin.
 */
export function editedBeatPeaks(
  sourcePeaks: number[],
  edit: BeatEdit | undefined | null,
  sourceDuration: number,
  count = 240,
): number[] {
  const n = clamp(Math.floor(finite(count, 240)), 1, 2000);
  const segments = beatEditSegments(edit, sourceDuration);
  const total = segments.reduce((sum, s) => sum + s.duration, 0);
  if (!segments.length || total <= EPS || !sourcePeaks.length || sourceDuration <= 0)
    return new Array(n).fill(0);
  const e = normalizeBeatEdit(edit ?? undefined, sourceDuration);
  const fadeIn = Math.min(e.fadeIn, total);
  const fadeOut = Math.min(e.fadeOut, total);
  const peakAt = (sourceTime: number) => {
    const idx = clamp(Math.floor((sourceTime / sourceDuration) * sourcePeaks.length), 0, sourcePeaks.length - 1);
    return Math.max(0, finite(sourcePeaks[idx], 0));
  };
  return Array.from({ length: n }, (_, i) => {
    const binStart = (i * total) / n;
    const binEnd = ((i + 1) * total) / n;
    let peak = 0;
    for (const seg of segments) {
      const overlapStart = Math.max(binStart, seg.editedStart);
      const overlapEnd = Math.min(binEnd, seg.editedStart + seg.duration);
      if (overlapEnd <= overlapStart) continue;
      const srcStart = seg.sourceStart + (overlapStart - seg.editedStart);
      const srcEnd = seg.sourceStart + (overlapEnd - seg.editedStart);
      // Campiona i confini e ogni peak sorgente toccato dall'intervallo.
      const firstIdx = clamp(Math.floor((srcStart / sourceDuration) * sourcePeaks.length), 0, sourcePeaks.length - 1);
      const lastIdx = clamp(Math.floor((Math.max(srcStart, srcEnd - EPS) / sourceDuration) * sourcePeaks.length), 0, sourcePeaks.length - 1);
      for (let k = firstIdx; k <= lastIdx; k++)
        peak = Math.max(peak, Math.max(0, finite(sourcePeaks[k], 0)));
      peak = Math.max(peak, peakAt(srcStart), peakAt(Math.max(srcStart, srcEnd - EPS)));
    }
    const center = (binStart + binEnd) / 2;
    let gain = 1;
    if (fadeIn > EPS && center < fadeIn) gain *= center / fadeIn;
    if (fadeOut > EPS && center > total - fadeOut) gain *= Math.max(0, (total - center) / fadeOut);
    return peak * gain;
  });
}

/* ------------------------------------------------------------------ */
/* Analisi take e confronto                                            */
/* ------------------------------------------------------------------ */

export type TakeAnalysis = {
  peakDb: number; rmsDb: number;
  clippingSamples: number; clippingRatio: number;
  silenceRatio: number;
  /** Secondi dall'inizio della clip alla prima voce (soglia −40 dB). */
  firstVoiceOffset?: number;
};

const CLIP_THRESHOLD = 0.999; // praticamente fondo scala
const SILENCE_THRESHOLD = 0.001; // −60 dB
const VOICE_THRESHOLD = 0.01; // −40 dB

/** Misure sulla sola porzione di sorgente usata dalla clip. */
export function analyzeTakePcm(pcm: Pcm, clip: Pick<Clip, 'sourceStart' | 'duration'>): TakeAnalysis {
  const sr = Number.isFinite(pcm.sampleRate) && pcm.sampleRate > 0 ? pcm.sampleRate : 44100;
  const channels = pcm.channels.filter(c => c.length);
  const available = channels[0]?.length ?? 0;
  const first = clamp(Math.floor(Math.max(0, finite(clip.sourceStart, 0)) * sr), 0, available);
  const last = clamp(Math.ceil((Math.max(0, finite(clip.sourceStart, 0)) + Math.max(0, finite(clip.duration, 0))) * sr), first, available);
  const frames = last - first;
  if (!frames || !channels.length)
    return { peakDb: -Infinity, rmsDb: -Infinity, clippingSamples: 0, clippingRatio: 0, silenceRatio: 1 };

  let peak = 0;
  let sumSquares = 0;
  let clippingSamples = 0;
  let silentFrames = 0;
  let firstVoiceFrame: number | undefined;
  for (let i = first; i < last; i++) {
    let framePeak = 0;
    for (const ch of channels) {
      const v = Math.abs(ch[i] ?? 0);
      framePeak = Math.max(framePeak, v);
      peak = Math.max(peak, v);
      sumSquares += v * v;
      if (v >= CLIP_THRESHOLD) clippingSamples++;
    }
    if (framePeak < SILENCE_THRESHOLD) silentFrames++;
    if (firstVoiceFrame === undefined && framePeak >= VOICE_THRESHOLD) firstVoiceFrame = i - first;
  }
  const totalSamples = frames * channels.length;
  return {
    peakDb: linToDb(peak),
    rmsDb: linToDb(Math.sqrt(sumSquares / totalSamples)),
    clippingSamples,
    clippingRatio: clippingSamples / totalSamples,
    silenceRatio: silentFrames / frames,
    firstVoiceOffset: firstVoiceFrame === undefined ? undefined : firstVoiceFrame / sr,
  };
}

export type ComparableTakeGroup = {
  trackId: string; trackName: string; label: string; key: string; clips: Clip[];
};

/**
 * Gruppi di take confrontabili: stessa traccia e stessa firma di barre
 * target (o stesso takeGroup se il target manca). Solo gruppi con almeno
 * 2 clip, ordinati per traccia poi per inizio della prima clip; le clip
 * dentro il gruppo sono ordinate per inizio.
 */
export function groupComparableTakes(project: Project): ComparableTakeGroup[] {
  const groups: (ComparableTakeGroup & { trackIndex: number })[] = [];
  project.tracks.forEach((track, trackIndex) => {
    const byKey = new Map<string, Clip[]>();
    for (const clip of track.clips) {
      const bars = clip.target?.bars?.length
        ? [...new Set(clip.target.bars)].sort((a, b) => a - b)
        : undefined;
      const key = bars ? `barre:${bars.join(',')}` : clip.takeGroup ? `gruppo:${clip.takeGroup}` : undefined;
      if (!key) continue;
      const list = byKey.get(key) ?? [];
      list.push(clip);
      byKey.set(key, list);
    }
    for (const [key, clips] of byKey) {
      if (clips.length < 2) continue;
      const ordered = [...clips].sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
      const bars = ordered[0].target?.bars;
      const label = ordered[0].target?.label
        ?? (bars?.length ? `Barre ${Math.min(...bars)}–${Math.max(...bars)}` : ordered[0].takeGroup ?? 'Take');
      groups.push({ trackId: track.id, trackName: track.name, label, key, clips: ordered, trackIndex });
    }
  });
  return groups
    .sort((a, b) => a.trackIndex - b.trackIndex
      || a.clips[0].start - b.clips[0].start
      || a.label.localeCompare(b.label, 'it'))
    .map(({ trackIndex: _trackIndex, ...group }) => group);
}

/**
 * Clone del progetto con la take scelta attiva e le altre del gruppo
 * spente. Tocca SOLO le clip elencate di quella traccia: tutto il resto
 * (altre tracce, altre clip, updatedAt) resta invariato. Se traccia o
 * scelta non esistono, restituisce un clone invariato.
 */
export function chooseTakeInProject(
  project: Project,
  trackId: string,
  clipIds: string[],
  chosenId: string,
): Project {
  const clone = structuredClone(project);
  if (!clipIds.includes(chosenId)) return clone;
  const track = clone.tracks.find(t => t.id === trackId);
  if (!track || !track.clips.some(c => c.id === chosenId)) return clone;
  const inGroup = new Set(clipIds);
  for (const clip of track.clips)
    if (inGroup.has(clip.id)) clip.active = clip.id === chosenId;
  return clone;
}

/* ------------------------------------------------------------------ */
/* Versioni mix (preset)                                               */
/* ------------------------------------------------------------------ */

/**
 * Impostazioni per una versione mix: preset e suoi slider, preservando
 * interruttori, scope/barre/tracce Auto-Tune e tonalità scelti da
 * Alessandro. Non modifica l'input.
 */
export function mixVersionSettings(settings: StudioSettings, preset: StudioPreset): StudioSettings {
  const safePreset: StudioPreset = preset in STUDIO_PRESETS ? preset : settings.preset;
  return {
    ...settings,
    preset: safePreset,
    mixMaster: STUDIO_PRESETS[safePreset].mixMaster,
    space: STUDIO_PRESETS[safePreset].space,
    tuneAmount: settings.tuneAmount,
    tuneSpeed: settings.tuneSpeed,
    autotuneBars: [...settings.autotuneBars],
    autotuneTracks: { ...settings.autotuneTracks },
  };
}

/**
 * Chiave cache stabile per una versione mix. Diversa per preset, per
 * slider (sia quelli del preset sia quelli correnti, in modo prudente:
 * al massimo un render in più, mai uno vecchio) e include scope, barre,
 * tracce Auto-Tune e tonalità, che cambiano il risultato.
 */
export function mixVersionCacheDiscriminator(settings: StudioSettings, preset: StudioPreset): string {
  const current = normalizeStudioSettings(settings);
  const version = mixVersionSettings(current, preset);
  const num = (v: number) => v.toFixed(6);
  return [
    'mix-v1',
    `preset=${version.preset}`,
    `enabled=${version.enabled ? 1 : 0}`,
    `autotune=${version.autotuneEnabled ? 1 : 0}`,
    `scope=${version.autotuneScope}`,
    `bars=${[...version.autotuneBars].sort((a, b) => a - b).join(',')}`,
    `tracks=${TRACK_KINDS.map(kind => (version.autotuneTracks[kind] ? '1' : '0')).join('')}`,
    `key=${version.keyMode}:${version.root}:${version.scale}`,
    `presetSliders=${num(version.tuneAmount)},${num(version.tuneSpeed)},${num(version.mixMaster)},${num(version.space)}`,
    `sliders=${num(current.tuneAmount)},${num(current.tuneSpeed)},${num(current.mixMaster)},${num(current.space)}`,
  ].join('|');
}

/* ------------------------------------------------------------------ */
/* Controllo finale export                                             */
/* ------------------------------------------------------------------ */

export type FinalExportIssue = {
  level: 'ok' | 'avviso' | 'problema';
  code: string; title: string; detail: string; action?: string;
};

export type FinalExportAnalysis = {
  lufs: number; truePeakDb: number; samplePeakDb: number;
  clippingSamples: number;
  leadingSilence: number; trailingSilence: number;
  voiceBeatRatioDb?: number;
  duration: number;
  issues: FinalExportIssue[];
};

function pcmStats(pcm: Pcm) {
  const sr = Number.isFinite(pcm.sampleRate) && pcm.sampleRate > 0 ? pcm.sampleRate : 44100;
  const channels = pcm.channels.filter(c => c.length);
  const frames = channels[0]?.length ?? 0;
  let peak = 0;
  let sumSquares = 0;
  let clippingSamples = 0;
  let firstAudible = -1;
  let lastAudible = -1;
  for (let i = 0; i < frames; i++) {
    let framePeak = 0;
    for (const ch of channels) {
      const v = Math.abs(ch[i] ?? 0);
      framePeak = Math.max(framePeak, v);
      peak = Math.max(peak, v);
      sumSquares += v * v;
      if (v >= CLIP_THRESHOLD) clippingSamples++;
    }
    if (framePeak >= SILENCE_THRESHOLD) {
      if (firstAudible < 0) firstAudible = i;
      lastAudible = i;
    }
  }
  const totalSamples = frames * Math.max(1, channels.length);
  return {
    duration: frames / sr,
    peak,
    rmsDb: frames ? linToDb(Math.sqrt(sumSquares / totalSamples)) : -Infinity,
    clippingSamples,
    clippingRatio: totalSamples ? clippingSamples / totalSamples : 0,
    // Silenzio totale: iniziale e finale valgono tutta la durata.
    leadingSilence: frames === 0 ? 0 : firstAudible < 0 ? frames / sr : firstAudible / sr,
    trailingSilence: frames === 0 ? 0 : lastAudible < 0 ? frames / sr : (frames - 1 - lastAudible) / sr,
    silent: peak < SILENCE_THRESHOLD,
  };
}

/**
 * Controllo in parole semplici prima dell'export. Il LUFS del silenzio è
 * −Infinity (misura onesta, nessun numero inventato). Soglie prudenti:
 * loudness ok tra −20 e −8 LUFS, picco vero oltre 0 dB = problema,
 * silenzio iniziale oltre 2 s / finale oltre 3 s = avviso.
 */
export function analyzeFinalExport(input: {
  mix: Pcm;
  voices?: Pcm;
  beat?: Pcm;
  missingSources?: string[] | number;
  expectedDuration?: number;
}): FinalExportAnalysis {
  const loudness = measureLoudness(input.mix);
  const stats = pcmStats(input.mix);
  const issues: FinalExportIssue[] = [];
  const missing = Array.isArray(input.missingSources)
    ? input.missingSources.filter(name => typeof name === 'string' && name.trim())
    : Math.max(0, Math.floor(finite(input.missingSources, 0)));
  const missingCount = Array.isArray(missing) ? missing.length : missing;

  if (missingCount > 0) {
    issues.push({
      level: 'problema', code: 'sorgenti-mancanti',
      title: 'Mancano delle registrazioni',
      detail: Array.isArray(missing)
        ? `Non trovo: ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ` e altre ${missing.length - 5}` : ''}. Nel file finale quelle parti saranno mute.`
        : `Mancano ${missingCount} registrazioni: nel file finale quelle parti saranno mute.`,
      action: 'Recupera le registrazioni mancanti o togli le clip mute prima di esportare.',
    });
  }

  if (stats.silent || !Number.isFinite(loudness.lufs)) {
    issues.push({
      level: 'problema', code: 'silenzio',
      title: 'Il file è muto',
      detail: 'Non si sente niente: il volume complessivo è zero.',
      action: 'Controlla che beat e voci siano accesi e non in mute, poi riprova.',
    });
  } else if (loudness.lufs < -20) {
    issues.push({
      level: 'avviso', code: 'volume-basso',
      title: 'Volume un po’ basso',
      detail: `Il brano suona piano (${loudness.lufs.toFixed(1)} LUFS): sulle piattaforme sembrerà più debole degli altri.`,
      action: 'Alza un po’ il mix/master o il volume generale.',
    });
  } else if (loudness.lufs > -8) {
    issues.push({
      level: 'avviso', code: 'volume-alto',
      title: 'Volume molto alto',
      detail: `Il brano è spinto forte (${loudness.lufs.toFixed(1)} LUFS): rischia di suonare schiacciato.`,
      action: 'Abbassa un po’ il mix/master per lasciare respiro alla voce.',
    });
  } else {
    issues.push({
      level: 'ok', code: 'volume-ok',
      title: 'Volume a posto',
      detail: `Il volume complessivo (${loudness.lufs.toFixed(1)} LUFS) è in una zona normale per le piattaforme.`,
    });
  }

  if (stats.clippingSamples > 0) {
    const heavy = stats.clippingRatio > 0.001 || stats.clippingSamples > 1000;
    issues.push({
      level: heavy ? 'problema' : 'avviso', code: 'clipping',
      title: 'Distorsione da volume troppo alto',
      detail: `In ${stats.clippingSamples} punti il suono sbatte contro il massimo e distorce.`,
      action: 'Abbassa il volume generale o il mix/master finché la distorsione sparisce.',
    });
  } else if (Number.isFinite(loudness.truePeakDb) && loudness.truePeakDb > 0) {
    issues.push({
      level: 'problema', code: 'picco-oltre-zero',
      title: 'Picco oltre il massimo',
      detail: `Il picco più alto arriva a ${loudness.truePeakDb.toFixed(1)} dB: convertendo il file può distorcere.`,
      action: 'Abbassa leggermente il volume generale.',
    });
  } else if (Number.isFinite(loudness.truePeakDb) && loudness.truePeakDb > -0.5) {
    issues.push({
      level: 'avviso', code: 'picco-vicino-zero',
      title: 'Picco molto vicino al massimo',
      detail: `Il picco più alto è a ${loudness.truePeakDb.toFixed(1)} dB: c’è pochissimo margine.`,
      action: 'Se puoi, lascia un filo di margine abbassando il volume generale.',
    });
  }

  if (!stats.silent && stats.leadingSilence > 2) {
    issues.push({
      level: stats.leadingSilence > 5 ? 'problema' : 'avviso', code: 'silenzio-iniziale',
      title: 'Troppo silenzio all’inizio',
      detail: `Prima che parta il suono passano ${stats.leadingSilence.toFixed(1)} secondi di silenzio.`,
      action: 'Taglia l’inizio vuoto o sposta beat e voci più avanti.',
    });
  }
  if (!stats.silent && stats.trailingSilence > 3) {
    issues.push({
      level: stats.trailingSilence > 8 ? 'problema' : 'avviso', code: 'silenzio-finale',
      title: 'Troppo silenzio alla fine',
      detail: `Dopo l’ultimo suono restano ${stats.trailingSilence.toFixed(1)} secondi di silenzio.`,
      action: 'Accorcia la fine del brano.',
    });
  }

  if (input.expectedDuration !== undefined && Number.isFinite(input.expectedDuration) && input.expectedDuration > 0) {
    const diff = Math.abs(stats.duration - input.expectedDuration);
    if (stats.duration < input.expectedDuration * 0.5) {
      issues.push({
        level: 'problema', code: 'durata-troppo-corta',
        title: 'Il file è molto più corto del previsto',
        detail: `Dura ${stats.duration.toFixed(1)} secondi invece di circa ${input.expectedDuration.toFixed(1)}.`,
        action: 'Controlla che non manchi un pezzo del brano.',
      });
    } else if (diff > 0.5 && diff > input.expectedDuration * 0.02) {
      issues.push({
        level: 'avviso', code: 'durata-diversa',
        title: 'Durata diversa dal previsto',
        detail: `Dura ${stats.duration.toFixed(1)} secondi invece di circa ${input.expectedDuration.toFixed(1)}.`,
        action: 'Verifica inizio e fine prima di esportare.',
      });
    }
  }

  let voiceBeatRatioDb: number | undefined;
  const voiceStats = input.voices ? pcmStats(input.voices) : undefined;
  const beatStats = input.beat ? pcmStats(input.beat) : undefined;
  if (voiceStats?.silent) {
    issues.push({
      level: 'problema', code: 'voce-assente',
      title: 'Non si sente la voce',
      detail: 'La parte vocale è muta: nel file finale resterebbe solo il beat.',
      action: 'Controlla tracce vocali, mute e clip attive.',
    });
  }
  if (beatStats?.silent) {
    issues.push({
      level: 'avviso', code: 'beat-assente',
      title: 'Non si sente il beat',
      detail: 'La base è muta: nel file finale resterebbe solo la voce.',
      action: 'Controlla che il beat sia caricato e non in mute.',
    });
  }
  if (voiceStats && beatStats && Number.isFinite(voiceStats.rmsDb) && Number.isFinite(beatStats.rmsDb)) {
    voiceBeatRatioDb = voiceStats.rmsDb - beatStats.rmsDb;
    if (voiceBeatRatioDb < -6) {
      issues.push({
        level: 'avviso', code: 'voce-coperta',
        title: 'La voce è coperta dal beat',
        detail: 'Il beat suona molto più forte della voce: le parole si capiscono male.',
        action: 'Alza la voce o abbassa il beat.',
      });
    } else if (voiceBeatRatioDb > 12) {
      issues.push({
        level: 'avviso', code: 'beat-troppo-basso',
        title: 'Il beat è troppo basso',
        detail: 'La voce suona molto più forte del beat: la base quasi sparisce.',
        action: 'Alza il beat o abbassa un po’ la voce.',
      });
    }
  }

  const rank = { problema: 0, avviso: 1, ok: 2 } as const;
  issues.sort((a, b) => rank[a.level] - rank[b.level]);
  if (!issues.some(i => i.level !== 'ok')) {
    issues.unshift({
      level: 'ok', code: 'pronto',
      title: 'Sembra pronto',
      detail: 'Nessun problema evidente: puoi esportare.',
    });
  }

  return {
    lufs: loudness.lufs,
    truePeakDb: loudness.truePeakDb,
    samplePeakDb: loudness.samplePeakDb,
    clippingSamples: stats.clippingSamples,
    leadingSilence: stats.leadingSilence,
    trailingSilence: stats.trailingSilence,
    voiceBeatRatioDb,
    duration: stats.duration,
    issues,
  };
}

/* ------------------------------------------------------------------ */
/* Backup automatici: rotazione e promemoria                           */
/* ------------------------------------------------------------------ */

export type AutoBackupRecord = { id: string; projectId: string; at: number; bytes?: number };

/**
 * Rotazione dei backup automatici: al massimo `maxPerProject` per progetto
 * (minimo effettivo 1: il più recente di ogni progetto non si tocca) e al
 * massimo `maxTotalBytes` in totale, rimuovendo prima i più vecchi che non
 * sono il più recente del loro progetto. Solo se il limite totale è
 * impossibile da rispettare così, si rimuovono anche i più recenti di
 * progetto, dai più vecchi; l'ultimo backup rimasto in assoluto non viene
 * mai rimosso, anche se da solo supera il limite (meglio un backup grande
 * che nessun backup). `keep`/`remove` conservano l'ordine di input.
 */
export function autoBackupRotation<T extends AutoBackupRecord>(
  records: T[],
  opts: { maxPerProject: number; maxTotalBytes: number; now?: number },
): { keep: T[]; remove: T[] } {
  const maxPerProject = Number.isFinite(opts.maxPerProject)
    ? Math.max(1, Math.floor(opts.maxPerProject))
    : Number.POSITIVE_INFINITY;
  const maxTotalBytes = Number.isFinite(opts.maxTotalBytes)
    ? Math.max(0, opts.maxTotalBytes)
    : Number.POSITIVE_INFINITY;
  const bytesOf = (r: T) => Math.max(0, finite(r.bytes, 0));
  const byNewest = (a: T, b: T) => b.at - a.at || a.id.localeCompare(b.id);

  const byProject = new Map<string, T[]>();
  for (const record of records) {
    const list = byProject.get(record.projectId) ?? [];
    list.push(record);
    byProject.set(record.projectId, list);
  }
  const keepSet = new Set<T>();
  const newestOfProject = new Set<T>();
  for (const list of byProject.values()) {
    const ordered = [...list].sort(byNewest);
    newestOfProject.add(ordered[0]);
    ordered.slice(0, maxPerProject).forEach(r => keepSet.add(r));
  }

  let total = [...keepSet].reduce((sum, r) => sum + bytesOf(r), 0);
  if (total > maxTotalBytes) {
    const removable = [...keepSet]
      .filter(r => !newestOfProject.has(r))
      .sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
    for (const record of removable) {
      if (total <= maxTotalBytes) break;
      keepSet.delete(record);
      total -= bytesOf(record);
    }
  }
  if (total > maxTotalBytes && keepSet.size > 1) {
    // Limite impossibile proteggendo tutti i più recenti: via i più vecchi.
    const newestFirst = [...keepSet].sort(byNewest);
    const protectedLast = newestFirst[0];
    const candidates = [...keepSet]
      .filter(r => r !== protectedLast)
      .sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
    for (const record of candidates) {
      if (total <= maxTotalBytes || keepSet.size <= 1) break;
      keepSet.delete(record);
      total -= bytesOf(record);
    }
  }

  return {
    keep: records.filter(r => keepSet.has(r)),
    remove: records.filter(r => !keepSet.has(r)),
  };
}

export type BackupReminder = { due: boolean; days: number | null; message: string };

/** Promemoria backup completo: dovuto dopo 7 giorni, solo se c'è lavoro. */
export function backupReminder(
  lastFullBackupAt: number | null | undefined,
  now: number,
  hasWork: boolean,
): BackupReminder {
  const last = lastFullBackupAt && Number.isFinite(lastFullBackupAt) && lastFullBackupAt > 0
    ? lastFullBackupAt
    : null;
  const days = last === null ? null : Math.max(0, Math.floor((now - last) / 86_400_000));
  if (!hasWork)
    return { due: false, days, message: 'Niente da salvare per ora: nessun backup urgente.' };
  if (days === null)
    return {
      due: true, days,
      message: 'Non hai ancora fatto un backup completo: fallo ora, così beat e registrazioni sono al sicuro.',
    };
  if (days >= 7)
    return {
      due: true, days,
      message: `L’ultimo backup completo è di ${days} giorni fa: è il momento di rifarlo.`,
    };
  return {
    due: false, days,
    message: days === 0
      ? 'Backup completo fatto oggi: sei a posto.'
      : `Ultimo backup completo ${days} ${days === 1 ? 'giorno' : 'giorni'} fa: sei a posto.`,
  };
}

/* ------------------------------------------------------------------ */
/* Audio condiviso da altre app                                        */
/* ------------------------------------------------------------------ */

export type SharedAudioItem = { id: string; name: string; mime: string; size: number };
export type SharedAudioDestination = 'beat' | 'remix' | 'chiedi';

export const SHARED_AUDIO_MAX_ITEMS = 20;
export const SHARED_AUDIO_MAX_BYTES = 250 * 1024 * 1024;

const AUDIO_EXTENSIONS = new Set([
  'mp3', 'wav', 'wave', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'flac',
  'aif', 'aiff', 'caf', 'amr', 'wma', 'mpga', 'mka',
]);
const MIME_EXTENSION: Record<string, string> = {
  'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav',
  'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/ogg': 'ogg',
  'audio/opus': 'opus', 'audio/flac': 'flac', 'audio/aiff': 'aiff',
};

function sanitizeSharedName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const base = raw.split(/[\\/]/).pop() ?? '';
  return base.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 180);
}

function extensionOf(name: string): string {
  const match = name.toLowerCase().match(/\.([a-z0-9]{2,5})$/);
  return match ? match[1] : '';
}

/**
 * Validazione prudente di un payload "condividi con ZENO": accetta array,
 * oggetto con files/items/attachments o singolo elemento. Massimo 20 file,
 * solo audio (mime audio/* oppure estensione audio con mime assente o
 * generico; un mime non-audio dichiarato viene rifiutato anche se il nome
 * finisce in .mp3), massimo 250 MB ciascuno, nomi senza percorso.
 * La dimensione assente vale 0 e va ricontrollata sul file vero in import.
 */
export function parseSharedAudioPayload(input: unknown): SharedAudioItem[] {
  let list: unknown[] = [];
  if (Array.isArray(input)) list = input;
  else if (input && typeof input === 'object') {
    const obj = input as Record<string, unknown>;
    const nested = [obj.files, obj.items, obj.attachments].find(Array.isArray);
    list = nested ?? [input];
  }

  const out: SharedAudioItem[] = [];
  const seenIds = new Set<string>();
  for (const raw of list) {
    if (out.length >= SHARED_AUDIO_MAX_ITEMS) break;
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const mime = typeof (item.mime ?? item.type ?? item.contentType) === 'string'
      ? String(item.mime ?? item.type ?? item.contentType).toLowerCase().split(';')[0].trim()
      : '';
    let name = sanitizeSharedName(item.name ?? item.fileName ?? item.title);
    if (!name && typeof (item.uri ?? item.url ?? item.path) === 'string') {
      try {
        name = sanitizeSharedName(decodeURIComponent(String(item.uri ?? item.url ?? item.path)));
      } catch {
        name = sanitizeSharedName(item.uri ?? item.url ?? item.path);
      }
    }
    const ext = extensionOf(name);
    const mimeIsAudio = mime.startsWith('audio/');
    const mimeGeneric = mime === '' || mime === 'application/octet-stream';
    if (!mimeIsAudio && !(mimeGeneric && AUDIO_EXTENSIONS.has(ext))) continue;
    if (!name) name = `Audio condiviso.${MIME_EXTENSION[mime] ?? 'mp3'}`;

    const rawSize = item.size ?? item.bytes ?? item.length;
    const size = rawSize === undefined || rawSize === null ? 0 : Number(rawSize);
    if (!Number.isFinite(size) || size < 0 || size > SHARED_AUDIO_MAX_BYTES) continue;

    const rawId = item.id;
    const id = (typeof rawId === 'string' || typeof rawId === 'number') && String(rawId).trim()
      ? String(rawId).trim().slice(0, 200)
      : `shared-${out.length + 1}`;
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    out.push({ id, name, mime: mime || 'audio/*', size: Math.floor(size) });
  }
  return out;
}

const normalizeWords = (name: string) => name
  .toLowerCase()
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/[^a-z0-9]+/g, ' ')
  .trim();

/**
 * Dove mettere un audio condiviso, in modo prudente: nel dubbio 'chiedi'.
 * Remix se il nome dice mix/master/remix/traccia completa o voce+beat;
 * beat se dice beat/instrumental/type beat. Segnali in conflitto (es.
 * "beat mix") → 'chiedi', tranne voce+beat che è chiaramente un remix.
 */
export function sharedAudioDestination(name: string, _mime?: string): SharedAudioDestination {
  const words = ` ${normalizeWords(name ?? '')} `;
  const has = (pattern: RegExp) => pattern.test(words);
  const vocalBeat = (has(/\b(vocal|vocals|voce|voci)\b/) && has(/\bbeat\b/))
    || has(/\bvocal\s*beat\b/);
  if (vocalBeat) return 'remix';
  const remixSignal = has(/\b(remix|mix|mixed|mixing|master|mastered|mastering)\b/)
    || has(/\btraccia completa\b/)
    || has(/\bfull (track|song)\b/);
  const beatSignal = has(/\bbeat\b/)
    || has(/\b(instrumental|strumentale|base musicale)\b/);
  if (remixSignal && beatSignal) return 'chiedi';
  if (remixSignal) return 'remix';
  if (beatSignal) return 'beat';
  return 'chiedi';
}
