/** Tap tempo: BPM dai tocchi (mediana intervalli recenti, 40–240). */
export function tapBpm(tapsMs: number[]): number | undefined {
  const taps = [...tapsMs].filter(Number.isFinite).sort((a, b) => a - b).slice(-8);
  if (taps.length < 3) return undefined;
  const intervals: number[] = [];
  for (let i = 1; i < taps.length; i++) {
    const d = taps[i] - taps[i - 1];
    if (d >= 250 && d <= 1500) intervals.push(d);
  }
  if (intervals.length < 2) return undefined;
  const sorted = [...intervals].sort((a, b) => a - b);
  const median = sorted[sorted.length >> 1];
  return Math.round(Math.min(240, Math.max(40, 60000 / median)) * 10) / 10;
}
export const clampBpm = (bpm: number) =>
  Math.round(Math.min(240, Math.max(40, Number.isFinite(bpm) ? bpm : 140)) * 10) / 10;
