import type { Pcm } from './audio';

/**
 * Gate severi ZENO: fatti verificati dai rifiuti di Alessandro separati
 * dalle ipotesi numeriche dell'altro Muse. Le ipotesi sono punti di
 * partenza automatici, mai prove di qualità: A/B a pari volume e orecchio
 * restano il giudizio finale.
 */
export const VERIFIED_VETOES = [
  'calo di volume o pumping tra sezioni',
  'stanza vuota / identità asciutta persa',
  'guerra o pasticcio tra voce, beat ed effetti',
  'vuota o quasi uguale a prima',
  'parole distrutte o consonanti coperte',
  'layer inudibili oppure layer che coprono la lead',
  'scala forzata da beat-only incerto',
  'effetti all’inizio quartina, pad continuo o return continuo su stem mischiato',
] as const;

export const HYPOTHESIS = {
  doublesBelowDb: [6, 8], doublesCents: [6, 7], doublesDelayMs: [11, 17], doublesHighpassHz: [150, 200],
  sporcheBelowDb: [4, 8], sporcheHighpassHz: [200, 300], sporcheCompRatio: 4,
  harmonyThirdAboveBelowDb: [6, 9], harmonyLowerBelowDb: [4, 6], harmonyOctaveBelowDb: [3, 6],
  throwFeedback: [0.3, 0.4], throwHighpassHz: 400, throwLowpassHz: [4000, 6000], throwRepeats: [3, 5],
  backverbSec: [2, 4], stutterDivisions: ['1/16', '1/8 lente', '1/32 roll 4-8'],
  cleanDelayFeedback: [0.15, 0.25], cleanPlateSec: [0.8, 1.5], cleanPredelayMs: [20, 40],
  darkHallSec: [2.5, 4], rnbPlateSec: [1.5, 2.5], rnbPredelayMs: [40, 80],
  busGainReductionDb: [1, 3], busRatio: 2, busAttackMs: [10, 30], detectorHighpassHz: [90, 150],
  snapTuneVerseMs: 8, snapTuneChorusMs: 2,
} as const;

export type StemRoute = 'pulito' | 'mischiato' | 'bleed-severo';
export function stemRoute(metrics?: {
  correlation?: number; reconstructionError?: number; vocalEnergyRatio?: number; warnings?: string[];
}): { route: StemRoute; reason: string; allowed: string[]; blocked: string[] } {
  const corr = Math.abs(metrics?.correlation ?? 0);
  const err = metrics?.reconstructionError ?? 0;
  const vocal = metrics?.vocalEnergyRatio ?? 0.5;
  const warning = (metrics?.warnings ?? []).join(' ').toLowerCase();
  // L'avviso generico "resta possibile un po' di bleed" accompagna anche
  // separazioni coerenti: non deve trasformare ogni stem in mischiato.
  const strongWarning = /bleed (forte|severo)|separazione.*fallita|assomigliano troppo|voce separata molto debole|contiene quasi tutto/.test(warning);
  const mixedWarning = /separazione difficile|bleed del beat nella voce/.test(warning);
  if (corr > 0.72 || err > 0.42 || vocal < 0.03 || strongWarning) {
    return {
      route: 'bleed-severo',
      reason: 'Stem difficile: bleed/artefatti alti; armonie saltate, doppie ridotte, sporche create in modo prudente.',
      allowed: ['doppie ridotte', 'sporche prudenti', 'throw filtrato nei vuoti', 'reverb swell automatizzato'],
      blocked: ['armonie', 'stutter', 'backverb'],
    };
  }
  if (corr > 0.42 || err > 0.24 || mixedWarning) {
    return {
      route: 'mischiato',
      reason: 'Stem mischiato: niente armonie/return continuo; doppie ridotte, sporche pannate e send solo nei vuoti.',
      allowed: ['doppie ridotte', 'sporche pannate prudenti', 'throw filtrato', 'reverb swell'],
      blocked: ['armonie', 'stutter', 'backverb'],
    };
  }
  return {
    route: 'pulito',
    reason: 'Stem abbastanza pulito per layer generati, sempre con gate audibilità/anti-drop.',
    allowed: ['doppie', 'armonie', 'sporche', 'throw', 'backverb', 'stutter in griglia'],
    blocked: [],
  };
}

export function scaleGate(key: { confidence: number; source: string }) {
  const manual = key.source === 'manuale' || key.source === 'testo';
  const uncertain = !manual && key.confidence < 0.55;
  return {
    uncertain,
    action: uncertain ? 'cromatica-prudente' as const : 'scala' as const,
    message: uncertain
      ? 'Scala incerta: Auto-Tune forte sulla nota più vicina, senza forzare una tonalità inventata dal beat. Conferma la tonalità nei plugin manuali per armonie diatoniche.'
      : 'Scala abbastanza sicura o scelta manualmente.',
  };
}

const db = (v: number) => 20 * Math.log10(Math.max(v, 1e-12));
export function pcmRmsDb(pcm: Pcm, start = 0, end = Infinity): number {
  const sr = pcm.sampleRate; const a = Math.max(0, Math.floor(start * sr));
  const b = Math.min(pcm.channels[0]?.length ?? 0, Math.ceil(end * sr));
  if (b <= a) return -Infinity;
  let e = 0; let n = 0;
  for (const c of pcm.channels) for (let i = a; i < b; i++) { e += c[i] * c[i]; n++; }
  return n ? db(Math.sqrt(e / n)) : -Infinity;
}
export function activeRmsDb(pcm: Pcm, thresholdDb = -72): number {
  const sr = pcm.sampleRate; const hop = Math.max(1, Math.round(sr * 0.05));
  const windows: number[] = [];
  for (let a = 0; a < (pcm.channels[0]?.length ?? 0); a += hop) {
    let he = 0; let hn = 0;
    for (const c of pcm.channels) for (let i = a; i < Math.min(c.length, a + hop); i++) { he += c[i] * c[i]; hn++; }
    const rms = hn ? Math.sqrt(he / hn) : 0;
    if (db(rms) >= thresholdDb) windows.push(rms);
  }
  if (!windows.length) return -Infinity;
  windows.sort((a, b) => b - a);
  const top = windows.slice(0, Math.max(1, Math.ceil(windows.length * 0.2)));
  return db(Math.sqrt(top.reduce((sum, v) => sum + v * v, 0) / top.length));
}
export function layerGate(lead: Pcm, layer: Pcm, kind: 'doppie' | 'sporche' | 'armonie') {
  const leadDb = kind === 'sporche' ? activeRmsDb(lead) : pcmRmsDb(lead);
  const layerDb = kind === 'sporche' ? activeRmsDb(layer) : pcmRmsDb(layer);
  const below = leadDb - layerDb;
  const targetBelow = kind === 'doppie' ? 7 : kind === 'sporche' ? 6 : 7.5;
  const minBelow = kind === 'sporche' ? 3.5 : 4.5;
  const maxBelow = kind === 'armonie' ? 11 : 10;
  return {
    leadDb, layerDb, belowDb: below, targetBelow,
    audible: Number.isFinite(below) && below <= maxBelow,
    covering: Number.isFinite(below) && below < minBelow,
    gainDb: Number.isFinite(below) ? Math.max(-12, Math.min(36, below - targetBelow)) : 0,
    verdict: !Number.isFinite(below) ? 'bocciato: layer assente'
      : below > maxBelow ? 'bocciato: layer inudibile, alza verso target'
      : below < minBelow ? 'bocciato: layer copre la lead, abbassa'
      : 'ok provvisorio: conferma A/B a pari volume',
  };
}
export function calibrateLayer(lead: Pcm, layer: Pcm, kind: 'doppie' | 'sporche' | 'armonie'): Pcm {
  const gate = layerGate(lead, layer, kind);
  if (!Number.isFinite(gate.gainDb) || Math.abs(gate.gainDb) < 0.25) return layer;
  const gain = 10 ** (gate.gainDb / 20);
  let peak = 0;
  for (const c of layer.channels) for (const v of c) peak = Math.max(peak, Math.abs(v * gain));
  return {
    sampleRate: layer.sampleRate,
    channels: layer.channels.map(c => {
      const out = new Float32Array(c.length);
      for (let i = 0; i < c.length; i++) {
        const v = c[i] * gain;
        out[i] = peak > 0.92 ? Math.tanh(v / 0.92) * 0.92 : v;
      }
      return out;
    }),
  };
}

export type SectionRange = { label: string; start: number; end: number };
export function antiDropGate(reference: Pcm, processed: Pcm, sections: SectionRange[] = []) {
  const duration = Math.min(reference.channels[0]?.length ?? 0, processed.channels[0]?.length ?? 0) / reference.sampleRate;
  const ranges = sections.length ? sections : Array.from({ length: Math.max(1, Math.ceil(duration / 8)) }, (_, i) => ({
    label: `sezione ${i + 1}`, start: i * 8, end: Math.min(duration, (i + 1) * 8),
  }));
  const rows = ranges.map(s => {
    const refDb = pcmRmsDb(reference, s.start, s.end);
    const outDb = pcmRmsDb(processed, s.start, s.end);
    return { ...s, refDb, outDb, deltaDb: outDb - refDb };
  }).filter(r => Number.isFinite(r.refDb) && r.refDb > -55);
  const worst = rows.reduce((a, r) => r.deltaDb < a.deltaDb ? r : a, rows[0] ?? { label: 'vuoto', start: 0, end: 0, refDb: -Infinity, outDb: -Infinity, deltaDb: 0 });
  const windows: { start: number; deltaDb: number }[] = [];
  for (let t = 0; t + 0.5 <= duration; t += 0.5) {
    const refDb = pcmRmsDb(reference, t, t + 0.5);
    if (refDb > -42) windows.push({ start: t, deltaDb: pcmRmsDb(processed, t, t + 0.5) - refDb });
  }
  const worstWindow = windows.reduce((a, w) => w.deltaDb < a.deltaDb ? w : a, windows[0] ?? { start: 0, deltaDb: 0 });
  const veto = worst.deltaDb < -1.25 || worstWindow.deltaDb < -4;
  return {
    rows, worst, worstWindow, veto,
    verdict: veto
      ? `Bocciato anti-drop: ${worst.label} cala ${Math.abs(worst.deltaDb).toFixed(2)} dB; finestra peggiore ${worstWindow.deltaDb.toFixed(2)} dB a ${worstWindow.start.toFixed(1)}s.`
      : 'Anti-drop provvisorio ok: nessun calo sezione/finestra oltre soglia; A/B pari volume resta obbligatorio.',
  };
}

export function monoPhaseGate(pcm: Pcm) {
  const [l, r = l] = pcm.channels;
  let el = 0, er = 0, em = 0, dot = 0;
  for (let i = 0; i < Math.min(l.length, r.length); i++) {
    el += l[i] * l[i]; er += r[i] * r[i]; dot += l[i] * r[i];
    const m = (l[i] + r[i]) / 2; em += m * m;
  }
  const corr = dot / Math.sqrt(Math.max(el * er, 1e-18));
  const monoLossDb = db(Math.sqrt(em / Math.max(1, l.length))) - db(Math.sqrt((el + er) / Math.max(2, 2 * l.length)));
  return { correlation: corr, monoLossDb, veto: corr < -0.15 || monoLossDb < -4 };
}

export function placementGate(args: {
  phraseEnd: number; nextPhraseStart?: number; duration: number; chorus?: boolean; everyBars?: number;
}) {
  const gap = (args.nextPhraseStart ?? args.duration) - args.phraseEnd;
  return {
    gap,
    throwAllowed: gap >= 0.18,
    sporcaAllowed: gap >= 0.14 || !!args.chorus,
    reason: gap >= 0.18 ? 'vuoto sufficiente dopo fine frase'
      : 'niente throw sopra la frase successiva: send chiuso o sporca pannata prudente',
  };
}
