import { Capacitor, registerPlugin } from '@capacitor/core';
import { APP_VERSION_FALLBACK } from './branding';

/**
 * Aggiornamento automatico ZENO da GitHub Releases (Adra02/sedici).
 *
 * Flusso: all'avvio, ogni 6 ore mentre l'app è viva e al ritorno in
 * primo piano (con throttle) si controlla l'ultima release pubblica.
 * Se è più nuova della versione installata, l'APK si scarica da solo in
 * background tramite il plugin nativo ZenoUpdate, che verifica dimensione,
 * SHA-256 (asset zeno.apk.sha256), package, versionCode e firma uguale a
 * quella installata. L'installazione resta un tocco finale dell'utente
 * nella schermata Android: un'app non può installarsi da sola in silenzio
 * e serve il permesso "installa app sconosciute" per ZENO.
 *
 * Niente spam: banner unico, una notifica per versione (lato nativo),
 * "Più tardi" rimanda di 24 ore o fino alla versione successiva.
 */

export const UPDATE_REPO = 'Adra02/sedici';
export const UPDATE_API_URL = `https://api.github.com/repos/${UPDATE_REPO}/releases/latest`;
export const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
/** Al ritorno visibile si ricontrolla solo se l'ultimo controllo è vecchio. */
export const UPDATE_VISIBLE_THROTTLE_MS = 30 * 60 * 1000;
/** Riavvii ravvicinati non devono bruciare il rate limit GitHub (60/ora/IP). */
export const UPDATE_STARTUP_THROTTLE_MS = 10 * 60 * 1000;
export const UPDATE_SNOOZE_MS = 24 * 60 * 60 * 1000;

const LAST_CHECK_KEY = 'zeno-update-last-check-at';
const SNOOZE_KEY = 'zeno-update-snooze';

// ---------------------------------------------------------------- semver

export type SemVer = { major: number; minor: number; patch: number; prerelease: string[] };

export function parseSemver(value: unknown): SemVer | null {
  if (typeof value !== 'string') return null;
  const match = value.trim().match(/^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!match) return null;
  return {
    major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.').filter(Boolean) : [],
  };
}

export function formatSemver(v: SemVer): string {
  return `${v.major}.${v.minor}.${v.patch}${v.prerelease.length ? `-${v.prerelease.join('.')}` : ''}`;
}

/** -1 / 0 / 1; una prerelease è più vecchia della release stessa (2.4.0-beta < 2.4.0). */
export function compareSemver(a: string, b: string): number | null {
  const va = parseSemver(a); const vb = parseSemver(b);
  if (!va || !vb) return null;
  for (const key of ['major', 'minor', 'patch'] as const) {
    if (va[key] !== vb[key]) return va[key] < vb[key] ? -1 : 1;
  }
  if (!va.prerelease.length && !vb.prerelease.length) return 0;
  if (!va.prerelease.length) return 1;
  if (!vb.prerelease.length) return -1;
  const len = Math.max(va.prerelease.length, vb.prerelease.length);
  for (let i = 0; i < len; i++) {
    const pa = va.prerelease[i]; const pb = vb.prerelease[i];
    if (pa === undefined) return -1;
    if (pb === undefined) return 1;
    const na = /^\d+$/.test(pa) ? Number(pa) : null;
    const nb = /^\d+$/.test(pb) ? Number(pb) : null;
    if (na !== null && nb !== null) { if (na !== nb) return na < nb ? -1 : 1; }
    else if (na !== null) return -1;
    else if (nb !== null) return 1;
    else if (pa !== pb) return pa < pb ? -1 : 1;
  }
  return 0;
}

export function isNewerVersion(candidate: string, current: string): boolean {
  const cmp = compareSemver(candidate, current);
  return cmp !== null && cmp > 0;
}

// ------------------------------------------------------- release GitHub

export type ReleaseAsset = { url: string; size: number; sha256?: string };
export type ReleaseInfo = {
  version: string;
  tag: string;
  apk: ReleaseAsset;
  checksum: ReleaseAsset;
  publishedAt?: string;
};

function assetUrlOk(url: unknown): url is string {
  if (typeof url !== 'string') return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.hostname === 'github.com'
      && parsed.pathname.startsWith(`/${UPDATE_REPO}/releases/download/`);
  } catch { return false; }
}

/**
 * Valida la risposta di /releases/latest: niente draft/prerelease, tag
 * semver, asset esattamente zeno.apk e zeno.apk.sha256 di questo repo.
 * Qualsiasi altra cosa viene ignorata in silenzio (niente banner falsi).
 */
export function parseLatestRelease(json: unknown): ReleaseInfo | null {
  if (!json || typeof json !== 'object') return null;
  const release = json as Record<string, unknown>;
  if (release.draft === true || release.prerelease === true) return null;
  const version = parseSemver(release.tag_name);
  if (!version || version.prerelease.length) return null;
  if (!Array.isArray(release.assets)) return null;
  const byName = new Map<string, Record<string, unknown>>();
  for (const asset of release.assets) {
    if (asset && typeof asset === 'object' && typeof (asset as { name?: unknown }).name === 'string')
      byName.set((asset as { name: string }).name, asset as Record<string, unknown>);
  }
  const read = (name: string): ReleaseAsset | null => {
    const asset = byName.get(name);
    if (!asset || !assetUrlOk(asset.browser_download_url)) return null;
    const size = typeof asset.size === 'number' && Number.isFinite(asset.size) ? asset.size : 0;
    if (size <= 0) return null;
    const digest = typeof asset.digest === 'string' ? asset.digest.match(/^sha256:([0-9a-fA-F]{64})$/) : null;
    return { url: asset.browser_download_url, size, sha256: digest?.[1].toLowerCase() };
  };
  const apk = read('zeno.apk');
  const checksum = read('zeno.apk.sha256');
  if (!apk || !checksum) return null;
  return {
    version: formatSemver(version),
    tag: String(release.tag_name),
    apk, checksum,
    publishedAt: typeof release.published_at === 'string' ? release.published_at : undefined,
  };
}

/** Contenuto di zeno.apk.sha256: "<sha256>  zeno.apk" (formato sha256sum). */
export function parseChecksumFile(text: unknown): string | null {
  if (typeof text !== 'string') return null;
  const match = text.trim().match(/^([0-9a-fA-F]{64})(?:[ \t]+\*?([^\s]+))?/);
  if (!match) return null;
  if (match[2] && match[2] !== 'zeno.apk') return null;
  return match[1].toLowerCase();
}

// ---------------------------------------------------------------- snooze

export type UpdateSnooze = { version: string; until: number };

export function makeSnooze(version: string, now: number): UpdateSnooze {
  return { version, until: now + UPDATE_SNOOZE_MS };
}

/** Rimandata solo quella versione (o una più vecchia): la successiva riparla. */
export function isSnoozed(snooze: UpdateSnooze | null, version: string, now: number): boolean {
  if (!snooze || now >= snooze.until) return false;
  const cmp = compareSemver(version, snooze.version);
  return cmp !== null && cmp <= 0;
}

export function shouldCheck(reason: 'startup' | 'interval' | 'visible' | 'manual',
  lastCheckAt: number, now: number): boolean {
  if (reason === 'manual' || reason === 'interval' || lastCheckAt <= 0) return true;
  const throttle = reason === 'startup' ? UPDATE_STARTUP_THROTTLE_MS : UPDATE_VISIBLE_THROTTLE_MS;
  return now - lastCheckAt >= throttle;
}

// ------------------------------------------------------------ stato UI

export type NativeUpdateState = {
  status: 'idle' | 'downloading' | 'partial' | 'ready' | 'blocked' | 'error';
  version?: string;
  percent?: number;
  downloadedBytes?: number;
  totalBytes?: number;
  errorCode?: string;
  message?: string;
  canInstall?: boolean;
  currentVersion?: string;
  currentVersionCode?: number;
};

export type UpdateUiState =
  | { kind: 'idle' }
  | { kind: 'available' | 'downloading' | 'ready' | 'needs-permission'; version: string; percent?: number; snoozed: boolean }
  | { kind: 'blocked' | 'error'; version: string; message: string; snoozed: boolean };

export function updateErrorMessage(errorCode?: string): string {
  switch (errorCode) {
    case 'signature_mismatch':
      return 'Questo aggiornamento non ha la stessa firma di ZENO installato: per sicurezza non lo installo. Progetti e dati restano come sono.';
    case 'package_mismatch':
      return 'Il file scaricato non è ZENO: non lo installo. Progetti e dati restano come sono.';
    case 'not_newer':
      return 'Il file scaricato non è più nuovo di ZENO installato: non serve installarlo.';
    case 'checksum_mismatch':
      return 'Il file scaricato non supera il controllo di integrità: lo scarto e riproverò più tardi.';
    case 'size_mismatch':
      return 'Download incompleto: riproverò da solo più tardi.';
    default:
      return 'Download dell’aggiornamento non riuscito: riproverò da solo più tardi.';
  }
}

/** Decisione pura dopo un controllo: cosa fare con la release trovata. */
export function decideUpdate(currentVersion: string, release: ReleaseInfo | null,
  native: NativeUpdateState | null, snooze: UpdateSnooze | null, now: number):
  'none' | 'download' | 'downloading' | 'ready' | 'blocked' {
  if (!release || !isNewerVersion(release.version, currentVersion)) return 'none';
  if (native?.version === release.version) {
    if (native.status === 'ready') return 'ready';
    if (native.status === 'downloading') return 'downloading';
    // Firma/package sbagliati: non riscaricare in loop la stessa versione.
    if (native.status === 'blocked') return 'blocked';
  }
  void snooze; void now; // il rimando nasconde banner/notifica, non il download
  return 'download';
}

// --------------------------------------------------------- bridge nativo

type NativeUpdate = {
  getCurrentVersion(): Promise<{ versionName: string; versionCode: number; packageName: string; canInstall: boolean }>;
  getState(): Promise<NativeUpdateState>;
  download(options: { version: string; url: string; checksumUrl: string; expectedSize: number; expectedSha256?: string }): Promise<NativeUpdateState>;
  install(): Promise<{ opened: boolean; needsPermission: boolean; errorCode?: string }>;
  snooze(options: { version: string; until: number }): Promise<void>;
  addListener(event: 'updateProgress' | 'updateOpened', listener: (event: NativeUpdateState) => void):
    Promise<{ remove: () => Promise<void> }>;
};

const Native = registerPlugin<NativeUpdate>('ZenoUpdate');
export const updateAvailable = () =>
  Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('ZenoUpdate');

function readStored<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) as T : null;
  } catch { return null; }
}
function writeStored(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* stato nativo resta */ }
}

export type UpdateController = {
  stop(): void;
  installNow(): Promise<void>;
  later(): void;
  checkNow(): Promise<void>;
};

export function startUpdateChecker(onState: (state: UpdateUiState) => void): UpdateController {
  let stopped = false;
  let currentVersion = APP_VERSION_FALLBACK;
  let release: ReleaseInfo | null = null;
  let nativeState: NativeUpdateState | null = null;
  let snooze = readStored<UpdateSnooze>(SNOOZE_KEY);
  let pendingInstall = false;
  let checking = false;
  let pollTimer: ReturnType<typeof setInterval> | undefined;

  const emit = () => {
    if (stopped) return;
    const version = release?.version ?? nativeState?.version;
    if (!version || !isNewerVersion(version, currentVersion)) { onState({ kind: 'idle' }); return; }
    const snoozed = isSnoozed(snooze, version, Date.now());
    if (nativeState?.version === version && nativeState.status === 'blocked') {
      onState({ kind: 'blocked', version, message: updateErrorMessage(nativeState.errorCode), snoozed });
    } else if (nativeState?.version === version && nativeState.status === 'ready') {
      onState({ kind: nativeState.canInstall === false ? 'needs-permission' : 'ready', version, percent: 100, snoozed });
    } else if (nativeState?.version === version
      && (nativeState.status === 'downloading' || nativeState.status === 'partial')) {
      onState({ kind: 'downloading', version, percent: nativeState.percent, snoozed });
    } else if (nativeState?.version === version && nativeState.status === 'error') {
      onState({ kind: 'error', version, message: updateErrorMessage(nativeState.errorCode), snoozed });
    } else {
      onState({ kind: 'available', version, snoozed });
    }
  };

  const stopPolling = () => { if (pollTimer) { clearInterval(pollTimer); pollTimer = undefined; } };
  const startPolling = () => {
    // Il listener nativo è la via principale; il polling copre eventi persi
    // con WebView sospesa, solo finché il download è in corso.
    if (pollTimer || !updateAvailable()) return;
    pollTimer = setInterval(() => {
      Native.getState().then(state => {
        nativeState = state; emit();
        if (state.status !== 'downloading') {
          stopPolling();
          if (state.status === 'ready' && pendingInstall) { pendingInstall = false; void installNow(); }
        }
      }).catch(() => stopPolling());
    }, 2000);
  };

  async function startDownload() {
    if (!release || !updateAvailable()) return;
    try {
      nativeState = await Native.download({
        version: release.version, url: release.apk.url, checksumUrl: release.checksum.url,
        expectedSize: release.apk.size, expectedSha256: release.apk.sha256,
      });
      emit();
      if (nativeState.status === 'downloading') startPolling();
      else if (nativeState.status === 'ready' && pendingInstall) { pendingInstall = false; await installNow(); }
    } catch {
      nativeState = { status: 'error', version: release.version, errorCode: 'download_failed' };
      emit();
    }
  }

  async function check(reason: 'startup' | 'interval' | 'visible' | 'manual') {
    if (stopped || checking || !updateAvailable()) return;
    const lastCheckAt = readStored<number>(LAST_CHECK_KEY) ?? 0;
    // Anche col throttle, uno stato già pronto/scaricato va mostrato subito.
    try { nativeState = await Native.getState(); } catch { /* ripiego sotto */ }
    if (nativeState?.currentVersion) currentVersion = nativeState.currentVersion;
    emit();
    if (!shouldCheck(reason, lastCheckAt, Date.now())) {
      if (nativeState?.status === 'downloading') startPolling();
      return;
    }
    checking = true;
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15000);
      let json: unknown;
      try {
        const response = await fetch(UPDATE_API_URL, {
          headers: { Accept: 'application/vnd.github+json' }, signal: controller.signal,
        });
        if (!response.ok) return; // rate limit/rete: silenzio, riprova al prossimo giro
        json = await response.json();
      } finally { clearTimeout(timeout); }
      writeStored(LAST_CHECK_KEY, Date.now());
      release = parseLatestRelease(json);
      const decision = decideUpdate(currentVersion, release, nativeState, snooze, Date.now());
      if (decision === 'none') { release = null; if (!nativeState?.version) emit(); else emit(); return; }
      emit();
      if (decision === 'download') await startDownload();
      else if (decision === 'downloading') startPolling();
      else if (decision === 'ready' && pendingInstall) { pendingInstall = false; await installNow(); }
    } catch {
      // Controllo fallito (offline): nessun avviso, si riprova da solo.
    } finally { checking = false; }
  }

  async function installNow() {
    if (!updateAvailable()) return;
    const version = release?.version ?? nativeState?.version;
    if (!version) { await check('manual'); return; }
    if (nativeState?.version !== version || nativeState.status !== 'ready') {
      // "Aggiorna ora" prima che sia pronta: scarica e apri l'installer appena pronta.
      pendingInstall = true;
      if (!release) await check('manual');
      else await startDownload();
      return;
    }
    try {
      const result = await Native.install();
      if (result.needsPermission) {
        // Il nativo ha aperto le impostazioni "installa app sconosciute".
        nativeState = { ...nativeState, canInstall: false };
        emit();
      } else if (!result.opened) {
        nativeState = { status: result.errorCode === 'signature_mismatch' || result.errorCode === 'package_mismatch'
          ? 'blocked' : 'error', version, errorCode: result.errorCode };
        emit();
      }
      // Se l'installer Android è aperto, decide l'ultimo tocco dell'utente.
    } catch {
      nativeState = { status: 'error', version, errorCode: 'install_failed' };
      emit();
    }
  }

  const later = () => {
    const version = release?.version ?? nativeState?.version;
    if (!version) return;
    snooze = makeSnooze(version, Date.now());
    writeStored(SNOOZE_KEY, snooze);
    if (updateAvailable()) Native.snooze({ version, until: snooze.until }).catch(() => {});
    pendingInstall = false;
    emit();
  };

  if (!updateAvailable()) {
    onState({ kind: 'idle' });
    return { stop() {}, installNow: async () => {}, later() {}, checkNow: async () => {} };
  }

  // Versione reale installata dal PackageManager; ripiego costante branding.
  Native.getCurrentVersion()
    .then(info => { if (info?.versionName) currentVersion = info.versionName; })
    .catch(() => {})
    .finally(() => { void check('startup'); });

  const listeners: { remove: () => Promise<void> }[] = [];
  Native.addListener('updateProgress', state => {
    nativeState = state; emit();
    if (state.status === 'downloading') startPolling();
    else {
      stopPolling();
      if (state.status === 'ready' && pendingInstall) { pendingInstall = false; void installNow(); }
    }
  }).then(handle => listeners.push(handle)).catch(() => {});
  Native.addListener('updateOpened', () => {
    // Tap sulla notifica: l'utente vuole vederla, il rimando non vale più.
    snooze = null; writeStored(SNOOZE_KEY, null);
    void check('manual');
  }).then(handle => listeners.push(handle)).catch(() => {});

  const interval = setInterval(() => void check('interval'), UPDATE_CHECK_INTERVAL_MS);
  const onVisible = () => { if (!document.hidden) void check('visible'); };
  document.addEventListener('visibilitychange', onVisible);

  return {
    stop() {
      stopped = true; stopPolling(); clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
      listeners.forEach(handle => { void handle.remove().catch(() => {}); });
    },
    installNow, later, checkNow: () => check('manual'),
  };
}
