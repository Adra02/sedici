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
