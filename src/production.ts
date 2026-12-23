import type { Pcm } from './audio';
import type { ProductionSettings, SporcheAmount, TakeAlignment } from './core';
import { autotunePcm, type DetectedKey } from './studioFx';
import { calibrateLayer, layerGate, monoPhaseGate, placementGate, scaleGate, stemRoute, type StemRoute } from './qualityGate';

export type ProductionEvent = { start: number; end: number; sourceStart: number; sourceEnd: number; label: string; pan: number; gain?: number; echoSec?: number; echoUntil?: number };
export type ProductionStemMetrics = {
  correlation?: number; reconstructionError?: number; vocalEnergyRatio?: number;
  vocalPeak?: number; warnings?: string[];
};
export type ProductionLayers = {
  doubles: Pcm; harmonies: Pcm; sporche: Pcm;
  sporcheEvents: ProductionEvent[];
  metrics: {
    doublesRms: number; harmoniesRms: number; sporcheRms: number; sporchePeak: number;
    doublesBelowDb?: number; harmoniesBelowDb?: number; sporcheBelowDb?: number;
    doublesMonoLossDb?: number;
  };
  warnings?: string[];
  skipped?: ('doppie' | 'armonie')[];
  effectiveSettings?: ProductionSettings;
  route?: StemRoute;
};

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const framesOf = (p: Pcm) => p.channels[0]?.length ?? 0;
const mono = (p: Pcm) => {
  const n = framesOf(p); const out = new Float32Array(n);
  for (const c of p.channels) for (let i = 0; i < Math.min(n, c.length); i++) out[i] += c[i] / p.channels.length;
  return out;
};
const blank = (sr: number, frames: number): Pcm => ({ sampleRate: sr, channels: [new Float32Array(frames), new Float32Array(frames)] });
const empty = (sr: number): Pcm => ({ sampleRate: sr, channels: [new Float32Array(0), new Float32Array(0)] });
export const pcmRms = (p: Pcm) => {
  let e = 0, n = 0;
  for (const c of p.channels) for (const v of c) { e += v * v; n++; }
  return n ? Math.sqrt(e / n) : 0;
};
export const pcmPeak = (p: Pcm) => {
  let peak = 0;
  for (const c of p.channels) for (const v of c) peak = Math.max(peak, Math.abs(v));
  return peak;
};

function filtered(x: Float32Array, sr: number, hp: number, lp: number) {
  const out = new Float32Array(x.length);
  const aHp = Math.exp(-2 * Math.PI * hp / sr);
  const aLp = 1 - Math.exp(-2 * Math.PI * lp / sr);
  let prevIn = 0, prevHp = 0, prevLp = 0;
  for (let i = 0; i < x.length; i++) {
    const high = aHp * (prevHp + x[i] - prevIn);
    prevIn = x[i]; prevHp = high;
    prevLp += aLp * (high - prevLp);
    out[i] = prevLp;
  }
  return out;
}
function delayed(x: Float32Array, sr: number, seconds: number, modHz: number, depthMs: number) {
  const out = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) {
    const delay = (seconds + Math.sin(2 * Math.PI * modHz * i / sr) * depthMs / 1000) * sr;
    const pos = i - delay; const j = Math.floor(pos); const f = pos - j;
    if (j >= 0 && j < x.length) out[i] = x[j] * (1 - f) + (x[j + 1] ?? 0) * f;
  }
  return out;
}

/** Doppie L/R vere dalla voce: timing, modulazione ed EQ diversi per lato. */
export function makeDoubles(vocal: Pcm, amount: number, width: number, chorusRanges: { start: number; end: number }[] = []): Pcm {
  const sr = vocal.sampleRate; const n = framesOf(vocal); const out = blank(sr, n);
  if (amount <= 0 || !n) return out;
  const m = mono(vocal);
  const left = delayed(filtered(m, sr, 170, 6800), sr, 0.011, 0.31, 0.8);
  const right = delayed(filtered(m, sr, 195, 6000), sr, 0.017, 0.43, 1.0);
  const base = 0.16 + 0.5 * clamp(amount, 0, 1);
  let side = 0.24 + 0.38 * clamp(width, 0, 1); // mono-safe: centro sempre dominante
  const render = (sideAmt: number) => {
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      const chorus = chorusRanges.some(r => t >= r.start && t <= r.end);
      // Ritornello più presente ma senza salto di sezione: +2,2 dB
      // relativi invece dei +4,3 dB di prima (drop percepito in strofa).
      const gain = base * (chorus ? 1.16 : 0.9);
      const common = (left[i] + right[i]) * 0.5;
      out.channels[0][i] = gain * (common + sideAmt * (left[i] - common));
      out.channels[1][i] = gain * (common + sideAmt * (right[i] - common));
    }
  };
  render(side);
  // Se in mono le doppie si cancellano, restringi il side finché passa.
  for (let attempt = 0; attempt < 3 && monoPhaseGate(out).veto; attempt++) {
    side *= 0.55;
    render(side);
  }
  return calibrateLayer(vocal, out, 'doppie');
}

/** Armonie in scala: terza e quinta diatoniche dalla voce, mai note inventate fuori tonalità. */
export function makeHarmonies(vocal: Pcm, key: DetectedKey, amount: number): Pcm {
  const sr = vocal.sampleRate; const n = framesOf(vocal); const out = blank(sr, n);
  if (amount <= 0 || !n) return out;
  const gain = 0.08 + 0.34 * clamp(amount, 0, 1);
  // Una armonia alla volta: mai terza+quinta complete insieme in RAM.
  // Scala incerta: SOLO ottava (7 gradi in scala a 7 note), mai
  // armonie diatoniche su una tonalità non verificata.
  const gate = scaleGate(key);
  const voices = !gate.diatonicHarmoniesAllowed
    ? [[7, 0.72, 0.72]] as const : [[2, 0.82, 0.34], [-3, 0.34, 0.82]] as const;
  for (const [steps, gl, gr] of voices) {
    const harmony = autotunePcm(vocal, { key, amount: 1, speed: 0.85, harmonySteps: steps }).pcm;
    for (let i = 0; i < n; i++) {
      const v = (harmony.channels[0][i] + (harmony.channels[1]?.[i] ?? harmony.channels[0][i])) / 2;
      out.channels[0][i] += gain * v * gl; out.channels[1][i] += gain * v * gr;
    }
  }
  return calibrateLayer(vocal, out, 'armonie');
}

type Phrase = { start: number; end: number; peak: number };
export function vocalPhrases(vocal: Pcm): Phrase[] {
  const sr = vocal.sampleRate; const m = mono(vocal);
  const hop = Math.max(1, Math.round(sr * 0.02));
  const rms: number[] = [];
  for (let i = 0; i < m.length; i += hop) {
    let e = 0; const end = Math.min(m.length, i + hop);
    for (let j = i; j < end; j++) e += m[j] * m[j];
    rms.push(Math.sqrt(e / Math.max(1, end - i)));
  }
  const sorted = [...rms].sort((a, b) => a - b);
  const noise = sorted[Math.floor(sorted.length * 0.1)] ?? 0;
  const peak = Math.max(...rms, 0);
  const threshold = Math.min(peak * 0.35, Math.max(0.008, noise * 2.2, peak * 0.12));
  const phrases: Phrase[] = [];
  let start = -1; let last = -1; let phrasePeak = 0;
  for (let i = 0; i <= rms.length; i++) {
    const active = i < rms.length && rms[i] >= threshold;
    if (active) {
      if (start < 0) start = i;
      last = i; phrasePeak = Math.max(phrasePeak, rms[i]);
    } else if (start >= 0 && (i - last > 7 || i === rms.length)) {
      const s = start * hop / sr; const e = (last + 1) * hop / sr;
      if (e - s >= 0.18) phrases.push({ start: s, end: e, peak: phrasePeak });
      start = -1; phrasePeak = 0;
    }
  }
  // Frasi lunghe (demo mischiata o rap continuo): spezza ai minimi locali
  // circa ogni 2 secondi, così fine quartina/sporche non spariscono.
  const split: Phrase[] = [];
  for (const phrase of phrases) {
    let cursor = phrase.start;
    while (phrase.end - cursor > 4) {
      const from = Math.floor((cursor + 1.6) / 0.02);
      const to = Math.min(rms.length - 1, Math.ceil((cursor + 2.8) / 0.02));
      let valley = from;
      for (let i = from; i <= to; i++) if (rms[i] < rms[valley]) valley = i;
      const cut = valley * 0.02;
      split.push({ start: cursor, end: cut, peak: phrase.peak });
      cursor = cut;
    }
    split.push({ start: cursor, end: phrase.end, peak: phrase.peak });
  }
  phrases.length = 0; phrases.push(...split);
  if (!phrases.length && peak > 0.004) {
    const idx = rms.indexOf(peak);
    phrases.push({ start: Math.max(0, idx * hop / sr - 0.25), end: Math.min(m.length / sr, idx * hop / sr + 0.45), peak });
  }
  return phrases;
}

function addFragment(out: Pcm, source: Float32Array, event: ProductionEvent, gain: number, pitch: number) {
  const sr = out.sampleRate;
  const srcStart = Math.round(event.sourceStart * sr);
  const srcEnd = Math.min(source.length, Math.round(event.sourceEnd * sr));
  const dstStart = Math.round(event.start * sr);
  const length = Math.min(srcEnd - srcStart, Math.round((event.end - event.start) * sr));
  const panL = Math.cos((event.pan + 1) * Math.PI / 4);
  const panR = Math.sin((event.pan + 1) * Math.PI / 4);
  let lpL = 0, lpR = 0;
  const lp = 1 - Math.exp(-2 * Math.PI * 6200 / sr);
  const eventGain = gain * (event.gain ?? 1);
  const echo = Math.round(sr * clamp(event.echoSec ?? 0.24, 0.14, 0.5));
  const echoUntilFrame = Math.round((event.echoUntil ?? Infinity) * sr);
  for (let i = 0; i < length; i++) {
    const pos = srcStart + i * pitch;
    const j = Math.floor(pos); const f = pos - j;
    if (j >= srcEnd) break;
    const raw = source[j] * (1 - f) + (source[j + 1] ?? 0) * f;
    const fade = Math.min(1, i / (sr * 0.008), (length - i) / (sr * 0.045));
    const v = raw * eventGain * Math.max(0, fade);
    lpL += lp * (v * panL - lpL); lpR += lp * (v * panR - lpR);
    const d = dstStart + i;
    if (d >= 0 && d < out.channels[0].length) {
      out.channels[0][d] += lpL;
      out.channels[1][d] += lpR;
      // Eco a tempo (ottavo puntato sul BPM) solo se cade ancora nel
      // vuoto: mai sopra la consonante della frase successiva.
      if (d + echo < out.channels[0].length && d + echo < echoUntilFrame) {
        out.channels[0][d + echo] += lpL * 0.18; out.channels[1][d + echo] += lpR * 0.15;
      }
    }
  }
}

/**
 * Sporche sempre create se richieste: frammenti reali finali di frase o
 * ultima parola allineata, ripetuti nei vuoti con pan/pitch/EQ/eco diversi.
 * Se la voce è muta lancia errore: mai consegnare in silenzio senza sporche.
 */
export function makeSporche(args: {
  vocal: Pcm; amount: SporcheAmount; bpm?: number; alignment?: TakeAlignment;
  chorusRanges?: { start: number; end: number }[];
}): { pcm: Pcm; events: ProductionEvent[] } {
  const sr = args.vocal.sampleRate; const n = framesOf(args.vocal); const out = blank(sr, n);
  const vocalPeak = pcmPeak(args.vocal);
  if (!n || vocalPeak < 0.00005)
    throw new Error('Hai scelto “Crea le sporche”, ma nella voce separata non trovo audio da usare: non consegno un risultato senza sporche.');
  // Voce separata debole ma presente (scenario Piano piano): normalizza una
  // copia solo per trovare frasi/frammenti. La spunta sporche resta
  // obbligatoria anche con stem mischiato; l'originale non viene toccato.
  const detectionGain = vocalPeak < 0.08 ? 0.42 / vocalPeak : 1;
  const detectionVocal: Pcm = detectionGain === 1 ? args.vocal : {
    sampleRate: sr,
    channels: args.vocal.channels.map(c => Float32Array.from(c, v => Math.max(-0.92, Math.min(0.92, v * detectionGain)))),
  };
  const m = mono(detectionVocal);
  const phrases = vocalPhrases(detectionVocal);
  const beatSec = 60 / clamp(args.bpm || 140, 40, 260);
  const wanted = args.amount === 'poche' ? 0.45 : args.amount === 'tante' ? 1 : 0.72;
  const events: ProductionEvent[] = [];
  const alignedEnds = (args.alignment?.bars ?? []).flatMap(bar => {
    const words = bar.words.filter(w => w.matched);
    const last = words[words.length - 1];
    return last ? [{ start: bar.start, end: bar.end, wordStart: last.start, wordEnd: last.end, label: last.text }] : [];
  });
  const candidates = alignedEnds.length
    ? alignedEnds.map(x => ({ phraseStart: x.start, phraseEnd: x.end, fragStart: Math.max(x.start, x.wordStart - 0.08), fragEnd: x.wordEnd, label: x.label }))
    : phrases.map((p, i) => ({
      phraseStart: p.start, phraseEnd: p.end,
      fragStart: Math.max(p.start, p.end - clamp((p.end - p.start) * 0.34, 0.28, 0.85)),
      fragEnd: p.end, label: `finale frase ${i + 1}`,
    }));
  candidates.forEach((c, idx) => {
    const chorus = (args.chorusRanges ?? []).some(r => c.phraseEnd >= r.start && c.phraseEnd <= r.end);
    const keep = chorus || ((idx * 37) % 100) / 100 < wanted;
    if (!keep && candidates.length > 2) return;
    const fragLen = clamp(c.fragEnd - c.fragStart, 0.18, 0.95);
    const gapStart = c.phraseEnd + Math.min(0.09, beatSec * 0.12);
    const nextStart = candidates[idx + 1]?.phraseStart ?? n / sr;
    const rawAvailable = Math.min(fragLen, nextStart - gapStart - 0.03, n / sr - gapStart);
    const available = Math.max(0.16, rawAvailable);
    const placement = placementGate({
      phraseEnd: c.phraseEnd, nextPhraseStart: nextStart, duration: n / sr, chorus,
    });
    const inGap = rawAvailable >= 0.16 && placement.sporcaAllowed;
    const start = inGap
      ? gapStart
      : Math.max(c.phraseStart, Math.min(c.phraseEnd - 0.18, n / sr - 0.22));
    // Frammento senza gli ultimi 30 ms: lì c'è respiro/onset della
    // parola dopo (e bleed), non la fine pulita della parola.
    const sourceEnd = Math.max(c.fragStart + 0.12, c.fragEnd - 0.03);
    events.push({
      start, end: Math.min(n / sr, start + Math.max(0.16, available)),
      sourceStart: sourceEnd - fragLen, sourceEnd,
      label: inGap ? c.label : `${c.label} · pannata prudente`,
      pan: idx % 2 ? 0.72 : -0.72,
      // Sovrapposta alla lead (niente vuoto): pannata E più piano,
      // mai a pari livello sopra le consonanti. Nel vuoto: piena.
      gain: inGap ? 1 : 0.5,
      echoSec: clamp(beatSec * 0.75, 0.16, 0.45),
      echoUntil: nextStart - 0.03,
    });
    if (args.amount === 'tante' && inGap && (chorus || idx % 2 === 0)) {
      const secondStart = start + Math.max(0.18, available * 0.72);
      if (secondStart + 0.16 < Math.min(n / sr, nextStart - 0.03)) events.push({
        start: secondStart, end: Math.min(n / sr, secondStart + available * 0.72),
        sourceStart: sourceEnd - fragLen, sourceEnd,
        label: `${c.label} · eco`, pan: idx % 2 ? -0.45 : 0.45, gain: 0.62,
        echoSec: clamp(beatSec * 0.75, 0.16, 0.45), echoUntil: nextStart - 0.03,
      });
    }
  });
  if (!events.length) {
    const p = phrases[0];
    if (!p) throw new Error('Hai scelto “Crea le sporche”, ma non trovo frasi vocali utilizzabili: non consegno un risultato senza sporche.');
    events.push({ start: Math.min(n / sr - 0.2, p.end + 0.05), end: Math.min(n / sr, p.end + 0.55), sourceStart: Math.max(p.start, p.end - 0.5), sourceEnd: p.end, label: 'finale frase', pan: -0.55 });
  }
  const source = filtered(m, sr, 280, 6200);
  const normalize = clamp(0.32 / Math.max(0.001, pcmPeak(detectionVocal)), 0.45, 8);
  events.forEach((event, i) => addFragment(out, source, event, 0.52 * normalize, i % 2 ? 1.035 : 0.972));
  if (pcmPeak(out) === 0 && phrases.length) {
    const p = [...phrases].sort((a, b) => b.peak - a.peak)[0];
    const fallback: ProductionEvent = {
      start: Math.max(p.start, Math.min(p.end - 0.2, n / sr - 0.55)),
      end: Math.min(n / sr, Math.max(p.start, Math.min(p.end - 0.2, n / sr - 0.55)) + 0.5),
      sourceStart: Math.max(p.start, p.end - 0.5), sourceEnd: p.end,
      label: 'finale frase', pan: -0.55,
    };
    events.push(fallback);
    addFragment(out, source, fallback, 0.52 * normalize, 0.972);
  }
  const peak0=pcmPeak(out); if(peak0>0 && (peak0<0.16 || pcmRms(out)<0.004)){const g=0.18/Math.max(peak0,0.0001); out.channels.forEach(c=>{for(let i=0;i<c.length;i++)c[i]=Math.max(-0.92,Math.min(0.92,c[i]*g));});}
  if (!events.length || pcmPeak(out) < 0.03)
    throw new Error('Hai scelto “Crea le sporche”, ma le sporche create risultano troppo deboli: mi fermo invece di consegnare senza.');
  let calibrated = calibrateLayer(args.vocal, out, 'sporche');
  // Se la lead separata è debolissima, calibrare solo in rapporto a lei
  // renderebbe le sporche inudibili nel mix. La spunta attiva vince:
  // porta il picco a un livello udibile ma controllato.
  const calibratedPeak = pcmPeak(calibrated);
  if (calibratedPeak > 0 && calibratedPeak < 0.12) {
    const gain = 0.12 / calibratedPeak;
    calibrated = { sampleRate: sr, channels: calibrated.channels.map(c =>
      Float32Array.from(c, v => Math.max(-0.92, Math.min(0.92, v * gain)))) };
  }
  if (!events.length || pcmPeak(calibrated) < 0.03)
    throw new Error('Hai scelto “Crea le sporche”, ma le sporche create risultano troppo deboli: mi fermo invece di consegnare senza.');
  return { pcm: calibrated, events };
}

export function generateProductionLayers(args: {
  vocal: Pcm; key: DetectedKey; settings: ProductionSettings; bpm?: number;
  alignment?: TakeAlignment; chorusRanges?: { start: number; end: number }[];
  stemMetrics?: ProductionStemMetrics;
}): ProductionLayers {
  const s = args.settings;
  const routeInfo = stemRoute(args.stemMetrics);
  const weakVoice = (args.stemMetrics?.vocalEnergyRatio ?? 1) < 0.03
    || ((args.stemMetrics?.vocalPeak ?? 1) > 0 && (args.stemMetrics?.vocalPeak ?? 1) < 0.02);
  const unsafeHarmonies = routeInfo.route !== 'pulito' || weakVoice;
  const warnings: string[] = [];
  const skipped: ('doppie' | 'armonie')[] = [];
  const effectiveSettings: ProductionSettings = { ...s };

  // Gate parziale, mai blocco totale: con stem mischiato/bleed o voce debole
  // le armonie pitchate porterebbero dentro anche il beat, quindi si saltano
  // solo loro con avviso esplicito. Doppie ridotte e sporche obbligatorie
  // permettono di completare mix/master.
  let harmonies = empty(args.vocal.sampleRate);
  if (s.harmonies && unsafeHarmonies) {
    effectiveSettings.harmonies = false;
    skipped.push('armonie');
    warnings.push(`Armonie saltate: ${weakVoice ? 'voce separata debole' : 'stem mischiato'} (${routeInfo.route}). Completo comunque doppie ridotte, sporche, mix e master; puoi rigenerare le armonie manualmente dal progetto.`);
  } else if (s.harmonies) {
    try {
      harmonies = makeHarmonies(args.vocal, args.key, s.harmoniesAmount);
      if (pcmRms(harmonies) <= 0) throw new Error('armonie vuote');
    } catch {
      harmonies = empty(args.vocal.sampleRate);
      effectiveSettings.harmonies = false;
      skipped.push('armonie');
      warnings.push('Armonie saltate: la rigenerazione prudente non ha dato un layer sicuro. Completo comunque doppie, sporche, mix e master.');
    }
  }

  let doubles = empty(args.vocal.sampleRate);
  if (s.doubles) {
    const scale = routeInfo.route === 'bleed-severo' || weakVoice ? 0.35
      : routeInfo.route === 'mischiato' ? 0.55 : 1;
    try {
      doubles = makeDoubles(
        args.vocal,
        Math.max(0.08, s.doublesAmount * scale),
        Math.max(0.12, s.doublesWidth * (scale === 1 ? 1 : 0.55)),
        args.chorusRanges,
      );
      if (pcmRms(doubles) <= 0) throw new Error('doppie vuote');
      if (scale < 1) warnings.push(`Doppie ridotte e più strette: stem ${routeInfo.route}${weakVoice ? ' con voce debole' : ''}, per non trascinare il beat nel layer.`);
    } catch {
      // Un layer opzionale rotto non deve buttare via tutta la produzione.
      // Le sporche, se spuntate, restano invece obbligatorie sotto.
      doubles = empty(args.vocal.sampleRate);
      effectiveSettings.doubles = false;
      skipped.push('doppie');
      warnings.push('Doppie saltate: layer non sicuro. Completo comunque sporche, mix e master.');
    }
  }

  const sporche = s.sporche
    ? makeSporche({ vocal: args.vocal, amount: s.sporcheAmount, bpm: args.bpm, alignment: args.alignment, chorusRanges: args.chorusRanges })
    : { pcm: empty(args.vocal.sampleRate), events: [] as ProductionEvent[] };
  return {
    doubles, harmonies, sporche: sporche.pcm, sporcheEvents: sporche.events,
    metrics: {
      doublesRms: pcmRms(doubles), harmoniesRms: pcmRms(harmonies),
      sporcheRms: pcmRms(sporche.pcm), sporchePeak: pcmPeak(sporche.pcm),
      // Livelli relativi alla lead dopo calibrazione (target: doppie
      // -7, sporche -6 attive, armonie -7,5 dB): verifica, non promessa.
      doublesBelowDb: pcmRms(doubles) > 0 ? layerGate(args.vocal, doubles, 'doppie').belowDb : undefined,
      harmoniesBelowDb: pcmRms(harmonies) > 0 ? layerGate(args.vocal, harmonies, 'armonie').belowDb : undefined,
      sporcheBelowDb: pcmRms(sporche.pcm) > 0 ? layerGate(args.vocal, sporche.pcm, 'sporche').belowDb : undefined,
      doublesMonoLossDb: pcmRms(doubles) > 0 ? monoPhaseGate(doubles).monoLossDb : undefined,
    },
    warnings, skipped, effectiveSettings, route: routeInfo.route,
  };
}

/** Versione con yield tra layer: la UI resta viva e Annulla risponde. */
export async function generateProductionLayersAsync(args: Parameters<typeof generateProductionLayers>[0] & { signal?: AbortSignal }): Promise<ProductionLayers> {
  const check = () => { if (args.signal?.aborted) throw new DOMException('Produzione annullata', 'AbortError'); };
  check(); await new Promise(resolve => setTimeout(resolve, 0));
  const layers = generateProductionLayers(args); check();
  await new Promise(resolve => setTimeout(resolve, 0)); return layers;
}
