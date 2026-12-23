/**
 * Preset vocali ZENO 2.7 — nomi originali, funzioni tipo Voloco Pro:
 * tune duro, naturale, pulita, rap moderno, vocoder, coro grande,
 * talkbox e altri. Ogni preset è una ricetta completa e diversa:
 * Auto-Tune (amount/retune), catena custom in unità reali
 * (compressore/EQ 5 bande/echo BPM/riverbero), plugin creativi e
 * auto mix/master accesi. Tonalità/scala/zone Auto-Tune del brano
 * NON vengono toccate: vincono le scelte di Alessandro.
 * Nessun preset genera doppie/sporche/armonie: quelle le registra lui.
 */
import {
  defaultPluginFx, normalizeVocalChain,
  type PluginFx, type PluginFxKey, type Project, type StudioPreset, type VocalChain,
} from './core';

export type VocalPresetId =
  | 'tune-duro' | 'naturale-vero' | 'pulita-davanti' | 'rap-moderno'
  | 'melodica-dolce' | 'coro-grande' | 'voce-robot' | 'talk-funk'
  | 'scura-profonda' | 'telefono-vintage' | 'spazio-largo'
  | 'grinta-sporca' | 'voce-piccola';

export type VocalPresetDef = {
  id: VocalPresetId; label: string; hint: string;
  studio: {
    preset: StudioPreset; tuneAmount: number; tuneSpeed: number;
    mixMaster: number; space: number; masterDrive: number; masterCeiling: number;
  };
  fx: PluginFx;
  manual: {
    clean: number; presence: number; compression: number; saturation: number;
    delay: number; reverb: number; width: number; tuneAmount: number;
  };
  chain: VocalChain;
};

const chain = (partial: Partial<VocalChain>): VocalChain =>
  normalizeVocalChain({
    compThresholdDb: -19, compRatio: 3, compAttackMs: 8, compReleaseMs: 180,
    compMakeupDb: 2, eqLowDb: 0, eqLowMidDb: -2, eqMidDb: 0,
    eqHighMidDb: 2, eqHighDb: 1.5, echoMix: 0.12, echoDivisionBeats: 0.75,
    echoFeedback: 0.3, echoLowpassHz: 4200, reverbMix: 0.14,
    reverbDecaySec: 1.4, reverbPredelayMs: 28, reverbDamping: 0.45,
    spaceFloor: 0.25, gateRangeDb: 10, deesserAmount: 0.4,
    highpassHz: 75, saturation: 0.06, doublerMix: 0.03, width: 0.5,
    ...partial,
  })!;

/** EQ 5 bande touch allineata ai dB della catena (slider coerenti). */
const fxFor = (c: VocalChain, extra: Partial<PluginFx>): PluginFx => ({
  ...defaultPluginFx(),
  eqLow: 0.5 + c.eqLowDb / 24, eqLowMid: 0.5 + c.eqLowMidDb / 24,
  eqMid: 0.5 + c.eqMidDb / 24, eqHighMid: 0.5 + c.eqHighMidDb / 24,
  eqHigh: 0.5 + c.eqHighDb / 24,
  width: c.width,
  ...extra,
});

const def = (
  id: VocalPresetId, label: string, hint: string,
  studio: VocalPresetDef['studio'], c: VocalChain,
  fxExtra: Partial<PluginFx>, manual: Partial<VocalPresetDef['manual']> = {},
): VocalPresetDef => ({
  id, label, hint, studio, chain: c, fx: fxFor(c, fxExtra),
  manual: {
    clean: 0.6, presence: 0.6, compression: 0.6, saturation: 0.5,
    delay: Math.min(1, c.echoMix * 2.4), reverb: Math.min(1, c.reverbMix * 2.4),
    width: c.width, tuneAmount: studio.tuneAmount, ...manual,
  },
});

export const VOCAL_PRESETS: Record<VocalPresetId, VocalPresetDef> = {
  'tune-duro': def('tune-duro', 'Tune Duro', 'Auto-Tune al massimo, retune istantaneo',
    { preset: 'trap', tuneAmount: 1, tuneSpeed: 1, mixMaster: 0.92, space: 0.45, masterDrive: 0.55, masterCeiling: 0.5 },
    chain({ compThresholdDb: -20, compRatio: 4, compAttackMs: 3, compReleaseMs: 120, compMakeupDb: 3,
      eqLowDb: -1, eqLowMidDb: -2.5, eqMidDb: -0.5, eqHighMidDb: 3, eqHighDb: 2,
      echoMix: 0.22, echoFeedback: 0.34, reverbMix: 0.16, spaceFloor: 0.35,
      deesserAmount: 0.45, saturation: 0.1, doublerMix: 0.08, width: 0.55 }),
    { chorus: 0.08, distortion: 0.08, presence: 0.62, air: 0.58, cleanNoise: 0.3, cleanSibilant: 0.4, throw: 0.7 }),
  'naturale-vero': def('naturale-vero', 'Naturale Vero', 'Correzione leggera, voce vera davanti',
    { preset: 'naturale', tuneAmount: 0.62, tuneSpeed: 0.32, mixMaster: 0.7, space: 0.3, masterDrive: 0.45, masterCeiling: 0.5 },
    chain({ compThresholdDb: -18, compRatio: 2.2, compAttackMs: 12, compReleaseMs: 220, compMakeupDb: 1.6,
      eqLowDb: 0, eqLowMidDb: -1, eqMidDb: 0, eqHighMidDb: 1, eqHighDb: 0.8,
      echoMix: 0.07, echoFeedback: 0.2, echoLowpassHz: 3800, reverbMix: 0.1,
      reverbDecaySec: 1.1, reverbPredelayMs: 36, reverbDamping: 0.5, spaceFloor: 0.12,
      gateRangeDb: 8, deesserAmount: 0.3, highpassHz: 70, saturation: 0.04, doublerMix: 0.02 }),
    { cleanNoise: 0.2, presence: 0.54, air: 0.53, throw: 0.45 },
    { clean: 0.5, presence: 0.52, compression: 0.45 }),
  'pulita-davanti': def('pulita-davanti', 'Pulita Davanti', 'Niente rumore, presenza e aria pulite',
    { preset: 'professionale', tuneAmount: 0.85, tuneSpeed: 0.55, mixMaster: 0.85, space: 0.32, masterDrive: 0.5, masterCeiling: 0.5 },
    chain({ compThresholdDb: -19, compRatio: 3, compAttackMs: 8, compReleaseMs: 180, compMakeupDb: 2.4,
      eqLowDb: -1.5, eqLowMidDb: -3, eqMidDb: 0, eqHighMidDb: 3.5, eqHighDb: 3,
      echoMix: 0.08, echoFeedback: 0.22, reverbMix: 0.09, reverbDecaySec: 1, spaceFloor: 0.15,
      gateRangeDb: 14, deesserAmount: 0.65, highpassHz: 85, saturation: 0.05, doublerMix: 0.02 }),
    { cleanNoise: 0.55, cleanBreath: 0.5, cleanSibilant: 0.6, presence: 0.66, air: 0.64, throw: 0.45 }),
  'rap-moderno': def('rap-moderno', 'Rap Moderno', 'Tune forte, punch, eco a tempo',
    { preset: 'trap', tuneAmount: 0.97, tuneSpeed: 0.9, mixMaster: 0.95, space: 0.52, masterDrive: 0.58, masterCeiling: 0.5 },
    chain({ compThresholdDb: -21, compRatio: 4.5, compAttackMs: 5, compReleaseMs: 140, compMakeupDb: 3.4,
      eqLowDb: 0.5, eqLowMidDb: -3.5, eqMidDb: -1, eqHighMidDb: 4, eqHighDb: 2.5,
      echoMix: 0.26, echoFeedback: 0.38, echoLowpassHz: 4400, reverbMix: 0.18,
      reverbDecaySec: 1.6, reverbPredelayMs: 24, reverbDamping: 0.38, spaceFloor: 0.4,
      gateRangeDb: 12, deesserAmount: 0.5, saturation: 0.14, doublerMix: 0.1, width: 0.62 }),
    { chorus: 0.12, distortion: 0.12, satPro: 0.35, presence: 0.68, air: 0.6,
      cleanNoise: 0.35, cleanSibilant: 0.45, throw: 0.75 }),
  'melodica-dolce': def('melodica-dolce', 'Melodica Dolce', 'Canto morbido, spazio dolce',
    { preset: 'professionale', tuneAmount: 0.92, tuneSpeed: 0.68, mixMaster: 0.85, space: 0.6, masterDrive: 0.5, masterCeiling: 0.5 },
    chain({ compThresholdDb: -19, compRatio: 3, compAttackMs: 10, compReleaseMs: 200, compMakeupDb: 2.2,
      eqLowDb: 0, eqLowMidDb: -2, eqMidDb: 0, eqHighMidDb: 2, eqHighDb: 2.5,
      echoMix: 0.2, echoDivisionBeats: 1, echoFeedback: 0.34, reverbMix: 0.26,
      reverbDecaySec: 2.2, reverbPredelayMs: 40, spaceFloor: 0.45,
      deesserAmount: 0.45, saturation: 0.05, doublerMix: 0.14, width: 0.68 }),
    { chorus: 0.3, presence: 0.58, air: 0.6, cleanBreath: 0.35, throw: 0.7 }),
  'coro-grande': def('coro-grande', 'Coro Grande', 'Chorus e doubler larghissimi',
    { preset: 'professionale', tuneAmount: 0.95, tuneSpeed: 0.8, mixMaster: 0.9, space: 0.68, masterDrive: 0.52, masterCeiling: 0.5 },
    chain({ compThresholdDb: -20, compRatio: 3.5, compAttackMs: 8, compReleaseMs: 180, compMakeupDb: 2.6,
      eqLowDb: -1, eqLowMidDb: -2.5, eqMidDb: 0, eqHighMidDb: 2.5, eqHighDb: 3,
      echoMix: 0.18, echoDivisionBeats: 0.5, echoFeedback: 0.3, reverbMix: 0.3,
      reverbDecaySec: 2.6, reverbPredelayMs: 32, reverbDamping: 0.42, spaceFloor: 0.5,
      deesserAmount: 0.45, saturation: 0.06, doublerMix: 0.22, width: 0.9 }),
    { chorus: 0.85, doubler: 0.9, presence: 0.6, air: 0.62, throw: 0.7 }),
  'voce-robot': def('voce-robot', 'Voce Robot', 'Vocoder pieno sulla tua voce',
    { preset: 'trap', tuneAmount: 1, tuneSpeed: 0.95, mixMaster: 0.88, space: 0.4, masterDrive: 0.55, masterCeiling: 0.5 },
    chain({ compThresholdDb: -22, compRatio: 5, compAttackMs: 2, compReleaseMs: 100, compMakeupDb: 3,
      eqLowDb: -2, eqLowMidDb: -1, eqMidDb: 2, eqHighMidDb: 3, eqHighDb: 1,
      echoMix: 0.14, echoDivisionBeats: 0.5, echoFeedback: 0.3, reverbMix: 0.12,
      reverbDecaySec: 1.2, spaceFloor: 0.3, gateRangeDb: 12, deesserAmount: 0.4,
      highpassHz: 90, saturation: 0.12, doublerMix: 0.05, width: 0.6 }),
    { vocoder: 0.88, chorus: 0.15, distortion: 0.1, presence: 0.62, throw: 0.6 }),
  'talk-funk': def('talk-funk', 'Talk Funk', 'Formante che balla, stile talkbox',
    { preset: 'trap', tuneAmount: 0.9, tuneSpeed: 0.75, mixMaster: 0.88, space: 0.38, masterDrive: 0.55, masterCeiling: 0.5 },
    chain({ compThresholdDb: -20, compRatio: 4, compAttackMs: 4, compReleaseMs: 130, compMakeupDb: 3,
      eqLowDb: -1, eqLowMidDb: 1, eqMidDb: 3, eqHighMidDb: 2, eqHighDb: 0,
      echoMix: 0.1, echoDivisionBeats: 0.25, echoFeedback: 0.18, echoLowpassHz: 3600,
      reverbMix: 0.08, reverbDecaySec: 0.8, reverbPredelayMs: 16, spaceFloor: 0.25,
      gateRangeDb: 12, deesserAmount: 0.4, highpassHz: 95, saturation: 0.14, doublerMix: 0.04, width: 0.55 }),
    { talkbox: 0.85, vocoder: 0.25, formant: 0.58, distortion: 0.15, presence: 0.62, throw: 0.55 }),
  'scura-profonda': def('scura-profonda', 'Scura Profonda', 'Pitch e formante giù, ottava sotto',
    { preset: 'trap', tuneAmount: 0.96, tuneSpeed: 0.88, mixMaster: 0.9, space: 0.5, masterDrive: 0.55, masterCeiling: 0.5 },
    chain({ compThresholdDb: -20, compRatio: 4, compAttackMs: 6, compReleaseMs: 160, compMakeupDb: 3,
      eqLowDb: 2, eqLowMidDb: -1, eqMidDb: -1, eqHighMidDb: 1, eqHighDb: -1,
      echoMix: 0.2, echoFeedback: 0.34, echoLowpassHz: 3600, reverbMix: 0.24,
      reverbDecaySec: 2, reverbDamping: 0.55, spaceFloor: 0.4,
      deesserAmount: 0.35, saturation: 0.12, doublerMix: 0.08, width: 0.64 }),
    { pitch: 0.44, formant: 0.34, octave: 0.32, backverb: 0.35, distortion: 0.15, throw: 0.7 }),
  'telefono-vintage': def('telefono-vintage', 'Telefono Vintage', 'Banda stretta, per intro e sporche tue',
    { preset: 'professionale', tuneAmount: 0.8, tuneSpeed: 0.6, mixMaster: 0.85, space: 0.25, masterDrive: 0.5, masterCeiling: 0.5 },
    chain({ compThresholdDb: -22, compRatio: 6, compAttackMs: 2, compReleaseMs: 90, compMakeupDb: 3.5,
      eqLowDb: -6, eqLowMidDb: 2, eqMidDb: 3, eqHighMidDb: 1, eqHighDb: -6,
      echoMix: 0.06, echoDivisionBeats: 0.5, echoFeedback: 0.18, echoLowpassHz: 3200,
      reverbMix: 0.05, reverbDecaySec: 0.6, reverbPredelayMs: 8, spaceFloor: 0.15,
      gateRangeDb: 14, deesserAmount: 0.3, highpassHz: 220, saturation: 0.16, doublerMix: 0, width: 0.3 }),
    { radio: 0.88, distortion: 0.2, throw: 0.4 }),
  'spazio-largo': def('spazio-largo', 'Spazio Largo', 'Eco lungo e riverbero grande',
    { preset: 'professionale', tuneAmount: 0.93, tuneSpeed: 0.78, mixMaster: 0.88, space: 0.85, masterDrive: 0.52, masterCeiling: 0.5 },
    chain({ compThresholdDb: -18, compRatio: 2.8, compAttackMs: 10, compReleaseMs: 220, compMakeupDb: 2,
      eqLowDb: -1, eqLowMidDb: -2.5, eqMidDb: 0, eqHighMidDb: 2, eqHighDb: 3,
      echoMix: 0.34, echoDivisionBeats: 1.5, echoFeedback: 0.45, echoLowpassHz: 3400,
      reverbMix: 0.38, reverbDecaySec: 3.6, reverbPredelayMs: 48, reverbDamping: 0.55,
      spaceFloor: 0.55, deesserAmount: 0.45, saturation: 0.05, doublerMix: 0.16, width: 0.85 }),
    { backverb: 0.45, chorus: 0.38, doubler: 0.75, presence: 0.58, air: 0.62, throw: 0.85 }),
  'grinta-sporca': def('grinta-sporca', 'Grinta Sporca', 'Saturazione e distorsione controllate',
    { preset: 'trap', tuneAmount: 0.94, tuneSpeed: 0.85, mixMaster: 0.92, space: 0.42, masterDrive: 0.58, masterCeiling: 0.5 },
    chain({ compThresholdDb: -21, compRatio: 5, compAttackMs: 3, compReleaseMs: 110, compMakeupDb: 3.2,
      eqLowDb: 1, eqLowMidDb: -2, eqMidDb: 1.5, eqHighMidDb: 3.5, eqHighDb: 1.5,
      echoMix: 0.16, echoFeedback: 0.3, reverbMix: 0.12, reverbDecaySec: 1.1,
      spaceFloor: 0.32, gateRangeDb: 12, deesserAmount: 0.55, saturation: 0.3,
      doublerMix: 0.06, width: 0.58 }),
    { distortion: 0.45, satPro: 0.6, radio: 0.12, presence: 0.64, air: 0.56, throw: 0.65 },
    { saturation: 0.75 }),
  'voce-piccola': def('voce-piccola', 'Voce Piccola', 'Pitch e formante su, leggera',
    { preset: 'professionale', tuneAmount: 0.95, tuneSpeed: 0.85, mixMaster: 0.85, space: 0.45, masterDrive: 0.5, masterCeiling: 0.5 },
    chain({ compThresholdDb: -20, compRatio: 3.5, compAttackMs: 6, compReleaseMs: 150, compMakeupDb: 2.6,
      eqLowDb: -2.5, eqLowMidDb: -2, eqMidDb: 0.5, eqHighMidDb: 2.5, eqHighDb: 3,
      echoMix: 0.16, echoDivisionBeats: 0.5, echoFeedback: 0.3, reverbMix: 0.18,
      reverbDecaySec: 1.6, spaceFloor: 0.38, gateRangeDb: 12, deesserAmount: 0.55,
      highpassHz: 110, saturation: 0.05, doublerMix: 0.08, width: 0.62 }),
    { pitch: 0.58, formant: 0.72, chorus: 0.18, presence: 0.6, air: 0.62, throw: 0.65 }),
};

export const VOCAL_PRESET_IDS = Object.keys(VOCAL_PRESETS) as VocalPresetId[];

/** Slider plugin che, toccati a mano, sostituiscono la catena del preset. */
const CHAIN_FX_KEYS: PluginFxKey[] = [
  'eq', 'compressor', 'deesser', 'gate', 'width', 'throw',
  'eqLow', 'eqLowMid', 'eqMid', 'eqHighMid', 'eqHigh',
  'compThreshold', 'compRatio', 'compAttack', 'compRelease',
  'delayType', 'reverbType', 'presence', 'air', 'satPro',
];
export const isChainFxKey = (key: PluginFxKey) => CHAIN_FX_KEYS.includes(key);

/**
 * Applica il preset alla traccia scelta (o alla voce principale):
 * Auto-Tune amount/retune, catena custom, plugin, auto mix/master.
 * Tonalità, scala e zone Auto-Tune restano quelle del brano.
 * Doppie/sporche/armonie NON vengono generate: spunte spente.
 */
export function applyVocalPreset(draft: Project, id: VocalPresetId, trackId?: string): boolean {
  const preset = VOCAL_PRESETS[id];
  if (!preset) return false;
  const track = draft.tracks.find(t => t.id === trackId)
    ?? draft.tracks.find(t => t.kind === 'Voce principale') ?? draft.tracks[0];
  if (!track || track.manual?.generatedKind === 'originale') return false;
  draft.studio = {
    ...draft.studio, ...preset.studio,
    enabled: true, autotuneEnabled: true,
    production: {
      ...draft.studio.production,
      clean: true, voiceEffects: true, adlibEnhance: true,
      delay: preset.chain.echoMix > 0.01, reverb: preset.chain.reverbMix > 0.01,
      balanceDucking: true, mix: true, master: true,
      doubles: false, sporche: false, harmonies: false,
    },
  };
  track.manual = {
    ...track.manual, ...preset.manual,
    fx: { ...preset.fx }, fxPreset: 'personalizzato',
    vocalPreset: preset.id, chain: { ...preset.chain },
    touched: ['clean', 'presence', 'compression', 'saturation', 'delay', 'reverb', 'width', 'tuneAmount'],
  };
  if (track.manual.generatedKind) track.manual.locked = true;
  return true;
}
