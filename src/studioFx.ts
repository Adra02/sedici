/**
 * Motore DSP puro di ZENO 2.7 — preset vocali tipo Voloco, catena
 * custom compressore/EQ/echo/riverbero, Auto-Tune forte, auto
 * mix/master. L'editor NON genera doppie/sporche/armonie: le registra
 * Alessandro (generazione solo Demo pronta, tracce materializzate).
 * Regole dai rifiuti di Alessandro: lead asciutta davanti, niente
 * calo/pumping tra sezioni, delay/reverb solo throw nei vuoti,
 * layer udibili ma non coprenti (doppie -7, sporche -6, armonie
 * -7,5 dB), scala incerta = cromatico prudente senza armonie
 * diatoniche, gate anti-drop/mono a pari volume con metriche.
 *
 * Principi (decisioni di Alessandro):
 * - Mix/master (settings.enabled) e Auto-Tune (settings.autotuneEnabled)
 *   sono separati: uno può restare attivo senza l'altro.
 * - L'Auto-Tune NON è imposto ovunque e NON è automaticamente più forte
 *   nel ritornello: corregge nota per nota solo dove è stato acceso
 *   (scope tutto/ritornello/strofe/personalizzato/nessuna, singole barre,
 *   singole tracce). Amount/speed sono quelli scelti da preset/slider,
 *   uguali ovunque è attivo.
 * - Le zone non intonate (consonanti, respiri, rumore, silenzio) e le
 *   zone dove l'Auto-Tune è spento restano identiche all'originale,
 *   con transizioni pulite di ~21 ms ai confini (niente click).
 * - Gli originali non vengono mai modificati: ogni funzione lavora su copie.
 * - Bypass vero: mix/master spenti + Auto-Tune spento = mixPcm grezzo.
 *
 * Nessuna libreria nuova: YIN, TD-PSOLA, FFT/chroma, biquad, gate,
 * de-esser, compressore, saturazione, doubler, delay BPM, riverbero
 * algoritmico, loudness BS.1770 approssimata e limiter lookahead
 * sono implementati qui in TypeScript puro.
 */
import {
  autotuneActiveAt, barSeconds, normalizeStudioSettings, normalizeVocalChain, parseLyrics,
  normalizePluginFx, studioProcessingActive,
  type AttackAnchor, type Clip, type LyricGroup, type Project, type StudioScale,
  type PluginFx, type StudioSettings, type Track, type TrackKind,
} from './core';
import { mixPcm, pcmDuration, type Pcm } from './audio';
import { buildTimeline, nearestTimelineBar, timelineBarAt, type SongTimeline } from './attacks';
import { activeAlignmentBars } from './alignment';
import { activeRmsDb, monoPhaseGate, pcmRmsDb, scaleGate } from './qualityGate';

export type DetectedKey = {
  root: number; scale: StudioScale; label: string; confidence: number;
  source: 'manuale' | 'testo' | 'beat+voce' | 'voce' | 'beat' | 'conservativa';
};
export type StudioAnalysis = {
  key: DetectedKey; notes: number; correctedNotes: number;
  medianCorrectionCents: number; voicedRatio: number;
};
export type RenderProgress = { phase: string; ratio: number };
export type RenderOptions = { signal?: AbortSignal; onProgress?: (p: RenderProgress) => void };

/* ------------------------------------------------------------------ */
/* Utilità di base                                                     */
/* ------------------------------------------------------------------ */

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const clamp01 = (v: number) => clamp(Number.isFinite(v) ? v : 0, 0, 1);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const dbToLin = (db: number) => 10 ** (db / 20);
const linToDb = (v: number) => (v > 0 ? 20 * Math.log10(v) : -Infinity);
const smoothstep = (t: number) => { const x = clamp01(t); return x * x * (3 - 2 * x); };

function median(values: number[]): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export const NOTE_NAMES_IT = ['Do', 'Do#', 'Re', 'Re#', 'Mi', 'Fa', 'Fa#', 'Sol', 'Sol#', 'La', 'La#', 'Si'];
const SCALE_LABEL: Record<StudioScale, string> = {
  minore: 'minore', maggiore: 'maggiore', 'minore-armonica': 'minore armonica',
  'minore-melodica': 'minore melodica', dorica: 'dorica', frigia: 'frigia',
  lidia: 'lidia', misolidia: 'misolidia', locria: 'locria',
  'pentatonica-minore': 'pentatonica minore', 'pentatonica-maggiore': 'pentatonica maggiore',
  blues: 'blues', cromatica: 'cromatica',
};
export const SCALE_STEPS: Record<StudioScale, number[]> = {
  maggiore: [0, 2, 4, 5, 7, 9, 11],
  minore: [0, 2, 3, 5, 7, 8, 10],
  'minore-armonica': [0, 2, 3, 5, 7, 8, 11],
  dorica: [0, 2, 3, 5, 7, 9, 10],
  'minore-melodica': [0, 2, 3, 5, 7, 9, 11],
  frigia: [0, 1, 3, 5, 7, 8, 10],
  lidia: [0, 2, 4, 6, 7, 9, 11],
  misolidia: [0, 2, 4, 5, 7, 9, 10],
  locria: [0, 1, 3, 5, 6, 8, 10],
  'pentatonica-minore': [0, 3, 5, 7, 10],
  'pentatonica-maggiore': [0, 2, 4, 7, 9],
  blues: [0, 3, 5, 6, 7, 10],
  cromatica: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
};
export function keyLabel(root: number, scale: StudioScale): string {
  return `${NOTE_NAMES_IT[((Math.round(root) % 12) + 12) % 12]} ${SCALE_LABEL[scale]}`;
}
const isChorusSection = (section: string) =>
  /^(ritornello|hook|chorus)(\s*\d+)?$/i.test((section ?? '').trim());

/** Nota MIDI più vicina appartenente alla scala della tonalità. */
export function nearestScaleMidi(midi: number, key: { root: number; scale: StudioScale }): number {
  const steps = SCALE_STEPS[key.scale];
  let best = Math.round(midi); let dist = Infinity;
  for (let n = Math.floor(midi) - 3; n <= Math.ceil(midi) + 3; n++) {
    const pc = (((n - key.root) % 12) + 12) % 12;
    if (!steps.includes(pc)) continue;
    const d = Math.abs(n - midi);
    if (d < dist) { dist = d; best = n; }
  }
  return best;
}

const clonePcm = (pcm: Pcm): Pcm => ({
  sampleRate: pcm.sampleRate, channels: pcm.channels.map(c => c.slice()),
});

/** Mono per l'analisi: media dei canali (i canali silenziosi non pesano). */
function monoOf(pcm: Pcm): Float32Array {
  const chans = pcm.channels.filter(c => c.length);
  if (!chans.length) return new Float32Array(0);
  if (chans.length === 1) return chans[0];
  const n = Math.max(...chans.map(c => c.length));
  const out = new Float32Array(n);
  for (const c of chans) for (let i = 0; i < c.length; i++) out[i] += c[i] / chans.length;
  return out;
}

/** Stereo dalla sorgente (mono duplicato), lunghezza esatta in campioni. */
function stereoOf(pcm: Pcm, frames: number): [Float32Array, Float32Array] {
  const l = new Float32Array(frames); const r = new Float32Array(frames);
  const cl = pcm.channels[0]; const cr = pcm.channels[1] ?? cl;
  if (cl) l.set(cl.subarray(0, Math.min(frames, cl.length)));
  if (cr) r.set(cr.subarray(0, Math.min(frames, cr.length)));
  return [l, r];
}

/** Ricampionamento lineare: serve solo se una sorgente ha sample rate diverso dal beat. */
function resamplePcm(pcm: Pcm, targetRate: number): Pcm {
  if (pcm.sampleRate === targetRate || !pcm.channels.length) return pcm;
  const ratio = targetRate / pcm.sampleRate;
  const frames = Math.max(1, Math.round((pcm.channels[0]?.length ?? 0) * ratio));
  const channels = pcm.channels.map(c => {
    const out = new Float32Array(frames);
    for (let i = 0; i < frames; i++) {
      const pos = i / ratio; const j = Math.floor(pos); const f = pos - j;
      out[i] = (c[j] ?? 0) * (1 - f) + (c[j + 1] ?? 0) * f;
    }
    return out;
  });
  return { sampleRate: targetRate, channels };
}

/* ------------------------------------------------------------------ */
/* FFT + chroma per il rilevamento della tonalità                      */
/* ------------------------------------------------------------------ */

/** FFT radix-2 iterativa in place. */
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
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
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k]; const ui = im[i + k];
        const vr = re[i + k + len / 2] * cwr - im[i + k + len / 2] * cwi;
        const vi = re[i + k + len / 2] * cwi + im[i + k + len / 2] * cwr;
        re[i + k] = ur + vr; im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
        const nwr = cwr * wr - cwi * wi; cwi = cwr * wi + cwi * wr; cwr = nwr;
      }
    }
  }
}

/**
 * Profilo cromatico (12 classi di altezza) campionato su tutto il file:
 * al massimo ~220 finestre FFT equispaziate, così anche un beat lungo
 * costa poco. Restituisce null se il segnale è praticamente silenzio.
 */
function chromaOf(pcm: Pcm): Float64Array | null {
  const mono = monoOf(pcm);
  const sr = pcm.sampleRate;
  if (mono.length < 2048 || sr <= 0) return null;
  const size = sr >= 32000 ? 4096 : 2048;
  if (mono.length < size) return null;
  const maxFrames = 220;
  const step = Math.max(size >> 1, Math.floor((mono.length - size) / maxFrames));
  const chroma = new Float64Array(12);
  const re = new Float64Array(size); const im = new Float64Array(size);
  let total = 0;
  for (let start = 0; start + size <= mono.length; start += step) {
    let energy = 0;
    for (let i = 0; i < size; i++) {
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (size - 1));
      re[i] = mono[start + i] * w; im[i] = 0;
      energy += mono[start + i] * mono[start + i];
    }
    if (energy / size < 1e-7) continue; // finestra quasi silenziosa
    fft(re, im);
    for (let bin = 1; bin < size / 2; bin++) {
      const freq = (bin * sr) / size;
      if (freq < 55 || freq > 5000) continue;
      const mag = Math.hypot(re[bin], im[bin]);
      if (mag <= 0) continue;
      // sqrt comprime la dinamica; le fondamentali basse/medie pesano di più
      // delle armoniche acute, che altrimenti sporcano il profilo.
      const weight = Math.sqrt(mag) * (freq < 120 ? 0.75 : freq > 3000 ? 0.45 : 1);
      const midi = 69 + 12 * Math.log2(freq / 440);
      const pc = ((Math.round(midi) % 12) + 12) % 12;
      chroma[pc] += weight; total += weight;
    }
  }
  if (total <= 0) return null;
  for (let i = 0; i < 12; i++) chroma[i] /= total;
  return chroma;
}

// Profili di Krumhansl–Schmuckler (maggiore / minore naturale).
const PROFILE_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const PROFILE_MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function correlation(a: Float64Array, b: number[], shift: number): number {
  const n = 12;
  let ma = 0; let mb = 0;
  for (let i = 0; i < n; i++) { ma += a[i]; mb += b[(i - shift + 12) % 12]; }
  ma /= n; mb /= n;
  let num = 0; let da = 0; let db = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i] - ma; const y = b[(i - shift + 12) % 12] - mb;
    num += x * y; da += x * x; db += y * y;
  }
  return da > 0 && db > 0 ? num / Math.sqrt(da * db) : 0;
}

/* ------------------------------------------------------------------ */
/* Tonalità da testo (italiano / inglese)                              */
/* ------------------------------------------------------------------ */

const IT_ROOTS: Record<string, number> = { do: 0, re: 2, mi: 4, fa: 5, sol: 7, la: 9, si: 11 };
const EN_ROOTS: Record<string, number> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };

/**
 * Legge una tonalità scritta: "La minore", "A minor", "F#m", "Do# maggiore",
 * "Si bemolle maggiore", "Fa diesis minore", "Bb major", "Re dorica", ecc.
 * Restituisce null se il testo non contiene una tonalità riconoscibile
 * (niente invenzioni da parole comuni come "la canzone").
 */
export function parseKeyText(text: string): DetectedKey | null {
  if (!text || !text.trim()) return null;
  const norm = text.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/♯/g, '#').replace(/♭/g, 'b').replace(/♮/g, '')
    .replace(/\s+diesis\b/g, '#').replace(/\s+bemolle\b/g, 'b')
    .replace(/\bdiesis\b/g, '#').replace(/\bbemolle\b/g, 'b');

  const scaleOf = (around: string, suffixMinor: boolean): { scale: StudioScale; explicit: boolean } => {
    if (/minore\s+armonica|harmonic\s+minor|min\s*arm/.test(around)) return { scale: 'minore-armonica', explicit: true };
    if (/dorica|dorian|dorico/.test(around)) return { scale: 'dorica', explicit: true };
    if (/cromatica|chromatic/.test(around)) return { scale: 'cromatica', explicit: true };
    if (/\bminore\b|\bminor\b|\bmin\b/.test(around) || suffixMinor) return { scale: 'minore', explicit: true };
    if (/\bmaggiore\b|\bmajor\b|\bmaj\b/.test(around)) return { scale: 'maggiore', explicit: true };
    return { scale: 'maggiore', explicit: false }; // "La" / "A" da soli = maggiore (convenzione)
  };

  type Candidate = { root: number; index: number; score: number; suffixMinor: boolean };
  const candidates: Candidate[] = [];
  const wordCount = norm.trim().split(/\s+/).length;

  const consider = (root: number, index: number, end: number, accidental: boolean, suffixMinor: boolean) => {
    const after = norm.slice(end, end + 24);
    const before = norm.slice(Math.max(0, index - 24), index);
    let score = 0;
    if (/\b(minore|maggiore|minor|major|min|maj|dorica|dorian|cromatica|chromatic|armonica|harmonic)\b/.test(after)) score += 4;
    if (accidental) score += 2;
    if (suffixMinor) score += 3;
    if (/(tonalita|key|in)\s*$/.test(before.trimEnd() + ' ') || /\b(tonalita|key)\b/.test(before)) score += 2;
    if (wordCount <= 3) score += 2;
    candidates.push({ root: ((root % 12) + 12) % 12, index, score, suffixMinor });
  };

  // Nomi italiani: do re mi fa sol la si (+ # / b anche attaccati).
  for (const m of norm.matchAll(/\b(do|re|mi|fa|sol|la|si)(#|b)?(?=$|[^a-z])/g)) {
    const acc = m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0;
    consider(IT_ROOTS[m[1]] + acc, m.index, m.index + m[0].length, !!m[2], false);
  }
  // Nomi inglesi: lettera A–G. In minuscolo serve un indizio (accidentale,
  // suffisso m/min/maj o parola di scala), altrimenti "a" è una preposizione.
  for (const m of text.matchAll(/\b([A-Ga-g])(#|b|♯|♭)?(min|maj|m)?(?=$|[^A-Za-z])/g)) {
    const letter = m[1]; const accRaw = m[2];
    const acc = accRaw === '#' || accRaw === '♯' ? 1 : accRaw ? -1 : 0;
    const suffix = (m[3] ?? '').toLowerCase();
    const after = norm.slice(m.index + m[0].length, m.index + m[0].length + 16);
    const scaleAfter = /^\s*(minor|major|min|maj|minore|maggiore)\b/.test(after);
    const uppercase = letter === letter.toUpperCase();
    if (!uppercase && !accRaw && !suffix && !scaleAfter) continue;
    // Evita di rileggere come inglese l'iniziale di un nome italiano già visto.
    if (candidates.some(c => Math.abs(c.index - m.index) <= 1)) continue;
    consider(EN_ROOTS[letter.toLowerCase()] + acc, m.index, m.index + m[0].length, !!accRaw, suffix === 'm' || suffix === 'min');
  }

  if (!candidates.length) return null;
  candidates.sort((a, b) => b.score - a.score || a.index - b.index);
  const best = candidates[0];
  // In una frase lunga senza alcun indizio ("la canzone è bella") non è una tonalità.
  if (best.score < 2) return null;
  const around = norm.slice(Math.max(0, best.index - 8), best.index + 32);
  const { scale, explicit } = scaleOf(around, best.suffixMinor);
  return {
    root: best.root, scale, label: keyLabel(best.root, scale),
    confidence: explicit ? 0.96 : 0.8, source: 'testo',
  };
}

/**
 * Tonalità effettiva: manuale (settings) vince sempre; poi il testo valido;
 * poi analisi cromatica beat+voce con profili Krumhansl; se l'analisi è
 * incerta o manca audio, scelta conservativa dichiarata come tale.
 */
export function detectKey(args: {
  beat?: Pcm; voices?: Pcm[]; keyText?: string; settings: StudioSettings;
}): DetectedKey {
  const settings = normalizeStudioSettings(args.settings);
  if (settings.keyMode === 'manuale') {
    return {
      root: settings.root, scale: settings.scale,
      label: keyLabel(settings.root, settings.scale), confidence: 1, source: 'manuale',
    };
  }
  const fromText = args.keyText ? parseKeyText(args.keyText) : null;
  if (fromText) return fromText;

  const beatChroma = args.beat ? chromaOf(args.beat) : null;
  const voiceChromas = (args.voices ?? []).map(chromaOf).filter((c): c is Float64Array => !!c);
  const conservative = (confidence: number): DetectedKey => ({
    root: settings.root, scale: settings.scale,
    label: keyLabel(settings.root, settings.scale),
    confidence, source: 'conservativa',
  });
  if (!beatChroma && !voiceChromas.length) return conservative(0.2);

  // Il beat detta l'armonia (peso pieno), la voce conferma (peso 0.7 totale).
  const combined = new Float64Array(12);
  if (beatChroma) for (let i = 0; i < 12; i++) combined[i] += beatChroma[i];
  if (voiceChromas.length) {
    for (const c of voiceChromas)
      for (let i = 0; i < 12; i++) combined[i] += (0.7 * c[i]) / voiceChromas.length;
  }
  const scored: { root: number; scale: StudioScale; corr: number }[] = [];
  for (let root = 0; root < 12; root++) {
    scored.push({ root, scale: 'maggiore', corr: correlation(combined, PROFILE_MAJOR, root) });
    scored.push({ root, scale: 'minore', corr: correlation(combined, PROFILE_MINOR, root) });
  }
  scored.sort((a, b) => b.corr - a.corr);
  const best = scored[0]; const second = scored[1];
  const margin = best.corr - second.corr;
  let confidence = clamp(0.3 + 0.5 * Math.max(0, best.corr) + 1.2 * margin, 0.05, 0.92);
  // Beat e voce devono raccontare la stessa tonalità: se i loro chroma
  // scelgono radici diverse (classico: 808 sulla quinta, voce sulla
  // tonica) la scala NON è verificata, anche se il chroma unito sembra
  // convinto. Penalità forte → scaleGate la tratta da incerta.
  if (beatChroma && voiceChromas.length) {
    const bestOf = (c: Float64Array) => {
      let root = 0; let score = -Infinity;
      for (let r = 0; r < 12; r++) {
        const s = Math.max(correlation(c, PROFILE_MAJOR, r), correlation(c, PROFILE_MINOR, r));
        if (s > score) { score = s; root = r; }
      }
      return root;
    };
    const voiceChroma = new Float64Array(12);
    for (const c of voiceChromas) for (let i = 0; i < 12; i++) voiceChroma[i] += c[i] / voiceChromas.length;
    const beatRoot = bestOf(beatChroma); const voiceRoot = bestOf(voiceChroma);
    const rootGap = Math.min((beatRoot - voiceRoot + 12) % 12, (voiceRoot - beatRoot + 12) % 12);
    if (rootGap > 0 && rootGap !== 3) confidence *= 0.62; // 3 = relativa magg/min, tollerata
    else if (rootGap === 3) confidence *= 0.85;
  }
  if (best.corr < 0.3 || confidence < 0.45) return conservative(Math.min(confidence, 0.4));
  return {
    root: best.root, scale: best.scale, label: keyLabel(best.root, best.scale),
    confidence,
    source: beatChroma && voiceChromas.length ? 'beat+voce' : beatChroma ? 'beat' : 'voce',
  };
}

/* ------------------------------------------------------------------ */
/* Analisi dell'intonazione (YIN)                                      */
/* ------------------------------------------------------------------ */

export type PitchTrack = {
  hop: number; frequency: Float32Array; confidence: Float32Array; rms: Float32Array;
};

/** Decimazione con FIR sinc finestrato (anti-alias vero, non media grezza). */
function decimate(x: Float32Array, factor: number): Float32Array {
  if (factor <= 1) return x.slice();
  const out = new Float32Array(Math.ceil(x.length / factor));
  const taps = 16 * factor + 1; const center = (taps - 1) / 2;
  const fc = 0.45 / factor;
  const coef = new Float64Array(taps); let sum = 0;
  for (let i = 0; i < taps; i++) {
    const t = i - center;
    const sinc = t === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * t) / (Math.PI * t);
    coef[i] = sinc * (0.5 + 0.5 * Math.cos((Math.PI * t) / center));
    sum += coef[i];
  }
  for (let i = 0; i < taps; i++) coef[i] /= sum;
  for (let i = 0; i < out.length; i++) {
    const at = i * factor - center;
    let acc = 0;
    for (let k = 0; k < taps; k++) {
      const idx = at + k;
      if (idx >= 0 && idx < x.length) acc += coef[k] * x[idx];
    }
    out[i] = acc;
  }
  return out;
}

/**
 * Traccia di intonazione ogni 10 ms con YIN (differenza cumulativa
 * normalizzata) su segnale decimato a ~14 kHz: range 65–900 Hz,
 * confidenza dalla periodicità, RMS per frame, correzione mediana e
 * degli errori di ottava. Consonanti, respiri, rumore e silenzio
 * ottengono confidenza bassa e frequenza 0: non vengono mai corretti.
 */
export function analyzePitchTrack(mono: Float32Array, sampleRate: number): PitchTrack {
  const hop = Math.max(1, Math.round(sampleRate * 0.01));
  const frames = Math.max(0, Math.ceil(mono.length / hop));
  const frequency = new Float32Array(frames);
  const confidence = new Float32Array(frames);
  const rms = new Float32Array(frames);
  if (!frames || sampleRate <= 0) return { hop, frequency, confidence, rms };

  const factor = Math.max(1, Math.round(sampleRate / 14000));
  const y = decimate(mono, factor);
  const dsr = sampleRate / factor;
  // Highpass 2 poli ~150 Hz SOLO per l'analisi: nelle demo vere il
  // 50-68% dell'energia sta sotto i 120 Hz (808/kick/bleed nello stem
  // voce). Senza, YIN insegue il basso e corregge la voce sulla nota
  // del beat. La voce cantata/rap sta sopra: il filtro non la tocca.
  {
    const a = Math.exp(-2 * Math.PI * 150 / dsr);
    let prevIn = 0; let prevOut = 0; let prevIn2 = 0; let prevOut2 = 0;
    for (let i = 0; i < y.length; i++) {
      const hp = a * (prevOut + y[i] - prevIn); prevIn = y[i]; prevOut = hp;
      const hp2 = a * (prevOut2 + hp - prevIn2); prevIn2 = hp; prevOut2 = hp2;
      y[i] = hp2;
    }
  }
  // Livello attivo di riferimento: la confidenza si giudica rispetto
  // alla voce presente nel file, non a una soglia assoluta. Uno stem
  // separato debole (-35 dB RMS) è voce vera, non "segnale debolissimo".
  const hopDs0 = hop / factor;
  const levelWindows: number[] = [];
  for (let f = 0; f < frames; f += 5) {
    const c = Math.round(f * hopDs0); const half = Math.round(dsr * 0.025);
    let e = 0; let n = 0;
    for (let i = Math.max(0, c - half); i < Math.min(y.length, c + half); i++) { e += y[i] * y[i]; n++; }
    if (n) levelWindows.push(Math.sqrt(e / n));
  }
  levelWindows.sort((x, z) => x - z);
  const activeLevel = levelWindows.length
    ? levelWindows[Math.min(levelWindows.length - 1, Math.floor(levelWindows.length * 0.85))] : 0;
  const noiseLevel = levelWindows.length
    ? levelWindows[Math.floor(levelWindows.length * 0.15)] : 0;
  const hopDs = hop / factor;
  const W = dsr >= 13000 ? 512 : dsr >= 9000 ? 384 : 256;
  const minTau = Math.max(2, Math.floor(dsr / 900));
  const maxTau = Math.ceil(dsr / 65);
  if (y.length < W + maxTau + 2) return { hop, frequency, confidence, rms };
  const cmnd = new Float64Array(maxTau + 2);

  for (let f = 0; f < frames; f++) {
    const center = f * hopDs;
    // RMS locale (finestra ~30 ms) per distinguere voce, respiri e silenzio.
    const rHalf = Math.round(dsr * 0.015);
    const r0 = clamp(Math.round(center) - rHalf, 0, y.length - 1);
    const r1 = clamp(Math.round(center) + rHalf, r0 + 1, y.length);
    let e = 0;
    for (let i = r0; i < r1; i++) e += y[i] * y[i];
    const frameRms = Math.sqrt(e / (r1 - r0));
    rms[f] = frameRms;
    // Silenzio vero o molto sotto il livello attivo del file: niente nota.
    if (frameRms < 0.00025 || (activeLevel > 0 && frameRms < activeLevel * 0.035)) continue;

    const start = clamp(Math.round(center - W / 2), 0, y.length - W - maxTau - 2);
    cmnd[0] = 1;
    let running = 0;
    for (let tau = 1; tau <= maxTau + 1; tau++) {
      let d = 0;
      for (let i = 0; i < W; i++) {
        const diff = y[start + i] - y[start + i + tau];
        d += diff * diff;
      }
      running += d;
      cmnd[tau] = running > 0 ? (d * tau) / running : 1;
    }
    // Primo minimo sotto soglia (YIN), altrimenti minimo globale.
    let tau = -1;
    for (let t = minTau; t <= maxTau; t++) {
      if (cmnd[t] < 0.13) {
        tau = t;
        while (tau < maxTau && cmnd[tau + 1] < cmnd[tau]) tau++;
        break;
      }
    }
    let globalMin = Infinity; let globalTau = minTau;
    for (let t = minTau; t <= maxTau; t++)
      if (cmnd[t] < globalMin) { globalMin = cmnd[t]; globalTau = t; }
    if (tau < 0) tau = globalTau;
    // Anti-ottava-sopra, prudente: in un segnale periodico pulito anche
    // 2*tau è un minimo profondo, quindi si raddoppia SOLO se il minimo
    // a tau è mediocre e quello a 2*tau è molto più profondo (caso
    // fondamentale debole / seconda armonica dominante).
    while (tau * 2 <= maxTau && cmnd[tau] > 0.05
      && cmnd[tau * 2] < 0.12 && cmnd[tau * 2] < cmnd[tau] * 0.55) tau *= 2;
    const depth = cmnd[tau];
    let conf = clamp(1 - depth, 0, 1);
    // Fiducia dal rapporto col livello attivo/noise del file, non dal
    // livello assoluto: stem debole ma pulito = confidenza piena;
    // frame vicino al noise floor = consonante/respiro, poca fiducia.
    // Solo se il file ha davvero pause (noise << attivo): in un file
    // tutto voce il percentile basso È voce, non rumore.
    if (activeLevel > 0 && noiseLevel < activeLevel * 0.35) {
      const snr = frameRms / Math.max(noiseLevel, 1e-6);
      conf *= clamp(0.35 + 0.65 * clamp(Math.log2(Math.max(snr, 1)) / 3, 0, 1), 0.35, 1);
    }
    if (activeLevel > 0) conf *= clamp(frameRms / (activeLevel * 0.22), 0.45, 1);
    confidence[f] = conf;
    if (conf < 0.5 || depth > 0.45) continue; // non intonato: frequenza 0
    const a = cmnd[tau - 1]; const b = cmnd[tau]; const c = cmnd[tau + 1];
    const den = a - 2 * b + c;
    const shift = den !== 0 ? clamp((a - c) / (2 * den), -1, 1) : 0;
    frequency[f] = dsr / (tau + shift);
  }

  // Correzione errori di ottava + spike isolati rispetto ai vicini intonati.
  const logF = Array.from(frequency, f => (f > 0 ? Math.log2(f) : NaN));
  for (let f = 0; f < frames; f++) {
    if (!frequency[f]) continue;
    const neigh: number[] = [];
    for (let k = -2; k <= 2; k++) {
      if (k === 0) continue;
      const v = logF[f + k];
      if (v !== undefined && Number.isFinite(v)) neigh.push(v);
    }
    if (neigh.length < 2) continue;
    const med = median(neigh);
    let lf = logF[f];
    if (lf - med > 0.85 && Math.abs(lf - 1 - med) < Math.abs(lf - med)) lf -= 1;
    else if (med - lf > 0.85 && Math.abs(lf + 1 - med) < Math.abs(lf - med)) lf += 1;
    else if (Math.abs(lf - med) > 0.16 && Math.max(...neigh) - Math.min(...neigh) < 0.06) lf = med;
    frequency[f] = 2 ** lf;
  }
  return { hop, frequency, confidence, rms };
}

/* ------------------------------------------------------------------ */
/* Segmentazione nota per nota                                         */
/* ------------------------------------------------------------------ */

export type NoteSegment = {
  start: number; end: number; medianMidi: number; targetMidi: number; confidence: number;
};

/**
 * Raggruppa i frame intonati in note: un cambio di altezza sostenuto
 * (>0,8 semitoni per almeno 30 ms) apre una nota nuova, i micro-gap
 * (≤30 ms) non spezzano, le note spurie brevissime vengono scartate o
 * fuse. Ogni nota ha il suo target nella scala della tonalità.
 */
export function segmentNotes(
  track: PitchTrack, sampleRate: number, key: DetectedKey,
): NoteSegment[] {
  const { hop, frequency, confidence } = track;
  const hopSec = hop / sampleRate;
  const voiced = (f: number) => frequency[f] > 0 && confidence[f] >= 0.6;
  const midiAt = (f: number) => 69 + 12 * Math.log2(frequency[f] / 440);

  // Tratti intonati con micro-gap ammessi.
  type Raw = { from: number; to: number }; // frame inclusivi intonati
  const runs: Raw[] = [];
  let f = 0;
  while (f < frequency.length) {
    if (!voiced(f)) { f++; continue; }
    let last = f; let gap = 0;
    for (let g = f + 1; g < frequency.length; g++) {
      if (voiced(g)) { last = g; gap = 0; }
      else if (++gap > 3) break;
    }
    runs.push({ from: f, to: last });
    f = last + 1;
  }

  // Spezzamento sui cambi di nota sostenuti.
  const pieces: Raw[] = [];
  for (const run of runs) {
    let start = run.from;
    let candidateStart = -1; let candidateCount = 0;
    const values: number[] = [];
    for (let g = run.from; g <= run.to; g++) {
      if (!voiced(g)) continue;
      const m = midiAt(g);
      if (values.length >= 3) {
        const med = median(values.slice(-24));
        const jump = Math.abs(m - med);
        if (jump > 0.8) {
          if (candidateCount === 0) candidateStart = g;
          // Rap veloce: sillabe da 60-100 ms sono note vere. Un salto
          // netto (>1,4 semitoni) basta confermarlo 20 ms; un salto
          // piccolo chiede 30 ms per non spezzare il vibrato.
          if (++candidateCount >= (jump > 1.4 ? 2 : 3)) {
            pieces.push({ from: start, to: candidateStart - 1 });
            start = candidateStart;
            values.length = 0;
            candidateCount = 0;
            // Ricostruisci i valori della nuova nota dai frame candidati.
            for (let k = start; k < g; k++) if (voiced(k)) values.push(midiAt(k));
          }
        } else candidateCount = 0;
      }
      values.push(m);
    }
    pieces.push({ from: start, to: run.to });
  }

  const toSegment = (p: Raw): NoteSegment | null => {
    const midis: number[] = []; let conf = 0;
    for (let g = p.from; g <= p.to; g++) if (voiced(g)) { midis.push(midiAt(g)); conf += confidence[g]; }
    if (!midis.length) return null;
    const med = median(midis);
    return {
      start: p.from * hopSec, end: (p.to + 1) * hopSec,
      medianMidi: med, targetMidi: nearestScaleMidi(med, key),
      confidence: conf / midis.length,
    };
  };

  let segments = pieces.map(toSegment).filter((s): s is NoteSegment => !!s);
  // Note brevissime: fuse col vicino se stessa altezza, altrimenti scartate.
  segments = segments.filter((s, i) => {
    if (s.end - s.start >= 0.05) return true;
    const prev = segments[i - 1]; const next = segments[i + 1];
    const near = [prev, next].some(o => o && Math.abs(o.medianMidi - s.medianMidi) < 0.7);
    // Nota breve ma con pitch molto sicuro: è una sillaba rap, non un
    // errore di tracking. Si corregge con cap ridotto (vedi autotune).
    return (near || s.confidence >= 0.82) && s.end - s.start >= 0.03;
  });
  // Fusione di note adiacenti con stesso target e altezza simile.
  const merged: NoteSegment[] = [];
  for (const s of segments) {
    const prev = merged[merged.length - 1];
    if (prev && s.start - prev.end <= 0.04 && s.targetMidi === prev.targetMidi
      && Math.abs(s.medianMidi - prev.medianMidi) < 0.45) {
      const wPrev = prev.end - prev.start; const wS = s.end - s.start;
      prev.medianMidi = (prev.medianMidi * wPrev + s.medianMidi * wS) / (wPrev + wS);
      prev.confidence = (prev.confidence * wPrev + s.confidence * wS) / (wPrev + wS);
      prev.end = s.end;
    } else merged.push({ ...s });
  }
  return merged;
}

/* ------------------------------------------------------------------ */
/* Auto-Tune TD-PSOLA nota per nota                                    */
/* ------------------------------------------------------------------ */

/**
 * Correzione dell'intonazione con TD-PSOLA sincrono al periodo:
 * stessi pitch mark per tutti i canali (stereo coerente), grani originali
 * lunghi due periodi (formanti preservate il più possibile), curva di
 * attacco/ritorno musicale governata da speed, vibrato ridotto in
 * proporzione a speed ma non cancellato a speed basse.
 *
 * `autotuneAt(time, section)` decide dove correggere: fuori dalle zone
 * attive (e nelle zone non intonate) i campioni restano identici, con
 * transizione a campana di ~21 ms ai confini per evitare click.
 * Amount/speed sono identici in strofa e ritornello: nessun boost
 * automatico, la scelta è di chi canta/produce.
 */
const pitchCache = new WeakMap<Pcm, { mono: Float32Array; track: PitchTrack }>();
const pitchKeyCache = new Map<string,{mono:Float32Array;track:PitchTrack}>();
const markCache = new Map<string, number[]>();
export function autotunePcm(pcm: Pcm, args: {
  key: DetectedKey; amount: number; speed: number;
  sectionAt?: (time: number) => string;
  autotuneAt?: (time: number, section: string) => boolean;
  amountAt?: (time: number, section: string) => number;
  speedAt?: (time: number, section: string) => number;
  trackKind?: TrackKind; harmonySteps?: number; pitchCacheKey?: string;
}): { pcm: Pcm; analysis: Omit<StudioAnalysis, 'key'> } {
  const amount = clamp01(args.amount);
  const speed = clamp01(args.speed);
  const sr = pcm.sampleRate;
  const frames = pcm.channels[0]?.length ?? 0;
  if (amount <= 0 || !frames) return { pcm: clonePcm(pcm), analysis: { notes: 0, correctedNotes: 0, medianCorrectionCents: 0, voicedRatio: 0 } };
  let cachedPitch = pitchCache.get(pcm) ?? (args.pitchCacheKey ? pitchKeyCache.get(args.pitchCacheKey) : undefined);
  if (!cachedPitch) { const mono = monoOf(pcm); cachedPitch = { mono, track: analyzePitchTrack(mono, sr) }; pitchCache.set(pcm, cachedPitch);
    if (args.pitchCacheKey) { pitchKeyCache.set(args.pitchCacheKey, cachedPitch);
      while (pitchKeyCache.size > 6) pitchKeyCache.delete(pitchKeyCache.keys().next().value!); } }
  const { mono, track } = cachedPitch;
  const segments = segmentNotes(track, sr, args.key);
  const hopSec = track.hop / sr;
  const totalFrames = track.frequency.length;
  let voicedFrames = 0;
  for (let f = 0; f < totalFrames; f++)
    if (track.frequency[f] > 0 && track.confidence[f] >= 0.6) voicedFrames++;
  const voicedRatio = totalFrames ? voicedFrames / totalFrames : 0;

  const activeAt = (time: number) => {
    if (!args.autotuneAt) return true;
    return args.autotuneAt(time, args.sectionAt?.(time) ?? '');
  };

  // Correzione desiderata e maschera per frame.
  const desired = new Float32Array(totalFrames);
  const maskFrame = new Float32Array(totalFrames);
  // Retune forte: a speed 1 il vibrato viene appiattito quasi tutto
  // (effetto tune duro), a speed bassa resta musicale.
  const flatten = 0.15 + 0.85 * speed;
  let correctedNotes = 0;
  const correctionsCents: number[] = [];
  for (const seg of segments) {
    const f0 = Math.max(0, Math.floor(seg.start / hopSec));
    const f1 = Math.min(totalFrames - 1, Math.ceil(seg.end / hopSec) - 1);
    let activeCount = 0; let count = 0;
    for (let f = f0; f <= f1; f++) {
      count++;
      if (activeAt((f + 0.5) * hopSec)) activeCount++;
    }
    // Una nota può stare a cavallo tra barra scelta e non scelta: se una
    // parte reale viene corretta, la metrica deve dirlo.
    const partlyActive = count > 0 && activeCount >= Math.min(10, count) && activeCount / count >= 0.15;
    if (amount > 0 && partlyActive && Math.abs(seg.targetMidi - seg.medianMidi) >= 0.07) {
      correctedNotes++;
      correctionsCents.push(Math.abs(seg.targetMidi - seg.medianMidi) * amount * 100);
    }
    // Espressione centrata sulla nota: la media dell'expr nel segmento
    // viene tolta, così la correzione media è esattamente base
    // (amount vero, niente overshoot da frame di attacco/YIN sbilanciati).
    const segFrames: { f: number; base: number; expr: number; cap: number }[] = [];
    for (let f = f0; f <= f1; f++) {
      if (amount <= 0 || !activeAt((f + 0.5) * hopSec)) continue;
      if (!(track.frequency[f] > 0 && track.confidence[f] >= 0.55)) continue;
      const frameMidi = 69 + 12 * Math.log2(track.frequency[f] / 440);
      let harmonyTarget = seg.targetMidi;
      if (args.harmonySteps) {
        const steps = SCALE_STEPS[args.key.scale];
        const pc = ((Math.round(seg.targetMidi) - args.key.root) % 12 + 12) % 12;
        let degree = steps.indexOf(pc);
        if (degree < 0) degree = steps.reduce((best, step, i) => Math.abs(step - pc) < Math.abs(steps[best] - pc) ? i : best, 0);
        const moved = degree + args.harmonySteps;
        harmonyTarget = seg.targetMidi - steps[degree] + steps[((moved % steps.length) + steps.length) % steps.length]
          + 12 * Math.floor(moved / steps.length);
      }
      const localAmount = clamp01(args.amountAt?.((f + 0.5) * hopSec, args.sectionAt?.((f + 0.5) * hopSec) ?? '') ?? amount);
      const base = (harmonyTarget - seg.medianMidi) * localAmount;
      const expr = (seg.medianMidi - frameMidi) * localAmount * flatten;
      // Cap per nota: una sillaba breve o incerta non va trascinata di
      // 1-2 semitoni (warble/robot). Nota lunga e sicura: correzione
      // forte piena, come chiesto. Le armonie restano libere.
      const segDur = seg.end - seg.start;
      const cap = args.harmonySteps ? 12
        : segDur < 0.07 || seg.confidence < 0.68 ? 0.65 + 0.55 * speed
        : segDur < 0.13 ? 1.1 + 0.7 * speed : 2 + 0.5 * speed;
      segFrames.push({ f, base, expr, cap });
    }
    const exprMean = segFrames.length
      ? segFrames.reduce((sum, x) => sum + x.expr, 0) / segFrames.length : 0;
    // Expr smussata avanti/indietro (~18 ms): il jitter YIN frame-frame
    // non deve accendere la maschera su una nota già intonata né far
    // tremare la correzione; il vibrato vero (5-6 Hz) resta.
    const rawDesired = segFrames.map(({ base, expr, cap }) =>
      clamp(base + (expr - exprMean), -cap, cap));
    const alpha = 1 - Math.exp(-hopSec / 0.018);
    for (let i = 1; i < rawDesired.length; i++)
      rawDesired[i] = rawDesired[i - 1] + alpha * (rawDesired[i] - rawDesired[i - 1]);
    for (let i = rawDesired.length - 2; i >= 0; i--)
      rawDesired[i] = rawDesired[i + 1] + alpha * (rawDesired[i] - rawDesired[i + 1]);
    segFrames.forEach(({ f }, i) => {
      desired[f] = rawDesired[i];
      // Nota già intonata: maschera spenta, campioni identici.
      // Resintetizzare col PSOLA una nota giusta la rende solo più
      // vuota/faseggiante — e rende sicuro ri-passare sui layer.
      maskFrame[f] = Math.abs(desired[f]) > lerp(0.035, 0.02, speed) ? 1 : 0;
    });
    // Protezione attacco: i primi ~20 ms di nota (consonante + onset
    // vocale) restano in gran parte dry; la correzione entra subito
    // dopo. Senza, il PSOLA spalma il transiente e le parole si
    // impastano. Le armonie non hanno consonanti da proteggere.
    if (!args.harmonySteps) {
      const protect = 1 - 0.7 * speed; // tune duro: protezione attacco minima
      if (maskFrame[f0] > 0) maskFrame[f0] = Math.min(maskFrame[f0], 1 - 0.7 * protect);
      if (f0 + 1 <= f1 && maskFrame[f0 + 1] > 0) maskFrame[f0 + 1] = Math.min(maskFrame[f0 + 1], 1 - 0.25 * protect);
    }
  }
  const analysis: Omit<StudioAnalysis, 'key'> = {
    notes: segments.length, correctedNotes,
    medianCorrectionCents: correctionsCents.length ? median(correctionsCents) : 0,
    voicedRatio,
  };
  if (amount <= 0 || !frames || !maskFrame.some(v => v > 0))
    return { pcm: clonePcm(pcm), analysis };

  // Hold nei micro-gap: tra sillabe (consonanti 30-120 ms) la correzione
  // NON deve decadere a zero e ri-attaccare a ogni vocale: è il wobble
  // "autotune che fa schifo". Si tiene l'ultimo valore e si transita
  // nota→nota; decade solo in pause vere (>150 ms senza maschera).
  const held = new Float32Array(desired);
  {
    let lastMasked = -1; let lastValue = 0;
    for (let f = 0; f < totalFrames; f++) {
      if (maskFrame[f] > 0) { lastMasked = f; lastValue = desired[f]; }
      else if (lastMasked >= 0 && f - lastMasked <= 15) held[f] = lastValue;
    }
    // Anche prima della prima nota di un tratto: niente attacco da zero
    // a metà parola se il gap precedente è breve.
    let nextMasked = -1; let nextValue = 0;
    for (let f = totalFrames - 1; f >= 0; f--) {
      if (maskFrame[f] > 0) { nextMasked = f; nextValue = desired[f]; }
      else if (nextMasked >= 0 && nextMasked - f <= 15 && held[f] === 0) held[f] = nextValue;
    }
  }
  // Curva musicale: attacco esponenziale (speed), ritorno morbido a zero
  // solo fuori dai tratti tenuti.
  // Retune: speed 1 = ~4 ms (istantaneo, tune duro), 0,9 = ~7 ms,
  // 0,68 = ~20 ms, 0,32 = ~70 ms naturale.
  const tauFor = (sp: number) => 0.18 * (0.004 / 0.18) ** clamp01(sp);
  const correction = new Float32Array(totalFrames);
  let c = 0;
  for (let f = 0; f < totalFrames; f++) {
    const sp = args.speedAt?.((f + 0.5) * hopSec, args.sectionAt?.((f + 0.5) * hopSec) ?? '') ?? speed;
    // Salto nota→nota netto: transizione più rapida del tau generico,
    // altrimenti la prima metà della nota nuova è ancora sulla vecchia.
    const jump = Math.abs(held[f] - c);
    const tau = held[f] !== 0
      ? Math.min(tauFor(sp), jump > 0.6 ? 0.014 : jump > 0.3 ? 0.022 : 1)
      : 0.09;
    const alpha = 1 - Math.exp(-hopSec / tau);
    c += (held[f] - c) * alpha;
    correction[f] = c;
  }

  // Maschera per campione: interpolazione + blur finito ~21 ms.
  // Oltre ~10,5 ms dal confine la maschera è esattamente 0 (campioni identici).
  const mask = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    const pos = i / track.hop - 0.5;
    const f0 = clamp(Math.floor(pos), 0, totalFrames - 1);
    const f1 = Math.min(totalFrames - 1, f0 + 1);
    const frac = clamp01(pos - f0);
    mask[i] = maskFrame[f0] * (1 - frac) + maskFrame[f1] * frac;
  }
  const radius = Math.max(1, Math.round(sr * 0.0105));
  const prefix = new Float32Array(frames + 1);
  for (let i = 0; i < frames; i++) prefix[i + 1] = prefix[i] + mask[i];
  for (let i = 0; i < frames; i++) {
    const a = Math.max(0, i - radius); const b = Math.min(frames, i + radius + 1);
    mask[i] = smoothstep((prefix[b] - prefix[a]) / (b - a));
  }

  const correctionAt = (sample: number) => {
    const pos = sample / track.hop - 0.5;
    const f0 = clamp(Math.floor(pos), 0, totalFrames - 1);
    const f1 = Math.min(totalFrames - 1, f0 + 1);
    return lerp(correction[f0], correction[f1], clamp01(pos - f0));
  };
  // Frequenza riempita: nei micro-gap usa la mediana della nota.
  const filledFreq = new Float32Array(totalFrames);
  for (const seg of segments) {
    const f0 = Math.max(0, Math.floor(seg.start / hopSec));
    const f1 = Math.min(totalFrames - 1, Math.ceil(seg.end / hopSec) - 1);
    const segFreq = 440 * 2 ** ((seg.medianMidi - 69) / 12);
    for (let f = f0; f <= f1; f++)
      filledFreq[f] = track.frequency[f] > 0 ? track.frequency[f] : segFreq;
  }
  const periodAt = (sample: number) => {
    const f = clamp(Math.round(sample / track.hop), 0, totalFrames - 1);
    const freq = filledFreq[f] || 220;
    return clamp(sr / freq, sr / 1000, sr / 55);
  };

  const out = clonePcm(pcm);
  const monoEnergy = new Float64Array(frames + 1);
  for (let i = 0; i < frames; i++) monoEnergy[i + 1] = monoEnergy[i] + mono[i] * mono[i];
  // Tratti da sintetizzare: dove la maschera è > 0 (note attive + transizioni).
  let i = 0;
  while (i < frames) {
    if (mask[i] <= 0) { i++; continue; }
    let j = i;
    while (j < frames && mask[j] > 0) j++;
    const runStart = i; const runEnd = j;

    // Pitch mark sincroni, raffinati per correlazione normalizzata sul mono.
    // Posizione ideale CUMULATIVA: ancorare ogni mark al precedente
    // intero accumulava deriva (mark ogni 48 invece di 48,46 campioni
    // = nota corretta ~17 cent calante). L'ideale avanza in float.
    const markKey = args.pitchCacheKey
      ? `${args.pitchCacheKey}:${args.key.root}:${args.key.scale}:${args.trackKind ?? ''}:${runStart}:${runEnd}` : '';
    const cachedMarks = markKey ? markCache.get(markKey) : undefined;
    const marks: number[] = cachedMarks ? [...cachedMarks] : [runStart];
    let ideal = runStart;
    for (; !cachedMarks;) {
      const prev = marks[marks.length - 1];
      const period = periodAt(Math.round(ideal));
      ideal += period;
      const expected = ideal;
      if (expected >= runEnd) break;
      const search = Math.round(period * 0.28);
      const half = Math.min(Math.round(period / 2), 256);
      const refEnergy = monoEnergy[Math.min(frames, prev + half)] - monoEnergy[Math.max(0, prev - half)];
      let best = Math.round(expected); let bestScore = -Infinity;
      for (let cand = Math.round(expected) - search; cand <= Math.round(expected) + search; cand++) {
        if (cand <= prev + period * 0.45 || cand >= frames) continue;
        let dot = 0;
        const energy = monoEnergy[Math.min(frames, cand + half)] - monoEnergy[Math.max(0, cand - half)];
        for (let k = -half; k < half; k++) dot += (mono[prev + k] ?? 0) * (mono[cand + k] ?? 0);
        const score = dot / Math.sqrt(refEnergy * energy + 1e-12);
        if (score > bestScore) { bestScore = score; best = cand; }
      }
      marks.push(best);
      if (marks.length > frames) break;
    }
    if (markKey && !cachedMarks) { markCache.set(markKey, [...marks]);
      while (markCache.size > 24) markCache.delete(markCache.keys().next().value!); }

    // Sintesi OLA: grani originali di due periodi, stessi mark per i canali.
    const wet = out.channels.map(() => new Float32Array(runEnd - runStart));
    const weight = new Float32Array(runEnd - runStart);
    let markIdx = 0;
    for (let pos = runStart; pos < runEnd;) {
      const period = periodAt(pos);
      const ratio = 2 ** (correctionAt(pos) / 12);
      while (markIdx + 1 < marks.length
        && Math.abs(marks[markIdx + 1] - pos) <= Math.abs(marks[markIdx] - pos)) markIdx++;
      const mark = marks[markIdx];
      const radiusGrain = Math.round(period);
      const center = Math.round(pos);
      for (let n = -radiusGrain; n < radiusGrain; n++) {
        const p = center + n - runStart;
        if (p < 0 || p >= wet[0].length) continue;
        const w = 0.5 + 0.5 * Math.cos((Math.PI * n) / radiusGrain);
        weight[p] += w;
        for (let ch = 0; ch < wet.length; ch++)
          wet[ch][p] += w * (pcm.channels[ch]?.[mark + n] ?? 0);
      }
      pos += Math.max(sr / 1400, period / ratio);
    }
    // Compensazione di livello del PSOLA (anti-drop): l'OLA con grani
    // non perfettamente in fase perde o guadagna energia a seconda del
    // rapporto di pitch. Si pareggia l'RMS wet/dry su finestre ~25 ms
    // con gain lento e limitato (±~3 dB): la nota corretta resta allo
    // stesso volume della nota originale, sezione per sezione.
    const wetGain = new Float32Array(weight.length).fill(1);
    {
      const win = Math.max(64, Math.round(sr * 0.025));
      const gains: number[] = [];
      for (let a = 0; a < weight.length; a += win) {
        let dryE = 0; let wetE = 0;
        for (let p = a; p < Math.min(weight.length, a + win); p++) {
          if (weight[p] < 0.12) continue;
          for (let ch = 0; ch < wet.length; ch++) {
            const d = pcm.channels[ch][runStart + p];
            const w = wet[ch][p] / weight[p];
            dryE += d * d; wetE += w * w;
          }
        }
        gains.push(dryE > 1e-9 && wetE > 1e-9
          ? clamp(Math.sqrt(dryE / wetE), 0.72, 1.42) : 1);
      }
      for (let p = 0; p < weight.length; p++) {
        const pos = p / win - 0.5;
        const g0 = clamp(Math.floor(pos), 0, gains.length - 1);
        const g1 = Math.min(gains.length - 1, g0 + 1);
        wetGain[p] = lerp(gains[g0] ?? 1, gains[g1] ?? 1, clamp01(pos - g0));
      }
    }
    for (let p = 0; p < weight.length; p++) {
      const m = mask[runStart + p];
      if (m <= 0 || weight[p] < 0.12) continue;
      for (let ch = 0; ch < out.channels.length; ch++) {
        const dry = pcm.channels[ch][runStart + p];
        out.channels[ch][runStart + p] = dry * (1 - m) + (wet[ch][p] / weight[p]) * wetGain[p] * m;
      }
    }
    i = j;
  }
  return { pcm: out, analysis };
}

/* ------------------------------------------------------------------ */
/* Parametri della catena per tipo di traccia / sezione                */
/* ------------------------------------------------------------------ */

export type SpectralAnalysis = {
  rmsDb: number; peakDb: number; lowRatio: number; mudRatio: number;
  sibilanceRatio: number; presenceRatio: number; airRatio: number;
};

/**
 * Parametri dettagliati e deterministici della catena voce.
 * Il tipo di traccia decide il carattere (principale davanti, doppie
 * larghe e indietro, sporche/adlib con più spazio, cori larghi);
 * la sezione modula solo lo spazio del mix (mai l'Auto-Tune, che è
 * separato e deciso dall'utente). mixMaster scala l'intensità della
 * correzione, space scala delay/riverbero/doubler. L'analisi spettrale,
 * se presente, adatta EQ/de-esser/gain alla registrazione reale.
 */
export function trackChainParams(
  kind: TrackKind, section: string, settings: StudioSettings,
  analysis?: SpectralAnalysis,
): Record<string, number> {
  const s = normalizeStudioSettings(settings);
  const mix = s.mixMaster; const space = s.space;
  const chorus = isChorusSection(section);
  const presetBoost = s.preset === 'trap' ? 1.15 : s.preset === 'naturale' ? 0.8 : 1;

  type Base = Record<string, number>;
  const bases: Record<TrackKind, Base> = {
    // Lead asciutta e davanti: quasi niente doubler/delay/reverb
    // continui (i valori delay/reverb qui sono livelli di THROW, aperti
    // solo nei vuoti — vedi processVoiceClip). EQ contenuta: presenza
    // + aria + saturazione + master sommati rendevano la voce aspra.
    'Voce principale': {
      gateThresholdDb: -42, gateRangeDb: 12, highpassHz: 75, lowShelfDb: -0.8,
      mudCutDb: -2, presenceDb: 1.8, airDb: 1.2, deesserAmount: 0.35,
      compThresholdDb: -18, compRatio: 2.6, compMakeupDb: 2.2, saturation: 0.07,
      doublerMix: 0.025, width: 0.2, delayMix: 0.3, delayFeedback: 0.32,
      reverbMix: 0.2, reverbDecaySec: 1.1, gainDb: 0,
    },
    Doppia: {
      gateThresholdDb: -40, gateRangeDb: 14, highpassHz: 150, lowShelfDb: -2,
      mudCutDb: -3, presenceDb: 0.8, airDb: 0.8, deesserAmount: 0.35,
      compThresholdDb: -19, compRatio: 3, compMakeupDb: 2, saturation: 0.05,
      doublerMix: 0.16, width: 0.66, delayMix: 0.05, delayFeedback: 0.2,
      reverbMix: 0.07, reverbDecaySec: 1.2, gainDb: -7,
    },
    Sporche: {
      gateThresholdDb: -38, gateRangeDb: 14, highpassHz: 220, lowShelfDb: -2.5,
      mudCutDb: -2, presenceDb: 2.2, airDb: 1.6, deesserAmount: 0.4,
      compThresholdDb: -17, compRatio: 3.5, compMakeupDb: 2.2, saturation: 0.12,
      doublerMix: 0.04, width: 0.62, delayMix: 0.2, delayFeedback: 0.34,
      reverbMix: 0.14, reverbDecaySec: 1.4, gainDb: -6,
    },
    Adlib: {
      gateThresholdDb: -38, gateRangeDb: 14, highpassHz: 140, lowShelfDb: -3,
      mudCutDb: -2, presenceDb: 2, airDb: 1.8, deesserAmount: 0.38,
      compThresholdDb: -17, compRatio: 3, compMakeupDb: 2, saturation: 0.09,
      doublerMix: 0.09, width: 0.6, delayMix: 0.34, delayFeedback: 0.36,
      reverbMix: 0.23, reverbDecaySec: 1.7, gainDb: -5,
    },
    Cori: {
      gateThresholdDb: -40, gateRangeDb: 12, highpassHz: 120, lowShelfDb: -2,
      mudCutDb: -3, presenceDb: 1.1, airDb: 1.6, deesserAmount: 0.36,
      compThresholdDb: -20, compRatio: 3.5, compMakeupDb: 2, saturation: 0.04,
      doublerMix: 0.2, width: 0.76, delayMix: 0.06, delayFeedback: 0.2,
      reverbMix: 0.11, reverbDecaySec: 1.6, gainDb: -7.5,
    },
    'Altra voce': {
      gateThresholdDb: -41, gateRangeDb: 13, highpassHz: 95, lowShelfDb: -1.5,
      mudCutDb: -2.5, presenceDb: 1.5, airDb: 1.2, deesserAmount: 0.36,
      compThresholdDb: -18, compRatio: 2.6, compMakeupDb: 2, saturation: 0.06,
      doublerMix: 0.12, width: 0.45, delayMix: 0.09, delayFeedback: 0.26,
      reverbMix: 0.11, reverbDecaySec: 1.7, gainDb: -2,
    },
  };
  const b = { ...bases[kind] };
  const sectionSpace = chorus ? 1.3 : /^(intro|outro)/i.test(section) ? 0.8 : 1;

  const p: Record<string, number> = {
    gateThresholdDb: b.gateThresholdDb,
    gateRangeDb: b.gateRangeDb * (0.35 + 0.65 * mix),
    gateAttackMs: 2, gateReleaseMs: 130, gateHoldMs: 80,
    highpassHz: b.highpassHz,
    lowShelfDb: b.lowShelfDb * mix, lowShelfHz: 180,
    mudCutDb: b.mudCutDb * mix, mudFreqHz: 320, mudQ: 1.1,
    presenceDb: b.presenceDb * mix * presetBoost + (chorus ? 0.3 : 0),
    presenceFreqHz: 3800, presenceQ: 0.9,
    airDb: b.airDb * mix, airFreqHz: 11000,
    deesserAmount: clamp01(b.deesserAmount * (0.4 + 0.6 * mix) * presetBoost),
    deesserFreqHz: 6200,
    compThresholdDb: b.compThresholdDb,
    compRatio: 1 + (b.compRatio * presetBoost - 1) * (0.3 + 0.7 * mix),
    // Attacco 10 ms: lascia passare il transiente della consonante;
    // release 190 ms: niente respiro/pumping tra sillabe.
    compAttackMs: kind === 'Voce principale' ? 10 : 12,
    compReleaseMs: 190, compKneeDb: 8,
    compMaxGrDb: kind === 'Voce principale' ? 6 : 7,
    compMakeupDb: b.compMakeupDb * mix,
    saturation: clamp01(b.saturation * (0.3 + 0.7 * mix) * presetBoost),
    doublerMix: clamp01(b.doublerMix * (0.25 + 1.1 * space) * (chorus ? 1.35 : 1)),
    doublerDelayMs: kind === 'Cori' ? 17 : kind === 'Doppia' ? 14 : 11,
    doublerDetuneCents: kind === 'Cori' ? 7 : 6,
    width: clamp01(b.width * (0.5 + 0.7 * space)),
    delayMix: clamp01(b.delayMix * (0.15 + 1.5 * space) * sectionSpace),
    delayFeedback: clamp(b.delayFeedback * (0.6 + 0.7 * space), 0, 0.62),
    delayDivisionBeats: 0.75, // ottavo puntato sul BPM del progetto
    delayLowpassHz: 4200, delayHighpassHz: 380,
    reverbMix: clamp01(b.reverbMix * (0.15 + 1.5 * space) * sectionSpace),
    reverbDecaySec: b.reverbDecaySec * (0.7 + 0.6 * space),
    reverbPredelayMs: kind === 'Voce principale' ? 32 : 24,
    reverbDamping: 0.45,
    gainDb: b.gainDb + (chorus && (kind === 'Voce principale' || kind === 'Cori') ? 0.5 : 0),
  };

  if (analysis) {
    // Adattamento alla registrazione reale, sempre entro limiti musicali.
    if (analysis.lowRatio > 0.32) {
      p.highpassHz = Math.min(150, p.highpassHz + (analysis.lowRatio - 0.32) * 160);
      p.lowShelfDb -= Math.min(3, (analysis.lowRatio - 0.32) * 8) * mix;
    }
    if (analysis.mudRatio > 0.3)
      p.mudCutDb -= Math.min(3.5, (analysis.mudRatio - 0.3) * 9) * mix;
    if (analysis.sibilanceRatio > 0.16)
      p.deesserAmount = clamp01(p.deesserAmount + (analysis.sibilanceRatio - 0.16) * 1.6);
    if (analysis.presenceRatio < 0.08) p.presenceDb += 0.8 * mix;
    else if (analysis.presenceRatio > 0.3) p.presenceDb -= 1.4 * mix;
    if (analysis.airRatio < 0.02) p.airDb += 0.6 * mix;
    else if (analysis.airRatio > 0.14) p.airDb -= 1.2 * mix;
    // Niente recupero gain da RMS grezzo qui: il gain staging vero è
    // sul livello attivo in processVoiceClip (target per tipo traccia).
    if (analysis.peakDb > -3) p.compThresholdDb -= 2;
  }
  for (const k of Object.keys(p)) p[k] = Math.round(p[k] * 1000) / 1000;
  return p;
}

/** Analisi spettrale a bande per adattare la catena alla registrazione. */
function spectralAnalysis(mono: Float32Array, sr: number): SpectralAnalysis {
  let peak = 0; let sumSq = 0;
  for (const v of mono) { peak = Math.max(peak, Math.abs(v)); sumSq += v * v; }
  const rmsDb = mono.length ? linToDb(Math.sqrt(sumSq / mono.length)) : -Infinity;
  const bands = { low: 0, mud: 0, presence: 0, sibilance: 0, air: 0, total: 0 };
  const size = sr >= 32000 ? 4096 : 2048;
  if (mono.length >= size) {
    const re = new Float64Array(size); const im = new Float64Array(size);
    const step = Math.max(size >> 1, Math.floor((mono.length - size) / 60));
    for (let start = 0; start + size <= mono.length; start += step) {
      for (let i = 0; i < size; i++) {
        re[i] = mono[start + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (size - 1)));
        im[i] = 0;
      }
      fft(re, im);
      for (let bin = 1; bin < size / 2; bin++) {
        const freq = (bin * sr) / size;
        if (freq < 40) continue;
        const power = re[bin] * re[bin] + im[bin] * im[bin];
        bands.total += power;
        if (freq < 140) bands.low += power;
        else if (freq < 550) bands.mud += power;
        else if (freq >= 2000 && freq < 5500) bands.presence += power;
        else if (freq >= 5500 && freq < 10000) bands.sibilance += power;
        else if (freq >= 10000) bands.air += power;
      }
    }
  }
  const ratio = (v: number) => (bands.total > 0 ? v / bands.total : 0);
  return {
    rmsDb, peakDb: linToDb(peak),
    lowRatio: ratio(bands.low), mudRatio: ratio(bands.mud),
    sibilanceRatio: ratio(bands.sibilance), presenceRatio: ratio(bands.presence),
    airRatio: ratio(bands.air),
  };
}

/* ------------------------------------------------------------------ */
/* Biquad e processori della catena voce                               */
/* ------------------------------------------------------------------ */

type Biquad = { b0: number; b1: number; b2: number; a1: number; a2: number };
function biquadCoeffs(
  type: 'highpass' | 'lowpass' | 'peaking' | 'lowshelf' | 'highshelf',
  sr: number, freq: number, q: number, gainDb = 0,
): Biquad {
  const f = clamp(freq, 10, sr * 0.45);
  const w = (2 * Math.PI * f) / sr;
  const cos = Math.cos(w); const sin = Math.sin(w);
  const alpha = sin / (2 * q);
  const A = 10 ** (gainDb / 40);
  let b0 = 0; let b1 = 0; let b2 = 0; let a0 = 1; let a1 = 0; let a2 = 0;
  switch (type) {
    case 'highpass':
      b0 = (1 + cos) / 2; b1 = -(1 + cos); b2 = (1 + cos) / 2;
      a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha; break;
    case 'lowpass':
      b0 = (1 - cos) / 2; b1 = 1 - cos; b2 = (1 - cos) / 2;
      a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha; break;
    case 'peaking':
      b0 = 1 + alpha * A; b1 = -2 * cos; b2 = 1 - alpha * A;
      a0 = 1 + alpha / A; a1 = -2 * cos; a2 = 1 - alpha / A; break;
    case 'lowshelf': {
      const t = 2 * Math.sqrt(A) * alpha;
      b0 = A * ((A + 1) - (A - 1) * cos + t);
      b1 = 2 * A * ((A - 1) - (A + 1) * cos);
      b2 = A * ((A + 1) - (A - 1) * cos - t);
      a0 = (A + 1) + (A - 1) * cos + t;
      a1 = -2 * ((A - 1) + (A + 1) * cos);
      a2 = (A + 1) + (A - 1) * cos - t; break;
    }
    case 'highshelf': {
      const t = 2 * Math.sqrt(A) * alpha;
      b0 = A * ((A + 1) + (A - 1) * cos + t);
      b1 = -2 * A * ((A - 1) + (A + 1) * cos);
      b2 = A * ((A + 1) + (A - 1) * cos - t);
      a0 = (A + 1) - (A - 1) * cos + t;
      a1 = 2 * ((A - 1) - (A + 1) * cos);
      a2 = (A + 1) - (A - 1) * cos - t; break;
    }
  }
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}
function runBiquad(x: Float32Array, c: Biquad): void {
  let x1 = 0; let x2 = 0; let y1 = 0; let y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = c.b0 * x[i] + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = v; x[i] = v;
  }
}
const envCoef = (ms: number, sr: number) => Math.exp(-1 / Math.max(1, (ms / 1000) * sr));

/** Gate stereo collegato con isteresi, hold e lookahead di 5 ms. */
function applyGate(ch: [Float32Array, Float32Array], sr: number, p: Record<string, number>): void {
  const n = ch[0].length;
  const open = dbToLin(p.gateThresholdDb);
  const floor = dbToLin(-p.gateRangeDb);
  const look = Math.round(sr * 0.005);
  const holdSamples = Math.round((p.gateHoldMs / 1000) * sr);
  const att = envCoef(p.gateAttackMs, sr);
  const rel = envCoef(p.gateReleaseMs, sr);
  const decay = envCoef(12, sr);
  let env = 0; let gain = floor; let hold = 0; let isOpen = false;
  for (let i = 0; i < n; i++) {
    const ahead = Math.min(n - 1, i + look);
    const peak = Math.max(Math.abs(ch[0][ahead]), Math.abs(ch[1][ahead]));
    env = Math.max(peak, env * decay);
    if (env > open) { isOpen = true; hold = holdSamples; }
    else if (isOpen && env > open / 2) hold = holdSamples; // isteresi 6 dB
    else if (hold > 0) hold--;
    else isOpen = false;
    const target = isOpen ? 1 : floor;
    gain = target + (target > gain ? att : rel) * (gain - target);
    ch[0][i] *= gain; ch[1][i] *= gain;
  }
}

/** De-esser a banda alta collegato: riduce solo l'energia sibilante. */
function applyDeesser(ch: [Float32Array, Float32Array], sr: number, p: Record<string, number>): void {
  if (p.deesserAmount <= 0.01) return;
  const hi: [Float32Array, Float32Array] = [ch[0].slice(), ch[1].slice()];
  const coeff = biquadCoeffs('highpass', sr, p.deesserFreqHz, 0.707);
  for (const c of hi) { runBiquad(c, coeff); runBiquad(c, coeff); }
  const decay = envCoef(14, sr); const att = envCoef(1.5, sr); const rel = envCoef(70, sr);
  let full = 0; let top = 0; let gain = 1;
  for (let i = 0; i < ch[0].length; i++) {
    full = Math.max(Math.abs(ch[0][i]), Math.abs(ch[1][i]), full * decay);
    top = Math.max(Math.abs(hi[0][i]), Math.abs(hi[1][i]), top * decay);
    // Soglia relativa più severa e riduzione max ~5 dB sulla sola banda
    // alta: il de-esser non deve lisciare via le consonanti (parole
    // impastate) né inseguire ogni "s" normale.
    const sibilant = top > 0.006 && top > full * 0.46;
    const target = sibilant ? 1 - 0.55 * p.deesserAmount : 1;
    gain = target + (target < gain ? att : rel) * (gain - target);
    ch[0][i] -= (1 - gain) * hi[0][i];
    ch[1][i] -= (1 - gain) * hi[1][i];
  }
}

/**
 * Compressore stereo collegato con ginocchio morbido e makeup.
 * Detector con highpass ~130 Hz: nelle demo vere il grosso dell'energia
 * è 808/kick sotto i 120 Hz — un detector full-band pompa la voce a
 * ogni colpo di basso (veto anti-drop). Gain reduction limitata
 * (maxGrDb) e gain smussato separatamente dall'envelope: niente
 * distorsione da modulazione campione-per-campione.
 */
function applyCompressor(
  ch: [Float32Array, Float32Array], sr: number,
  thresholdDb: number, ratio: number, attackMs: number, releaseMs: number,
  kneeDb: number, makeupDb: number, maxGrDb = 7,
): void {
  const att = envCoef(attackMs, sr); const rel = envCoef(releaseMs, sr);
  const gainAtt = envCoef(Math.max(2, attackMs * 0.6), sr);
  const gainRel = envCoef(releaseMs, sr);
  const makeup = dbToLin(makeupDb);
  const hpA = Math.exp(-2 * Math.PI * 130 / sr);
  let env = 0; let grDb = 0; let hpPrevIn = 0; let hpPrevOut = 0;
  for (let i = 0; i < ch[0].length; i++) {
    const monoIn = (ch[0][i] + ch[1][i]) / 2;
    const hp = hpA * (hpPrevOut + monoIn - hpPrevIn);
    hpPrevIn = monoIn; hpPrevOut = hp;
    const peak = Math.max(Math.abs(hp), Math.abs(ch[0][i] - ch[1][i]) / 2);
    env = peak + (peak > env ? att : rel) * (env - peak);
    const levelDb = linToDb(Math.max(env, 1e-9));
    const over = levelDb - thresholdDb;
    let reductionDb = 0;
    if (over > kneeDb / 2) reductionDb = over * (1 - 1 / ratio);
    else if (over > -kneeDb / 2)
      reductionDb = ((over + kneeDb / 2) ** 2 / (2 * kneeDb)) * (1 - 1 / ratio);
    reductionDb = Math.min(reductionDb, maxGrDb);
    grDb = reductionDb + (reductionDb > grDb ? gainAtt : gainRel) * (grDb - reductionDb);
    const gain = dbToLin(-grDb) * makeup;
    ch[0][i] *= gain; ch[1][i] *= gain;
  }
}

/** Saturazione leggera tanh con compensazione di livello a piccolo segnale. */
function applySaturation(ch: [Float32Array, Float32Array], amount: number): void {
  if (amount <= 0.01) return;
  const k = 1 + amount * 1.8;
  const norm = Math.tanh(k);
  const blend = 0.2 + 0.45 * amount;
  // Senza compensazione la saturazione alzava il livello ~+1 dB e
  // spingeva tutto nel limiter: qui il guadagno a piccolo segnale è 1.
  const smallGain = (1 - blend) + blend * (k / norm);
  for (const c of ch)
    for (let i = 0; i < c.length; i++)
      c[i] = lerp(c[i], Math.tanh(k * c[i]) / norm, blend) / smallGain;
}

/* ------------------------------------------------------------------ */
/* Plugin effetti 2.5: creativi paralleli con tetto, mai guerra       */
/* ------------------------------------------------------------------ */

/**
 * Pitch shift granulare OLA a durata invariata (grani Hann ~46 ms).
 * Usato per pitch (±12 semitoni) e ottava sotto. Nessuna libreria.
 */
function pitchShiftChannel(x: Float32Array, sr: number, semitones: number): Float32Array {
  const ratio = 2 ** (semitones / 12);
  const grain = sr >= 32000 ? 2048 : 1024;
  const hop = grain >> 2;
  const out = new Float32Array(x.length);
  const norm = new Float32Array(x.length);
  const win = new Float32Array(grain);
  for (let j = 0; j < grain; j++) win[j] = 0.5 - 0.5 * Math.cos((2 * Math.PI * j) / (grain - 1));
  const read = (pos: number) => {
    const j = Math.floor(pos); const f = pos - j;
    if (j < 0 || j >= x.length) return 0;
    return x[j] * (1 - f) + (x[j + 1] ?? 0) * f;
  };
  for (let start = -grain; start < x.length; start += hop) {
    const center = start + grain / 2;
    for (let j = 0; j < grain; j++) {
      const i = start + j;
      if (i < 0 || i >= x.length) continue;
      const src = center + (j - grain / 2) * ratio;
      out[i] += read(src) * win[j];
      norm[i] += win[j];
    }
  }
  for (let i = 0; i < x.length; i++) if (norm[i] > 1e-4) out[i] /= norm[i];
  return out;
}

/** Inviluppo a finestre 5 ms in dB per onset/vuoti (backverb, stutter). */
function windowDb(ch: [Float32Array, Float32Array], frames: number, sr: number) {
  const hop = Math.max(1, Math.round(sr * 0.005));
  const count = Math.ceil(frames / hop);
  const db = new Float32Array(count).fill(-Infinity);
  for (let w = 0; w < count; w++) {
    const a = w * hop; const b = Math.min(frames, a + hop);
    if (b <= a) continue;
    let e = 0;
    for (let i = a; i < b; i++) { const m = (ch[0][i] + ch[1][i]) / 2; e += m * m; }
    db[w] = linToDb(Math.sqrt(e / (b - a)));
  }
  const sorted = [...db].filter(Number.isFinite).sort((a, b) => a - b);
  const ref = sorted.length ? sorted[Math.floor(sorted.length * 0.85)] : -30;
  return { hop, db, thr: Math.max(-54, ref - 22) };
}

/**
 * Stadi creativi del plugin. Regole anti-drop/no guerra:
 * - pitch/formante/radio/distorsione: blend con dry sempre presente,
 *   compensazione di livello, tetti fissi;
 * - ottava/chorus: paralleli sotto la voce secca;
 * - backverb: swell rovescio solo prima di un attacco, duckato se
 *   sotto c'è già voce; stutter: ripetizioni solo nei vuoti veri.
 */
function applyPluginCreative(
  dry: [Float32Array, Float32Array], out: [Float32Array, Float32Array],
  frames: number, sr: number, bpm: number, fx: PluginFx,
  noteEdits: { start: number; end: number; semitones: number }[] = [],
): void {
  // --- Insert sul dry (prima di doubler/delay/reverb throw) ---
  const semis = (fx.pitch - 0.5) * 24;
  if (Math.abs(semis) >= 0.15) {
    for (let c = 0; c < 2; c++) {
      const wet = pitchShiftChannel(dry[c], sr, semis);
      // Pareggio RMS wet/secca (tetto 2,2): niente drop da cancellazione granulare.
      let dryE = 0; let wetE = 0;
      for (let i = 0; i < frames; i++) { dryE += dry[c][i] ** 2; wetE += wet[i] ** 2; }
      const match = wetE > 1e-12 ? clamp(Math.sqrt(dryE / wetE), 0.7, 2.2) : 1;
      for (let i = 0; i < frames; i++) dry[c][i] = dry[c][i] * 0.15 + wet[i] * match * 0.85;
    }
  }
  const formantAmt = (fx.formant - 0.5) * 2;
  if (Math.abs(formantAmt) > 0.04) {
    // Sposta le risonanze vocali (500/1500/2500 Hz) e la pendenza:
    // giù = voce più grossa, su = voce più piccola, senza cambiare nota.
    const scale = 1 + 0.38 * formantAmt;
    const filters = [
      biquadCoeffs('peaking', sr, 500 * scale, 1.1, 3.5 * Math.abs(formantAmt)),
      biquadCoeffs('peaking', sr, 1500 * scale, 1.2, 3 * Math.abs(formantAmt)),
      biquadCoeffs('peaking', sr, 2500 * scale, 1.2, 2.5 * Math.abs(formantAmt)),
      biquadCoeffs('highshelf', sr, 5000, 0.707, 3 * formantAmt),
      biquadCoeffs('lowshelf', sr, 250, 0.707, -2.5 * formantAmt),
    ];
    const blend = Math.min(0.85, Math.abs(formantAmt));
    for (let c = 0; c < 2; c++) {
      const wet = dry[c].slice();
      for (const f of filters) runBiquad(wet, f);
      for (let i = 0; i < frames; i++) dry[c][i] = lerp(dry[c][i], wet[i], blend);
    }
  }
  if (fx.distortion > 0.02) {
    const k = 1 + fx.distortion * 6;
    const norm = Math.tanh(k);
    const blend = fx.distortion * 0.8;
    // Compensazione a piccolo segnale = 1: grinta senza salto di volume.
    const comp = 1 / ((1 - blend) + blend * (k / norm));
    for (const c of dry)
      for (let i = 0; i < frames; i++)
        c[i] = lerp(c[i], Math.tanh(k * c[i]) / norm, blend) * comp;
  }
  if (fx.radio > 0.02) {
    const amt = fx.radio;
    const wet: [Float32Array, Float32Array] = [new Float32Array(frames), new Float32Array(frames)];
    for (let i = 0; i < frames; i++) {
      const mono = (dry[0][i] + dry[1][i]) / 2;
      wet[0][i] = mono; wet[1][i] = mono;
    }
    const hp = biquadCoeffs('highpass', sr, 450, 0.707);
    const lp = biquadCoeffs('lowpass', sr, 3200, 0.707);
    for (const c of wet) { runBiquad(c, hp); runBiquad(c, hp); runBiquad(c, lp); runBiquad(c, lp); }
    const makeup = dbToLin(2 * amt);
    for (let c = 0; c < 2; c++)
      for (let i = 0; i < frames; i++) {
        const shaped = Math.tanh(1.8 * wet[c][i]) / Math.tanh(1.8);
        dry[c][i] = lerp(dry[c][i], shaped * makeup, amt * 0.88);
      }
  }


  if (fx.satPro > 0.02) applySaturation(dry, Math.min(1, fx.satPro * 0.9));
  // --- Note corrette a mano nota per nota (grafico Auto-Tune) ---
  for (const edit of noteEdits) {
    const a = Math.max(0, Math.round(edit.start * sr));
    const b = Math.min(frames, Math.round(edit.end * sr));
    if (b - a < sr * 0.03 || !edit.semitones) continue;
    const fade = Math.min(Math.round(sr * 0.02), Math.floor((b - a) / 4));
    for (let c = 0; c < 2; c++) {
      const segment = dry[c].slice(a, b);
      const wet = pitchShiftChannel(segment, sr, edit.semitones);
      let dryE = 0; let wetE = 0;
      for (let i = 0; i < segment.length; i++) { dryE += segment[i] ** 2; wetE += wet[i] ** 2; }
      const match = wetE > 1e-12 ? clamp(Math.sqrt(dryE / wetE), 0.7, 2.2) : 1;
      for (let i = 0; i < segment.length; i++) {
        const env = fade > 0 ? Math.min(1, i / fade, (segment.length - i) / fade) : 1;
        dry[c][a + i] = lerp(dry[c][a + i], wet[i] * match, Math.max(0, env));
      }
    }
  }
  // --- Pulizia professionale extra: rumori, respiri, sibilanti ---
  if (fx.cleanNoise > 0.02 || fx.cleanBreath > 0.02) {
    const { hop, db, thr } = windowDb(dry, frames, sr);
    // Respiri: componente banda 900-4500 Hz attenuata solo nei vuoti.
    const breath: [Float32Array, Float32Array] = [dry[0].slice(), dry[1].slice()];
    if (fx.cleanBreath > 0.02) {
      const hp = biquadCoeffs('highpass', sr, 900, 0.707);
      const lp = biquadCoeffs('lowpass', sr, 4500, 0.707);
      for (const c of breath) { runBiquad(c, hp); runBiquad(c, lp); }
    }
    let gain = 1;
    const att = envCoef(3, sr); const rel = envCoef(90, sr);
    for (let i = 0; i < frames; i++) {
      const w = Math.min(db.length - 1, Math.floor(i / hop));
      const quiet = db[w] < thr;
      const target = quiet ? 1 - 0.75 * fx.cleanNoise : 1;
      gain = target + (target < gain ? att : rel) * (gain - target);
      for (let c = 0; c < 2; c++) {
        dry[c][i] *= gain;
        if (quiet && fx.cleanBreath > 0.02) dry[c][i] -= breath[c][i] * fx.cleanBreath * 0.8 * gain;
      }
    }
  }
  if (fx.cleanSibilant > 0.02) {
    applyDeesser(dry, sr, { deesserAmount: fx.cleanSibilant, deesserFreqHz: 5800 });
  }
  // --- EQ professionale 5 bande touch (0,5 neutro, ±12 dB) ---
  {
    const bands: [number, number, number][] = [
      [90, 0.9, fx.eqLow], [300, 1.0, fx.eqLowMid], [1000, 1.0, fx.eqMid],
      [3500, 1.0, fx.eqHighMid], [9000, 0.9, fx.eqHigh],
    ];
    for (const [freq, q, v] of bands) {
      const gainDb = (v - 0.5) * 24;
      if (Math.abs(gainDb) < 0.2) continue;
      const coeff = freq <= 90
        ? biquadCoeffs('lowshelf', sr, freq, q, gainDb)
        : freq >= 9000
          ? biquadCoeffs('highshelf', sr, freq, q, gainDb)
          : biquadCoeffs('peaking', sr, freq, q, gainDb);
      runBiquad(dry[0], coeff); runBiquad(dry[1], coeff);
    }
  }
  // --- Vocoder / voce robot: carrier a dente di sega modulato dalle bande ---
  if (fx.vocoder > 0.02) {
    const bands = [300, 600, 1100, 1900, 3200, 5200];
    const amt = fx.vocoder;
    for (let c = 0; c < 2; c++) {
      const envs = bands.map(freq => {
        const band = dry[c].slice();
        runBiquad(band, biquadCoeffs('peaking', sr, freq, 1.4, 12));
        const env = new Float32Array(frames);
        const coef = envCoef(18, sr);
        let e = 0;
        for (let i = 0; i < frames; i++) {
          e = Math.abs(band[i]) + coef * (e - Math.abs(band[i]));
          env[i] = e;
        }
        return env;
      });
      const wet = new Float32Array(frames);
      let dryE = 0; let wetE = 0;
      for (let i = 0; i < frames; i++) {
        const t = i / sr;
        let v = 0;
        for (let b = 0; b < bands.length; b++)
          v += envs[b][i] * Math.sin(2 * Math.PI * 110 * (b + 1) * t + b);
        wet[i] = v / bands.length;
        dryE += dry[c][i] ** 2; wetE += wet[i] ** 2;
      }
      const match = wetE > 1e-12 ? clamp(Math.sqrt(dryE / wetE), 0.5, 3) : 1;
      for (let i = 0; i < frames; i++)
        dry[c][i] = lerp(dry[c][i], wet[i] * match, amt * 0.85);
    }
  }
  // Talkbox: formante che balla (picco risonante che spazza le vocali
  // 450-2400 Hz a ~1,9 Hz) miscelata alla secca, livello pareggiato.
  if (fx.talkbox > 0.02) {
    const amt = fx.talkbox;
    const block = 128;
    for (let c = 0; c < 2; c++) {
      const wet = dry[c].slice();
      for (let start = 0; start < frames; start += block) {
        const t = start / sr;
        const freq = 1150 + 800 * Math.sin(2 * Math.PI * 1.9 * t + c * 0.7)
          + 350 * Math.sin(2 * Math.PI * 3.7 * t);
        const coeff = biquadCoeffs('peaking', sr, Math.max(300, freq), 2.2, 13);
        const seg = wet.subarray(start, Math.min(frames, start + block));
        // Stato biquad locale per blocco: click evitati dal blend e dal
        // pareggio RMS; la spazzata resta continua in frequenza.
        let x1 = wet[Math.max(0, start - 1)] ?? 0; let x2 = wet[Math.max(0, start - 2)] ?? 0;
        let y1 = x1; let y2 = x2;
        for (let i = 0; i < seg.length; i++) {
          const v = coeff.b0 * seg[i] + coeff.b1 * x1 + coeff.b2 * x2
            - coeff.a1 * y1 - coeff.a2 * y2;
          x2 = x1; x1 = seg[i]; y2 = y1; y1 = v; seg[i] = v;
        }
      }
      const lp = biquadCoeffs('lowpass', sr, 3400, 0.707);
      runBiquad(wet, lp);
      let dryE = 0; let wetE = 0;
      for (let i = 0; i < frames; i++) { dryE += dry[c][i] ** 2; wetE += wet[i] ** 2; }
      const match = wetE > 1e-12 ? clamp(Math.sqrt(dryE / wetE), 0.4, 2.5) : 1;
      for (let i = 0; i < frames; i++)
        dry[c][i] = lerp(dry[c][i], wet[i] * match, amt * 0.82);
    }
  }
  if (fx.reverse > 0.02) {
    for (const c of dry) {
      const rev = c.slice(0, frames).reverse();
      for (let i = 0; i < frames; i++) c[i] = lerp(c[i], rev[i], fx.reverse * 0.9);
    }
  }
  if (fx.halfSpeed > 0.02) {
    for (const c of dry) {
      const src = c.slice(0, frames);
      for (let i = 0; i < frames; i++) {
        const pos = i / 2;
        const j = Math.floor(pos); const f = pos - j;
        const wet = (src[j] ?? 0) * (1 - f) + (src[j + 1] ?? 0) * f;
        c[i] = lerp(c[i], wet, fx.halfSpeed * 0.9);
      }
    }
  }
}

function applyPluginParallel(
  dry: [Float32Array, Float32Array], out: [Float32Array, Float32Array],
  frames: number, sr: number, bpm: number, fx: PluginFx,
): void {
  const total = out[0].length;
  if (fx.octave > 0.02) {
    const gain = fx.octave * 0.45; // tetto -7 dB sotto la secca
    const lpCoef = 1 - Math.exp((-2 * Math.PI * 3800) / sr);
    for (let c = 0; c < 2; c++) {
      const wet = pitchShiftChannel(dry[c], sr, -12);
      let lp = 0;
      for (let i = 0; i < frames; i++) {
        lp += lpCoef * (wet[i] - lp);
        out[c][i] += lp * gain;
      }
    }
  }
  if (fx.chorus > 0.02) {
    const mix = fx.chorus * 0.35;
    const baseDelay = 0.018 * sr;
    const depth = 0.006 * sr;
    const bufLen = Math.ceil(baseDelay + depth) + 2;
    for (let c = 0; c < 2; c++) {
      const buf = new Float32Array(bufLen);
      let idx = 0;
      for (let i = 0; i < total; i++) {
        const src = i < frames ? dry[c][i] : 0;
        const delay = baseDelay + depth * Math.sin(2 * Math.PI * 0.9 * (i / sr) + c * Math.PI);
        const readPos = idx - delay;
        const j = Math.floor(readPos); const f = readPos - j;
        const a = buf[((j % bufLen) + bufLen) % bufLen];
        const b = buf[(((j + 1) % bufLen) + bufLen) % bufLen];
        const wet = a * (1 - f) + b * f;
        buf[idx] = src + wet * 0.22;
        out[c][i] += wet * mix;
        idx = (idx + 1) % bufLen;
      }
    }
  }
  if (fx.backverb > 0.02 || fx.stutter > 0.02) {
    const { hop, db, thr } = windowDb(dry, frames, sr);
    const active = Array.from(db, v => v >= thr);
    if (fx.backverb > 0.02) {
      const swellSec = 0.4;
      const swell = Math.round(swellSec * sr);
      const gain = fx.backverb * 0.38;
      const lpCoef = 1 - Math.exp((-2 * Math.PI * 2600) / sr);
      for (let w = 1; w < active.length; w++) {
        if (!active[w] || active[w - 1]) continue;
        // Attacco vero: prima almeno 120 ms di quiete.
        let quiet = 0;
        for (let q = w - 1; q >= 0 && !active[q]; q--) quiet++;
        if (quiet * hop < sr * 0.12) continue;
        const onset = w * hop;
        const start = Math.max(0, onset - swell);
        const len = onset - start;
        if (len < sr * 0.08) continue;
        for (let c = 0; c < 2; c++) {
          let lp = 0;
          for (let i = 0; i < len; i++) {
            const srcIdx = onset + (len - i);
            const src = srcIdx < frames ? dry[c][srcIdx] : 0;
            lp += lpCoef * (src - lp);
            const env = (i / len) ** 2;
            out[c][start + i] += lp * gain * env;
          }
        }
      }
    }
    if (fx.stutter > 0.02) {
      const sliceSec = clamp(60 / Math.max(40, bpm) / 4, 0.07, 0.16);
      const slice = Math.round(sliceSec * sr);
      const gain = fx.stutter * 0.55;
      const fade = Math.max(1, Math.round(sr * 0.005));
      let w = 0;
      while (w < active.length) {
        if (active[w]) { w++; continue; }
        let end = w;
        while (end < active.length && !active[end]) end++;
        const gapStart = w * hop;
        const gapEnd = Math.min(total, end * hop);
        const hadVoice = w > 0 && active.slice(0, w).some(Boolean);
        if (hadVoice && gapEnd - gapStart >= slice) {
          const srcStart = Math.max(0, gapStart - slice);
          const repeats = Math.min(4, Math.floor((gapEnd - gapStart) / slice));
          for (let r = 0; r < repeats; r++) {
            const dst = gapStart + r * slice;
            const g = gain * 0.72 ** r;
            for (let c = 0; c < 2; c++)
              for (let i = 0; i < slice && dst + i < gapEnd; i++) {
                const env = Math.min(1, i / fade, (slice - i) / fade);
                out[c][dst + i] += dry[c][srcStart + i] * g * env;
              }
          }
        }
        w = end;
      }
    }
  }


  // Armonizzatore completo: voci parallele in intervallo, pan ai lati,
  // tetto sotto la secca. Terza/quinta/ottava sopra, quarta sotto.
  const harmonies: [number, number, number][] = [
    [fx.harmThird, 4, -0.55], [fx.harmFifth, 7, 0.55],
    [fx.harmOctaveUp, 12, 0.3], [fx.harmBelow, -5, -0.3],
  ];
  for (const [amount, semis, pan] of harmonies) {
    if (amount <= 0.02) continue;
    const gain = amount * 0.34;
    const gl = Math.cos(((pan + 1) * Math.PI) / 4);
    const gr = Math.sin(((pan + 1) * Math.PI) / 4);
    for (let c = 0; c < 2; c++) {
      const wet = pitchShiftChannel(dry[c], sr, semis);
      let dryE = 0; let wetE = 0;
      for (let i = 0; i < frames; i++) { dryE += dry[c][i] ** 2; wetE += wet[i] ** 2; }
      const match = wetE > 1e-12 ? clamp(Math.sqrt(dryE / wetE), 0.6, 2) : 1;
      for (let i = 0; i < frames; i++) {
        out[0][i] += wet[i] * match * gain * gl;
        out[1][i] += wet[i] * match * gain * gr;
      }
    }
  }
  if (fx.flanger > 0.02) {
    const mix = fx.flanger * 0.42;
    const baseDelay = 0.0035 * sr; const depth = 0.0025 * sr;
    const bufLen = Math.ceil(baseDelay + depth) + 2;
    for (let c = 0; c < 2; c++) {
      const buf = new Float32Array(bufLen); let idx = 0;
      for (let i = 0; i < total; i++) {
        const src = i < frames ? dry[c][i] : 0;
        const delay = baseDelay + depth * Math.sin(2 * Math.PI * 0.35 * (i / sr) + c * 1.3);
        const readPos = idx - delay;
        const j = Math.floor(readPos); const f = readPos - j;
        const a = buf[((j % bufLen) + bufLen) % bufLen];
        const b = buf[(((j + 1) % bufLen) + bufLen) % bufLen];
        const wet = a * (1 - f) + b * f;
        buf[idx] = src + wet * 0.45;
        out[c][i] += wet * mix;
        idx = (idx + 1) % bufLen;
      }
    }
  }
  if (fx.phaser > 0.02) {
    const mix = fx.phaser * 0.5;
    for (let c = 0; c < 2; c++) {
      const stages = Array.from({ length: 4 }, () => ({ x1: 0, y1: 0 }));
      for (let i = 0; i < total; i++) {
        const src = i < frames ? dry[c][i] : 0;
        const freq = 700 + 550 * Math.sin(2 * Math.PI * 0.45 * (i / sr) + c * 1.1);
        const k = Math.tan(Math.PI * Math.min(freq, sr * 0.42) / sr);
        const a = (k - 1) / (k + 1);
        let v = src;
        for (const st of stages) {
          const y = a * v + st.x1 - a * st.y1;
          st.x1 = v; st.y1 = y; v = y;
        }
        out[c][i] += v * mix;
      }
    }
  }
  if (fx.tremolo > 0.02) {
    const depth = fx.tremolo * 0.72;
    const comp = 1 / (1 - depth * 0.35);
    for (let i = 0; i < total; i++) {
      const lfo = 0.5 + 0.5 * Math.sin(2 * Math.PI * 6 * (i / sr));
      const gain = (1 - depth * lfo) * comp;
      out[0][i] *= gain; out[1][i] *= gain;
    }
  }
  // Larghezza M/S: 0,5 = identica, tetto lato +3,5 dB, mono compatibile.
  if (Math.abs(fx.width - 0.5) > 0.02) {
    const sideGain = 0.35 + 1.3 * fx.width;
    const comp = 1 / (0.75 + 0.25 * sideGain);
    for (let i = 0; i < total; i++) {
      const mid = (out[0][i] + out[1][i]) / 2;
      const side = ((out[0][i] - out[1][i]) / 2) * sideGain;
      out[0][i] = (mid + side) * comp;
      out[1][i] = (mid - side) * comp;
    }
  }
}

/* ------------------------------------------------------------------ */
/* Processamento di una clip vocale                                    */
/* ------------------------------------------------------------------ */

/**
 * Estrae la clip dalla sorgente, applica l'Auto-Tune solo dove acceso
 * (barra/sezione/tipo traccia secondo le scelte) e — se il mix è attivo —
 * la catena completa: gate, HPF, de-esser, EQ correttiva/presenza/aria
 * adattata allo spettro, compressione, saturazione leggera,
 * doubler/larghezza, delay sul BPM e riverbero.
 * Output stereo di durata clip+tail (tail ≤ 2 s). Fade della clip e
 * volume/pan della traccia NON sono applicati qui: li applica il mix.
 * Se il mix è spento ma l'Auto-Tune è acceso: solo correzione, tail 0.
 */
export function processVoiceClip(args: {
  source: Pcm; clip: Clip; track: Track; settings: StudioSettings;
  key: DetectedKey; bpm: number; offset: number; groups: LyricGroup[];
  attacks?: AttackAnchor[]; timeline?: SongTimeline;
}): { pcm: Pcm; tail: number; analysis: Omit<StudioAnalysis, 'key'> } {
  const { clip, track, bpm, offset, groups } = args;
  const settings = normalizeStudioSettings(args.settings);
  const sr = args.source.sampleRate;
  const frames = Math.max(1, Math.round(clip.duration * sr));
  const startFrame = Math.max(0, Math.round(clip.sourceStart * sr));
  const extracted: Pcm = {
    sampleRate: sr,
    channels: args.source.channels.map(c => {
      const out = new Float32Array(frames);
      out.set(c.subarray(startFrame, Math.min(c.length, startFrame + frames)));
      return out;
    }),
  };
  if (!extracted.channels.length) extracted.channels = [new Float32Array(frames)];

  // Zone barra/sezione dalla timeline degli attacchi reali: intro, pause
  // e drop non devono spostare l'Auto-Tune sulla barra sbagliata.
  const timeline = args.timeline ?? buildTimeline(
    { lines: [], groups, bars: groups.at(-1)?.endBar ?? 0, sections: [...new Set(groups.map(g => g.section))] },
    bpm, args.attacks, offset,
  );
  const sectionAt = (localTime: number): string => {
    const global = clip.start + localTime;
    return timelineBarAt(timeline, global)?.section
      ?? nearestTimelineBar(timeline, global)?.section ?? 'Strofa';
  };
  const barAtLocal = (localTime: number) =>
    timelineBarAt(timeline, clip.start + localTime)?.bar ?? 0;
  const autotuneAt = (localTime: number, section: string) => {
    const bar = barAtLocal(localTime);
    // Traccia pronta senza testo: non esistono barre, ma se Alessandro ha
    // scelto "Tutto il brano" l'Auto-Tune deve lavorare su tutta la voce
    // separata. Con testo presente, intro/pausa fuori barra restano protette.
    if (settings.autotuneScope === 'tutto') return autotuneActiveAt(settings, section, Math.max(1,bar), track.kind);
    return bar > 0 && autotuneActiveAt(settings, section, bar, track.kind);
  };

  const generatedKind = track.manual?.generatedKind;
  const manualTouched = (key: string, value?: number, neutral = 0.5) =>
    !!track.manual && (track.manual.touched?.includes(key)
      || (value !== undefined && Math.abs(value - neutral) > 0.0001));
  // ZENO 2.8: Pitch Correction Strength globale (slider Voloco) vince
  // sempre. Il vecchio manual.tuneAmount del preset non deve annullare
  // lo slider: era il difetto "cambio Auto-Tune e non cambia niente".
  const tuneAmount = settings.tuneAmount;
  const uncertainScale = scaleGate(args.key).uncertain;
  const effectiveKey: DetectedKey = uncertainScale
    ? { ...args.key, scale: 'cromatica', label: `${args.key.label} · incerta, non forzata` }
    : args.key;
  const tuned = generatedKind === 'originale' || generatedKind === 'armonie'
    ? { pcm: extracted, analysis: { notes: 0, correctedNotes: 0, medianCorrectionCents: 0, voicedRatio: 0 } }
    : autotunePcm(extracted, {
      key: effectiveKey,
      // Amount/speed scelti da preset/slider, uguali ovunque è acceso:
      // niente floor nascosto che annulla uno slider abbassato e niente
      // boost automatico nel ritornello. Forte = preset professionale/
      // trap (0,92-1,0), applicato nota per nota solo nelle zone scelte.
      amount: tuneAmount,
      speed: settings.tuneSpeed,
      sectionAt, autotuneAt, trackKind: track.kind,
      pitchCacheKey: `${clip.sourceId}:${clip.sourceStart.toFixed(3)}:${clip.duration.toFixed(3)}:${sr}`,
    });

  if (!settings.enabled || generatedKind === 'originale') {
    // Produzione automatica in pausa oppure originale demo: solo
    // l'eventuale Auto-Tune scelto, nessuna catena nascosta.
    const [l, r] = stereoOf(tuned.pcm, frames);
    return { pcm: { sampleRate: sr, channels: [l, r] }, tail: 0, analysis: tuned.analysis };
  }

  const baseSection = sectionAt(clip.duration / 2);
  const mono = monoOf(extracted);
  const p = trackChainParams(track.kind, baseSection, settings, spectralAnalysis(mono, sr));
  const base = { ...p };
  const prod = settings.production;
  const m = track.manual;
  const adlibBoost = track.kind === 'Adlib' && prod.adlibEnhance;

  // Ogni spunta agisce da sola. Mix spento toglie solo gain staging,
  // doubler di mix e ducking: non spegne pulizia/effetti/delay/riverbero.
  if (!prod.clean && !manualTouched('clean', m?.clean)) {
    p.gateRangeDb = 0; p.deesserAmount = 0; p.highpassHz = 10;
  }
  if (!prod.voiceEffects && !adlibBoost
    && !manualTouched('presence', m?.presence)
    && !manualTouched('compression', m?.compression)
    && !manualTouched('saturation', m?.saturation)) {
    p.lowShelfDb = 0; p.mudCutDb = 0; p.presenceDb = 0; p.airDb = 0;
    p.compRatio = 1; p.compMakeupDb = 0; p.saturation = 0;
  }
  if (!prod.delay && !manualTouched('delay', m?.delay)) p.delayMix = 0;
  if (!prod.reverb && !manualTouched('reverb', m?.reverb)) p.reverbMix = 0;
  if (!prod.mix && !adlibBoost && !manualTouched('width', m?.width)) {
    p.doublerMix = 0; p.gainDb = 0;
  }
  if (adlibBoost) {
    // Valorizzazione adlib indipendente dagli effetti voce generali.
    p.presenceDb = Math.max(p.presenceDb, base.presenceDb * 1.15);
    p.airDb = Math.max(p.airDb, base.airDb * 1.15);
    p.compRatio = Math.max(p.compRatio, 1 + (base.compRatio - 1) * 0.9);
    p.compMakeupDb = Math.max(p.compMakeupDb, base.compMakeupDb * 0.8);
    p.saturation = Math.max(p.saturation, base.saturation);
    p.doublerMix = Math.max(p.doublerMix, base.doublerMix * 0.9);
    p.width = Math.max(p.width, base.width);
    if (prod.voiceEffects) {
      p.presenceDb *= 1.18; p.airDb *= 1.15; p.doublerMix = clamp01(p.doublerMix * 1.2);
    }
  }
  if (generatedKind) {
    // Doppie/sporche/armonie nascono già trattate dalla voce: seconda
    // passata leggera, mai gate/EQ/compressione/doubler raddoppiati.
    p.gainDb = 0;
    if (generatedKind !== 'sporche') { p.gateRangeDb = 0; p.deesserAmount = 0; }
    else { p.gateRangeDb *= 0.45; p.deesserAmount *= 0.45; }
    p.lowShelfDb *= 0.35; p.mudCutDb *= 0.35; p.presenceDb *= 0.35; p.airDb *= 0.35;
    p.compRatio = 1 + (p.compRatio - 1) * 0.35;
    p.compMakeupDb *= 0.35; p.saturation *= 0.35;
    p.doublerMix *= generatedKind === 'sporche' ? 0.45 : 0;
    p.delayMix *= 0.5; p.reverbMix *= 0.5;
  }
  if (m) {
    // Uno slider manuale toccato può accendere il suo effetto anche se la
    // spunta globale è spenta; 50% non toccato resta neutro.
    if (manualTouched('clean', m.clean)) {
      p.gateRangeDb = base.gateRangeDb * (m.clean ?? 0.5) * 2;
      p.deesserAmount = clamp01(base.deesserAmount * (m.clean ?? 0.5) * 2);
      p.highpassHz = base.highpassHz;
    }
    if (manualTouched('presence', m.presence)) {
      p.lowShelfDb = base.lowShelfDb; p.mudCutDb = base.mudCutDb; p.airDb = base.airDb;
      p.presenceDb = base.presenceDb * (m.presence ?? 0.5) * 2;
    }
    if (manualTouched('compression', m.compression)) {
      p.compRatio = 1 + (base.compRatio - 1) * (m.compression ?? 0.5) * 2;
      p.compMakeupDb = base.compMakeupDb * (m.compression ?? 0.5) * 2;
    }
    if (manualTouched('saturation', m.saturation))
      p.saturation = clamp01(base.saturation * (m.saturation ?? 0.5) * 2);
    if (manualTouched('delay', m.delay))
      p.delayMix = clamp01(base.delayMix * (m.delay ?? 0.5) * 2);
    if (manualTouched('reverb', m.reverb))
      p.reverbMix = clamp01(base.reverbMix * (m.reverb ?? 0.5) * 2);
    if (manualTouched('width', m.width)) {
      p.width = clamp01(m.width ?? 0.5);
      p.doublerMix = clamp01(base.doublerMix * (0.25 + 1.5 * (m.width ?? 0.5)));
    }
  }
  // Plugin effetti 2.5: solo se toccato/preset esplicito sulla traccia.
  // Default sicuri = identità sulla catena (throw/EQ/comp/de-esser/
  // gate/larghezza 0,5 neutri, creativi spenti). Un plugin alzato oltre
  // metà riaccende il suo stadio anche con la spunta globale spenta,
  // come gli slider manuali; abbassarlo lo spegne davvero.
  const fxExplicit = !!m?.fx;
  const fx = normalizePluginFx(m?.fx);
  if (fxExplicit) {
    const scaleStage = (current: number, baseVal: number, v: number) =>
      clamp01(current > 0.001 ? current * v * 2 : v > 0.55 ? baseVal * (v * 2 - 0.6) : 0);
    p.delayMix = scaleStage(p.delayMix, base.delayMix, fx.throw);
    p.reverbMix = scaleStage(p.reverbMix, base.reverbMix, fx.throw);
    // Doubler lead di base quasi nullo: sopra metà deve sentirsi davvero
    // (tetto 0,32 parallelo, centro secco intatto).
    p.doublerMix = fx.doubler <= 0.5 ? p.doublerMix * fx.doubler * 2
      : clamp01(Math.max(p.doublerMix, 0.02 + (fx.doubler - 0.5) * 0.6));
    p.deesserAmount = scaleStage(p.deesserAmount, base.deesserAmount, fx.deesser);
    const eqF = fx.eq * 2;
    p.lowShelfDb *= eqF; p.mudCutDb *= eqF; p.presenceDb *= eqF; p.airDb *= eqF;
    if (fx.eq > 0.55 && Math.abs(p.presenceDb) < 0.01) {
      p.presenceDb = base.presenceDb * eqF; p.airDb = base.airDb * eqF;
      p.mudCutDb = base.mudCutDb * eqF; p.lowShelfDb = base.lowShelfDb * eqF;
    }
    p.compRatio = Math.min(8, 1 + (Math.max(p.compRatio, fx.compressor > 0.55 ? base.compRatio : 1) - 1) * fx.compressor * 2);
    p.compMakeupDb = Math.min(6, Math.max(p.compMakeupDb, fx.compressor > 0.55 ? base.compMakeupDb : 0) * fx.compressor * 2);
    if (p.gateRangeDb > 0 || fx.gate > 0.55)
      p.gateRangeDb = Math.min(24, base.gateRangeDb * fx.gate * 2);
    if (fx.gate < 0.05) p.gateRangeDb = 0;
    // Compressore professionale touch: 0,5 = valori di catena invariati.
    p.compThresholdDb += (fx.compThreshold - 0.5) * -24 + (fx.compRatio - 0.5) * -14;
    // Presenza/aria professionali: salendo, de-esser di guardia sale con
    // loro, così niente sibilanti dure. Saturazione pro compensata.
    p.presenceDb += (fx.presence - 0.5) * 7;
    p.airDb += (fx.air - 0.5) * 9;
    if (Math.abs(fx.air - 0.5) > 0.02) p.airFreqHz = 8000;
    const harshGuard = Math.max(0, fx.presence - 0.5) + Math.max(0, fx.air - 0.5);
    if (harshGuard > 0) p.deesserAmount = clamp01(p.deesserAmount + harshGuard * 0.55);
    if (fx.satPro > 0.02) p.saturation = clamp01(p.saturation + fx.satPro * 0.55);
    p.compRatio = Math.min(12, Math.max(1, 1 + (p.compRatio - 1) * (0.15 + fx.compRatio * 2.7)));
    p.compAttackMs = Math.min(120, Math.max(0.5, p.compAttackMs * (0.2 + fx.compAttack * 2.4)));
    p.compReleaseMs = Math.min(900, Math.max(30, p.compReleaseMs * (0.25 + fx.compRelease * 2.2)));
    // Delay professionali a tempo BPM: tipo scelto, throw nei vuoti.
    const delayTypes = [
      { div: 0.75, fb: 1, lp: 4200 },   // ottavo puntato
      { div: 1, fb: 0.9, lp: 3800 },    // quarto
      { div: 0.5, fb: 0.8, lp: 4600 },  // ottavo
      { div: 0.25, fb: 0.7, lp: 5200 }, // sedicesimo
      { div: 0.125, fb: 0.25, lp: 3000 }, // slapback
      { div: 1.5, fb: 1.25, lp: 3400 }, // ping-pong lungo
    ];
    const dt = delayTypes[Math.min(delayTypes.length - 1, Math.round(fx.delayType * (delayTypes.length - 1)))];
    p.delayDivisionBeats = dt.div;
    p.delayFeedback = Math.min(0.62, p.delayFeedback * dt.fb);
    p.delayLowpassHz = dt.lp;
    // Riverberi professionali: stanza, plate, hall, cattedrale, spring.
    const reverbTypes = [
      { decay: 1, predelay: 1, damp: 0.45, mix: 1 },
      { decay: 1.5, predelay: 0.4, damp: 0.25, mix: 1.1 },
      { decay: 2.2, predelay: 1.6, damp: 0.5, mix: 1.05 },
      { decay: 3.4, predelay: 2.2, damp: 0.62, mix: 0.95 },
      { decay: 0.7, predelay: 0.2, damp: 0.3, mix: 0.9 },
    ];
    const rt = reverbTypes[Math.min(reverbTypes.length - 1, Math.round(fx.reverbType * (reverbTypes.length - 1)))];
    p.reverbDecaySec = Math.min(6, p.reverbDecaySec * rt.decay);
    p.reverbPredelayMs *= rt.predelay;
    p.reverbDamping = rt.damp;
    p.reverbMix = clamp01(p.reverbMix * rt.mix);
  }
  // Catena custom del preset vocale (2.7): valori reali da plugin che
  // sostituiscono i parametri generici. Le spunte globali spente dopo
  // il preset vincono ancora (delay/riverbero/pulizia/effetti off = off).
  let chainSpaceFloor = 0;
  const vocalChain = normalizeVocalChain(m?.chain);
  if (vocalChain) {
    if (prod.clean || manualTouched('clean', m?.clean)) {
      p.gateRangeDb = vocalChain.gateRangeDb;
      p.deesserAmount = vocalChain.deesserAmount;
      p.highpassHz = vocalChain.highpassHz;
    }
    if (prod.voiceEffects || adlibBoost
      || manualTouched('presence', m?.presence)
      || manualTouched('compression', m?.compression)) {
      p.compThresholdDb = vocalChain.compThresholdDb;
      p.compRatio = vocalChain.compRatio;
      p.compAttackMs = vocalChain.compAttackMs;
      p.compReleaseMs = vocalChain.compReleaseMs;
      p.compMakeupDb = vocalChain.compMakeupDb;
      p.lowShelfDb = vocalChain.eqLowDb;
      p.mudCutDb = vocalChain.eqLowMidDb;
      p.presenceDb = vocalChain.eqHighMidDb;
      p.airDb = vocalChain.eqHighDb;
      p.saturation = vocalChain.saturation;
    }
    p.doublerMix = vocalChain.doublerMix;
    p.width = vocalChain.width;
    if (prod.delay || manualTouched('delay', m?.delay)) {
      p.delayMix = vocalChain.echoMix;
      p.delayDivisionBeats = vocalChain.echoDivisionBeats;
      p.delayFeedback = vocalChain.echoFeedback;
      p.delayLowpassHz = vocalChain.echoLowpassHz;
    }
    if (prod.reverb || manualTouched('reverb', m?.reverb)) {
      p.reverbMix = vocalChain.reverbMix;
      p.reverbDecaySec = vocalChain.reverbDecaySec;
      p.reverbPredelayMs = vocalChain.reverbPredelayMs;
      p.reverbDamping = vocalChain.reverbDamping;
    }
    if ((prod.delay && vocalChain.echoMix > 0.01)
      || (prod.reverb && vocalChain.reverbMix > 0.01))
      chainSpaceFloor = vocalChain.spaceFloor;
  }
  const fxCreativeActive = fxExplicit && (
    fx.backverb > 0.02 || fx.stutter > 0.02 || fx.chorus > 0.02
    || fx.distortion > 0.02 || fx.radio > 0.02 || fx.octave > 0.02
    || Math.abs(fx.pitch - 0.5) > 0.01 || Math.abs(fx.formant - 0.5) > 0.02
    || Math.abs(fx.width - 0.5) > 0.02
    || fx.vocoder > 0.02 || fx.talkbox > 0.02 || fx.flanger > 0.02 || fx.phaser > 0.02
    || fx.tremolo > 0.02 || fx.reverse > 0.02 || fx.halfSpeed > 0.02
    || fx.cleanNoise > 0.02 || fx.cleanBreath > 0.02 || fx.cleanSibilant > 0.02
    || ['eqLow','eqLowMid','eqMid','eqHighMid','eqHigh'].some(k => Math.abs(fx[k as keyof PluginFx] - 0.5) > 0.02)
    || (m?.noteEdits?.length ?? 0) > 0
    || fx.harmThird > 0.02 || fx.harmFifth > 0.02 || fx.harmOctaveUp > 0.02 || fx.harmBelow > 0.02
    || Math.abs(fx.presence - 0.5) > 0.02 || Math.abs(fx.air - 0.5) > 0.02 || fx.satPro > 0.02);
  // Gain staging sul livello ATTIVO (top finestre, non RMS con silenzi):
  // ogni tipo traccia arriva alla catena al suo target — lead davanti
  // a -19 dB attivi, doppie -7 sotto, sporche -6, armonie -7,5 — così
  // gate/compressore lavorano sempre nella stessa zona e la voce non
  // resta sepolta sotto il beat solo perché lo stem era debole (o non
  // viene schiacciata perché era hot). Il volume traccia resta dopo.
  const stagingTargets: Record<TrackKind, number> = {
    'Voce principale': -19, Doppia: -26, Sporche: -25,
    Adlib: -24, Cori: -26.5, 'Altra voce': -21,
  };
  let stagingGainDb = 0;
  if (prod.mix || generatedKind || adlibBoost) {
    const activeDb = activeRmsDb(extracted);
    if (Number.isFinite(activeDb)) {
      stagingGainDb = clamp(stagingTargets[track.kind] - activeDb,
        -9, track.kind === 'Sporche' ? 14 : 12);
      let peak = 0;
      for (const c of extracted.channels) for (const v of c) peak = Math.max(peak, Math.abs(v));
      if (peak > 0 && peak * dbToLin(stagingGainDb) > 0.92)
        stagingGainDb = Math.min(stagingGainDb, linToDb(0.92 / peak));
      p.gainDb = stagingGainDb;
      // Gate adattivo al livello normalizzato: soglia fissa -42 dB
      // tagliava le frasi piano di uno stem debole (parole che calano).
      if (p.gateRangeDb > 0)
        p.gateThresholdDb = clamp(stagingTargets[track.kind] - 24, -56, -34);
    }
  }
  const chainActive = p.gateRangeDb > 0 || p.deesserAmount > 0 || p.highpassHz > 35
    || Math.abs(p.lowShelfDb) > 0.01 || Math.abs(p.mudCutDb) > 0.01
    || Math.abs(p.presenceDb) > 0.01 || Math.abs(p.airDb) > 0.01
    || p.compRatio > 1.01 || p.saturation > 0.01 || p.doublerMix > 0.01
    || p.delayMix > 0.01 || p.reverbMix > 0.01 || Math.abs(p.gainDb) > 0.01
    || fxCreativeActive;
  if (!chainActive) {
    const [l, r] = stereoOf(tuned.pcm, frames);
    return { pcm: { sampleRate: sr, channels: [l, r] }, tail: 0, analysis: tuned.analysis };
  }
  const delaySec = (60 / Math.max(1, bpm)) * p.delayDivisionBeats;
  const hasSpace = p.delayMix > 0.01 || p.reverbMix > 0.01
    || (fxExplicit && (fx.chorus > 0.02 || fx.stutter > 0.02));
  const tail = hasSpace
    ? clamp(Math.max(p.reverbDecaySec * 0.55, delaySec * (1 + p.delayFeedback * 3))
      * (0.45 + settings.space), 0.25, 2)
    : 0;
  const totalFrames = frames + Math.round(tail * sr);
  const dry = stereoOf(tuned.pcm, frames);

  // Pre-gain di staging: gate/compressore vedono il livello normalizzato.
  if (stagingGainDb !== 0) {
    const pre = dbToLin(stagingGainDb);
    for (const c of dry) for (let i = 0; i < c.length; i++) c[i] *= pre;
  }
  // Catena dry: gate → HPF → EQ → de-esser → compressore → saturazione.
  // De-esser DOPO l'EQ di presenza/aria: prima, l'EQ ri-alzava proprio
  // la sibilanza appena tolta.
  if (p.gateRangeDb > 0) applyGate(dry, sr, p);
  if (p.highpassHz > 20) {
    const hpf = biquadCoeffs('highpass', sr, p.highpassHz, 0.707);
    runBiquad(dry[0], hpf); runBiquad(dry[1], hpf);
  }
  const eq: Biquad[] = [
    biquadCoeffs('lowshelf', sr, p.lowShelfHz, 0.707, p.lowShelfDb),
    biquadCoeffs('peaking', sr, p.mudFreqHz, p.mudQ, p.mudCutDb),
    biquadCoeffs('peaking', sr, p.presenceFreqHz, p.presenceQ, p.presenceDb),
    biquadCoeffs('highshelf', sr, p.airFreqHz, 0.707, p.airDb),
  ];
  for (const coeff of eq) { runBiquad(dry[0], coeff); runBiquad(dry[1], coeff); }
  if (p.deesserAmount > 0) applyDeesser(dry, sr, p);
  applyCompressor(dry, sr, p.compThresholdDb, p.compRatio, p.compAttackMs,
    p.compReleaseMs, p.compKneeDb, p.compMakeupDb, p.compMaxGrDb ?? 7);
  applySaturation(dry, p.saturation);
  const gain = dbToLin(p.gainDb - stagingGainDb);
  if (gain !== 1) for (const c of dry) for (let i = 0; i < c.length; i++) c[i] *= gain;

  if (fxCreativeActive) applyPluginCreative(dry, dry, frames, sr, bpm, fx, m?.noteEdits ?? []);
  const out: [Float32Array, Float32Array] = [new Float32Array(totalFrames), new Float32Array(totalFrames)];
  out[0].set(dry[0]); out[1].set(dry[1]);

  // Modulazione dello spazio per sezione (ritornello più aperto, strofa
  // più asciutta): solo mix, mai intensità dell'Auto-Tune.
  const spaceFactor = (section: string) =>
    isChorusSection(section) ? 1.25 : /^(intro|outro)/i.test(section) ? 0.75 : 0.9;
  const baseFactor = spaceFactor(baseSection);

  // THROW: delay/reverb NON continui. Il send si apre solo sull'ultima
  // parola prima di un vuoto vero (≥0,28 s, fine frase/quartina) e il
  // return viene duckato quando la voce riprende: niente stanza vuota,
  // niente code sopra le consonanti, lead asciutta davanti. Uno slider
  // manuale toccato lascia un floor basso (scelta esplicita dell'utente).
  const sendEnv = new Float32Array(totalFrames);
  const returnEnv = new Float32Array(totalFrames).fill(0.22);
  {
    const hopS = Math.max(1, Math.round(sr * 0.005));
    const winCount = Math.ceil(totalFrames / hopS);
    const winDb = new Float32Array(winCount).fill(-Infinity);
    for (let w = 0; w < winCount; w++) {
      const a = w * hopS; const b = Math.min(frames, a + hopS);
      if (b <= a) continue;
      let e = 0;
      for (let i = a; i < b; i++) { const m = (dry[0][i] + dry[1][i]) / 2; e += m * m; }
      winDb[w] = linToDb(Math.sqrt(e / (b - a)));
    }
    const sorted = [...winDb].filter(Number.isFinite).sort((a, b) => a - b);
    const refDb = sorted.length ? sorted[Math.floor(sorted.length * 0.85)] : -30;
    const thrDb = Math.max(-54, refDb - 22);
    const active = Array.from(winDb, v => v >= thrDb);
    const floor = Math.max(chainSpaceFloor,
      (manualTouched('delay', m?.delay) || manualTouched('reverb', m?.reverb)
        || (fxExplicit && fx.throw > 0.62)) ? 0.3
        : track.kind === 'Cori' ? 0.12 : 0);
    sendEnv.fill(floor);
    let w = 0;
    while (w < winCount) {
      if (active[w]) { w++; continue; }
      let end = w;
      while (end < winCount && !active[end]) end++;
      const gapSec = (end - w) * hopS / sr;
      const hadVoiceBefore = w > 0 && active.slice(0, w).some(Boolean);
      if (hadVoiceBefore && gapSec >= 0.28) {
        // Apri il send sull'ultima parola (lookahead 170 ms) e chiudilo
        // prima che la voce riprenda; return pieno solo nel vuoto.
        const openStart = Math.max(0, w * hopS - Math.round(sr * 0.17));
        const gapStart = w * hopS;
        const gapEnd = Math.min(totalFrames, end * hopS);
        for (let i = openStart; i < gapEnd; i++) {
          const ramp = i < gapStart
            ? smoothstep((i - openStart) / Math.max(1, gapStart - openStart)) : 1;
          const close = clamp01((gapEnd - i) / Math.max(1, sr * 0.04));
          sendEnv[i] = Math.max(sendEnv[i], ramp * Math.min(1, close + 0.15));
        }
        for (let i = gapStart; i < gapEnd; i++) {
          const fadeIn = clamp01((i - gapStart) / Math.max(1, sr * 0.03));
          const fadeOut = clamp01((gapEnd - i) / Math.max(1, sr * 0.06));
          returnEnv[i] = Math.max(returnEnv[i], 0.22 + 0.78 * Math.min(fadeIn, fadeOut));
        }
      }
      w = end;
    }
  }

  // Doubler modulato incrociato: larghezza senza spostare il centro.
  if (p.doublerMix > 0.01) {
    const baseDelay = (p.doublerDelayMs / 1000) * sr;
    const depth = Math.min(baseDelay * 0.35, sr * 0.0035) * (0.5 + p.width);
    const read = (c: Float32Array, pos: number) => {
      const j = Math.floor(pos); const frac = pos - j;
      if (j < 0 || j >= c.length) return 0;
      return c[j] * (1 - frac) + (c[j + 1] ?? 0) * frac;
    };
    let modGain = 1;
    const modCoef = envCoef(60, sr);
    for (let i = 0; i < totalFrames; i++) {
      if ((i & 1023) === 0) {
        const target = spaceFactor(sectionAt(Math.min(i / sr, clip.duration))) / baseFactor;
        modGain = target + modCoef ** 1024 * (modGain - target);
      }
      const t = i / sr;
      const lfoL = Math.sin(2 * Math.PI * 0.37 * t);
      const lfoR = Math.sin(2 * Math.PI * 0.41 * t + 1.7);
      const mixAmt = p.doublerMix * modGain;
      out[0][i] += mixAmt * read(dry[1], i - baseDelay - depth * lfoL);
      out[1][i] += mixAmt * read(dry[0], i - baseDelay * 1.35 - depth * lfoR);
    }
  }

  // Delay ping-pong sul BPM con lowpass nel feedback.
  if (p.delayMix > 0.01) {
    const delaySamples = Math.max(1, Math.round(delaySec * sr));
    const bufL = new Float32Array(delaySamples);
    const bufR = new Float32Array(delaySamples);
    const lpCoef = 1 - Math.exp((-2 * Math.PI * p.delayLowpassHz) / sr);
    const hpA = Math.exp(-2 * Math.PI * (p.delayHighpassHz ?? 380) / sr);
    const feedback = Math.min(p.delayFeedback, 0.38);
    let idx = 0; let lpL = 0; let lpR = 0; let modGain = 1;
    let hpInL = 0; let hpOutL = 0; let hpInR = 0; let hpOutR = 0;
    const modCoef = envCoef(60, sr);
    for (let i = 0; i < totalFrames; i++) {
      if ((i & 1023) === 0) {
        const target = spaceFactor(sectionAt(Math.min(i / sr, clip.duration))) / baseFactor;
        modGain = target + modCoef ** 1024 * (modGain - target);
      }
      // Ingresso filtrato (HP 380 + LP nel loop): il throw è una coda
      // telefonica nel vuoto, non una seconda voce piena che fa guerra.
      const rawL = i < frames ? dry[0][i] * sendEnv[i] : 0;
      const rawR = i < frames ? dry[1][i] * sendEnv[i] : 0;
      const inL = hpA * (hpOutL + rawL - hpInL); hpInL = rawL; hpOutL = inL;
      const inR = hpA * (hpOutR + rawR - hpInR); hpInR = rawR; hpOutR = inR;
      const wetL = bufL[idx]; const wetR = bufR[idx];
      lpL += lpCoef * (wetR - lpL); // feedback incrociato = ping-pong
      lpR += lpCoef * (wetL - lpR);
      bufL[idx] = inL + lpL * feedback;
      bufR[idx] = inR + lpR * feedback;
      const mixAmt = p.delayMix * modGain * returnEnv[i];
      out[0][i] += mixAmt * wetL;
      out[1][i] += mixAmt * wetR;
      idx = (idx + 1) % delaySamples;
    }
  }

  // Riverbero algoritmico (Freeverb semplificato): 4 comb smorzati +
  // 2 allpass per canale, lunghezze decorrelate L/R, predelay.
  if (p.reverbMix > 0.01) {
    const predelay = Math.max(0, Math.round((p.reverbPredelayMs / 1000) * sr));
    const combBase = [1116, 1188, 1277, 1356];
    const allpassBase = [556, 441];
    const makeChannel = (spread: number) => ({
      combs: combBase.map(len => {
        const size = Math.max(16, Math.round(((len + spread) * sr) / 44100));
        return {
          buf: new Float32Array(size), idx: 0, store: 0,
          feedback: clamp(10 ** ((-3 * size) / (sr * Math.max(0.2, p.reverbDecaySec))), 0, 0.92),
        };
      }),
      allpasses: allpassBase.map(len => ({
        buf: new Float32Array(Math.max(8, Math.round(((len + spread) * sr) / 44100))), idx: 0,
      })),
    });
    const chans = [makeChannel(0), makeChannel(23)];
    const damp = clamp01(p.reverbDamping);
    let modGain = 1;
    const modCoef = envCoef(60, sr);
    for (let i = 0; i < totalFrames; i++) {
      if ((i & 1023) === 0) {
        const target = spaceFactor(sectionAt(Math.min(i / sr, clip.duration))) / baseFactor;
        modGain = target + modCoef ** 1024 * (modGain - target);
      }
      const srcIdx = i - predelay;
      for (let ch = 0; ch < 2; ch++) {
        const input = srcIdx >= 0 && srcIdx < frames ? dry[ch][srcIdx] * sendEnv[srcIdx] * 0.45 : 0;
        let wet = 0;
        for (const comb of chans[ch].combs) {
          const y = comb.buf[comb.idx];
          comb.store = y * (1 - damp) + comb.store * damp;
          comb.buf[comb.idx] = input + comb.store * comb.feedback;
          comb.idx = (comb.idx + 1) % comb.buf.length;
          wet += y;
        }
        wet *= 0.25;
        for (const ap of chans[ch].allpasses) {
          const buffered = ap.buf[ap.idx];
          const y = -wet + buffered;
          ap.buf[ap.idx] = wet + buffered * 0.5;
          ap.idx = (ap.idx + 1) % ap.buf.length;
          wet = y;
        }
        out[ch][i] += p.reverbMix * modGain * returnEnv[i] * wet;
      }
    }
  }

  if (fxCreativeActive) applyPluginParallel(dry, out, frames, sr, bpm, fx);
  return { pcm: { sampleRate: sr, channels: out }, tail, analysis: tuned.analysis };
}

/* ------------------------------------------------------------------ */
/* Loudness (BS.1770 approssimata) e true peak                         */
/* ------------------------------------------------------------------ */

/**
 * Loudness integrata con K-weighting (shelf + highpass RLB), blocchi da
 * 400 ms con hop 100 ms, gate assoluto −70 LUFS e relativo −10 LU.
 * True peak stimato con interpolazione sinc finestrata attorno ai picchi
 * locali rilevanti (sovracampionamento effettivo ~8× sui candidati).
 * Silenzio: lufs/peak = −Infinity (misura onesta, nessun numero inventato).
 */
export function measureLoudness(pcm: Pcm): { lufs: number; truePeakDb: number; samplePeakDb: number } {
  const sr = pcm.sampleRate;
  const chans = pcm.channels.filter(c => c.length);
  const frames = chans[0]?.length ?? 0;
  let samplePeak = 0;
  for (const c of chans) for (const v of c) samplePeak = Math.max(samplePeak, Math.abs(v));
  if (!frames || samplePeak === 0)
    return { lufs: -Infinity, truePeakDb: -Infinity, samplePeakDb: -Infinity };

  // True peak: candidati = massimi locali sopra metà del picco globale,
  // interpolati con sinc finestrato (coefficienti precalcolati per fase).
  let truePeak = samplePeak;
  const taps = 32;
  const phaseCoefs: { offset: number; coefs: Float64Array }[] = [];
  for (let phase = -7; phase <= 7; phase++) {
    if (phase === 0) continue;
    const pos = phase / 8;
    const from = Math.ceil(pos - taps / 2);
    const coefs = new Float64Array(taps);
    let norm = 0;
    for (let k = 0; k < taps; k++) {
      const t = pos - (from + k);
      const sinc = Math.abs(t) < 1e-9 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t);
      coefs[k] = sinc * (0.5 + 0.5 * Math.cos((2 * Math.PI * t) / taps));
      norm += coefs[k];
    }
    for (let k = 0; k < taps; k++) coefs[k] /= norm;
    phaseCoefs.push({ offset: from, coefs });
  }
  for (const c of chans) {
    const candidates: number[] = [];
    for (let i = 1; i < c.length - 1; i++) {
      const a = Math.abs(c[i]);
      if (a > samplePeak * 0.5 && a >= Math.abs(c[i - 1]) && a >= Math.abs(c[i + 1]))
        candidates.push(i);
    }
    const stride = candidates.length > 60000 ? Math.ceil(candidates.length / 60000) : 1;
    for (let ci = 0; ci < candidates.length; ci += stride) {
      const center = candidates[ci];
      for (const { offset, coefs } of phaseCoefs) {
        let acc = 0;
        const from = center + offset;
        for (let k = 0; k < taps; k++) acc += coefs[k] * (c[from + k] ?? 0);
        const a = Math.abs(acc);
        if (a > truePeak) truePeak = a;
      }
    }
  }

  // K-weighting: pre-filtro shelf + RLB highpass (parametri BS.1770).
  const shelf = biquadCoeffs('highshelf', sr, 1681.97, 0.7071, 3.9998);
  const rlb = biquadCoeffs('highpass', sr, 38.135, 0.5003);
  const block = Math.max(1, Math.round(sr * 0.4));
  const hop = Math.max(1, Math.round(sr * 0.1));
  const blockEnergy: number[] = [];
  // Energia blocchi in streaming: niente copie K-weighted né prefissi Float64.
  const states = chans.map(() => ({ shelf: {x1:0,x2:0,y1:0,y2:0}, rlb: {x1:0,x2:0,y1:0,y2:0} }));
  const runSample = (x:number, c:Biquad, s:{x1:number;x2:number;y1:number;y2:number}) => {
    const y = c.b0*x + c.b1*s.x1 + c.b2*s.x2 - c.a1*s.y1 - c.a2*s.y2;
    s.x2=s.x1; s.x1=x; s.y2=s.y1; s.y1=y; return y;
  };
  const active: { start:number; sum:number }[] = [];
  for (let i=0;i<frames;i++) {
    if (i % hop === 0) active.push({ start:i, sum:0 });
    let energy=0;
    for (let ch=0;ch<chans.length;ch++) {
      const y=runSample(runSample(chans[ch][i] ?? 0,shelf,states[ch].shelf),rlb,states[ch].rlb);
      energy += y*y;
    }
    for (const a of active) a.sum += energy;
    while (active.length && (i+1-active[0].start >= block || i === frames-1)) {
      const a=active.shift()!; const len=Math.min(block,frames-a.start);
      if (len >= block*0.5 || !blockEnergy.length) blockEnergy.push(a.sum/len);
      if (i !== frames-1) break;
    }
  }
  const toLufs = (z: number) => -0.691 + 10 * Math.log10(z);
  const absGated = blockEnergy.filter(z => z > 0 && toLufs(z) > -70);
  if (!absGated.length)
    return { lufs: -Infinity, truePeakDb: linToDb(truePeak), samplePeakDb: linToDb(samplePeak) };
  const ungated = toLufs(absGated.reduce((a, b) => a + b, 0) / absGated.length);
  const relGated = absGated.filter(z => toLufs(z) > ungated - 10);
  const gated = relGated.length ? relGated : absGated;
  const lufs = toLufs(gated.reduce((a, b) => a + b, 0) / gated.length);
  return { lufs, truePeakDb: linToDb(truePeak), samplePeakDb: linToDb(samplePeak) };
}

/**
 * Limiter lookahead stereo collegato: finestra scorrevole sul picco
 * futuro (deque monotona, O(n)), attacco distribuito sul lookahead e
 * rilascio limitato in pendenza. Il ceiling è sul picco di campione;
 * chi chiama lascia margine per il true peak.
 */
function applyLimiter(ch: [Float32Array, Float32Array], sr: number, ceilingDb: number): void {
  const n = ch[0].length;
  if (!n) return;
  const ceiling = dbToLin(ceilingDb);
  const look = Math.max(1, Math.round(sr * 0.008));
  const need = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const peak = Math.max(Math.abs(ch[0][i]), Math.abs(ch[1][i]));
    need[i] = peak > ceiling ? ceiling / peak : 1;
  }
  const gain = new Float32Array(n);
  const deque: number[] = [];
  let dequeHead = 0;
  for (let i = n - 1; i >= 0; i--) {
    while (deque.length > dequeHead && need[deque[deque.length - 1]] >= need[i]) deque.pop();
    deque.push(i);
    while (deque[dequeHead] > i + look) dequeHead++;
    gain[i] = need[deque[dequeHead]];
  }
  const attackStep = 1 / look;
  for (let i = n - 2; i >= 0; i--) gain[i] = Math.min(gain[i], gain[i + 1] + attackStep);
  // Release lenta (160 ms a fondo scala): a 90 ms il gain risaliva tra
  // un colpo di kick e l'altro = pumping udibile sulla voce.
  const releaseStep = 1 / (0.16 * sr);
  for (let i = 1; i < n; i++) gain[i] = Math.min(gain[i], gain[i - 1] + releaseStep);
  for (let i = 0; i < n; i++) { ch[0][i] *= gain[i]; ch[1][i] *= gain[i]; }
}

/**
 * Master automatico: EQ leggera, glue compression, gain verso circa
 * −14 LUFS e limiter lookahead con ceiling circa −1 dBTP.
 * Sorgenti silenziose o debolissime non vengono esplose: il gain è
 * limitato e sotto −60 LUFS il segnale resta com'è.
 */
export function masterPcm(pcm: Pcm, settings: StudioSettings, inPlace = false): {
  pcm: Pcm;
  before: { lufs: number; truePeakDb: number };
  after: { lufs: number; truePeakDb: number };
  gainDb: number; limiterGrDb: number; targetLufs: number;
} {
  const s = normalizeStudioSettings(settings);
  const sr = pcm.sampleRate;
  const frames = pcm.channels[0]?.length ?? 0;
  const beforeM = measureLoudness(pcm);
  const before = { lufs: beforeM.lufs, truePeakDb: beforeM.truePeakDb };
  if (!frames || !Number.isFinite(beforeM.lufs) || beforeM.lufs < -60)
    return { pcm: clonePcm(pcm), before, after: { ...before }, gainDb: 0, limiterGrDb: 0, targetLufs: -14 };

  const [l, r] = inPlace && pcm.channels.length >= 2 && pcm.channels[0].length === frames && pcm.channels[1].length === frames ? [pcm.channels[0], pcm.channels[1]] as [Float32Array,Float32Array] : stereoOf(pcm, frames);
  const ch: [Float32Array, Float32Array] = [l, r];
  const mix = s.mixMaster;
  const eq: Biquad[] = [
    biquadCoeffs('highpass', sr, 24, 0.707),
    biquadCoeffs('lowshelf', sr, 120, 0.707, -0.5 * mix),
    biquadCoeffs('peaking', sr, 3500, 0.8, 0.4 * mix),
    biquadCoeffs('highshelf', sr, 11000, 0.707, 0.5 * mix),
  ];
  for (const coeff of eq) { runBiquad(ch[0], coeff); runBiquad(ch[1], coeff); }
  // Glue leggera con detector HP (niente pumping da 808) e GR max 2,5 dB.
  applyCompressor(ch, sr, -16, 1 + 0.55 * mix, 30, 220, 8, 0.5 * mix, 2.5);

  const targetLufs = lerp(-16.5, -14, mix) + (s.masterDrive - 0.5) * 4;
  const ceilingDb = -1.35 + (s.masterCeiling - 0.5) * 1.6; // tetto limiter touch, anti-drop
  const current: Pcm = { sampleRate: sr, channels: ch };
  let afterM = measureLoudness(current);
  let totalGainDb = 0; let limiterGrDb = 0;
  for (let pass = 0; pass < 2; pass++) {
    if (!Number.isFinite(afterM.lufs)) break;
    let wanted = clamp(targetLufs - afterM.lufs, -8, 9);
    // Budget limiter (anti-drop/pumping): mai più di ~3,5 dB di GR per
    // inseguire i -14 LUFS. Se il crest del mix non lo permette si
    // accetta un master un po' più piano ma integro: un calo/pompaggio
    // è un veto, 1 LUFS in meno no.
    const peakAfterGainDb = afterM.truePeakDb + wanted;
    const grNeeded = peakAfterGainDb - ceilingDb;
    if (grNeeded > 3.5) wanted -= grNeeded - 3.5;
    if (Math.abs(wanted) < 0.15 && afterM.truePeakDb <= -0.95) break;
    const gain = dbToLin(wanted);
    for (const c of ch) for (let i = 0; i < c.length; i++) c[i] *= gain;
    totalGainDb += wanted;
    limiterGrDb = Math.max(limiterGrDb, Math.max(0, afterM.truePeakDb + wanted - ceilingDb));
    applyLimiter(ch, sr, ceilingDb);
    afterM = measureLoudness(current);
    if (afterM.lufs >= targetLufs - 0.4 || afterM.truePeakDb > -1.15) break;
  }
  return {
    pcm: current, before,
    after: { lufs: afterM.lufs, truePeakDb: afterM.truePeakDb },
    gainDb: totalGainDb, limiterGrDb, targetLufs,
  };
}

/* ------------------------------------------------------------------ */
/* Render completo del mix                                             */
/* ------------------------------------------------------------------ */

const abortError = () => {
  const e = new Error('Render annullato.');
  e.name = 'AbortError';
  return e;
};
const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));
const panGains = (pan: number): [number, number] => {
  const angle = ((clamp(pan, -1, 1) + 1) * Math.PI) / 4;
  return [Math.cos(angle), Math.sin(angle)];
};

/**
 * Render unico per ascolto ed export (stesso risultato).
 * - Mix/master OFF e Auto-Tune OFF: bypass grezzo vero (mixPcm).
 * - Mix OFF, Auto-Tune ON: solo correzione dove accesa + volume/pan/
 *   fade/beat; niente catena, ducking o master.
 * - Mix ON, Auto-Tune OFF: mix/master completi senza pitch correction.
 * - Stem: traccia processata con limiter di sicurezza, senza loudness
 *   master aggressivo. Voices/mix processati: master verso −14 LUFS.
 * Progresso per fasi/clip, AbortSignal controllato tra clip e fasi,
 * yield periodico per non bloccare la UI.
 */
export async function renderStudioMix(args: {
  project: Project; beat: Pcm | null; sources: Map<string, Pcm>; duration: number;
  mode: 'mix' | 'voices' | 'stem'; onlyTrackId?: string;
} & RenderOptions): Promise<{
  pcm: Pcm; key: DetectedKey; analysis: StudioAnalysis;
  loudness: { before: { lufs: number; truePeakDb: number }; after: { lufs: number; truePeakDb: number } };
  tail: number; warnings?: string[];
  quality?: {
    antiDropVeto: boolean; pumpingDb: number; worstSection?: string;
    worstSectionDeltaDb: number; monoCorrelation: number; monoLossDb: number;
    beatGainDb: number; masterGainDb: number; limiterGrDb: number;
    voiceActiveDb: number; beatActiveDb: number;
  };
}> {
  const { project, mode, onlyTrackId, signal, onProgress } = args;
  const warnings: string[] = [];
  const settings = normalizeStudioSettings(project.studio);
  const duration = Math.max(0.01, args.duration);
  const checkAbort = () => { if (signal?.aborted) throw abortError(); };
  const progress = (phase: string, ratio: number) =>
    onProgress?.({ phase, ratio: clamp01(ratio) });

  const anySolo = project.tracks.some(t => t.solo);
  const audibleTracks = project.tracks.filter(t => {
    if (onlyTrackId?.startsWith('generated:'))
      return t.manual?.generatedKind === onlyTrackId.slice('generated:'.length);
    if (onlyTrackId) return t.id === onlyTrackId;
    if (mode === 'stem') return true;
    return !t.muted && (!anySolo || t.solo);
  });
  const audibleClips: { track: Track; clip: Clip }[] = [];
  for (const track of audibleTracks)
    for (const clip of track.clips)
      if (clip.active !== false && args.sources.has(clip.sourceId))
        audibleClips.push({ track, clip });

  checkAbort();
  progress('tonalita', 0.03);
  const sampleRate = args.beat?.sampleRate
    || args.sources.values().next().value?.sampleRate || 44100;
  const beat = args.beat ? resamplePcm(args.beat, sampleRate) : null;
  const sourceCache = new Map<string, Pcm>();
  const sourceOf = (id: string): Pcm => {
    let src = sourceCache.get(id);
    if (!src) {
      src = resamplePcm(args.sources.get(id)!, sampleRate);
      sourceCache.set(id, src);
    }
    return src;
  };
  // Stem Originale demo: copia esatta delle clip sorgente, senza
  // Auto-Tune, effetti, limiter, volume/pan o fade della traccia.
  if (mode === 'stem' && audibleTracks.length === 1
      && audibleTracks[0].manual?.generatedKind === 'originale') {
    const frames = Math.round(duration * sampleRate);
    const channels = [new Float32Array(frames), new Float32Array(frames)];
    for (const { clip } of audibleClips) {
      const src = sourceOf(clip.sourceId);
      const startFrame = Math.round(clip.start * sampleRate);
      const sourceFrame = Math.round(clip.sourceStart * sampleRate);
      const clipFrames = Math.round(clip.duration * sampleRate);
      for (let ch = 0; ch < 2; ch++) {
        const source = src.channels[Math.min(ch, src.channels.length - 1)];
        for (let i = 0; i < clipFrames; i++) {
          const at = startFrame + i;
          if (at >= 0 && at < frames) channels[ch][at] += source[sourceFrame + i] ?? 0;
        }
      }
    }
    const pcm: Pcm = { sampleRate, channels };
    const measured = measureLoudness(pcm);
    const loud = { lufs: measured.lufs, truePeakDb: measured.truePeakDb };
    const key = detectKey({ beat: beat ?? undefined, voices: [], keyText: project.key, settings });
    progress('fatto', 1);
    return {
      pcm, key,
      analysis: { key, notes: 0, correctedNotes: 0, medianCorrectionCents: 0, voicedRatio: 0 },
      loudness: { before: loud, after: { ...loud } }, tail: 0, warnings,
    };
  }
  const voiceSources = [...new Set(audibleClips.map(c => c.clip.sourceId))].map(sourceOf);
  const key = detectKey({
    beat: beat ?? undefined, voices: voiceSources, keyText: project.key, settings,
  });
  await tick(); checkAbort();

  const manualProcessing = settings.enabled && project.tracks.some(t =>
    (t.manual?.touched?.length ?? 0) > 0
    || ['clean','presence','compression','saturation','delay','reverb','width']
      .some(key => Math.abs(Number(t.manual?.[key as keyof typeof t.manual] ?? 0.5) - 0.5) > 0.0001));
  // Bypass grezzo vero: nessuna alterazione oltre volume/pan/fade/tagli.
  if (!studioProcessingActive(settings) && !manualProcessing) {
    progress('mix-grezzo', 0.6);
    const pcm = mixPcm({
      sampleRate, duration, beat: beat ?? undefined,
      beatVolume: project.beatVolume, beatPan: project.beatPan,
      tracks: project.tracks, sources: args.sources,
      includeBeat: mode === 'mix', voicesOnly: mode !== 'mix', onlyTrackId,
    });
    const m = measureLoudness(pcm);
    const loud = { lufs: m.lufs, truePeakDb: m.truePeakDb };
    progress('fatto', 1);
    return {
      pcm, key,
      analysis: { key, notes: 0, correctedNotes: 0, medianCorrectionCents: 0, voicedRatio: 0 },
      loudness: { before: loud, after: { ...loud } }, tail: 0, warnings,
    };
  }

  const parsed = parseLyrics(project.text ?? '');
  const groups = parsed.groups;
  const timeline = buildTimeline(parsed, project.bpm, project.attacks, project.offset, activeAlignmentBars(project));
  // 2.7: l'editor NON genera doppie/sporche/armonie. Le spunte
  // production.doubles/sporche/harmonies valgono solo per la Demo
  // pronta, che materializza le tracce prima del render; qui suonano
  // solo tracce esistenti (registrate da Alessandro o già materializzate).
  const maxFrames = Math.ceil((duration + 2) * sampleRate);
  const voiceBus: [Float32Array, Float32Array] = [new Float32Array(maxFrames), new Float32Array(maxFrames)];
  let tail = 0;
  let notes = 0; let correctedNotes = 0;
  let voicedWeighted = 0; let voicedWeight = 0;
  const correctionValues: number[] = [];

  for (let idx = 0; idx < audibleClips.length; idx++) {
    checkAbort();
    const { track, clip } = audibleClips[idx];
    progress('voci', 0.08 + 0.62 * (audibleClips.length ? idx / audibleClips.length : 1));
    const processed = processVoiceClip({
      source: sourceOf(clip.sourceId), clip, track, settings, key,
      bpm: project.bpm, offset: project.offset, groups,
      attacks: project.attacks, timeline,
    });
    notes += processed.analysis.notes;
    correctedNotes += processed.analysis.correctedNotes;
    voicedWeighted += processed.analysis.voicedRatio * clip.duration;
    voicedWeight += clip.duration;
    if (processed.analysis.correctedNotes > 0)
      correctionValues.push(processed.analysis.medianCorrectionCents);
    tail = Math.max(tail, clamp(clip.start + clip.duration + processed.tail - duration, 0, 2));

    const [gl, gr] = panGains(track.pan);
    const volL = track.volume * gl; const volR = track.volume * gr;
    const startFrame = Math.max(0, Math.round(clip.start * sampleRate));
    const clipFrames = Math.round(clip.duration * sampleRate);
    const fadeIn = Math.max(0, clip.fadeIn); const fadeOut = Math.max(0, clip.fadeOut);
    const srcL = processed.pcm.channels[0]; const srcR = processed.pcm.channels[1] ?? srcL;
    const limit = Math.min(srcL.length, maxFrames - startFrame);
    for (let i = 0; i < limit; i++) {
      const t = i / sampleRate;
      let g = 1;
      if (fadeIn > 0 && t < fadeIn) g *= smoothstep(t / fadeIn);
      if (fadeOut > 0.05 && t > clip.duration - fadeOut)
        g *= Math.max(0, (clip.duration - t) / fadeOut); // fade lungo: anche il tail si chiude
      else if (fadeOut > 0 && i < clipFrames && t > clip.duration - fadeOut)
        g *= Math.max(0, (clip.duration - t) / fadeOut); // anti-click: il tail resta
      if (g === 0) continue;
      voiceBus[0][startFrame + i] += srcL[i] * volL * g;
      voiceBus[1][startFrame + i] += srcR[i] * volR * g;
    }
    await tick(); // yield tra una clip e l'altra: UI reattiva, abort possibile
  }
  checkAbort();
  progress('mix', 0.78);

  const outFrames = Math.round((duration + tail) * sampleRate);
  const mix: [Float32Array, Float32Array] = [
    voiceBus[0].subarray(0, outFrames), voiceBus[1].subarray(0, outFrames),
  ];

  // 2.10 REGOLA FERREA: effetti/Auto-Tune/plugin/master toccano SOLO la
  // voce. Il beat viene aggiunto grezzo alla fine: niente gain automatico,
  // niente ducking, niente EQ/comp/limiter/master sul beat o sul mix.
  // Auto Mix bilancia alzando/abbassando la VOCE, mai il beat.
  const beatGainDb = 0; let voiceActiveDb = -Infinity; let beatActiveDb = -Infinity;
  let masterGainDb = 0; let limiterGrDb = 0;
  let before: { lufs: number; truePeakDb: number };
  let after: { lufs: number; truePeakDb: number };
  const beatFrames = mode === 'mix' ? Math.min(
    Math.round(duration * sampleRate), beat?.channels[0]?.length ?? 0, outFrames) : 0;
  voiceActiveDb = activeRmsDb({ sampleRate, channels: mix });
  if (mode === 'mix' && beat && beatFrames > 0) {
    const rawBeatDb = activeRmsDb({
      sampleRate,
      channels: [beat.channels[0].subarray(0, beatFrames),
        (beat.channels[1] ?? beat.channels[0]).subarray(0, beatFrames)],
    });
    if (Number.isFinite(rawBeatDb))
      beatActiveDb = rawBeatDb + linToDb(Math.max(project.beatVolume, 1e-9));
  }
  // Master/limiter SOLO sul bus voce, prima di aggiungere il beat.
  progress('master', 0.9);
  if (mode !== 'stem' && settings.enabled && settings.production.master) {
    const mastered = masterPcm({ sampleRate, channels: mix }, settings, true);
    before = mastered.before; after = mastered.after;
    masterGainDb = mastered.gainDb; limiterGrDb = mastered.limiterGrDb;
  } else {
    const beforeM = measureLoudness({ sampleRate, channels: mix });
    before = { lufs: beforeM.lufs, truePeakDb: beforeM.truePeakDb };
    after = { ...before };
    const originalStem = mode === 'stem' && audibleTracks.length === 1
      && audibleTracks[0].manual?.generatedKind === 'originale';
    if (!originalStem && beforeM.truePeakDb > -1
      && (mode === 'stem' || studioProcessingActive(settings) || manualProcessing)) {
      applyLimiter(mix, sampleRate, -1.35); // solo voce: mix qui è ancora voiceBus
      const m = measureLoudness({ sampleRate, channels: mix });
      after = { lufs: m.lufs, truePeakDb: m.truePeakDb };
    }
  }
  // Bilanciamento DOPO il master voce: regola solo la voce sul beat.
  if (mode === 'mix' && settings.enabled && settings.production.mix
    && Number.isFinite(beatActiveDb)) {
    const nowVoiceDb = activeRmsDb({ sampleRate, channels: mix });
    if (Number.isFinite(nowVoiceDb) && nowVoiceDb > -50) {
      const voiceGainDb = clamp((beatActiveDb + 0.5) - nowVoiceDb, -6, 6);
      if (Math.abs(voiceGainDb) >= 0.4) {
        const g = dbToLin(voiceGainDb);
        for (const c of mix) for (let i = 0; i < c.length; i++) c[i] *= g;
      }
    }
  }
  // Headroom anti-clipping SOLO sulla voce: picco esatto su tutti i
  // frame; se il beat da solo supera il ceiling non azzeriamo la voce
  // in silenzio (floor 0,25 + warning), il beat resta intatto.
  if (mode === 'mix' && beat && beatFrames > 0) {
    const panH = clamp(project.beatPan, -1, 1);
    const vL = project.beatVolume * (1 - Math.max(0, panH));
    const vR = project.beatVolume * (1 + Math.min(0, panH));
    const bL = beat.channels[0]; const bR = beat.channels[1] ?? bL;
    const ceiling = dbToLin(-1);
    const peakAt = (scale: number) => {
      let pk = 0;
      for (let i = 0; i < beatFrames; i++) {
        pk = Math.max(pk, Math.abs(mix[0][i] * scale + (bL?.[i] ?? 0) * vL),
          Math.abs(mix[1][i] * scale + (bR?.[i] ?? 0) * vR));
      }
      return pk;
    };
    if (peakAt(1) > ceiling) {
      let best = 0.25;
      for (let scale = 1; scale >= 0.25; scale -= 0.01)
        if (peakAt(scale) <= ceiling) { best = scale; break; }
      if (best === 0.25 && peakAt(0.25) > ceiling)
        warnings.push('Beat già al limite: voce abbassata al minimo sicuro, beat lasciato intatto. Abbassa il volume beat per evitare distorsione.');
      for (const c of mix) for (let i = 0; i < c.length; i++) c[i] *= best;
    }
  }
  if (mode === 'mix' && beat) {
    // Pan lineare con centro = 1: a pan 0 il beat entra bit-identico
    // (solo il volume beat scelto da Alessandro, nessun altro gain).
    const pan = clamp(project.beatPan, -1, 1);
    const volL = project.beatVolume * (1 - Math.max(0, pan));
    const volR = project.beatVolume * (1 + Math.min(0, pan));
    const beatL = beat.channels[0]; const beatR = beat.channels[1] ?? beatL;
    for (let i = 0; i < beatFrames; i++) {
      mix[0][i] += (beatL?.[i] ?? 0) * volL;
      mix[1][i] += (beatR?.[i] ?? 0) * volR;
    }
  }
  await tick(); checkAbort();

  let pcm: Pcm = { sampleRate, channels: mix };
  { const fm = measureLoudness(pcm); after = { lufs: fm.lufs, truePeakDb: fm.truePeakDb }; }
  progress('master', 0.9);
  // Livelli pre-master per il gate anti-drop a pari volume: si giudica
  // solo il calo CAUSATO dal processing, non le differenze naturali
  // tra intro/strofa/ritornello dell'arrangiamento.
  const sectionRanges = timeline.groups.length
    ? timeline.groups.map(g => ({ label: g.group.section, start: g.start, end: Math.min(duration, g.end) }))
      .filter(r => r.end - r.start >= 0.8)
    : Array.from({ length: Math.max(1, Math.ceil(duration / 8)) }, (_, i) => ({
      label: `sezione ${i + 1}`, start: i * 8, end: Math.min(duration, (i + 1) * 8),
    }));
  const preSectionDb = sectionRanges.map(r => pcmRmsDb(pcm, r.start, r.end));
  const preWindowDb: { start: number; db: number }[] = [];
  if (mode === 'mix' && settings.enabled)
    for (let t = 0; t + 0.5 <= duration; t += 0.5) {
      const db = pcmRmsDb(pcm, t, t + 0.5);
      if (db > -42) preWindowDb.push({ start: t, db });
    }
  let quality: {
    antiDropVeto: boolean; pumpingDb: number; worstSection?: string;
    worstSectionDeltaDb: number; monoCorrelation: number; monoLossDb: number;
    beatGainDb: number; masterGainDb: number; limiterGrDb: number;
    voiceActiveDb: number; beatActiveDb: number;
  } | undefined;
  if (mode === 'mix' && settings.enabled) {
    // Gate solo misura: nessuna correzione sul mix, il beat resta intatto.
    const relativeDeltas = () => {
      const win = preWindowDb.map(w => pcmRmsDb(pcm, w.start, w.start + 0.5) - w.db)
        .filter(Number.isFinite);
      const sorted = [...win].sort((a, b) => a - b);
      const med = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
      const sec = sectionRanges.map((r, i) => ({
        ...r, deltaDb: pcmRmsDb(pcm, r.start, r.end) - preSectionDb[i] - med,
      })).filter(r => Number.isFinite(r.deltaDb) && preSectionDb[sectionRanges.indexOf(r)] > -55);
      const winRel = win.map(d => d - med).sort((a, b) => a - b);
      const pct = (q: number) => winRel.length
        ? winRel[Math.min(winRel.length - 1, Math.floor(q * winRel.length))] : 0;
      return {
        sec, pumpingDb: winRel.length >= 8 ? pct(0.9) - pct(0.1) : 0,
        worstWindowDb: winRel[0] ?? 0,
      };
    };
    const rel = relativeDeltas();
    const worst = rel.sec.reduce((a, r) => r.deltaDb < a.deltaDb ? r : a,
      rel.sec[0] ?? { label: '', start: 0, end: 0, deltaDb: 0 });
    const mono = monoPhaseGate(pcm);
    quality = {
      antiDropVeto: worst.deltaDb < -1.25 || rel.worstWindowDb < -4 || rel.pumpingDb > 5,
      pumpingDb: rel.pumpingDb, worstSection: worst.label || undefined,
      worstSectionDeltaDb: worst.deltaDb,
      monoCorrelation: mono.correlation, monoLossDb: mono.monoLossDb,
      beatGainDb, masterGainDb, limiterGrDb, voiceActiveDb, beatActiveDb,
    };
    if (quality.antiDropVeto)
      warnings.push(`Gate anti-drop: sezione ${worst.label} a ${worst.deltaDb.toFixed(1)} dB relativi, pumping ${rel.pumpingDb.toFixed(1)} dB. Controlla in A/B a pari volume.`);
  }
  checkAbort();
  progress('fatto', 1);
  return {
    pcm, key,
    analysis: {
      key, notes, correctedNotes,
      medianCorrectionCents: correctionValues.length ? median(correctionValues) : 0,
      voicedRatio: voicedWeight ? voicedWeighted / voicedWeight : 0,
    },
    loudness: { before, after }, tail, warnings, quality,
  };
}

/* ------------------------------------------------------------------ */
/* Chiave di cache del render                                          */
/* ------------------------------------------------------------------ */

/**
 * Chiave deterministica del render: cambia se cambia qualunque cosa
 * rilevante — settings completi (mix, Auto-Tune, scope, barre, tracce),
 * BPM/offset/tonalità/testo (gruppi e ritornelli), volume/pan beat,
 * tipo/volume/pan/mute/solo tracce, posizione/durata/fade/attiva/sorgente
 * delle clip, modalità e sorgenti usate.
 */
export function studioCacheKey(args: {
  project: Project; mode: string; onlyTrackId?: string; sourceIds: string[];
}): string {
  const p = args.project;
  const payload = JSON.stringify({
    v: 'zeno-studio-2.10.0-voice-only-fx',
    mode: args.mode, onlyTrackId: args.onlyTrackId ?? null,
    sourceIds: [...args.sourceIds].sort(),
    beatId: p.beatId, bpm: p.bpm, offset: p.offset, key: p.key, text: p.text, beatEdit: p.beatEdit ?? null,
    attacks: p.attacks ?? [], alignment: p.tracks.flatMap(t=>t.clips.map(c=>c.alignment?{clip:c.id,status:c.alignment.status,bars:c.alignment.bars.map(b=>[b.bar,b.start,b.end,b.status])}:null)),
    beatVolume: p.beatVolume, beatPan: p.beatPan,
    studio: normalizeStudioSettings(p.studio),
    tracks: p.tracks.map(t => ({
      id: t.id, kind: t.kind, volume: t.volume, pan: t.pan,
      name:t.name, manual:t.manual ?? null, muted: t.muted, solo: t.solo,
      clips: t.clips.map(c => ({
        id: c.id, sourceId: c.sourceId, start: c.start, duration: c.duration,
        sourceStart: c.sourceStart, fadeIn: c.fadeIn, fadeOut: c.fadeOut,
        active: c.active !== false,
      })),
    })),
  });
  // cyrb53 doppio seme: collisione trascurabile per una cache locale.
  const hash = (seed: number) => {
    let h1 = 0xdeadbeef ^ seed; let h2 = 0x41c6ce57 ^ seed;
    for (let i = 0; i < payload.length; i++) {
      const ch = payload.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
  };
  return `studio2:${hash(0)}${hash(0x9e3779b9)}`;
}

export { pcmDuration };
