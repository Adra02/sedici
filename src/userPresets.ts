import {
  normalizePluginFx, normalizeUserPresets, uid,
  type Project, type Track, type UserPreset,
} from './core';

/** Preset suoi: cattura/applica Auto-Tune + plugin + effetti. */
export const PHONE_PRESETS_KEY = 'zeno-user-presets-v1';

export function captureUserPreset(name: string, project: Project, track?: Track): UserPreset {
  const s = project.studio;
  const m = track?.manual;
  return {
    id: uid(),
    name: name.trim().slice(0, 60) || 'Preset mio',
    createdAt: Date.now(),
    studio: {
      preset: s.preset, tuneAmount: s.tuneAmount, tuneSpeed: s.tuneSpeed,
      mixMaster: s.mixMaster, space: s.space,
      autotuneEnabled: s.autotuneEnabled, autotuneScope: s.autotuneScope,
    },
    production: { ...s.production },
    fx: normalizePluginFx(m?.fx),
    vocalPreset: m?.vocalPreset,
    chain: m?.chain ? { ...m.chain } : undefined,
    manual: {
      clean: m?.clean ?? .5, presence: m?.presence ?? .5,
      compression: m?.compression ?? .5, saturation: m?.saturation ?? .5,
      delay: m?.delay ?? .5, reverb: m?.reverb ?? .5,
      width: m?.width ?? .5, tuneAmount: m?.tuneAmount ?? s.tuneAmount,
    },
  };
}

/**
 * Applica subito sul progetto (copia in modifica): studio Auto-Tune,
 * spunte effetti e plugin/slider della traccia scelta. Le zone
 * Auto-Tune per barra e la tonalità restano quelle del brano.
 */
export function applyUserPreset(draft: Project, preset: UserPreset, trackId?: string): void {
  draft.studio = {
    ...draft.studio, ...preset.studio,
    production: { ...preset.production }, enabled: true,
  };
  const track = draft.tracks.find(t => t.id === trackId)
    ?? draft.tracks.find(t => t.kind === 'Voce principale') ?? draft.tracks[0];
  if (!track || track.manual?.generatedKind === 'originale') return;
  track.manual = {
    ...track.manual, ...preset.manual,
    fx: { ...preset.fx }, fxPreset: 'personalizzato',
    vocalPreset: preset.vocalPreset,
    chain: preset.chain ? { ...preset.chain } : undefined,
    touched: ['clean', 'presence', 'compression', 'saturation', 'delay', 'reverb', 'width', 'tuneAmount'],
  };
  if (track.manual.generatedKind) track.manual.locked = true;
}

type StorageLike = { getItem(k: string): string | null; setItem(k: string, v: string): void };
export function loadPhonePresets(storage?: StorageLike): UserPreset[] {
  try {
    const raw = (storage ?? globalThis.localStorage)?.getItem(PHONE_PRESETS_KEY);
    return raw ? normalizeUserPresets(JSON.parse(raw)) : [];
  } catch { return []; }
}
export function savePhonePresets(presets: UserPreset[], storage?: StorageLike): void {
  try {
    (storage ?? globalThis.localStorage)?.setItem(
      PHONE_PRESETS_KEY, JSON.stringify(normalizeUserPresets(presets)));
  } catch { /* telefono pieno/bloccato: resta la copia nel progetto */ }
}
/** Unione progetto+telefono: stesso id, vince il progetto. */
export function mergeUserPresets(project: UserPreset[] = [], phone: UserPreset[] = []): UserPreset[] {
  const byId = new Map<string, UserPreset>();
  for (const p of phone) byId.set(p.id, p);
  for (const p of project) byId.set(p.id, p);
  return [...byId.values()].sort((a, b) => b.createdAt - a.createdAt);
}
