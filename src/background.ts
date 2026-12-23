import { Capacitor, registerPlugin } from '@capacitor/core';
import { patchSession } from './session';

export type BackgroundTarget = { tab?: 'beat' | 'progetti' | 'remix'; projectId?: string };
export type OnlineWatchState = {
  found: boolean; jobId?: string; status?: 'watching' | 'done' | 'error';
  serverStatus?: string; phase?: string; ratio?: number; title?: string;
  error?: string; errorKind?: 'server' | 'expired' | 'timeout';
  outputs?: Record<string, boolean>; notified?: boolean; updatedAt?: number;
};
type NativeBackground = {
  requestNotificationPermission(): Promise<{ granted: boolean; asked: boolean }>;
  notificationPermission(): Promise<{ granted: boolean }>;
  startJob(options: { jobId: string; title: string; phase: string; ratio: number; target?: BackgroundTarget }): Promise<{ started: boolean; notificationsGranted: boolean }>;
  updateJob(options: { jobId: string; title?: string; phase: string; ratio: number }): Promise<void>;
  stopJob(options: { jobId: string }): Promise<void>;
  notify(options: { kind: 'pronta' | 'errore' | 'conferma'; title: string; body: string; target?: BackgroundTarget; trackTitle?: string }): Promise<{ shown: boolean; suppressed?: boolean }>;
  watchOnlineJob(options: { jobId: string; statusUrl: string; title: string; target?: BackgroundTarget }): Promise<{ watching: boolean; started: boolean; status?: string; notificationsGranted: boolean }>;
  stopOnlineWatch(options: { jobId: string }): Promise<{ stopped: boolean }>;
  onlineWatchState(options: { jobId?: string; consume?: boolean }): Promise<OnlineWatchState>;
  claimOnlineNotification(options: { kind: 'pronta' | 'errore'; trackTitle?: string }): Promise<{ show: boolean; suppressed: boolean; found: boolean; status?: string }>;
  consumeNotificationTarget(): Promise<BackgroundTarget & { at?: number }>;
  addListener(event: 'backgroundCancel' | 'notificationTarget' | 'onlineWatch', listener: (event: any) => void): Promise<{ remove: () => Promise<void> }>;
};
const Native = registerPlugin<NativeBackground>('ZenoBackground');
export const backgroundAvailable = () => Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('ZenoBackground');
let permissionAsked = false;
export async function ensureNotificationPermission(): Promise<boolean> {
  if (!backgroundAvailable()) return false;
  try {
    const current = await Native.notificationPermission();
    if (current.granted) return true;
    if (permissionAsked) return false;
    permissionAsked = true;
    // Richiesta chiara al primo job; se Alessandro nega, la produzione
    // continua lo stesso e lo stato resta salvato/checkpointato.
    return (await Native.requestNotificationPermission()).granted;
  } catch { return false; }
}
export async function startBackgroundJob(jobId: string, title: string, phase: string, ratio = 0, target?: BackgroundTarget) {
  if (!backgroundAvailable()) return { started: false, notificationsGranted: false };
  await ensureNotificationPermission();
  try { return await Native.startJob({ jobId, title, phase, ratio, target }); }
  catch { return { started: false, notificationsGranted: false }; }
}
let lastUpdate = 0; let lastPhase = '';
export async function updateBackgroundJob(jobId: string, phase: string, ratio: number, title?: string, force = false) {
  if (!backgroundAvailable()) return;
  const now = Date.now();
  if (!force && phase === lastPhase && now - lastUpdate < 1200) return;
  lastUpdate = now; lastPhase = phase;
  try { await Native.updateJob({ jobId, title, phase, ratio }); } catch { /* checkpoint locale resta */ }
}
export async function stopBackgroundJob(jobId: string) {
  if (!backgroundAvailable()) return;
  try { await Native.stopJob({ jobId }); } catch { /* già fermo */ }
}
export async function notifyTrackReady(title: string, target?: BackgroundTarget) {
  if (!backgroundAvailable()) return false;
  try {
    // trackTitle: dedupe nativa per job/stato. Se il watcher ha già
    // mostrato "Traccia pronta" in background, questa non la duplica;
    // se JS arriva primo, il claim blocca la replica nativa.
    return (await Native.notify({
      kind: 'pronta', title: 'Traccia pronta', trackTitle: title,
      body: `${title} è pronta. Tocca per aprire il risultato in ZENO.`, target,
    })).shown;
  } catch { return false; }
}
/** Watcher nativo job online: il foreground service controlla lo stato
 * ogni ~5s anche con WebView sospesa, aggiorna la notifica progresso e
 * a done/errore notifica subito una sola volta. statusUrl è interno:
 * non va mai mostrato in UI. L'audio si scarica all'apertura, come ora. */
export async function watchOnlineJob(options: { jobId: string; statusUrl: string; title: string; target?: BackgroundTarget }) {
  if (!backgroundAvailable()) return { watching: false, started: false, notificationsGranted: false };
  await ensureNotificationPermission();
  try { return await Native.watchOnlineJob(options); }
  catch { return { watching: false, started: false, notificationsGranted: false }; }
}
export async function stopOnlineWatch(jobId: string) {
  if (!backgroundAvailable()) return false;
  try { return (await Native.stopOnlineWatch({ jobId })).stopped; } catch { return false; }
}
/** Stato nativo persistito: alla ripresa JS può sapere subito done/errore
 * senza aspettare il suo polling. Non consuma: la dedupe notifica resta
 * al claim in notifyTrackReady/notifyJobProblem. */
export async function getOnlineWatchState(jobId?: string): Promise<OnlineWatchState | undefined> {
  if (!backgroundAvailable()) return undefined;
  try {
    const state = await Native.onlineWatchState({ jobId });
    return state?.found ? state : undefined;
  } catch { return undefined; }
}
/** Come getOnlineWatchState, ma marca lo stato terminale consumato da JS
 * (resta persistito per la ripresa; non genera altre notifiche). */
export async function consumeOnlineWatchState(jobId?: string): Promise<OnlineWatchState | undefined> {
  if (!backgroundAvailable()) return undefined;
  try {
    const state = await Native.onlineWatchState({ jobId, consume: true });
    return state?.found ? state : undefined;
  } catch { return undefined; }
}
export function onOnlineWatchState(listener: (state: OnlineWatchState) => void): () => void {
  if (!backgroundAvailable()) return () => {};
  let handle: { remove: () => Promise<void> } | undefined; let alive = true;
  Native.addListener('onlineWatch', event => { if (alive && event) listener(event); })
    .then(h => { handle = h; if (!alive) void h.remove(); }).catch(() => {});
  return () => { alive = false; void handle?.remove(); };
}
export async function notifyJobProblem(kind: 'errore' | 'conferma', title: string, body: string, target?: BackgroundTarget) {
  if (!backgroundAvailable()) return false;
  try { return (await Native.notify({ kind, title, body, target })).shown; } catch { return false; }
}
export function onBackgroundCancel(jobId: string, cancel: () => void): () => void {
  if (!backgroundAvailable()) return () => {};
  let handle: { remove: () => Promise<void> } | undefined; let alive = true;
  Native.addListener('backgroundCancel', event => {
    if (alive && (!event?.jobId || event.jobId === jobId)) cancel();
  }).then(h => { handle = h; if (!alive) void h.remove(); }).catch(() => {});
  return () => { alive = false; void handle?.remove(); };
}
export async function consumeNotificationTarget(): Promise<(BackgroundTarget & { at?: number }) | undefined> {
  if (!backgroundAvailable()) return undefined;
  try {
    const target = await Native.consumeNotificationTarget();
    if (target?.tab || target?.projectId) {
      patchSession(d => { d.notificationTarget = { ...target, at: target.at ?? Date.now() }; });
      return target;
    }
  } catch { /* sessione locale già ripristinata */ }
  return undefined;
}
export function onNotificationTarget(listener: (target: BackgroundTarget) => void): () => void {
  if (!backgroundAvailable()) return () => {};
  let handle: { remove: () => Promise<void> } | undefined; let alive = true;
  Native.addListener('notificationTarget', event => { if (alive && event) listener(event); })
    .then(h => { handle = h; if (!alive) void h.remove(); }).catch(() => {});
  return () => { alive = false; void handle?.remove(); };
}
