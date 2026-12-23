/** Logica pura del transport: posizione precisa e decisioni immediate. */
export type PlaybackAnchor = { startedAt: number; startPos: number };

export function playbackPosition(anchor: PlaybackAnchor | undefined, now: number, fallback: number, duration: number): number {
  const raw = anchor ? anchor.startPos + Math.max(0, now - anchor.startedAt) : fallback;
  return Math.max(0, Math.min(duration, Number.isFinite(raw) ? raw : fallback));
}

/** Play deve partire subito: render Studio solo se già in cache. */
export function transportStartMode(studioWanted: boolean, renderCached: boolean): 'studio' | 'raw-now-render-later' | 'raw' {
  if (!studioWanted) return 'raw';
  return renderCached ? 'studio' : 'raw-now-render-later';
}

/** Quando il render arriva, si passa allo Studio solo se è ancora lo stesso play. */
export function shouldSwitchToStudioRender(args: {
  tokenAtStart: number; currentToken: number; playing: boolean; recording: boolean;
}): boolean {
  return args.playing && !args.recording && args.tokenAtStart === args.currentToken;
}

/**
 * ZENO 2.6 — transport istantaneo tipo Voloco Pro.
 * Play parte a +8 ms sul clock audio: buffer già decodificati,
 * niente decode/render/render-React tra dito e suono (<100 ms).
 */
export const PLAY_LEAD_SEC = 0.008;
export const PLAY_BUDGET_MS = 100;

/** Il playhead visivo si muove via DOM/CSS var a ogni frame; lo stato
 * React (che ri-renderizza tutto lo Studio) si aggiorna al massimo
 * 4 volte al secondo, più gli aggiornamenti forzati (pausa/seek/fine). */
export const PLAYHEAD_STATE_MS = 1000;
export function shouldSyncPlayheadState(lastSyncMs: number, nowMs: number, force = false): boolean {
  return force || nowMs - lastSyncMs >= PLAYHEAD_STATE_MS;
}

/** Meter microfono: barra via DOM a ogni frame, stato React ~10/s. */
export const METER_STATE_MS = 100;
export function shouldSyncMeterState(lastSyncMs: number, nowMs: number, clippingChanged = false): boolean {
  return clippingChanged || nowMs - lastSyncMs >= METER_STATE_MS;
}

/** Progresso render: niente setState a ogni fase del worker. */
export const RENDER_PROGRESS_MS = 150;
export function shouldSyncRenderProgress(lastSyncMs: number, nowMs: number, ratio: number): boolean {
  return ratio >= 1 || nowMs - lastSyncMs >= RENDER_PROGRESS_MS;
}

/**
 * Latest-wins: ogni nuova richiesta annulla davvero la precedente
 * (AbortController -> terminate del worker). Solo l'ultima vince.
 */
export class LatestWins {
  private controller: AbortController | undefined;
  private seq = 0;
  begin(): { token: number; signal: AbortSignal } {
    this.controller?.abort();
    this.controller = new AbortController();
    return { token: ++this.seq, signal: this.controller.signal };
  }
  /** Registra un controller esterno come corrente, annullando il vecchio. */
  adopt(controller: AbortController): number {
    if (this.controller && this.controller !== controller) this.controller.abort();
    this.controller = controller;
    return ++this.seq;
  }
  isCurrent(token: number): boolean { return token === this.seq; }
  cancel(): void { this.controller?.abort(); this.controller = undefined; this.seq++; }
  get active(): boolean { return !!this.controller && !this.controller.signal.aborted; }
}

/** Click sintetico dopo pointerdown: va ignorato (niente doppio play). */
export function isSyntheticClickAfterPointer(pointerHandledAtMs: number, clickAtMs: number): boolean {
  return pointerHandledAtMs > 0 && clickAtMs - pointerHandledAtMs < 700;
}
