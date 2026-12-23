import { uid, type Clip, type Track } from './core';
import type { SongTimeline } from './attacks';

/**
 * Punch-in scelto (2.5): si registra solo la parte/barra scelta.
 * L'originale sotto il punch viene diviso con crossfade sovrapposto
 * (niente click, niente doppia voce che fa guerra) e conservato come
 * clip inattiva di backup: "Ripristina originale" lo rimette intero.
 */
export type PunchRange = { start: number; end: number; label: string };
export const PUNCH_FADE_SEC = 0.04;

export function punchRangeForBar(timeline: SongTimeline, bar: number): PunchRange | undefined {
  const b = timeline.bars.find(x => x.bar === bar);
  if (!b || b.end <= b.start + 0.05) return undefined;
  return { start: b.start, end: b.end, label: `Barra ${bar} · ${b.section}` };
}
export function punchRangeForBars(timeline: SongTimeline, fromBar: number, toBar: number): PunchRange | undefined {
  const a = timeline.bars.find(x => x.bar === Math.min(fromBar, toBar));
  const b = timeline.bars.find(x => x.bar === Math.max(fromBar, toBar));
  if (!a || !b || b.end <= a.start + 0.05) return undefined;
  return { start: a.start, end: b.end, label: `Barre ${a.bar}–${b.bar} · ${a.section}` };
}
export function punchRangeForGroup(timeline: SongTimeline, groupIndex: number): PunchRange | undefined {
  const g = timeline.groups[groupIndex];
  if (!g || g.end <= g.start + 0.05) return undefined;
  return { start: g.start, end: g.end, label: `${g.group.section} · barre ${g.group.startBar}–${g.group.endBar}` };
}

/**
 * Inserisce la take punch nella traccia (mutando la copia di progetto).
 * - Clip attive sovrapposte: divise in sinistra/destra con 40 ms di
 *   crossfade sovrapposto ai bordi; originale intero salvato inattivo
 *   con punchOf = id della take (backup per il ripristino).
 * - Take con fadeIn/fadeOut uguali: somma dei fade ≈ 1 ai giunti.
 * Ritorna quante clip originali sono state sostituite.
 */
export function applyPunchTake(track: Track, take: Clip, range: PunchRange): number {
  const fade = Math.min(PUNCH_FADE_SEC, Math.max(0.005, (range.end - range.start) / 4));
  take.start = range.start;
  take.duration = Math.min(take.duration, range.end - range.start);
  take.fadeIn = fade;
  take.fadeOut = fade;
  take.active = true;
  let replaced = 0;
  const next: Clip[] = [];
  for (const clip of track.clips) {
    const clipEnd = clip.start + clip.duration;
    const overlaps = clip.active !== false && clipEnd > range.start && clip.start < range.end;
    if (!overlaps) { next.push(clip); continue; }
    replaced++;
    // Backup integrale inattivo: è la via di ritorno esatta.
    next.push({
      ...structuredClone(clip), id: uid(), active: false,
      name: `${clip.name} (originale punch)`, punchOf: take.id, punchBackup: true,
    });
    if (clip.start < range.start - 0.01) {
      // Sinistra estesa di `fade` dentro il punch: crossfade vero.
      const dur = range.start + fade - clip.start;
      next.push({
        ...clip, duration: dur, fadeOut: fade,
        fadeIn: Math.min(clip.fadeIn, dur), punchOf: take.id, punchBackup: undefined,
      });
    }
    if (clipEnd > range.end + 0.01) {
      const start = Math.max(clip.start, range.end - fade);
      const dur = clipEnd - start;
      next.push({
        ...clip, id: uid(), start, duration: dur,
        sourceStart: clip.sourceStart + (start - clip.start),
        fadeIn: fade, fadeOut: Math.min(clip.fadeOut, dur),
        punchOf: take.id, punchBackup: undefined,
      });
    }
  }
  next.push(take);
  track.clips = next.sort((a, b) => a.start - b.start);
  return replaced;
}

/**
 * Annulla un punch: via take e pezzi divisi, originale intero riattivo.
 * Ritorna false se non c'è backup (niente da ripristinare).
 */
export function restorePunchOriginal(track: Track, punchClipId: string): boolean {
  const backups = track.clips.filter(c => c.punchOf === punchClipId && c.punchBackup);
  if (!backups.length && !track.clips.some(c => c.id === punchClipId)) return false;
  track.clips = track.clips
    .filter(c => c.id !== punchClipId && !(c.punchOf === punchClipId && !c.punchBackup))
    .map(c => c.punchOf === punchClipId && c.punchBackup
      ? { ...c, active: true, punchOf: undefined, punchBackup: undefined,
          name: c.name.replace(/ \(originale punch\)$/, '') }
      : c)
    .sort((a, b) => a.start - b.start);
  return true;
}

/** Origine leggibile della traccia: generate da ZENO vs registrate. */
export function trackOriginLabel(track: Track): string {
  switch (track.manual?.generatedKind) {
    case 'doppie': return 'Doppie create da ZENO';
    case 'sporche': return 'Sporche create da ZENO';
    case 'armonie': return 'Armonie create da ZENO';
    case 'originale': return 'Originale demo intatto';
    default:
      if (track.kind === 'Doppia') return 'Doppia registrata da te';
      if (track.kind === 'Sporche') return 'Sporche registrate da te';
      if (track.kind === 'Cori') return 'Armonie registrate da te';
      return 'Registrata da te';
  }
}
export const isRecordedTrack = (track: Track) => !track.manual?.generatedKind;
