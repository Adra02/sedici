export type MemoryPlan = {
  safe: boolean; reason: string; stereoPcmBytes: number;
  estimatedPeakBytes: number; cacheBytes: number; maxCachedRenders: number;
};
const MB = 1024 * 1024;
/** Piano memoria conservativo per WebView Android: meglio una versione
 * alla volta che tre mix completi e crash senza messaggio. */
export function memoryPlan(durationSec: number, sampleRate = 44100, deviceMemoryGb?: number): MemoryPlan {
  const duration = Math.max(0, Number.isFinite(durationSec) ? durationSec : 0);
  const sr = sampleRate > 0 ? sampleRate : 44100;
  const stereoPcmBytes = Math.ceil(duration * sr) * 2 * 4;
  const lowDevice = deviceMemoryGb !== undefined && deviceMemoryGb > 0 && deviceMemoryGb <= 4;
  const safe = duration > 150 || stereoPcmBytes > 48 * MB || lowDevice;
  // Dopo la correzione: originale/separati/layer/render non coesistono tutti;
  // restano circa 11 copie dopo le riduzioni stereo equivalenti nel picco di produzione.
  const estimatedPeakBytes = stereoPcmBytes * (safe ? 11 : 13) + 96 * MB;
  return {
    safe,
    reason: lowDevice ? 'telefono con poca memoria' : duration > 150 ? 'traccia lunga' : 'memoria normale',
    stereoPcmBytes,
    estimatedPeakBytes,
    cacheBytes: safe ? 24 * MB : 64 * MB,
    maxCachedRenders: safe ? 1 : 3,
  };
}
export const currentMemoryPlan = (durationSec: number, sampleRate = 44100) =>
  memoryPlan(durationSec, sampleRate, (navigator as Navigator & { deviceMemory?: number }).deviceMemory);
export const isMemoryError = (e: unknown) => {
  const text = `${(e as Error)?.name ?? ''} ${(e as Error)?.message ?? e}`.toLowerCase();
  return /out of memory|memory|allocation|array buffer|invalid array length|rangeerror/.test(text);
};
export const yieldToUi = () => new Promise<void>(resolve => setTimeout(resolve, 0));
