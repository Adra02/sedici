import { APP_NAME } from './branding';
export type Material = { filo: string; immagini: string; direzioni: string; frasi: string; note: string };
export type TrackKind = 'Voce principale' | 'Doppia' | 'Sporche' | 'Adlib' | 'Cori' | 'Altra voce';
export type RecordTarget = {
  bars: number[]; groupIndexes: number[]; section: string; label: string;
  origin: 'utente' | 'automatico';
  /** Snapshot del testo scelto: se il testo cambia, il target non viene riusato in silenzio. */
  textHash?: string; lines?: string[];
};
export type AlignedWord = {
  text: string; heard?: string; bar: number; start: number; end: number;
  confidence: number; matched: boolean; estimated?: boolean;
};
export type AlignedBar = {
  bar: number; section: string; groupIndex: number; text: string;
  start: number; end: number; confidence: number; coverage: number;
  status: 'pronta' | 'da-confermare' | 'confermata';
  words: AlignedWord[]; conflicts: string[];
  candidates?: { start: number; end: number; score: number; label: string }[];
};
export type TakeAlignment = {
  status: 'pronta' | 'da-confermare' | 'confermata' | 'errore';
  engine: string; model: string; createdAt: number; targetBars: number[];
  bars: AlignedBar[]; confidence: number; conflicts: string[];
  recognizedWords: number; expectedWords: number; unknownWords: string[];
};
export type Clip = {
  id: string; sourceId: string; name: string; start: number; duration: number;
  sourceStart: number; fadeIn: number; fadeOut: number; takeGroup?: string; active?: boolean;
  /** Punch 2.5: pezzo/backup legato alla take punch; backup inattivo ripristinabile. */
  punchOf?: string; punchBackup?: boolean;
  target?: RecordTarget; alignment?: TakeAlignment;
};
export type GeneratedKind = 'doppie' | 'sporche' | 'armonie' | 'originale';
/**
 * Plugin effetti per traccia (2.5). Tutti 0..1 toccabili.
 * Default sicuri: creativi spenti (0), pitch/formante neutri (0,5),
 * throw/EQ/compressore/de-esser/gate/larghezza neutri (0,5 = catena
 * professionale invariata). Nessun default abbassa la voce secca:
 * gli effetti creativi sono paralleli e con tetto di guadagno.
 */
export type PluginFx = {
  throw: number; backverb: number; stutter: number; doubler: number;
  chorus: number; distortion: number; radio: number; octave: number;
  formant: number; pitch: number; eq: number; compressor: number;
  deesser: number; gate: number; width: number;
  vocoder: number; talkbox: number; flanger: number; phaser: number; tremolo: number;
  reverse: number; halfSpeed: number;
  cleanNoise: number; cleanBreath: number; cleanSibilant: number;
  eqLow: number; eqLowMid: number; eqMid: number; eqHighMid: number; eqHigh: number;
  compThreshold: number; compRatio: number; compAttack: number; compRelease: number;
  harmThird: number; harmFifth: number; harmOctaveUp: number; harmBelow: number;
  delayType: number; reverbType: number;
  presence: number; air: number; satPro: number;
};
export const PLUGIN_FX_KEYS = [
  'throw','backverb','stutter','doubler','chorus','distortion','radio',
  'octave','formant','pitch','eq','compressor','deesser','gate','width',
  'vocoder','talkbox','flanger','phaser','tremolo','reverse','halfSpeed',
  'cleanNoise','cleanBreath','cleanSibilant',
  'eqLow','eqLowMid','eqMid','eqHighMid','eqHigh',
  'compThreshold','compRatio','compAttack','compRelease',
  'harmThird','harmFifth','harmOctaveUp','harmBelow','delayType','reverbType',
  'presence','air','satPro',
] as const;
export type PluginFxKey = typeof PLUGIN_FX_KEYS[number];
export const defaultPluginFx = (): PluginFx => ({
  throw: .5, backverb: 0, stutter: 0, doubler: .5, chorus: 0,
  distortion: 0, radio: 0, octave: 0, formant: .5, pitch: .5,
  eq: .5, compressor: .5, deesser: .5, gate: .5, width: .5,
  vocoder: 0, talkbox: 0, flanger: 0, phaser: 0, tremolo: 0, reverse: 0, halfSpeed: 0,
  cleanNoise: 0, cleanBreath: 0, cleanSibilant: 0,
  eqLow: .5, eqLowMid: .5, eqMid: .5, eqHighMid: .5, eqHigh: .5,
  compThreshold: .5, compRatio: .5, compAttack: .5, compRelease: .5,
  harmThird: 0, harmFifth: 0, harmOctaveUp: 0, harmBelow: 0, delayType: 0, reverbType: 0,
  presence: .5, air: .5, satPro: 0,
});
export function normalizePluginFx(input?: Partial<PluginFx> | null): PluginFx {
  const d = defaultPluginFx();
  const out = { ...d };
  for (const k of PLUGIN_FX_KEYS) {
    const v = Number(input?.[k]);
    out[k] = Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : d[k];
  }
  return out;
}
/**
 * Catena vocale custom del preset (2.7), in unità reali da plugin:
 * compressore (soglia/ratio/attacco/rilascio/makeup), EQ 5 bande in dB,
 * echo a tempo BPM (divisione/feedback/mix) e riverbero (decay/predelay/
 * damping/mix). spaceFloor = quanto echo/riverbero restano aperti anche
 * durante la frase (preset tipo Voloco) invece del solo throw nei vuoti.
 * Toccare a mano comp/EQ/delay/riverbero rimuove la catena: vince l'utente.
 */
export type VocalChain = {
  compThresholdDb: number; compRatio: number; compAttackMs: number;
  compReleaseMs: number; compMakeupDb: number;
  eqLowDb: number; eqLowMidDb: number; eqMidDb: number;
  eqHighMidDb: number; eqHighDb: number;
  echoMix: number; echoDivisionBeats: number; echoFeedback: number; echoLowpassHz: number;
  reverbMix: number; reverbDecaySec: number; reverbPredelayMs: number; reverbDamping: number;
  spaceFloor: number; gateRangeDb: number; deesserAmount: number;
  highpassHz: number; saturation: number; doublerMix: number; width: number;
};
export function normalizeVocalChain(input?: Partial<VocalChain> | null): VocalChain | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const c = (v: unknown, f: number, lo: number, hi: number) =>
    Math.min(hi, Math.max(lo, Number.isFinite(Number(v)) ? Number(v) : f));
  return {
    compThresholdDb: c(input.compThresholdDb, -19, -40, -6),
    compRatio: c(input.compRatio, 3, 1, 12),
    compAttackMs: c(input.compAttackMs, 8, 0.5, 120),
    compReleaseMs: c(input.compReleaseMs, 180, 30, 900),
    compMakeupDb: c(input.compMakeupDb, 2, 0, 8),
    eqLowDb: c(input.eqLowDb, 0, -12, 12), eqLowMidDb: c(input.eqLowMidDb, 0, -12, 12),
    eqMidDb: c(input.eqMidDb, 0, -12, 12), eqHighMidDb: c(input.eqHighMidDb, 0, -12, 12),
    eqHighDb: c(input.eqHighDb, 0, -12, 12),
    echoMix: c(input.echoMix, 0, 0, 0.7),
    echoDivisionBeats: c(input.echoDivisionBeats, 0.75, 0.0625, 2),
    echoFeedback: c(input.echoFeedback, 0.3, 0, 0.62),
    echoLowpassHz: c(input.echoLowpassHz, 4200, 1200, 9000),
    reverbMix: c(input.reverbMix, 0, 0, 0.7),
    reverbDecaySec: c(input.reverbDecaySec, 1.4, 0.2, 6),
    reverbPredelayMs: c(input.reverbPredelayMs, 28, 0, 120),
    reverbDamping: c(input.reverbDamping, 0.45, 0, 0.9),
    spaceFloor: c(input.spaceFloor, 0, 0, 0.85),
    gateRangeDb: c(input.gateRangeDb, 10, 0, 24),
    deesserAmount: c(input.deesserAmount, 0.4, 0, 1),
    highpassHz: c(input.highpassHz, 75, 20, 300),
    saturation: c(input.saturation, 0.06, 0, 1),
    doublerMix: c(input.doublerMix, 0.03, 0, 0.4),
    width: c(input.width, 0.5, 0, 1),
  };
}
export type PluginPreset = 'pulita' | 'trap' | 'telefonica' | 'oscura' | 'spaziale' | 'stutter';
export const PLUGIN_PRESETS: Record<PluginPreset, { label: string; hint: string; fx: PluginFx }> = {
  pulita: { label: 'Pulita', hint: 'Voce davanti, niente effetti creativi', fx: defaultPluginFx() },
  trap: { label: 'Trap', hint: 'Throw nei vuoti, doppia larga, grinta leggera',
    fx: { ...defaultPluginFx(), throw: .68, doubler: .66, chorus: .14, distortion: .22, octave: .16, eq: .58, compressor: .62, width: .68 } },
  telefonica: { label: 'Telefonica', hint: 'Radio/telefono, per intro e sporche',
    fx: { ...defaultPluginFx(), radio: .85, distortion: .18, eq: .6, compressor: .65, width: .3, throw: .35 } },
  oscura: { label: 'Oscura', hint: 'Pitch e formante giù, ottava sotto',
    fx: { ...defaultPluginFx(), pitch: .42, formant: .34, octave: .3, backverb: .28, distortion: .14, width: .6 } },
  spaziale: { label: 'Spaziale', hint: 'Backverb, chorus e throw aperti nei vuoti',
    fx: { ...defaultPluginFx(), throw: .82, backverb: .45, chorus: .38, doubler: .7, width: .85, eq: .55 } },
  stutter: { label: 'Stutter', hint: 'Ripetizioni a tempo solo nei vuoti',
    fx: { ...defaultPluginFx(), stutter: .62, throw: .55, doubler: .6, width: .65 } },
};
export type TrackManual = {
  locked?: boolean; generatedKind?: GeneratedKind;
  clean?: number; presence?: number; compression?: number; saturation?: number;
  delay?: number; reverb?: number; width?: number; tuneAmount?: number;
  /** Plugin effetti 2.5: assente = default sicuri. */
  fx?: PluginFx; fxPreset?: PluginPreset | 'personalizzato';
  /** Preset vocale 2.7 applicato + catena custom in unità reali. */
  vocalPreset?: string; chain?: VocalChain;
  /** Note Auto-Tune corrette a mano nota per nota (tempi nella clip). */
  noteEdits?: { start: number; end: number; semitones: number }[];
  /** Slider davvero toccati: anche 50% è una scelta manuale esplicita. */
  touched?: string[];
};
export type Track = {
  id: string; name: string; kind: TrackKind; color: string; volume: number; pan: number;
  muted: boolean; solo: boolean; clips: Clip[]; manual?: TrackManual;
};
export type ProductionPreset = 'tutto' | 'naturale' | 'trap' | 'solo-mix-master' | 'personalizzato';
export type SporcheAmount = 'poche' | 'normali' | 'tante';
export type ProductionSettings = {
  preset: ProductionPreset;
  separate: boolean; clean: boolean; doubles: boolean; doublesAmount: number; doublesWidth: number;
  sporche: boolean; sporcheAmount: SporcheAmount; harmonies: boolean; harmoniesAmount: number;
  adlibEnhance: boolean; voiceEffects: boolean; delay: boolean; reverb: boolean;
  balanceDucking: boolean; mix: boolean; master: boolean; finalCheck: boolean;
  exportWav: boolean; exportMp3: boolean; exportStems: boolean; saveProject: boolean;
};
export const defaultProductionSettings = (demo = false): ProductionSettings => ({
  preset: demo ? 'tutto' : 'personalizzato', separate: true, clean: true,
  doubles: demo, doublesAmount: 0.65, doublesWidth: 0.75,
  sporche: demo, sporcheAmount: 'normali', harmonies: demo, harmoniesAmount: 0.45,
  adlibEnhance: true, voiceEffects: true, delay: true, reverb: true,
  balanceDucking: true, mix: true, master: true, finalCheck: true,
  exportWav: true, exportMp3: true, exportStems: true, saveProject: true,
});
export function productionPresetSettings(preset: ProductionPreset): ProductionSettings {
  const d = defaultProductionSettings(true);
  if (preset === 'naturale') return { ...d, preset, doublesAmount: .38, doublesWidth: .45, sporcheAmount: 'poche', harmoniesAmount: .25 };
  if (preset === 'trap') return { ...d, preset, doublesAmount: .9, doublesWidth: .95, sporcheAmount: 'tante', harmoniesAmount: .65 };
  if (preset === 'solo-mix-master') return { ...d, preset, doubles: false, sporche: false, harmonies: false, adlibEnhance: false };
  return { ...d, preset: preset === 'personalizzato' ? 'personalizzato' : 'tutto' };
}
export function normalizeProductionSettings(input?: Partial<ProductionSettings> | null, demo = false): ProductionSettings {
  const d = defaultProductionSettings(demo); const c01=(v:unknown,f:number)=>Math.min(1,Math.max(0,Number.isFinite(Number(v))?Number(v):f));
  const bool=(v:unknown,f:boolean)=>typeof v==='boolean'?v:f;
  const presets: ProductionPreset[]=['tutto','naturale','trap','solo-mix-master','personalizzato'];
  return { preset: input?.preset&&presets.includes(input.preset)?input.preset:d.preset,
    separate:bool(input?.separate,d.separate), clean:bool(input?.clean,d.clean),
    doubles:bool(input?.doubles,d.doubles), doublesAmount:c01(input?.doublesAmount,d.doublesAmount), doublesWidth:c01(input?.doublesWidth,d.doublesWidth),
    sporche:bool(input?.sporche,d.sporche), sporcheAmount:['poche','normali','tante'].includes(input?.sporcheAmount??'')?input!.sporcheAmount!:d.sporcheAmount,
    harmonies:bool(input?.harmonies,d.harmonies), harmoniesAmount:c01(input?.harmoniesAmount,d.harmoniesAmount),
    adlibEnhance:bool(input?.adlibEnhance,d.adlibEnhance), voiceEffects:bool(input?.voiceEffects,d.voiceEffects),
    delay:bool(input?.delay,d.delay), reverb:bool(input?.reverb,d.reverb), balanceDucking:bool(input?.balanceDucking,d.balanceDucking),
    mix:bool(input?.mix,d.mix), master:bool(input?.master,d.master), finalCheck:bool(input?.finalCheck,d.finalCheck),
    exportWav:bool(input?.exportWav,d.exportWav), exportMp3:bool(input?.exportMp3,d.exportMp3),
    exportStems:bool(input?.exportStems,d.exportStems), saveProject:bool(input?.saveProject,d.saveProject) };
}
export type StudioPreset = 'naturale' | 'professionale' | 'trap';
export type StudioScale = 'minore' | 'maggiore' | 'minore-armonica' | 'minore-melodica'
  | 'dorica' | 'frigia' | 'lidia' | 'misolidia' | 'locria'
  | 'pentatonica-minore' | 'pentatonica-maggiore' | 'blues' | 'cromatica';
export type AutotuneScope = 'tutto' | 'ritornello' | 'strofe' | 'personalizzato' | 'nessuna';
export type StudioSettings = {
  /** Mix & master automatici. Separati dall'Auto-Tune: uno può restare attivo senza l'altro. */
  enabled: boolean; preset: StudioPreset;
  /** Alessandro decide se e dove usare l'Auto-Tune: mai imposto ovunque. */
  autotuneEnabled: boolean; autotuneScope: AutotuneScope; autotuneBars: number[];
  autotuneTracks: Record<TrackKind, boolean>;
  tuneAmount: number; tuneSpeed: number; mixMaster: number; space: number;
  /** Master finale: spinta loudness e tetto limiter (0,5 = professionale). */
  masterDrive: number; masterCeiling: number;
  keyMode: 'automatica' | 'manuale'; root: number; scale: StudioScale;
  production: ProductionSettings;
};
export const STUDIO_PRESETS: Record<StudioPreset, Omit<StudioSettings, 'enabled' | 'preset' | 'autotuneEnabled' | 'autotuneScope' | 'autotuneBars' | 'autotuneTracks' | 'keyMode' | 'root' | 'scale' | 'production' | 'masterDrive' | 'masterCeiling'>> = {
  naturale: { tuneAmount: 0.72, tuneSpeed: 0.38, mixMaster: 0.62, space: 0.28 },
  professionale: { tuneAmount: 0.92, tuneSpeed: 0.68, mixMaster: 0.85, space: 0.45 },
  trap: { tuneAmount: 1, tuneSpeed: 0.96, mixMaster: 0.92, space: 0.58 },
};
export const defaultAutotuneTracks = (): Record<TrackKind, boolean> => ({
  'Voce principale': true, Doppia: true, Sporche: true, Adlib: true, Cori: true, 'Altra voce': true,
});
export const defaultStudioSettings = (): StudioSettings => ({
  enabled: true, preset: 'professionale', ...STUDIO_PRESETS.professionale,
  autotuneEnabled: true, autotuneScope: 'tutto', autotuneBars: [], autotuneTracks: defaultAutotuneTracks(),
  keyMode: 'automatica', root: 9, scale: 'minore', masterDrive: .5, masterCeiling: .5, production: defaultProductionSettings(false),
});
/** True solo dove Alessandro ha deciso di accendere l'Auto-Tune. */
export function autotuneActiveAt(settings: StudioSettings, section: string, bar: number, kind?: TrackKind): boolean {
  if (!settings.autotuneEnabled) return false;
  if (kind && settings.autotuneTracks?.[kind] === false) return false;
  const chorus = /^(ritornello|hook|chorus)(?:\s*\d+)?$/i.test(section.trim());
  switch (settings.autotuneScope) {
    case 'tutto': return true;
    case 'ritornello': return chorus;
    case 'strofe': return !chorus;
    case 'personalizzato': return settings.autotuneBars.includes(bar);
    case 'nessuna': return false;
  }
}
export function normalizeStudioSettings(input?: Partial<StudioSettings> | null): StudioSettings {
  const d = defaultStudioSettings();
  const preset = input?.preset && input.preset in STUDIO_PRESETS ? input.preset : d.preset;
  const clamp01 = (v: unknown, fallback: number) => Math.min(1, Math.max(0, finite(v, fallback)));
  const scales: StudioScale[] = ['minore', 'maggiore', 'minore-armonica', 'minore-melodica',
    'dorica', 'frigia', 'lidia', 'misolidia', 'locria',
    'pentatonica-minore', 'pentatonica-maggiore', 'blues', 'cromatica'];
  const scopes: AutotuneScope[] = ['tutto', 'ritornello', 'strofe', 'personalizzato', 'nessuna'];
  const trackDefaults = defaultAutotuneTracks();
  return {
    enabled: input?.enabled !== false, preset,
    autotuneEnabled: input?.autotuneEnabled !== false,
    autotuneScope: input?.autotuneScope && scopes.includes(input.autotuneScope) ? input.autotuneScope : d.autotuneScope,
    autotuneBars: [...new Set((Array.isArray(input?.autotuneBars) ? input.autotuneBars : [])
      .map(v => Math.round(finite(v, 0))).filter(v => v > 0))].sort((a, b) => a - b),
    autotuneTracks: Object.fromEntries(Object.entries(trackDefaults)
      .map(([kind, fallback]) => [kind, input?.autotuneTracks?.[kind as TrackKind] !== false && fallback])) as Record<TrackKind, boolean>,
    tuneAmount: clamp01(input?.tuneAmount, STUDIO_PRESETS[preset].tuneAmount),
    tuneSpeed: clamp01(input?.tuneSpeed, STUDIO_PRESETS[preset].tuneSpeed),
    mixMaster: clamp01(input?.mixMaster, STUDIO_PRESETS[preset].mixMaster),
    space: clamp01(input?.space, STUDIO_PRESETS[preset].space),
    masterDrive: clamp01(input?.masterDrive, .5),
    masterCeiling: clamp01(input?.masterCeiling, .5),
    keyMode: input?.keyMode === 'manuale' ? 'manuale' : 'automatica',
    root: ((Math.round(finite(input?.root, d.root)) % 12) + 12) % 12,
    scale: input?.scale && scales.includes(input.scale) ? input.scale : d.scale,
    production: normalizeProductionSettings(input?.production, false),
  };
}
/**
 * `enabled` è l'interruttore generale della produzione automatica.
 * Le singole spunte restano indipendenti: mix/master spenti non devono
 * spegnere in silenzio pulizia, effetti, delay, riverbero o layer creati.
 */
export function productionProcessingActive(settings: StudioSettings): boolean {
  const s = normalizeStudioSettings(settings);
  if (!s.enabled) return false;
  const p = s.production;
  // 2.7: doppie/sporche/armonie NON si generano nell'editor (le registra
  // Alessandro; la generazione resta solo nella Demo pronta materializzata).
  return p.clean || p.adlibEnhance
    || p.voiceEffects || p.delay || p.reverb || p.balanceDucking || p.mix || p.master;
}
export function studioProcessingActive(settings: StudioSettings): boolean {
  const s = normalizeStudioSettings(settings);
  return s.autotuneEnabled || productionProcessingActive(s);
}
/**
 * Preset suo (2.5): Auto-Tune + plugin + effetti con nome.
 * Vive nel progetto (backup incluso) e sul telefono (localStorage).
 */
export type UserPreset = {
  id: string; name: string; createdAt: number;
  studio: Pick<StudioSettings, 'preset' | 'tuneAmount' | 'tuneSpeed' | 'mixMaster' | 'space' | 'autotuneEnabled' | 'autotuneScope'>;
  production: ProductionSettings;
  fx: PluginFx;
  vocalPreset?: string; chain?: VocalChain;
  manual: { clean: number; presence: number; compression: number; saturation: number;
    delay: number; reverb: number; width: number; tuneAmount: number };
};
export function normalizeUserPreset(input: unknown): UserPreset | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const raw = input as Partial<UserPreset>;
  const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 60) : '';
  if (!name) return undefined;
  const c01 = (v: unknown, f: number) => Math.min(1, Math.max(0, finite(v, f)));
  const st = (raw.studio ?? {}) as Partial<UserPreset['studio']>;
  const man = (raw.manual ?? {}) as Partial<UserPreset['manual']>;
  const scopes: AutotuneScope[] = ['tutto', 'ritornello', 'strofe', 'personalizzato', 'nessuna'];
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : uid(),
    name,
    createdAt: Number.isFinite(Number(raw.createdAt)) ? Number(raw.createdAt) : Date.now(),
    studio: {
      preset: st.preset && st.preset in STUDIO_PRESETS ? st.preset : 'professionale',
      tuneAmount: c01(st.tuneAmount, 0.92), tuneSpeed: c01(st.tuneSpeed, 0.68),
      mixMaster: c01(st.mixMaster, 0.85), space: c01(st.space, 0.45),
      autotuneEnabled: st.autotuneEnabled !== false,
      autotuneScope: st.autotuneScope && scopes.includes(st.autotuneScope) ? st.autotuneScope : 'tutto',
    },
    production: normalizeProductionSettings(raw.production, false),
    fx: normalizePluginFx(raw.fx),
    vocalPreset: typeof raw.vocalPreset === 'string' ? raw.vocalPreset.slice(0, 40) : undefined,
    chain: normalizeVocalChain(raw.chain),
    manual: {
      clean: c01(man.clean, .5), presence: c01(man.presence, .5),
      compression: c01(man.compression, .5), saturation: c01(man.saturation, .5),
      delay: c01(man.delay, .5), reverb: c01(man.reverb, .5),
      width: c01(man.width, .5), tuneAmount: c01(man.tuneAmount, .92),
    },
  };
}
export function normalizeUserPresets(input: unknown): UserPreset[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>(); const out: UserPreset[] = [];
  for (const item of input.slice(0, 100)) {
    const preset = normalizeUserPreset(item);
    if (!preset || seen.has(preset.id)) continue;
    seen.add(preset.id); out.push(preset);
  }
  return out;
}

export type GenrePreset = 'trap-pro' | 'melodic' | 'dark' | 'rnb';
/** Preset pronti professionali: Auto-Tune + produzione + plugin + manuali. */
export const GENRE_PRESETS: Record<GenrePreset, { label: string; hint: string; preset: Omit<UserPreset, 'id' | 'name' | 'createdAt'> }> = {
  'trap-pro': { label: 'Trap professionale', hint: 'Auto-Tune evidente, throw nei vuoti, voce larga',
    preset: {
      studio: { preset: 'trap', tuneAmount: 1, tuneSpeed: 0.96, mixMaster: 0.92, space: 0.58, autotuneEnabled: true, autotuneScope: 'tutto' },
      production: { ...productionPresetSettings('solo-mix-master') },
      fx: { ...defaultPluginFx(), throw: .7, doubler: .66, chorus: .14, distortion: .22, octave: .16, eq: .58, compressor: .64, deesser: .6, gate: .55, width: .7, cleanNoise: .35, cleanBreath: .3, cleanSibilant: .4 },
      manual: { clean: .6, presence: .6, compression: .65, saturation: .55, delay: .65, reverb: .6, width: .7, tuneAmount: 1 },
    } },
  melodic: { label: 'Melodic', hint: 'Correzione musicale, chorus e spazio dolce',
    preset: {
      studio: { preset: 'professionale', tuneAmount: 0.92, tuneSpeed: 0.72, mixMaster: 0.85, space: 0.55, autotuneEnabled: true, autotuneScope: 'tutto' },
      production: { ...productionPresetSettings('solo-mix-master') },
      fx: { ...defaultPluginFx(), throw: .62, backverb: .25, doubler: .62, chorus: .34, eq: .56, compressor: .58, deesser: .55, width: .72, cleanNoise: .3, cleanBreath: .35, cleanSibilant: .45 },
      manual: { clean: .55, presence: .58, compression: .58, saturation: .5, delay: .6, reverb: .65, width: .72, tuneAmount: 0.92 },
    } },
  dark: { label: 'Dark', hint: 'Pitch/formante giù, ottava, backverb cupo',
    preset: {
      studio: { preset: 'trap', tuneAmount: 0.96, tuneSpeed: 0.88, mixMaster: 0.9, space: 0.5, autotuneEnabled: true, autotuneScope: 'tutto' },
      production: { ...productionPresetSettings('solo-mix-master') },
      fx: { ...defaultPluginFx(), throw: .6, backverb: .4, distortion: .2, octave: .32, formant: .36, pitch: .44, eq: .54, compressor: .66, width: .64, cleanNoise: .4, cleanBreath: .3, cleanSibilant: .4 },
      manual: { clean: .6, presence: .55, compression: .66, saturation: .6, delay: .58, reverb: .62, width: .64, tuneAmount: 0.96 },
    } },
  rnb: { label: 'R&B', hint: 'Voce morbida davanti, spazio pulito',
    preset: {
      studio: { preset: 'naturale', tuneAmount: 0.78, tuneSpeed: 0.45, mixMaster: 0.8, space: 0.42, autotuneEnabled: true, autotuneScope: 'tutto' },
      production: { ...productionPresetSettings('solo-mix-master') },
      fx: { ...defaultPluginFx(), throw: .5, doubler: .58, chorus: .22, eq: .54, compressor: .55, deesser: .62, gate: .5, width: .68, cleanNoise: .35, cleanBreath: .45, cleanSibilant: .55 },
      manual: { clean: .6, presence: .56, compression: .55, saturation: .48, delay: .5, reverb: .58, width: .68, tuneAmount: 0.78 },
    } },
};
export type AttackKind = 'beat' | 'voce' | 'gruppo' | 'barra';
export type AttackOrigin = 'automatico' | 'manuale' | 'predefinito';
/**
 * Ancora temporale reale del brano. Il beat può partire molto prima della
 * strofa: attacco del beat, prima voce, sezioni/gruppi e singole barre sono
 * quindi indipendenti. Un'ancora manuale o bloccata vince sempre
 * sull'analisi automatica.
 */
export type AttackAnchor = {
  id: string; kind: AttackKind; time: number; origin: AttackOrigin;
  confidence: number; locked: boolean;
  groupIndex?: number; bar?: number; section?: string; label?: string;
  candidates?: number[];
};
export const attackKey = (a: Pick<AttackAnchor, 'kind' | 'groupIndex' | 'bar'>): string =>
  a.kind === 'gruppo' ? `gruppo:${a.groupIndex ?? 0}`
    : a.kind === 'barra' ? `barra:${a.bar ?? 0}` : a.kind;
export function defaultAttacks(offset = 0): AttackAnchor[] {
  const manual = offset > 0;
  return [{
    id: 'attacco-beat', kind: 'beat', time: Math.max(0, offset),
    origin: manual ? 'manuale' : 'predefinito', confidence: manual ? 1 : 0.25,
    locked: manual, label: 'Attacco beat / primo 1',
  }];
}
export function normalizeAttacks(input: unknown, offset = 0): AttackAnchor[] {
  const kinds: AttackKind[] = ['beat', 'voce', 'gruppo', 'barra'];
  const origins: AttackOrigin[] = ['automatico', 'manuale', 'predefinito'];
  const byKey = new Map<string, AttackAnchor>();
  if (Array.isArray(input)) {
    for (const raw of input) {
      if (!raw || typeof raw !== 'object') continue;
      const a = raw as Partial<AttackAnchor>;
      if (!a.kind || !kinds.includes(a.kind)) continue;
      const groupIndex = a.kind === 'gruppo' ? Math.max(0, Math.round(Number(a.groupIndex) || 0)) : undefined;
      const bar = a.kind === 'barra' ? Math.max(1, Math.round(Number(a.bar) || 1)) : undefined;
      const origin = a.origin && origins.includes(a.origin) ? a.origin : 'predefinito';
      const anchor: AttackAnchor = {
        id: typeof a.id === 'string' && a.id ? a.id : `attacco-${attackKey({ kind: a.kind, groupIndex, bar }).replace(':', '-')}`,
        kind: a.kind, time: Math.min(7200, Math.max(0, Number.isFinite(Number(a.time)) ? Number(a.time) : 0)),
        origin, confidence: Math.min(1, Math.max(0, Number.isFinite(Number(a.confidence)) ? Number(a.confidence) : 0.25)),
        locked: a.locked === true || (a.locked === undefined && origin === 'manuale'), groupIndex, bar,
        section: typeof a.section === 'string' ? a.section : undefined,
        label: typeof a.label === 'string' ? a.label : undefined,
        candidates: Array.isArray(a.candidates)
          ? [...new Set(a.candidates.map(Number).filter(v => Number.isFinite(v) && v >= 0))].sort((x, y) => x - y).slice(0, 8)
          : undefined,
      };
      const key = attackKey(anchor);
      const previous = byKey.get(key);
      // In caso di duplicati vince manuale/bloccata, poi la più sicura.
      const rank = (x: AttackAnchor) => (x.origin === 'manuale' ? 4 : 0) + (x.locked ? 2 : 0) + x.confidence;
      if (!previous || rank(anchor) >= rank(previous)) byKey.set(key, anchor);
    }
  }
  if (!byKey.has('beat')) {
    const fallback = defaultAttacks(offset)[0];
    byKey.set('beat', fallback);
  } else if (offset > 0) {
    // Compatibilità: il vecchio offset era stato impostato a mano come
    // attacco dell'1; non deve essere perso nella migrazione.
    const beat = byKey.get('beat')!;
    if (beat.origin === 'predefinito' && Math.abs(beat.time - offset) > 0.001)
      byKey.set('beat', { ...beat, time: offset, origin: 'manuale', confidence: 1, locked: true });
  }
  return [...byKey.values()].sort((a, b) => a.time - b.time || attackKey(a).localeCompare(attackKey(b)));
}
const finite = (v: unknown, fallback: number) => Number.isFinite(Number(v)) ? Number(v) : fallback;
export type BeatEdit = {
  trimStart: number; trimEnd?: number;
  repeatStart?: number; repeatEnd?: number; repeatCount: number;
  fadeIn: number; fadeOut: number;
};
export const defaultBeatEdit = (): BeatEdit => ({ trimStart: 0, repeatCount: 0, fadeIn: 0, fadeOut: 0 });
export function normalizeBeatEdit(input: unknown, beatDuration = 3600): BeatEdit {
  const d = defaultBeatEdit();
  if (!input || typeof input !== 'object') return d;
  const e = input as Partial<BeatEdit>;
  const dur = Math.max(0.1, Math.min(3600, finite(beatDuration, 3600)));
  const trimStart = Math.min(dur - 0.05, Math.max(0, finite(e.trimStart, 0)));
  const trimEndRaw = e.trimEnd === undefined ? undefined : finite(e.trimEnd, dur);
  const trimEnd = trimEndRaw === undefined ? undefined : Math.min(dur, Math.max(trimStart + 0.05, trimEndRaw));
  const repeatStartRaw = e.repeatStart === undefined ? undefined : finite(e.repeatStart, trimStart);
  const repeatEndRaw = e.repeatEnd === undefined ? undefined : finite(e.repeatEnd, trimEnd ?? dur);
  const repeatStart = repeatStartRaw === undefined ? undefined : Math.min(dur - 0.05, Math.max(0, repeatStartRaw));
  const repeatEnd = repeatStart === undefined || repeatEndRaw === undefined ? undefined
    : Math.min(dur, Math.max(repeatStart + 0.05, repeatEndRaw));
  return {
    trimStart, trimEnd, repeatStart, repeatEnd,
    repeatCount: repeatStart === undefined ? 0 : Math.min(16, Math.max(0, Math.round(finite(e.repeatCount, 0)))),
    fadeIn: Math.min(30, Math.max(0, finite(e.fadeIn, 0))),
    fadeOut: Math.min(30, Math.max(0, finite(e.fadeOut, 0))),
  };
}
export type Project = {
  id: string; title: string; beatId: string; bpm: number; offset: number; key: string;
  text: string; material: Material; tracks: Track[]; beatVolume: number; beatPan: number;
  /** BPM scelto a mano: vince su quello automatico del beat, salvato. */
  bpmManual?: boolean;
  studio: StudioSettings; attacks: AttackAnchor[]; beatEdit?: BeatEdit; userPresets?: UserPreset[];
  createdAt: number; updatedAt: number;
};
export type Beat = {
  id: string; name: string; blob: Blob; duration: number; bpm: number; confidence: number; peaks: number[];
  favorite: boolean; folder: string; tags: string[]; createdAt: number;
};
export type AudioSource = {
  id: string; projectId: string; name: string; blob: Blob; duration: number; peaks: number[]; createdAt: number;
};
type LegacySection = { id?: string; name: string; quartine: string[][] };
type LegacyProject = Partial<Project> & Pick<Project, 'id' | 'title' | 'beatId' | 'bpm' | 'offset' | 'key'> & { sections?: LegacySection[] };

export const emptyMaterial = (): Material => ({ filo: '', immagini: '', direzioni: '', frasi: '', note: '' });
export const uid = (): string => globalThis.crypto?.randomUUID?.() ?? `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2,12)}-${Math.random().toString(36).slice(2,8)}`;
export const barSeconds = (bpm: number) => 240 / Math.max(1, bpm);
export const barAt = (t: number, bpm: number, offset: number) => Math.floor((t - offset) / barSeconds(bpm)) + 1;
export const TRACK_KINDS: TrackKind[] = ['Voce principale', 'Doppia', 'Sporche', 'Adlib', 'Cori', 'Altra voce'];
export const TRACK_COLORS = ['#d7dae0', '#b7ff2e', '#8f96a3', '#42ff9e', '#f4f5f7', '#7d8590', '#c9f73a', '#a7adb8', '#e8eaee', '#7ee82e', '#9aa3ad', '#b9c4a8'];
export function makeTrack(name: string, kind: TrackKind, index = 0): Track {
  return { id: uid(), name, kind, color: TRACK_COLORS[index % TRACK_COLORS.length], volume: 0.9, pan: 0, muted: false, solo: false, clips: [] };
}
export function defaultTracks(): Track[] {
  const defs: [string, TrackKind][] = [
    ['Voce principale', 'Voce principale'], ['Doppia 1', 'Doppia'], ['Sporche 1', 'Sporche'], ['Adlib 1', 'Adlib'],
    ['Cori 1', 'Cori'], ['Altra voce 1', 'Altra voce'], ['Doppia 2', 'Doppia'], ['Sporche 2', 'Sporche'],
    ['Adlib 2', 'Adlib'], ['Cori 2', 'Cori'], ['Altra voce 2', 'Altra voce'], ['Voce principale 2', 'Voce principale'],
  ];
  return defs.map(([name, kind], i) => makeTrack(name, kind, i));
}
function legacyText(sections?: LegacySection[]): string {
  if (!Array.isArray(sections) || !sections.length) return '[Strofa]\n';
  return sections.filter(s => s && typeof s === 'object').map(s => {
    const quartine = Array.isArray(s.quartine) ? s.quartine : [];
    const groups = quartine.map(q => {
      const lines = (Array.isArray(q) ? q : []).map(v => typeof v === 'string' ? v : '');
      while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
      return lines.join('\n');
    }).filter(g => g.trim());
    const name = typeof s.name === 'string' && s.name.trim() ? s.name.trim() : 'Strofa';
    return `[${name}]${groups.length ? `\n${groups.join('\n\n')}` : '\n'}`;
  }).join('\n\n') || '[Strofa]\n';
}
function normalizeRecordTarget(input: unknown): RecordTarget | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const t = input as Partial<RecordTarget>;
  const bars = [...new Set((Array.isArray(t.bars) ? t.bars : []).map(v => Math.round(finite(v, 0))).filter(v => v > 0 && v <= 10000))].sort((a,b)=>a-b).slice(0,512);
  if (!bars.length) return undefined;
  return { bars,
    groupIndexes: [...new Set((Array.isArray(t.groupIndexes) ? t.groupIndexes : []).map(v=>Math.max(0,Math.round(finite(v,0)))) )].slice(0,512),
    section: typeof t.section === 'string' ? t.section.slice(0,120) : 'Testo',
    label: typeof t.label === 'string' ? t.label.slice(0,180) : `Barre ${bars[0]}–${bars[bars.length-1]}`,
    origin: t.origin === 'utente' ? 'utente' : 'automatico',
    textHash: typeof t.textHash === 'string' ? t.textHash.slice(0, 64) : undefined,
    lines: (Array.isArray(t.lines) ? t.lines : []).filter(x => typeof x === 'string').slice(0, 512).map(x => x.slice(0, 1000)) };
}
function normalizeAlignment(input: unknown): TakeAlignment | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const a = input as Partial<TakeAlignment>;
  const bars = (Array.isArray(a.bars) ? a.bars : []).filter(b=>b&&typeof b==='object').slice(0,512).map(raw=>{
    const b=raw as Partial<AlignedBar>; const start=Math.max(0,finite(b.start,0)); const end=Math.max(start+0.03,finite(b.end,start+0.03));
    const words=(Array.isArray(b.words)?b.words:[]).filter(w=>w&&typeof w==='object').slice(0,200).map(rawWord=>{
      const w=rawWord as Partial<AlignedWord>; const ws=Math.max(0,finite(w.start,start));
      return { text: typeof w.text==='string'?w.text.slice(0,80):'', heard: typeof w.heard==='string'?w.heard.slice(0,80):undefined,
        bar: Math.max(1,Math.round(finite(w.bar,b.bar??1))), start:ws, end:Math.max(ws+0.01,finite(w.end,ws+0.01)),
        confidence:Math.min(1,Math.max(0,finite(w.confidence,0))), matched:w.matched===true, estimated:w.estimated===true };
    });
    return { bar:Math.max(1,Math.round(finite(b.bar,1))), section:typeof b.section==='string'?b.section.slice(0,120):'Testo',
      groupIndex:Math.max(0,Math.round(finite(b.groupIndex,0))), text:typeof b.text==='string'?b.text.slice(0,1000):'', start,end,
      confidence:Math.min(1,Math.max(0,finite(b.confidence,0))), coverage:Math.min(1,Math.max(0,finite(b.coverage,0))),
      status:(['pronta','da-confermare','confermata'].includes(b.status??'')?b.status:'da-confermare') as AlignedBar['status'], words,
      conflicts:(Array.isArray(b.conflicts)?b.conflicts:[]).filter(x=>typeof x==='string').slice(0,12),
      candidates:(Array.isArray(b.candidates)?b.candidates:[]).filter(x=>x&&typeof x==='object').slice(0,4).map(c=>({start:Math.max(0,finite(c.start,start)),end:Math.max(0.03,finite(c.end,end)),score:finite(c.score,0),label:typeof c.label==='string'?c.label.slice(0,100):'Alternativa'})) };
  }).sort((x,y)=>x.bar-y.bar);
  if (!bars.length) return undefined;
  return { status:(['pronta','da-confermare','confermata','errore'].includes(a.status??'')?a.status:'da-confermare') as TakeAlignment['status'],
    engine:typeof a.engine==='string'?a.engine.slice(0,100):'Vosk', model:typeof a.model==='string'?a.model.slice(0,100):'vosk-model-small-it-0.22',
    createdAt:Number.isFinite(Number(a.createdAt))?Number(a.createdAt):Date.now(),
    targetBars:[...new Set((Array.isArray(a.targetBars)?a.targetBars:bars.map(b=>b.bar)).map(v=>Math.round(finite(v,0))).filter(v=>v>0))].sort((x,y)=>x-y),
    bars, confidence:Math.min(1,Math.max(0,finite(a.confidence,0))),
    conflicts:(Array.isArray(a.conflicts)?a.conflicts:[]).filter(x=>typeof x==='string').slice(0,20),
    recognizedWords:Math.max(0,Math.round(finite(a.recognizedWords,0))), expectedWords:Math.max(0,Math.round(finite(a.expectedWords,0))),
    unknownWords:(Array.isArray(a.unknownWords)?a.unknownWords:[]).filter(x=>typeof x==='string').slice(0,100) };
}
export function normalizeProject(input: LegacyProject): Project {
  const now = Date.now();
  const safeString = (v: unknown, fallback = '') => typeof v === 'string' ? v : fallback;
  const seenTrackIds = new Set<string>();
  const seenClipIds = new Set<string>();
  const rawTracks = Array.isArray(input.tracks) ? input.tracks.filter(t => t && typeof t === 'object').slice(0, 64) : [];
  const tracks = rawTracks.length ? rawTracks.map((t, i) => {
    const kind = TRACK_KINDS.includes(t.kind) ? t.kind : 'Altra voce';
    let id = typeof t.id === 'string' && t.id ? t.id : uid();
    if (seenTrackIds.has(id)) id = uid();
    seenTrackIds.add(id);
    const clips = (Array.isArray(t.clips) ? t.clips : [])
      .filter(c => c && typeof c === 'object' && typeof c.sourceId === 'string' && c.sourceId)
      .slice(0, 1000)
      .map(c => {
        let clipId = typeof c.id === 'string' && c.id ? c.id : uid();
        if (seenClipIds.has(clipId)) clipId = uid();
        seenClipIds.add(clipId);
        const duration = Math.min(3600, Math.max(0.05, finite(c.duration, 0.05)));
        return {
          id: clipId, sourceId: c.sourceId,
          name: safeString(c.name, 'Clip'),
          start: Math.min(7200, Math.max(0, finite(c.start, 0))),
          duration,
          sourceStart: Math.min(7200, Math.max(0, finite(c.sourceStart, 0))),
          fadeIn: Math.min(duration, Math.max(0, finite(c.fadeIn, 0))),
          fadeOut: Math.min(duration, Math.max(0, finite(c.fadeOut, 0))),
          takeGroup: typeof c.takeGroup === 'string' ? c.takeGroup : undefined,
          punchOf: typeof c.punchOf === 'string' ? c.punchOf : undefined,
          punchBackup: c.punchBackup === true ? true : undefined,
          active: c.active !== false,
          target: normalizeRecordTarget(c.target),
          alignment: normalizeAlignment(c.alignment),
        };
      });
    return {
      id,
      name: safeString(t.name, `Traccia ${i + 1}`) || `Traccia ${i + 1}`,
      kind,
      color: typeof t.color === 'string' && TRACK_COLORS.includes(t.color.toLowerCase()) ? t.color.toLowerCase() : TRACK_COLORS[i % TRACK_COLORS.length], // palette ZENO NOIR anche per progetti Sedici
      volume: Math.min(1.5, Math.max(0, finite(t.volume, 0.9))),
      pan: Math.min(1, Math.max(-1, finite(t.pan, 0))),
      muted: t.muted === true, solo: t.solo === true, clips,
      manual: t.manual && typeof t.manual === 'object' ? {
        locked: t.manual.locked === true,
        generatedKind: ['doppie','sporche','armonie','originale'].includes(t.manual.generatedKind ?? '') ? t.manual.generatedKind : undefined,
        clean: Math.min(1, Math.max(0, finite(t.manual.clean, .5))),
        presence: Math.min(1, Math.max(0, finite(t.manual.presence, .5))),
        compression: Math.min(1, Math.max(0, finite(t.manual.compression, .5))),
        saturation: Math.min(1, Math.max(0, finite(t.manual.saturation, .5))),
        delay: Math.min(1, Math.max(0, finite(t.manual.delay, .5))),
        reverb: Math.min(1, Math.max(0, finite(t.manual.reverb, .5))),
        width: Math.min(1, Math.max(0, finite(t.manual.width, .5))),
        tuneAmount: Math.min(1, Math.max(0, finite(t.manual.tuneAmount, .92))),
        fx: t.manual.fx ? normalizePluginFx(t.manual.fx) : undefined,
        fxPreset: ['pulita','trap','telefonica','oscura','spaziale','stutter','personalizzato'].includes(t.manual.fxPreset ?? '')
          ? t.manual.fxPreset : undefined,
        vocalPreset: typeof t.manual.vocalPreset === 'string' ? t.manual.vocalPreset.slice(0, 40) : undefined,
        chain: normalizeVocalChain(t.manual.chain),
        noteEdits: Array.isArray(t.manual.noteEdits)
          ? t.manual.noteEdits.slice(0, 512).flatMap(e => {
              const start = Math.max(0, finite(e?.start, -1));
              const end = finite(e?.end, -1);
              const semitones = Math.min(12, Math.max(-12, finite(e?.semitones, 0)));
              return end > start && semitones !== 0 ? [{ start, end, semitones }] : [];
            })
          : undefined,
        touched: Array.isArray(t.manual.touched)
          ? [...new Set(t.manual.touched.filter((x): x is string => typeof x === 'string'
            && ['clean','presence','compression','saturation','delay','reverb','width','tuneAmount'].includes(x)))]
          : undefined,
      } : undefined,
    };
  }) : defaultTracks();
  const attacks = normalizeAttacks(input.attacks, Math.max(0, finite(input.offset, 0)));
  const materialInput = input.material && typeof input.material === 'object' ? input.material : emptyMaterial();
  const material = Object.fromEntries(Object.keys(emptyMaterial()).map(key => [
    key, safeString((materialInput as Record<string, unknown>)[key]),
  ])) as Material;
  const createdAt = Number.isFinite(Number(input.createdAt)) ? Number(input.createdAt) : now;
  const updatedAt = Number.isFinite(Number(input.updatedAt)) ? Number(input.updatedAt) : createdAt;
  return {
    id: typeof input.id === 'string' && input.id ? input.id : uid(),
    title: safeString(input.title, 'Senza titolo') || 'Senza titolo',
    beatId: safeString(input.beatId),
    bpm: Math.min(240, Math.max(40, finite(input.bpm, 140))), bpmManual: input.bpmManual === true,
    offset: attacks.find(a => a.kind === 'beat')?.time ?? Math.max(0, finite(input.offset, 0)),
    key: safeString(input.key),
    text: typeof input.text === 'string' ? input.text : legacyText(input.sections),
    material, tracks,
    beatVolume: Math.min(1.5, Math.max(0, finite(input.beatVolume, 0.9))),
    beatPan: Math.min(1, Math.max(-1, finite(input.beatPan, 0))),
    studio: normalizeStudioSettings(input.studio),
    attacks, beatEdit: normalizeBeatEdit(input.beatEdit), userPresets: normalizeUserPresets(input.userPresets), createdAt, updatedAt,
  };
}
export function normalizeBeat(b: Beat): Beat {
  const peaks = Array.isArray(b.peaks)
    ? b.peaks.slice(0, 2000).map(v => Math.min(1, Math.max(0, finite(v, 0)))) : [];
  return {
    ...b,
    id: typeof b.id === 'string' && b.id ? b.id : uid(),
    name: typeof b.name === 'string' && b.name.trim() ? b.name : 'Beat senza nome',
    duration: Math.max(0, finite(b.duration, 0)),
    bpm: Math.min(240, Math.max(40, finite(b.bpm, 140))),
    confidence: Math.min(1, Math.max(0, finite(b.confidence, 0))),
    peaks: peaks.length ? peaks : [0],
    favorite: b.favorite === true,
    folder: typeof b.folder === 'string' && b.folder.trim() ? b.folder : 'Senza cartella',
    tags: Array.isArray(b.tags) ? b.tags.filter(t => typeof t === 'string').slice(0, 50) : [],
    createdAt: Number.isFinite(Number(b.createdAt)) ? Number(b.createdAt) : 0,
  };
}
export function duplicateProject(p: Project): Project {
  const now = Date.now();
  return { ...structuredClone(p), id: uid(), title: `${p.title || 'Senza titolo'} (copia)`, createdAt: now, updatedAt: now,
    tracks: p.tracks.map(t => ({ ...structuredClone(t), id: uid(), clips: t.clips.map(c => ({ ...structuredClone(c), id: uid() })) })) };
}
export const toText = (p: Project) => `${p.title}\n\n${p.text.replace(/\r\n?/g, '\n')}`;

/* ---------------- Testo libero: unica fonte di verità ---------------- */
export type LyricLine = { raw: string; index: number; kind: 'bar' | 'blank' | 'heading'; barNumber?: number; section: string; groupIndex?: number };
export type LyricGroup = {
  index: number; section: string; label: string; startBar: number; endBar: number;
  startLine: number; endLine: number; lines: { text: string; barNumber: number; lineIndex: number }[];
};
export type ParsedLyrics = { lines: LyricLine[]; groups: LyricGroup[]; bars: number; sections: string[] };
const SECTION_RE = /^(intro|strofa|ritornello|bridge|outro|pre[-\s]?ritornello|hook|verse|chorus)(\s*\d+)?\s*:?$/i;
export function headingName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const line = raw.trim();
  const bracket = line.match(/^\[(.+)\]$/);
  if (bracket?.[1]?.trim() && SECTION_RE.test(bracket[1].trim())) return bracket[1].trim();
  if (SECTION_RE.test(line)) return line.replace(/:$/, '').trim();
  return null;
}
export function groupLabel(n: number): string {
  return ({ 1: 'Singola', 2: 'Coppia', 3: 'Terzina', 4: 'Quartina', 5: 'Gruppo da 5 barre', 6: 'Sestina', 7: 'Gruppo da 7 barre', 8: 'Ottava' } as Record<number, string>)[n]
    ?? `Gruppo da ${n} barre`;
}
export function parseLyrics(text: unknown): ParsedLyrics {
  const rawLines = (typeof text === 'string' ? text : '').replace(/\r\n?/g, '\n').split('\n');
  const lines: LyricLine[] = []; const groups: LyricGroup[] = []; const sections: string[] = [];
  let section = 'Testo'; let bar = 0; let current: LyricGroup | null = null;
  const close = () => { if (current) { current.label = groupLabel(current.lines.length); current.endBar = current.lines.at(-1)!.barNumber; groups.push(current); current = null; } };
  rawLines.forEach((raw, index) => {
    const heading = headingName(raw);
    if (heading) {
      close(); section = heading;
      if (!sections.includes(section)) sections.push(section);
      lines.push({ raw, index, kind: 'heading', section });
      return;
    }
    if (!raw.trim()) { close(); lines.push({ raw, index, kind: 'blank', section }); return; }
    bar++;
    if (!current) current = { index: groups.length, section, label: '', startBar: bar, endBar: bar, startLine: index, endLine: index, lines: [] };
    current.endLine = index;
    current.lines.push({ text: raw, barNumber: bar, lineIndex: index });
    lines.push({ raw, index, kind: 'bar', barNumber: bar, section, groupIndex: current.index });
  });
  close();
  detectRepeatedChorus(groups, lines);
  const detectedSections = [...new Set(groups.map(g => g.section))];
  return { lines, groups, bars: bar, sections: detectedSections.length ? detectedSections : sections };
}

function normalizedLyricLine(text: unknown): string {
  return (typeof text === 'string' ? text : '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[’‘`]/g, "'").replace(/[^a-z0-9']+/g, ' ').trim().replace(/\s+/g, ' ');
}

/**
 * Il ritornello è la parte del brano che si ripete: non serve scriverlo come
 * intestazione. Cerchiamo la sequenza di gruppi ripetuta più lunga (anche con
 * punteggiatura/maiuscole diverse o una piccola variazione) e la chiamiamo
 * Ritornello, Ritornello 2, ecc. Il testo originale non viene mai modificato.
 */
function detectRepeatedChorus(groups: LyricGroup[], lines: LyricLine[]) {
  if (groups.length < 2) return;
  const normalized = groups.map(g => g.lines.map(l => normalizedLyricLine(l.text)));
  const sequenceBars = (start: number, length: number) =>
    groups.slice(start, start + length).reduce((n, g) => n + g.lines.length, 0);
  const matches = (a: number, b: number, length: number) => {
    let total = 0; let equal = 0;
    for (let offset = 0; offset < length; offset++) {
      const left = normalized[a + offset]; const right = normalized[b + offset];
      if (!left || !right || left.length !== right.length) return false;
      total += left.length;
      equal += left.filter((line, i) => line === right[i]).length;
    }
    return total >= 2 && equal >= Math.max(2, Math.ceil(total * 0.75));
  };

  let best: { start: number; length: number; bars: number; occurrences: number[] } | null = null;
  for (let start = 0; start < groups.length; start++) {
    for (let length = 1; length <= Math.min(8, groups.length - start); length++) {
      const bars = sequenceBars(start, length);
      if (bars < 2 || bars > 32) continue;
      const occurrences: number[] = [];
      for (let candidate = 0; candidate + length <= groups.length; candidate++) {
        if (occurrences.some(o => candidate < o + length && o < candidate + length)) continue;
        if (matches(start, candidate, length)) occurrences.push(candidate);
      }
      if (occurrences.length < 2) continue;
      const score = bars * 100 + occurrences.length;
      const bestScore = best ? best.bars * 100 + best.occurrences.length : -1;
      if (score > bestScore) best = { start, length, bars, occurrences };
    }
  }
  if (!best) return;

  const chorusGroups = new Set<number>();
  best.occurrences.forEach((start, occurrence) => {
    const name = occurrence ? `Ritornello ${occurrence + 1}` : 'Ritornello';
    for (let offset = 0; offset < best!.length; offset++) {
      const group = groups[start + offset];
      chorusGroups.add(group.index);
      // Un'intestazione esplicita diversa (Intro, Bridge, Outro...) vince;
      // Strofa/Testo generici vengono corretti perché questa parte si ripete.
      if (/^(testo|strofa(?:\s*\d+)?|ritornello(?:\s*\d+)?|hook|chorus)$/i.test(group.section)) group.section = name;
    }
  });

  // Senza intestazioni, le parti non ripetute sono le strofe.
  if (groups.every(g => /^(testo|strofa(?:\s*\d+)?|ritornello(?:\s*\d+)?)$/i.test(g.section))) {
    let verse = 0; let inVerse = false;
    for (const group of groups) {
      if (chorusGroups.has(group.index)) { inVerse = false; continue; }
      if (!inVerse) { verse++; inVerse = true; }
      group.section = verse > 1 ? `Strofa ${verse}` : 'Strofa';
    }
  }
  for (const line of lines) {
    if (line.kind === 'bar' && line.groupIndex !== undefined) line.section = groups[line.groupIndex].section;
  }
}
export function groupAtLine(parsed: ParsedLyrics, lineIndex: number): LyricGroup | undefined {
  return parsed.groups.find(g => lineIndex >= g.startLine && lineIndex <= g.endLine)
    ?? [...parsed.groups].reverse().find(g => g.endLine < lineIndex)
    ?? parsed.groups[0];
}
export function groupLoopRange(group: LyricGroup, bpm: number, offset: number) {
  const bar = barSeconds(bpm);
  return { start: Math.max(0, offset + (group.startBar - 1) * bar), end: Math.max(0, offset + group.endBar * bar), bars: group.lines.length };
}
export function replaceLastWordOnLine(text: string, lineIndex: number, word: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  if (!lines[lineIndex]?.trim() || headingName(lines[lineIndex])) return text;
  lines[lineIndex] = lines[lineIndex].replace(/\S+\s*$/, word);
  return lines.join('\n');
}

export function syllables(line: unknown) {
  let n = 0;
  for (const g of (typeof line === 'string' ? line : '').toLowerCase().match(/[aeiouàèéìíòóùúy]+/g) ?? [])
    n += 1 + (g.match(/[aeoàèéòóìù](?=[aeoàèéòóìù])/g)?.length ?? 0);
  return n;
}
export function peaks(x: Float32Array, n = 240) {
  if (!x.length || !Number.isFinite(n) || n <= 0) return [0];
  n = Math.min(2000, Math.max(1, Math.floor(n)));
  const size = Math.max(1, Math.floor(x.length / n));
  return Array.from({ length: n }, (_, i) => {
    let m = 0;
    for (let j = i * size; j < Math.min((i + 1) * size, x.length); j++) m = Math.max(m, Math.abs(x[j]));
    return m;
  });
}
export function estimateBpm(x: Float32Array, rate: number) {
  if (!x.length || !Number.isFinite(rate) || rate <= 0) return { bpm: 140, confidence: 0 };
  const hop = 256, frames = Math.floor(x.length / hop);
  if (frames < 32) return { bpm: 140, confidence: 0 };
  const env = new Float64Array(frames);
  for (let i = 0; i < frames; i++) {
    let e = 0;
    for (let j = i * hop; j < (i + 1) * hop; j++) e += x[j] * x[j];
    env[i] = Math.sqrt(e / hop);
  }
  const rise = env.map((v, i) => Math.max(0, v - (env[i - 1] ?? 0)));
  const on = rise.map((v, i) => (rise[i - 1] ?? 0) / 2 + v + (rise[i + 1] ?? 0) / 2);
  const at = (lag: number) => {
    const k = Math.floor(lag), f = lag - k; let s = 0;
    for (let i = 0; i + k + 1 < frames; i++) s += on[i] * (on[i + k] * (1 - f) + on[i + k + 1] * f);
    return s;
  };
  const zero = at(0); let bpm = 130, best = 0, raw = 0;
  for (let b = 70; b <= 180; b += 0.5) {
    const r = at((60 * rate) / hop / b);
    const score = r * Math.exp(-0.5 * (Math.log2(b / 130) / 0.9) ** 2);
    if (score > best) { best = score; bpm = b; raw = r; }
  }
  return { bpm, confidence: zero ? Math.min(1, raw / zero) : 0 };
}

/* ---------------- Rime per suono approssimato ---------------- */
export const cleanWord = (w: unknown) => (typeof w === 'string' || typeof w === 'number' ? String(w) : '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z'-]/g, '').replace(/^'+|'+$/g, '');
export const lastWord = (line: unknown) => cleanWord((typeof line === 'string' ? line : '').trim().split(/\s+/).pop() ?? '');
export function phonetic(word: unknown, english = false): string {
  let w = cleanWord(word).replace(/[-']/g, '');
  if (!w) return '';
  if (english) {
    w = w.replace(/tion$/g, 'scion').replace(/sion$/g, 'scion').replace(/ture$/g, 'ciur')
      .replace(/ight/g, 'ait').replace(/eigh/g, 'ei').replace(/igh/g, 'ai')
      .replace(/ph/g, 'f').replace(/ck/g, 'k').replace(/qu/g, 'kw').replace(/x/g, 'ks')
      .replace(/ch/g, 'c').replace(/sh/g, 'sc').replace(/th/g, 't').replace(/wh/g, 'u')
      .replace(/ea/g, 'i').replace(/ee/g, 'i').replace(/oo/g, 'u')
      .replace(/ow$/g, 'O').replace(/ow/g, 'U').replace(/ou/g, 'U').replace(/oa/g, 'O')
      .replace(/ay/g, 'E').replace(/ey/g, 'E').replace(/ai/g, 'A').replace(/oi/g, 'Y').replace(/oy/g, 'Y')
      .replace(/o$/g, 'O').replace(/y$/g, 'i').replace(/e$/g, '').replace(/h/g, '');
  } else {
    w = w.replace(/gli/g, 'li').replace(/gn/g, 'ni')
      .replace(/che/g, 'ke').replace(/chi/g, 'ki').replace(/ghe/g, 'ge').replace(/ghi/g, 'gi')
      .replace(/qu/g, 'kw').replace(/([iu])([aeo])/g, '$2').replace(/h/g, '').replace(/z/g, 'ts').replace(/x/g, 'ks').replace(/y/g, 'i').replace(/j/g, 'i').replace(/w/g, 'u');
  }
  return w.replace(/(.)\1+/g, '$1');
}
const VOWELS = 'aeiouAEOUY';
export function rhymeKey(word: unknown, english = false): string {
  const p = phonetic(word, english); const groups: number[] = [];
  for (let i = 0; i < p.length; i++) if (VOWELS.includes(p[i]) && !VOWELS.includes(p[i - 1] ?? '')) groups.push(i);
  if (!groups.length) return p;
  return p.slice(groups.length >= 2 ? groups[groups.length - 2] : groups[0]);
}
export const rhyme = (line: unknown) => rhymeKey(lastWord(line));
export const assonanceKey = (word: unknown, english = false) => rhymeKey(word, english).replace(/[^aeiouAEOUY]/g, '');
export type RhymeEntry = { word: string; english: boolean; syllables: number; key: string; assonance: string };
export function buildRhymeIndex(italian: string[], english: string[]): RhymeEntry[] {
  const seen = new Set<string>(); const out: RhymeEntry[] = [];
  const add = (raw: string, eng: boolean) => {
    const word = cleanWord(raw);
    if (word.length < 3 || seen.has(word)) return;
    seen.add(word);
    out.push({ word, english: eng, syllables: Math.max(1, syllables(word)), key: rhymeKey(word, eng), assonance: assonanceKey(word, eng) });
  };
  italian.forEach(w => add(w, false)); english.forEach(w => add(w, true));
  return out;
}
export function searchRhymes(index: RhymeEntry[], query: string, opts: { includeEnglish?: boolean; syllables?: number; limit?: number } = {}) {
  const q = lastWord(query);
  if (!q) return { exact: [] as RhymeEntry[], assonant: [] as RhymeEntry[] };
  const isEnglish = index.some(e => e.english && e.word === q);
  const key = rhymeKey(q, isEnglish), ass = assonanceKey(q, isEnglish), limit = opts.limit ?? 80;
  const ok = (e: RhymeEntry) => e.word !== q && (opts.includeEnglish !== false || !e.english) && (!opts.syllables || e.syllables === opts.syllables);
  const exact = index.filter(e => ok(e) && e.key === key).slice(0, limit);
  const exactWords = new Set(exact.map(e => e.word));
  const assonant = index.filter(e => ok(e) && !exactWords.has(e.word) && e.assonance === ass && ass.length >= 2).slice(0, limit);
  return { exact, assonant };
}

/* ---------------- Assistente locale guidato (non è AI) ---------------- */
export type Suggestion = { title: string; body: string };
export function assistantSuggestions(p: Project, selectedLine: string, rhymeWords: string[] = []): Suggestion[] {
  const parsed = parseLyrics(p.text);
  const lines = parsed.groups.flatMap(g => g.lines.map(l => l.text));
  const counts = lines.map(syllables).filter(Boolean).sort((a, b) => a - b);
  const target = counts.length ? counts[Math.floor(counts.length / 2)] : 0;
  const material = [p.material.filo, p.material.immagini, p.material.direzioni, p.material.frasi]
    .flatMap(t => t.split(/[\n.;]+/).map(s => s.trim()).filter(s => s.length > 2));
  const out: Suggestion[] = [];
  out.push(material.length
    ? { title: 'Dal materiale del brano', body: `Prova a chiudere la barra con un'immagine tua: «${material[lines.length % material.length]}». È una direzione, non una barra già scritta.` }
    : { title: 'Materiale vuoto', body: 'Scrivi filo, immagini e frasi nel Materiale del brano: l’assistente locale li userà per darti direzioni concrete.' });
  if (selectedLine.trim() && target) {
    const n = syllables(selectedLine);
    out.push({ title: 'Misura della barra', body: n === target ? `La barra ha circa ${n} sillabe, in linea con la mediana del testo (${target}).` : `La barra ha circa ${n} sillabe; la mediana del testo è ${target}: ${n > target ? 'prova a tagliare una parola debole' : 'hai spazio per un dettaglio concreto'} senza forzare la rima.` });
  }
  const end = lastWord(selectedLine);
  if (rhymeWords.length) out.push({ title: `Rime per «${end}»`, body: rhymeWords.slice(0, 12).join(' · ') });
  else if (end) out.push({ title: `Rime per «${end}»`, body: 'Apri il Rimario: cerca per suono approssimato, anche con inglesismi rap/trap.' });
  out.push({ title: 'Struttura libera', body: parsed.groups.length
    ? `${parsed.bars} barre in ${parsed.groups.length} gruppi (${parsed.groups.map(g => g.label.toLowerCase()).join(', ')}). Le righe vuote decidono i gruppi: nessuna quartina è forzata.`
    : 'Scrivi una barra per riga e lascia una riga vuota tra un gruppo e l’altro.' });
  const endings = lines.map(lastWord).filter(Boolean);
  const repeated = endings.find((w, i) => endings.indexOf(w) !== i);
  if (repeated) out.push({ title: 'Finale ripetuto', body: `«${repeated}» chiude più di una barra: tienilo solo se è voluto, altrimenti cerca una rima interna o un sinonimo.` });
  return out;
}

/* ---------------- Clip: operazioni non distruttive ---------------- */
export const snapTime = (t: number, bpm: number, offset: number, division: 'beat' | 'bar' = 'beat') => {
  const step = division === 'bar' ? barSeconds(bpm) : 60 / bpm;
  return Math.max(0, offset + Math.round((t - offset) / step) * step);
};
export function splitClip(clip: Clip, at: number): Clip[] {
  if (at <= clip.start + 0.01 || at >= clip.start + clip.duration - 0.01) return [clip];
  const firstDur = at - clip.start;
  return [
    { ...clip, duration: firstDur, fadeOut: Math.min(clip.fadeOut, firstDur), takeGroup: undefined },
    { ...clip, id: uid(), name: `${clip.name} (2)`, start: at, duration: clip.duration - firstDur, sourceStart: clip.sourceStart + firstDur, fadeIn: 0, takeGroup: undefined },
  ];
}
export function trimClip(clip: Clip, edge: 'start' | 'end', delta: number, sourceDuration: number): Clip {
  if (edge === 'end') {
    const available = Number.isFinite(sourceDuration) ? Math.max(0.05, sourceDuration - clip.sourceStart) : clip.duration;
    const duration = Math.max(0.05, Math.min(available, clip.duration + delta)); return { ...clip, duration, fadeIn: Math.min(clip.fadeIn, duration), fadeOut: Math.min(clip.fadeOut, duration) };
  }
  const move = Math.max(-clip.sourceStart, -clip.start, Math.min(clip.duration - 0.05, delta));
  const duration = clip.duration - move; return { ...clip, start: Math.max(0, clip.start + move), sourceStart: clip.sourceStart + move, duration, fadeIn: Math.min(clip.fadeIn, duration), fadeOut: Math.min(clip.fadeOut, duration) };
}

/* ---------------- Backup v2 + lettura v1 ---------------- */
type EncodedBlob = { mime: string; base64: string };
export type BackupV2 = {
  format: 'sedici-backup'; version: 2; exportedAt: string; project: Project;
  beat: Omit<Beat, 'blob'> & EncodedBlob;
  sources: (Omit<AudioSource, 'blob'> & EncodedBlob)[];
};
export function bytesToBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64); const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
const encodeBlob = async (blob: Blob): Promise<EncodedBlob> => ({ mime: blob.type || 'audio/*', base64: bytesToBase64(new Uint8Array(await blob.arrayBuffer())) });
export async function makeBackup(p: Project, b: Beat, sources: AudioSource[] = []): Promise<BackupV2> {
  const have = new Set(sources.map(x=>x.id)); const missing = p.tracks.flatMap(t=>t.clips).find(c=>!have.has(c.sourceId)); if (missing) throw new Error('Backup non completo: manca una registrazione usata da una clip. Non consegno un backup falso.');
  const { blob, ...beatRest } = b;
  return {
    format: 'sedici-backup', version: 2, exportedAt: new Date().toISOString(), project: structuredClone(p),
    beat: { ...beatRest, ...(await encodeBlob(blob)) },
    sources: await Promise.all([...new Map(sources.map(s => [s.id, s])).values()].map(async s => { const { blob: sb, ...rest } = s; return { ...rest, ...(await encodeBlob(sb)) }; })),
  };
}
export function parseBackup(json: string): { project: Project; beat: Beat; sources: AudioSource[] } {
  if (typeof json !== 'string' || json.length > 512 * 1024 * 1024)
    throw new Error('Backup troppo grande o non leggibile.');
  let data: BackupV2 & { version: number; project: LegacyProject; sources?: BackupV2['sources'] };
  try { data = JSON.parse(json); }
  catch { throw new Error(`Questo file non è un backup ${APP_NAME} valido: JSON non leggibile.`); }
  if (!data || typeof data !== 'object' || data.format !== 'sedici-backup'
    || ![1, 2].includes(data.version) || !data.project || typeof data.project !== 'object'
    || !data.beat || typeof data.beat !== 'object' || typeof data.beat.base64 !== 'string')
    throw new Error(`Questo file non è un backup ${APP_NAME} valido.`);
  const decode = (value: unknown, label: string): Uint8Array => {
    if (typeof value !== 'string' || !value || value.length > 400 * 1024 * 1024
      || !/^[A-Za-z0-9+/=\s]+$/.test(value))
      throw new Error(`Backup non valido: audio ${label} mancante o corrotto.`);
    try { return base64ToBytes(value.replace(/\s/g, '')); }
    catch { throw new Error(`Backup non valido: audio ${label} corrotto.`); }
  };
  const { mime, base64, ...beatRest } = data.beat;
  const beatBytes = decode(base64, 'del beat');
  if (!beatBytes.length) throw new Error('Backup non valido: beat vuoto.');
  const beat = normalizeBeat({
    ...beatRest,
    id: typeof beatRest.id === 'string' && beatRest.id ? beatRest.id : uid(),
    blob: new Blob([beatBytes.buffer as ArrayBuffer], { type: typeof mime === 'string' ? mime : 'audio/*' }),
  });
  const projectId = uid();
  const sourceIdMap = new Map<string, string>();
  const rawSources = data.sources === undefined ? [] : data.sources;
  if (!Array.isArray(rawSources) || rawSources.length > 2000)
    throw new Error('Backup non valido: elenco registrazioni corrotto.');
  const sources = rawSources.map((s, index) => {
    if (!s || typeof s !== 'object' || typeof s.id !== 'string' || !s.id)
      throw new Error(`Backup non valido: registrazione ${index + 1} senza identificativo.`);
    if (sourceIdMap.has(s.id)) throw new Error('Backup non valido: registrazioni duplicate.');
    const { mime: sm, base64: sb, ...rest } = s;
    const bytes = decode(sb, `«${typeof rest.name === 'string' ? rest.name : index + 1}»`);
    if (!bytes.length) throw new Error('Backup non valido: registrazione vuota.');
    const id = uid(); sourceIdMap.set(s.id, id);
    return {
      ...rest, id, projectId,
      name: typeof rest.name === 'string' && rest.name ? rest.name : `Registrazione ${index + 1}`,
      duration: Math.max(0, finite(rest.duration, 0)),
      peaks: Array.isArray(rest.peaks) ? rest.peaks.slice(0, 2000).map(v => Math.min(1, Math.max(0, finite(v, 0)))) : [0],
      createdAt: Number.isFinite(Number(rest.createdAt)) ? Number(rest.createdAt) : Date.now(),
      blob: new Blob([bytes.buffer as ArrayBuffer], { type: typeof sm === 'string' ? sm : 'audio/*' }),
    } as AudioSource;
  });
  const rawTracks = Array.isArray(data.project.tracks) ? data.project.tracks : []; if (rawTracks.length > 64 || rawTracks.some(t=>Array.isArray(t?.clips)&&t.clips.length>1000)) throw new Error('Backup troppo grande: troppe tracce o clip, non lo tronco in silenzio.');
  const normalized = normalizeProject({ ...data.project, id: projectId, beatId: beat.id, updatedAt: Date.now() });
  const missing = normalized.tracks.flatMap(t => t.clips)
    .find(c => !sourceIdMap.has(c.sourceId));
  if (missing) throw new Error('Backup incompleto: manca una registrazione usata dalle clip.');
  normalized.tracks = normalized.tracks.map(t => ({
    ...t, id: uid(),
    clips: t.clips.map(c => ({ ...c, id: uid(), sourceId: sourceIdMap.get(c.sourceId)! })),
  }));
  return { project: normalized, beat, sources };
}

/* ---------------- Filtri libreria ---------------- */
const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
export function filterBeats(beats: Beat[], query: string, folder: string, onlyFavorites: boolean): Beat[] {
  const q = norm(query.trim());
  return beats.filter(b => (!onlyFavorites || b.favorite) && (folder === 'Tutte' || b.folder === folder) &&
    (!q || norm(`${b.name} ${b.folder} ${b.tags.join(' ')} ${Math.round(b.bpm)}`).includes(q)))
    .sort((a, b) => Number(b.favorite) - Number(a.favorite) || b.createdAt - a.createdAt || a.name.localeCompare(b.name, 'it'));
}
export function filterProjects(projects: Project[], query: string): Project[] {
  const q = norm(query.trim());
  return projects.filter(p => !q || norm(`${p.title} ${p.key} ${p.text}`).includes(q)).sort((a, b) => b.updatedAt - a.updatedAt);
}
