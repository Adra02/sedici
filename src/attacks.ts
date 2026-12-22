import {
  AlignedBar, AttackAnchor, AttackKind, LyricGroup, ParsedLyrics, Project, TrackKind,
  attackKey, barSeconds, normalizeAttacks,
} from './core';
import type { Pcm } from './audio';

/*
 * Attacchi reali del brano.
 *
 * Il punto centrale: l'inizio del file/beat NON è automaticamente l'inizio
 * della strofa. Beat, prima voce, gruppi/sezioni e singole barre hanno
 * ancore separate. L'analisi locale propone tempi e confidenza; un marker
 * manuale o bloccato non viene mai sovrascritto.
 */

export type TimelineBar = {
  bar: number; section: string; groupIndex: number;
  start: number; end: number; confidence: number;
  origin: AttackAnchor['origin'] | 'derivato'; uncertain: boolean;
};
export type TimelineGroup = {
  group: LyricGroup; start: number; end: number; confidence: number;
  origin: AttackAnchor['origin'] | 'derivato'; uncertain: boolean;
};
export type SongTimeline = {
  bpm: number; barSec: number; beatTime: number; beatConfidence: number;
  voiceTime?: number; voiceConfidence?: number;
  bars: TimelineBar[]; groups: TimelineGroup[]; uncertain: boolean;
};

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const clamp01 = (v: number) => clamp(v, 0, 1);
const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};
const quantile = (xs: number[], q: number) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[clamp(Math.floor(q * (s.length - 1)), 0, s.length - 1)];
};

export function anchorFor(
  attacks: AttackAnchor[], kind: AttackKind, groupIndex?: number, bar?: number,
): AttackAnchor | undefined {
  const key = attackKey({ kind, groupIndex, bar });
  return normalizeAttacks(attacks).find(a => attackKey(a) === key);
}

function explicitGroupStart(
  attacks: AttackAnchor[], group: LyricGroup,
): AttackAnchor | undefined {
  return anchorFor(attacks, 'gruppo', group.index)
    ?? anchorFor(attacks, 'barra', undefined, group.startBar);
}

/**
 * Costruisce la mappa tempo -> barra senza assumere che la prima barra
 * parta col beat. Le ancore esplicite vincono; tra due ancore si interpola
 * in barre, dopo l'ultima si prosegue col BPM. Pause tra gruppi restano
 * pause: in quel tempo non c'è nessuna barra attiva.
 */
export function buildTimeline(
  parsed: ParsedLyrics, bpm: number, attacksInput: AttackAnchor[] | undefined,
  legacyOffset = 0, alignedBars: AlignedBar[] = [],
): SongTimeline {
  const alignedByBar = new Map(alignedBars.filter(b=>b.status!=='da-confermare').map(b=>[b.bar,b]));
  const attacks = normalizeAttacks([
    ...normalizeAttacks(attacksInput, legacyOffset),
    ...[...alignedByBar.values()].map(b=>({
      id:`allineamento-barra-${b.bar}`, kind:'barra' as const, bar:b.bar, groupIndex:b.groupIndex,
      section:b.section, label:`Barra ${b.bar} · ${b.section}`, time:b.start,
      origin:b.status==='confermata'?'manuale' as const:'automatico' as const,
      confidence:b.confidence, locked:b.status==='confermata',
    })),
  ], legacyOffset);
  const barSec = barSeconds(bpm);
  const beat = anchorFor(attacks, 'beat')!;
  const voice = anchorFor(attacks, 'voce');
  const groups = parsed.groups;

  type Known = { index: number; time: number; anchor?: AttackAnchor };
  const known: Known[] = [];
  groups.forEach((g, index) => {
    const anchor = explicitGroupStart(attacks, g);
    if (anchor) known.push({ index, time: anchor.time, anchor });
  });

  const starts: (number | undefined)[] = groups.map(() => undefined);
  const origins: TimelineGroup['origin'][] = groups.map(() => 'derivato');
  const confidences: number[] = groups.map(() => 0.3);

  if (!known.length && groups.length) {
    // Nessuna prova vocale/manuale: posizione provvisoria sul beat, ma
    // dichiarata incerta. Non è un'assunzione silenziosa.
    starts[0] = beat.time;
    origins[0] = 'derivato';
    confidences[0] = Math.min(0.42, beat.confidence * 0.7);
    known.push({ index: 0, time: beat.time });
  }

  for (const k of known) {
    starts[k.index] = k.time;
    if (k.anchor) {
      origins[k.index] = k.anchor.origin;
      confidences[k.index] = k.anchor.confidence;
    }
  }

  // Prima ancora nota: risali all'indietro rispettando le durate dei gruppi.
  if (known.length) {
    const first = known[0];
    for (let i = first.index - 1; i >= 0; i--) {
      starts[i] = Math.max(0, starts[i + 1]! - groups[i].lines.length * barSec);
      confidences[i] = Math.min(0.5, confidences[first.index] * 0.75);
    }
  }
  // Tra ancore note: distribuisci lo spazio in proporzione alle barre.
  // Così una pausa prima del ritornello non trascina le barre precedenti.
  for (let k = 0; k < known.length - 1; k++) {
    const a = known[k]; const b = known[k + 1];
    const barsBetween = groups.slice(a.index, b.index)
      .reduce((n, g) => n + g.lines.length, 0);
    const expected = barsBetween * barSec;
    const actual = Math.max(0, b.time - a.time);
    // Se lo spazio reale è molto più lungo, la pausa sta prima dell'ancora
    // successiva: i gruppi intermedi restano a tempo BPM dall'ancora a.
    // Se è più corto, comprimi proporzionalmente per arrivare all'ancora b.
    const stepBar = actual < expected && barsBetween ? actual / barsBetween : barSec;
    let cursor = a.time;
    for (let i = a.index; i < b.index; i++) {
      if (i > a.index) {
        starts[i] = cursor;
        confidences[i] = Math.min(0.62, Math.min(confidences[a.index], confidences[b.index]) * 0.85);
      }
      cursor += groups[i].lines.length * stepBar;
    }
  }
  // Dopo l'ultima ancora nota: BPM regolare.
  if (known.length) {
    const last = known[known.length - 1];
    let cursor = last.time;
    for (let i = last.index; i < groups.length; i++) {
      if (i > last.index) {
        starts[i] = cursor;
        confidences[i] = Math.min(0.68, confidences[last.index] * (i === last.index + 1 ? 0.92 : 0.8));
      }
      cursor += groups[i].lines.length * barSec;
    }
  }

  const timelineGroups: TimelineGroup[] = groups.map((group, i) => {
    const start = Math.max(0, starts[i] ?? beat.time);
    const nominalEnd = start + group.lines.length * barSec;
    const nextStart = i + 1 < groups.length ? starts[i + 1] : undefined;
    // Fine gruppo: mai oltre l'inizio del successivo; se c'è una pausa,
    // il gruppo finisce alla sua durata nominale e la pausa resta vuota.
    const alignedEnd = Math.max(0, ...group.lines.map(l=>alignedByBar.get(l.barNumber)?.end ?? 0));
    const end = Math.max(start + 0.05, alignedEnd || (nextStart !== undefined ? Math.min(nominalEnd, nextStart) : nominalEnd));
    const confidence = clamp01(confidences[i]);
    return {
      group, start, end, confidence, origin: origins[i],
      uncertain: confidence < 0.55,
    };
  });

  const bars: TimelineBar[] = [];
  for (const tg of timelineGroups) {
    const g = tg.group;
    const explicit = new Map<number, AttackAnchor>();
    for (const line of g.lines) {
      const a = anchorFor(attacks, 'barra', undefined, line.barNumber);
      if (a) explicit.set(line.barNumber, a);
    }
    const barStarts = new Map<number, number>();
    barStarts.set(g.startBar, explicit.get(g.startBar)?.time ?? tg.start);
    for (const [bar, a] of explicit) barStarts.set(bar, a.time);
    // Una barra corretta a mano sposta solo quella barra: le vicine restano
    // sulla griglia del gruppo finché Alessandro non le sposta o sceglie
    // esplicitamente "sposta anche seguenti".
    for (let bi = 0; bi < g.lines.length; bi++) {
      const bar = g.startBar + bi;
      if (!barStarts.has(bar)) barStarts.set(bar, tg.start + bi * barSec);
    }
    g.lines.forEach((line, bi) => {
      const start = Math.max(0, barStarts.get(line.barNumber) ?? tg.start + bi * barSec);
      const nextLine = g.lines[bi + 1];
      const nominalEnd = start + barSec;
      const aligned = alignedByBar.get(line.barNumber);
      const end = aligned ? Math.max(start + 0.03, aligned.end) : Math.max(start + 0.03, Math.min(
        nextLine ? (barStarts.get(nextLine.barNumber) ?? nominalEnd) : tg.end,
        bi === g.lines.length - 1 ? tg.end : nominalEnd + barSec,
      ));
      const anchor = explicit.get(line.barNumber);
      const confidence = aligned ? aligned.confidence : anchor ? anchor.confidence : tg.confidence;
      bars.push({
        bar: line.barNumber, section: g.section, groupIndex: g.index,
        start, end, confidence,
        origin: aligned ? (aligned.status==='confermata'?'manuale':'automatico') : anchor?.origin ?? tg.origin,
        uncertain: confidence < 0.55,
      });
    });
  }
  bars.sort((a, b) => a.bar - b.bar);

  return {
    bpm, barSec, beatTime: beat.time, beatConfidence: beat.confidence,
    voiceTime: voice?.time, voiceConfidence: voice?.confidence,
    bars, groups: timelineGroups,
    uncertain: beat.confidence < 0.55 || timelineGroups.some(g => g.uncertain),
  };
}

export function timelineBarAt(timeline: SongTimeline, time: number): TimelineBar | undefined {
  return timeline.bars.find(b => time >= b.start && time < b.end);
}
export function timelineGroupAt(timeline: SongTimeline, time: number): TimelineGroup | undefined {
  return timeline.groups.find(g => time >= g.start && time < g.end);
}
export function nearestTimelineBar(timeline: SongTimeline, time: number): TimelineBar | undefined {
  if (!timeline.bars.length) return undefined;
  return [...timeline.bars].sort((a, b) =>
    Math.abs((a.start + a.end) / 2 - time) - Math.abs((b.start + b.end) / 2 - time))[0];
}
export function groupTimelineRange(timeline: SongTimeline, groupIndex: number) {
  const g = timeline.groups[groupIndex];
  if (!g) return { start: 0, end: 0, bars: 0 };
  return { start: g.start, end: g.end, bars: g.group.lines.length };
}
export function sectionTimelineRange(timeline: SongTimeline, groupIndex: number) {
  const first = timeline.groups[groupIndex];
  if (!first) return { start: 0, end: 0, bars: 0, label: '' };
  let last = first;
  for (let i = groupIndex + 1; i < timeline.groups.length; i++) {
    if (timeline.groups[i].group.section !== first.group.section) break;
    last = timeline.groups[i];
  }
  return {
    start: first.start, end: last.end,
    bars: last.group.endBar - first.group.startBar + 1,
    label: first.group.section,
  };
}

/** Snap a battiti del beat e confini reali di barra/gruppo. */
export function snapToTimeline(
  time: number, timeline: SongTimeline, division: 'beat' | 'bar' = 'beat',
): number {
  const candidates = new Set<number>();
  const beatSec = 60 / Math.max(1, timeline.bpm);
  const step = division === 'bar' ? timeline.barSec : beatSec;
  const grid = timeline.beatTime + Math.round((time - timeline.beatTime) / step) * step;
  candidates.add(Math.max(0, grid));
  for (const b of timeline.bars) { candidates.add(b.start); candidates.add(b.end); }
  for (const g of timeline.groups) { candidates.add(g.start); candidates.add(g.end); }
  return [...candidates].sort((a, b) => Math.abs(a - time) - Math.abs(b - time))[0] ?? Math.max(0, time);
}

/** Tempi metronomo: fase dal beat, accento sui confini reali di barra. */
export function metronomeTimes(
  timeline: SongTimeline, from: number, to: number,
): { time: number; accent: boolean }[] {
  const beatSec = 60 / Math.max(1, timeline.bpm);
  const out: { time: number; accent: boolean }[] = [];
  const first = Math.ceil((from - timeline.beatTime) / beatSec - 1e-6);
  const barStarts = timeline.bars.map(b => b.start);
  for (let i = first; ; i++) {
    const time = timeline.beatTime + i * beatSec;
    if (time >= to) break;
    if (time < from - 0.001) continue;
    const accent = barStarts.some(s => Math.abs(s - time) < beatSec * 0.34)
      || ((i % 4) + 4) % 4 === 0;
    out.push({ time, accent });
    if (out.length > 20000) break;
  }
  return out;
}

export type AttackTarget =
  | { kind: 'beat' } | { kind: 'voce' }
  | { kind: 'gruppo'; groupIndex: number }
  | { kind: 'barra'; bar: number };

export function targetKey(target: AttackTarget): string {
  return attackKey({
    kind: target.kind,
    groupIndex: target.kind === 'gruppo' ? target.groupIndex : undefined,
    bar: target.kind === 'barra' ? target.bar : undefined,
  });
}

function makeAnchor(
  target: AttackTarget, time: number, origin: AttackAnchor['origin'],
  confidence: number, locked: boolean, parsed?: ParsedLyrics,
  candidates?: number[],
): AttackAnchor {
  const group = target.kind === 'gruppo' ? parsed?.groups[target.groupIndex] : undefined;
  const barGroup = target.kind === 'barra'
    ? parsed?.groups.find(g => target.bar >= g.startBar && target.bar <= g.endBar) : undefined;
  const label = target.kind === 'beat' ? 'Attacco beat / primo 1'
    : target.kind === 'voce' ? 'Prima voce'
      : target.kind === 'gruppo' ? `${group?.section ?? 'Gruppo'} · ${group?.label ?? ''}`.trim()
        : `Barra ${target.bar}${barGroup ? ` · ${barGroup.section}` : ''}`;
  return {
    id: `attacco-${targetKey(target).replace(':', '-')}`,
    kind: target.kind, time: Math.max(0, time), origin,
    confidence: clamp01(confidence), locked,
    groupIndex: target.kind === 'gruppo' ? target.groupIndex : undefined,
    bar: target.kind === 'barra' ? target.bar : undefined,
    section: group?.section ?? barGroup?.section, label, candidates,
  };
}

/**
 * Sposta un attacco a mano. Di default sposta solo quel gruppo/barra;
 * con shiftFollowing materializza e sposta anche i seguenti dello stesso
 * delta, così Alessandro decide esplicitamente.
 */
export function moveAttack(
  attacksInput: AttackAnchor[], parsed: ParsedLyrics, bpm: number,
  target: AttackTarget, time: number, shiftFollowing = false,
): AttackAnchor[] {
  const attacks = normalizeAttacks(attacksInput);
  const timeline = buildTimeline(parsed, bpm, attacks);
  const currentTime = target.kind === 'beat' ? timeline.beatTime
    : target.kind === 'voce' ? (timeline.voiceTime ?? timeline.groups[0]?.start ?? 0)
      : target.kind === 'gruppo' ? (timeline.groups[target.groupIndex]?.start ?? 0)
        : (timeline.bars.find(b => b.bar === target.bar)?.start ?? 0);
  const nextTime = Math.max(0, time);
  const delta = nextTime - currentTime;
  const byKey = new Map(attacks.map(a => [attackKey(a), { ...a }]));
  const setManual = (t: AttackTarget, at: number) => {
    const key = targetKey(t);
    const previous = byKey.get(key);
    byKey.set(key, {
      ...makeAnchor(t, at, 'manuale', 1, true, parsed, previous?.candidates),
      id: previous?.id ?? `attacco-${key.replace(':', '-')}`,
    });
  };
  setManual(target, nextTime);
  if (target.kind === 'beat') {
    // offset legacy resta sincronizzato dal chiamante; qui l'ancora è verità.
  }
  if (shiftFollowing && delta !== 0) {
    if (target.kind === 'beat' || target.kind === 'voce') {
      for (const tg of timeline.groups) {
        const key = `gruppo:${tg.group.index}`;
        if (!byKey.has(key) || byKey.get(key)?.origin !== 'manuale')
          setManual({ kind: 'gruppo', groupIndex: tg.group.index }, Math.max(0, tg.start + delta));
      }
    } else if (target.kind === 'gruppo') {
      for (const tg of timeline.groups.slice(target.groupIndex + 1))
        setManual({ kind: 'gruppo', groupIndex: tg.group.index }, Math.max(0, tg.start + delta));
      for (const a of [...byKey.values()]) {
        if (a.kind === 'barra' && (a.bar ?? 0) > (parsed.groups[target.groupIndex]?.endBar ?? 0)) {
          a.time = Math.max(0, a.time + delta);
          if (a.origin !== 'manuale') { a.origin = 'manuale'; a.confidence = 1; a.locked = true; }
        }
      }
    } else if (target.kind === 'barra') {
      for (const b of timeline.bars.filter(x => x.bar > target.bar))
        setManual({ kind: 'barra', bar: b.bar }, Math.max(0, b.start + delta));
    }
  }
  return normalizeAttacks([...byKey.values()]);
}

export function setAttackLocked(
  attacksInput: AttackAnchor[], parsed: ParsedLyrics, bpm: number,
  target: AttackTarget, locked: boolean,
): AttackAnchor[] {
  const attacks = normalizeAttacks(attacksInput);
  const key = targetKey(target);
  const existing = attacks.find(a => attackKey(a) === key);
  if (existing) {
    return normalizeAttacks(attacks.map(a => attackKey(a) === key
      ? { ...a, locked, origin: locked && a.origin === 'predefinito' ? 'manuale' : a.origin, confidence: locked ? Math.max(a.confidence, 0.9) : a.confidence }
      : a));
  }
  const timeline = buildTimeline(parsed, bpm, attacks);
  const time = target.kind === 'beat' ? timeline.beatTime
    : target.kind === 'voce' ? (timeline.voiceTime ?? timeline.groups[0]?.start ?? 0)
      : target.kind === 'gruppo' ? (timeline.groups[target.groupIndex]?.start ?? 0)
        : (timeline.bars.find(b => b.bar === target.bar)?.start ?? 0);
  return normalizeAttacks([...attacks, makeAnchor(target, time, locked ? 'manuale' : 'predefinito', locked ? 1 : 0.35, locked, parsed)]);
}

/** Rimuove solo l'ancora scelta: l'analisi automatica potrà riproporla. */
export function clearAttack(attacksInput: AttackAnchor[], target: AttackTarget): AttackAnchor[] {
  const key = targetKey(target);
  return normalizeAttacks(normalizeAttacks(attacksInput).filter(a => attackKey(a) !== key));
}

/** Unisce proposte automatiche senza mai toccare manuale/bloccate. */
export function mergeAutomaticAttacks(
  currentInput: AttackAnchor[], proposed: AttackAnchor[],
): AttackAnchor[] {
  const current = normalizeAttacks(currentInput);
  const byKey = new Map(current.map(a => [attackKey(a), a]));
  for (const p of normalizeAttacks(proposed)) {
    const key = attackKey(p);
    const existing = byKey.get(key);
    if (existing && (existing.locked || existing.origin === 'manuale')) continue;
    byKey.set(key, { ...p, origin: 'automatico', locked: false });
  }
  return normalizeAttacks([...byKey.values()]);
}

/* ------------------------------------------------------------------ */
/* Analisi audio locale: onset, beat/drop e voce                       */
/* ------------------------------------------------------------------ */

function mono(pcm: Pcm): Float32Array {
  const chans = pcm.channels.filter(c => c.length);
  if (!chans.length) return new Float32Array(0);
  const n = Math.max(...chans.map(c => c.length));
  const out = new Float32Array(n);
  for (const c of chans) for (let i = 0; i < c.length; i++) out[i] += c[i] / chans.length;
  return out;
}

function fftMagnitudes(frame: Float32Array): Float64Array {
  const n = frame.length;
  const re = new Float64Array(n); const im = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / Math.max(1, n - 1));
    re[i] = frame[i] * w;
  }
  // Bit reversal + FFT iterativa radix-2.
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang); const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cwr = 1; let cwi = 0;
      for (let j = 0; j < len / 2; j++) {
        const ur = re[i + j]; const ui = im[i + j];
        const vr = re[i + j + len / 2] * cwr - im[i + j + len / 2] * cwi;
        const vi = re[i + j + len / 2] * cwi + im[i + j + len / 2] * cwr;
        re[i + j] = ur + vr; im[i + j] = ui + vi;
        re[i + j + len / 2] = ur - vr; im[i + j + len / 2] = ui - vi;
        const nextR = cwr * wr - cwi * wi;
        cwi = cwr * wi + cwi * wr; cwr = nextR;
      }
    }
  }
  const mags = new Float64Array(n / 2);
  for (let i = 0; i < mags.length; i++) mags[i] = Math.hypot(re[i], im[i]) / n;
  return mags;
}

export type AudioFrame = {
  time: number; rms: number; peak: number; flux: number; lowFlux: number;
  centroid: number; zcr: number; periodicity: number; lowRatio: number; highRatio: number;
};

export function audioFrames(pcm: Pcm, hopSec = 0.01): AudioFrame[] {
  const original = mono(pcm); const originalSr = pcm.sampleRate || 44100;
  // Analisi attacchi a 12 kHz: abbastanza per transienti/voce, molto più
  // leggera sul telefono di FFT a 44,1/48 kHz su tutto il brano.
  const sr = Math.min(originalSr, 12000);
  const x = sr === originalSr ? original : (() => {
    const out = new Float32Array(Math.floor(original.length * sr / originalSr));
    const ratio = originalSr / sr;
    for (let i = 0; i < out.length; i++) {
      const pos = i * ratio; const j = Math.floor(pos); const f = pos - j;
      out[i] = original[j] * (1 - f) + (original[j + 1] ?? 0) * f;
    }
    return out;
  })();
  if (!x.length) return [];
  const size = 1024;
  const hop = Math.max(64, Math.round(sr * hopSec));
  const frames: AudioFrame[] = [];
  let previous: Float64Array | undefined;
  for (let start = 0; start < x.length; start += hop) {
    const frame = new Float32Array(size);
    frame.set(x.subarray(start, Math.min(x.length, start + size)));
    let energy = 0; let peak = 0; let crossings = 0;
    for (let i = 0; i < size; i++) {
      energy += frame[i] * frame[i];
      peak = Math.max(peak, Math.abs(frame[i]));
      if (i && Math.sign(frame[i]) !== Math.sign(frame[i - 1])) crossings++;
    }
    const mags = fftMagnitudes(frame);
    let flux = 0; let lowFlux = 0; let total = 0; let weighted = 0;
    let low = 0; let high = 0;
    for (let bin = 1; bin < mags.length; bin++) {
      const hz = (bin * sr) / size;
      const mag = mags[bin];
      total += mag; weighted += mag * hz;
      if (hz < 180) low += mag;
      if (hz > 5500) high += mag;
      if (previous) {
        const rise = Math.max(0, Math.log1p(mag * 80) - Math.log1p(previous[bin] * 80));
        flux += rise;
        if (hz < 220) lowFlux += rise;
      }
    }
    // Periodicità vocale: autocorrelazione normalizzata 70–450 Hz su
    // segnale decimato; respiro/rumore resta basso.
    const dec = Math.max(1, Math.round(sr / 4000));
    const dsr = sr / dec;
    const y: number[] = [];
    for (let i = 0; i < size; i += dec) y.push(frame[i]);
    const mean = y.reduce((a, b) => a + b, 0) / Math.max(1, y.length);
    let periodicity = 0;
    const minLag = Math.max(2, Math.floor(dsr / 450));
    const maxLag = Math.min(y.length - 2, Math.ceil(dsr / 70));
    let norm = 0;
    for (const v of y) norm += (v - mean) ** 2;
    if (norm > 1e-9) {
      for (let lag = minLag; lag <= maxLag; lag++) {
        let sum = 0;
        for (let i = 0; i + lag < y.length; i++) sum += (y[i] - mean) * (y[i + lag] - mean);
        periodicity = Math.max(periodicity, sum / norm);
      }
    }
    frames.push({
      time: start / sr,
      rms: Math.sqrt(energy / size), peak, flux, lowFlux,
      centroid: total ? weighted / total : 0,
      zcr: crossings / size,
      periodicity: clamp01(periodicity),
      lowRatio: total ? low / total : 0,
      highRatio: total ? high / total : 0,
    });
    previous = mags;
    if (start + size >= x.length && frames.length > 1) break;
  }
  return frames;
}

function smooth(values: number[], radius: number): number[] {
  return values.map((_, i) => {
    let sum = 0; let count = 0;
    for (let j = Math.max(0, i - radius); j <= Math.min(values.length - 1, i + radius); j++) {
      sum += values[j]; count++;
    }
    return sum / count;
  });
}

export type BeatAttackAnalysis = {
  time: number; confidence: number; candidates: number[];
  firstSound: number; dropTime: number; phase: number; uncertain: boolean;
  reason: string;
};

/**
 * Trova primo 1/drop distinguendo silenzio, tag/intro quieta, fade-in e
 * pickup. Non usa semplicemente il primo campione non silenzioso.
 */
export function analyzeBeatAttack(pcm: Pcm, bpm: number): BeatAttackAnalysis {
  const frames = audioFrames(pcm, 0.02);
  const duration = (pcm.channels[0]?.length ?? 0) / Math.max(1, pcm.sampleRate);
  if (!frames.length || duration <= 0) {
    return { time: 0, confidence: 0, candidates: [0], firstSound: 0, dropTime: 0, phase: 0, uncertain: true, reason: 'Audio vuoto o non leggibile' };
  }
  const rms = smooth(frames.map(f => f.rms), 2);
  const flux = smooth(frames.map(f => f.flux + f.lowFlux * 1.7), 1);
  const peakRms = quantile(rms, 0.98);
  const noise = Math.min(Math.max(0.0005, quantile(rms, 0.25)), Math.max(0.0005, peakRms * 0.08));
  if (peakRms < 0.004) {
    return { time: 0, confidence: 0.08, candidates: [0], firstSound: 0, dropTime: 0, phase: 0, uncertain: true, reason: 'Beat quasi silenzioso: attacco incerto' };
  }
  const soundThreshold = Math.max(noise * 2.2, peakRms * 0.055);
  const firstSoundIdx = Math.max(0, rms.findIndex(v => v > soundThreshold));
  const firstSound = frames[firstSoundIdx]?.time ?? 0;

  const beatSec = 60 / Math.max(1, bpm);
  const barSec = beatSec * 4;
  const frameAt = (t: number) => clamp(Math.round(t / 0.02), 0, frames.length - 1);
  const meanRms = (from: number, to: number) => {
    const a = frameAt(Math.max(0, from)); const b = frameAt(Math.min(duration, to));
    if (b <= a) return 0;
    let sum = 0;
    for (let i = a; i < b; i++) sum += rms[i];
    return sum / (b - a);
  };
  const maxFluxNear = (t: number, radius = 0.04) => {
    const a = frameAt(t - radius); const b = frameAt(t + radius);
    let best = 0; let bestTime = t;
    for (let i = a; i <= b; i++) if (flux[i] > best) { best = flux[i]; bestTime = frames[i].time; }
    return { value: best, time: bestTime };
  };
  const monoSignal = mono(pcm); const sr = pcm.sampleRate || 44100;
  const refineTransient = (approx: number) => {
    const from = Math.max(0, Math.floor((approx - 0.11) * sr));
    const to = Math.min(monoSignal.length, Math.ceil((approx + 0.11) * sr));
    const win = Math.max(16, Math.round(sr * 0.002));
    let peak = 0;
    for (let i = from; i < to; i += win) {
      let e = 0;
      for (let j = i; j < Math.min(to, i + win); j++) e = Math.max(e, Math.abs(monoSignal[j]));
      peak = Math.max(peak, e);
    }
    if (peak < 0.003) return Math.max(0, approx);
    const threshold = Math.max(0.004, peak * 0.22);
    for (let i = from; i < to; i += win) {
      let e = 0;
      for (let j = i; j < Math.min(to, i + win); j++) e = Math.max(e, Math.abs(monoSignal[j]));
      if (e >= threshold) return i / sr;
    }
    return Math.max(0, approx);
  };

  // Fase: quale offset modulo battito raccoglie più transienti nel brano.
  let bestPhase = firstSound % beatSec; let bestPhaseScore = -Infinity;
  const phaseScores: number[] = [];
  for (let p = 0; p < 100; p++) {
    const phase = (p / 100) * beatSec;
    let score = 0; let count = 0;
    for (let t = phase; t < Math.min(duration, phase + barSec * 24); t += beatSec) {
      const weight = 1 / (1 + count * 0.025);
      score += maxFluxNear(t, 0.03).value * weight;
      count++;
    }
    phaseScores.push(score);
    if (score > bestPhaseScore) { bestPhaseScore = score; bestPhase = phase; }
  }
  // Fase 0,498 s a 120 BPM è in realtà -0,002 s: senza normalizzarla il
  // primo 1 verrebbe classificato come battito precedente e perderebbe.
  if (bestPhase > beatSec / 2) bestPhase -= beatSec;
  const sortedPhase = [...phaseScores].sort((a, b) => b - a);
  const phaseSeparation = sortedPhase[0] > 0
    ? clamp01((sortedPhase[0] - (sortedPhase[8] ?? 0)) / sortedPhase[0]) : 0;

  type Candidate = { time: number; score: number; drop: boolean };
  const candidates: Candidate[] = [];
  const startK = Math.floor((firstSound - bestPhase) / beatSec) - 1;
  const endK = Math.ceil(Math.min(duration, firstSound + barSec * 20) / beatSec);
  for (let k = startK; k <= endK; k++) {
    const rawTime = bestPhase + k * beatSec;
    if (rawTime < -0.16 || rawTime > duration) continue;
    const onset = maxFluxNear(Math.max(0, rawTime), 0.045);
    const time = refineTransient(Math.max(0, rawTime));
    const before = meanRms(time - barSec, time - 0.03);
    const after = meanRms(time, time + barSec);
    const after2 = meanRms(time + barSec, time + barSec * 2);
    const sustained = Math.min(after, Math.max(after2, after * 0.72));
    const jump = sustained / Math.max(0.0015, before);
    const downbeatBonus = ((k % 4) + 4) % 4 === 0 ? 1.22 : 0.82;
    const earlyPenalty = time < firstSound - 0.03 ? 0.15 : 1;
    const latePenalty = 1 / (1 + Math.max(0, time - firstSound - barSec * 2) / (barSec * 7));
    const energyJump = clamp((meanRms(time, time + 0.09) - meanRms(time - 0.12, time - 0.01))
      / Math.max(peakRms, 0.001), 0, 1.4);
    const envPeak = (from: number, to: number) => {
      let peak = 0;
      const a = Math.max(0, Math.floor(from * sr));
      const b = Math.min(monoSignal.length, Math.ceil(to * sr));
      for (let i = a; i < b; i++) peak = Math.max(peak, Math.abs(monoSignal[i]));
      return peak;
    };
    // Transiente reale sulla forma d'onda: il primo kick dopo silenzio non
    // deve perdere contro il secondo solo per il flusso spettrale.
    const transient = clamp(envPeak(time, time + 0.035) - envPeak(time - 0.09, time - 0.004), 0, 1.2);
    const score = (
      Math.min(1.25, Math.log1p(onset.value * 2.4)) * 0.82 + energyJump * 1.05 + transient * 1.55
      + clamp(sustained / Math.max(peakRms, 0.001), 0, 1.25) * 2.1
      + clamp(Math.log2(Math.max(1, jump)), 0, 3.2) * 0.72
    ) * downbeatBonus * earlyPenalty * latePenalty;
    candidates.push({ time, score, drop: jump > 1.55 && sustained > peakRms * 0.34 });
  }
  candidates.sort((a, b) => b.score - a.score);
  const chosen = candidates[0] ?? { time: firstSound, score: 0, drop: false };
  const runner = candidates.find(c => Math.abs(c.time - chosen.time) > beatSec * 0.8);
  const separation = runner && chosen.score > 0
    ? clamp01((chosen.score - runner.score) / chosen.score) : 0.7;
  const sustainedRatio = clamp01(meanRms(chosen.time, chosen.time + barSec) / Math.max(peakRms, 0.001));
  let confidence = clamp01(0.24 + separation * 0.34 + phaseSeparation * 0.2 + sustainedRatio * 0.24);
  // Fade-in lungo o intro molto simile al drop: onestamente incerto.
  const fadeSpan = Math.max(0, chosen.time - firstSound);
  if (fadeSpan > barSec * 1.5 && !chosen.drop) confidence *= 0.72;
  if (chosen.time > barSec * 8 && separation < 0.16) confidence *= 0.78;
  const uniqueCandidates = [...new Set(candidates.slice(0, 10)
    .map(c => Math.round(c.time * 100) / 100))]
    .filter((t, i, all) => all.findIndex(x => Math.abs(x - t) < 0.04) === i)
    .slice(0, 5);
  return {
    time: chosen.time, confidence, candidates: uniqueCandidates,
    firstSound, dropTime: chosen.time, phase: bestPhase,
    uncertain: confidence < 0.55,
    reason: chosen.drop
      ? 'Drop/ingresso pieno riconosciuto dopo silenzio o intro'
      : fadeSpan > barSec ? 'Ingresso graduale o intro: controlla il marker'
        : 'Primo attacco musicale sulla griglia BPM',
  };
}

export type VoicePhrase = {
  start: number; end: number; confidence: number; peakRms: number;
};
export type VoiceAttackAnalysis = {
  time?: number; confidence: number; phrases: VoicePhrase[]; uncertain: boolean;
};

/** Onset vocale sostenuto: respiro e rumore breve non diventano strofa. */
export function analyzeVoicePhrases(pcm: Pcm): VoiceAttackAnalysis {
  const frames = audioFrames(pcm, 0.01);
  if (!frames.length) return { confidence: 0, phrases: [], uncertain: true };
  const rms = smooth(frames.map(f => f.rms), 2);
  const peak = quantile(rms, 0.985);
  const noise = Math.min(Math.max(0.0004, quantile(rms, 0.3)), Math.max(0.0004, peak * 0.07));
  if (peak < 0.006) return { confidence: 0, phrases: [], uncertain: true };
  const threshold = Math.max(noise * 2.4, peak * 0.11);
  const voiced = frames.map((f, i) => {
    const harmonic = f.periodicity > 0.34 || (f.periodicity > 0.24 && f.zcr < 0.16);
    const notBreath = !(f.highRatio > 0.34 && f.periodicity < 0.3 && f.centroid > 4200);
    return rms[i] > threshold && harmonic && notBreath;
  });
  // Chiudi buchi brevi tra sillabe, elimina eventi <180 ms.
  const filled = [...voiced];
  for (let i = 0; i < filled.length; i++) {
    if (filled[i]) continue;
    let j = i;
    while (j < filled.length && !filled[j]) j++;
    if (i > 0 && j < filled.length && j - i <= 14) {
      for (let k = i; k < j; k++) filled[k] = true;
    }
    i = j;
  }
  const segments: { startIdx: number; endIdx: number }[] = [];
  for (let i = 0; i < filled.length; i++) {
    if (!filled[i]) continue;
    let j = i;
    while (j < filled.length && filled[j]) j++;
    if (j - i >= 18) segments.push({ startIdx: i, endIdx: j });
    i = j;
  }
  // Frasi: pause sopra ~0,65 s separano sezioni potenziali.
  const phrases: VoicePhrase[] = [];
  for (const seg of segments) {
    const previous = phrases[phrases.length - 1];
    const start = frames[seg.startIdx].time;
    const end = frames[Math.min(frames.length - 1, seg.endIdx)].time;
    const segPeak = Math.max(...rms.slice(seg.startIdx, seg.endIdx));
    const periodicity = median(frames.slice(seg.startIdx, seg.endIdx).map(f => f.periodicity));
    const confidence = clamp01(0.34 + periodicity * 0.42 + clamp01(segPeak / Math.max(peak, 0.001)) * 0.24);
    if (previous && start - previous.end < 0.65) {
      previous.end = Math.max(previous.end, end);
      previous.peakRms = Math.max(previous.peakRms, segPeak);
      previous.confidence = Math.max(previous.confidence, confidence);
    } else {
      // Raffina all'indietro sul primo rialzo energetico, senza includere
      // un respiro lungo precedente.
      let refined = seg.startIdx;
      const floor = Math.max(noise * 1.5, threshold * 0.42);
      while (refined > 0 && seg.startIdx - refined < 16 && rms[refined - 1] > floor) refined--;
      phrases.push({
        start: frames[refined].time, end, confidence, peakRms: segPeak,
      });
    }
  }
  const first = phrases[0];
  return {
    time: first?.start, confidence: first?.confidence ?? 0,
    phrases, uncertain: !first || first.confidence < 0.55,
  };
}

export type VoiceClipForAttacks = {
  trackKind: TrackKind; clipStart: number; sourceStart: number;
  duration: number; pcm: Pcm; active?: boolean;
};

/**
 * Propone ancore automatiche da beat + voci principali. Le frasi dopo una
 * pausa vengono associate in sequenza a gruppi/sezioni; adlib e sporche
 * isolate non spostano la strofa.
 */
export function proposeAutomaticAttacks(args: {
  project: Project; parsed: ParsedLyrics; beatPcm: Pcm;
  voices: VoiceClipForAttacks[];
}): { anchors: AttackAnchor[]; beat: BeatAttackAnalysis; voice?: VoiceAttackAnalysis; notes: string[] } {
  const { project, parsed } = args;
  const beat = analyzeBeatAttack(args.beatPcm, project.bpm);
  const anchors: AttackAnchor[] = [
    makeAnchor({ kind: 'beat' }, beat.time, 'automatico', beat.confidence, false, parsed, beat.candidates),
  ];
  const notes = [beat.reason];
  const mainVoices = args.voices
    .filter(v => v.active !== false && (v.trackKind === 'Voce principale' || v.trackKind === 'Cori'))
    .sort((a, b) => a.clipStart - b.clipStart);
  const phraseEvents: { time: number; end: number; confidence: number; clipStart: number }[] = [];
  let firstVoice: VoiceAttackAnalysis | undefined;
  for (const voice of mainVoices) {
    // Analizza solo la porzione realmente usata dalla clip.
    const sr = voice.pcm.sampleRate;
    const from = Math.max(0, Math.floor(voice.sourceStart * sr));
    const to = Math.min(voice.pcm.channels[0]?.length ?? 0, Math.ceil((voice.sourceStart + voice.duration) * sr));
    const sliced: Pcm = {
      sampleRate: sr,
      channels: voice.pcm.channels.map(c => c.subarray(from, Math.max(from, to))),
    };
    const analysis = analyzeVoicePhrases(sliced);
    if (!firstVoice && analysis.time !== undefined) firstVoice = analysis;
    for (const phrase of analysis.phrases) {
      phraseEvents.push({
        time: voice.clipStart + phrase.start,
        end: voice.clipStart + phrase.end,
        confidence: phrase.confidence * (voice.trackKind === 'Voce principale' ? 1 : 0.82),
        clipStart: voice.clipStart,
      });
    }
  }
  phraseEvents.sort((a, b) => a.time - b.time);
  // Deduplica la stessa frase presente su più take/clip sovrapposte.
  const events = phraseEvents.filter((e, i) =>
    i === 0 || e.time - phraseEvents[i - 1].time > 0.35);
  if (events.length) {
    anchors.push(makeAnchor(
      { kind: 'voce' }, events[0].time, 'automatico', events[0].confidence, false, parsed,
      events.slice(0, 5).map(e => e.time),
    ));
  } else {
    notes.push('Nessuna voce principale riconoscibile: attacco strofa incerto finché non registri o lo segni a mano');
  }

  if (parsed.groups.length && events.length) {
    const barSec = barSeconds(project.bpm);
    // Prima frase = primo gruppo, anche se arriva dopo 8 barre di intro.
    let groupIndex = 0;
    let expected = events[0].time;
    anchors.push(makeAnchor(
      { kind: 'gruppo', groupIndex }, events[0].time, 'automatico',
      events[0].confidence, false, parsed,
    ));
    expected += parsed.groups[0].lines.length * barSec;
    let previousEnd = events[0].end;
    for (const event of events.slice(1)) {
      if (groupIndex >= parsed.groups.length - 1) break;
      const gap = event.time - previousEnd;
      const late = event.time - expected;
      const newClip = Math.abs(event.clipStart - event.time) < barSec
        && event.time > expected - barSec * 0.35;
      // Nuova sezione se c'è pausa reale, rientro dopo drop o clip che
      // comincia vicino alla nuova sezione attesa. Le frasi interne a una
      // quartina non creano ancore finte.
      if (gap > Math.max(0.65, barSec * 0.28) || late > barSec * 0.55 || newClip) {
        // Se la pausa salta più gruppi, avanza del numero di gruppi che
        // starebbero nel tempo trascorso, senza superare l'ultimo.
        let advance = 1;
        let cursor = expected;
        while (groupIndex + advance < parsed.groups.length - 1
          && event.time > cursor + parsed.groups[groupIndex + advance].lines.length * barSec * 0.72) {
          cursor += parsed.groups[groupIndex + advance].lines.length * barSec;
          advance++;
        }
        groupIndex += advance;
        const confidence = clamp01(event.confidence * (gap > 0.65 || late > barSec * 0.55 ? 0.94 : 0.78));
        anchors.push(makeAnchor(
          { kind: 'gruppo', groupIndex }, event.time, 'automatico',
          confidence, false, parsed,
        ));
        expected = event.time + parsed.groups[groupIndex].lines.length * barSec;
      }
      previousEnd = Math.max(previousEnd, event.end);
    }
  }
  return { anchors, beat, voice: firstVoice, notes };
}
