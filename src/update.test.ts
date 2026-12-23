import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  compareSemver, decideUpdate, isNewerVersion, isSnoozed, makeSnooze,
  parseChecksumFile, parseLatestRelease, parseSemver, shouldCheck,
  UPDATE_CHECK_INTERVAL_MS, UPDATE_SNOOZE_MS, updateErrorMessage,
  type ReleaseInfo,
} from './update';
import { APP_PACKAGE_ID, APP_VERSION_FALLBACK } from './branding';

const sha = 'a'.repeat(64);
const releaseJson = (over: Record<string, unknown> = {}) => ({
  tag_name: 'v2.4.0', draft: false, prerelease: false,
  published_at: '2026-12-24T10:00:00Z',
  assets: [
    { name: 'zeno.apk', size: 150_000_000, digest: `sha256:${sha}`,
      browser_download_url: 'https://github.com/Adra02/sedici/releases/download/v2.4.0/zeno.apk' },
    { name: 'zeno.apk.sha256', size: 76,
      browser_download_url: 'https://github.com/Adra02/sedici/releases/download/v2.4.0/zeno.apk.sha256' },
  ],
  ...over,
});
const release = (): ReleaseInfo => parseLatestRelease(releaseJson())!;

describe('semver aggiornamento', () => {
  it('parsa e confronta versioni, prerelease più vecchia della release', () => {
    expect(parseSemver('v2.4.0')).toEqual({ major: 2, minor: 4, patch: 0, prerelease: [] });
    expect(parseSemver('2.4')).toBeNull();
    expect(parseSemver('boh')).toBeNull();
    expect(compareSemver('2.4.0', '2.3.9')).toBe(1);
    expect(compareSemver('2.10.0', '2.9.0')).toBe(1);
    expect(compareSemver('2.4.0-beta.1', '2.4.0')).toBe(-1);
    expect(compareSemver('2.4.0+build5', '2.4.0')).toBe(0);
    expect(isNewerVersion('99.0.0', APP_VERSION_FALLBACK)).toBe(true);
    expect(isNewerVersion(APP_VERSION_FALLBACK, APP_VERSION_FALLBACK)).toBe(false);
    expect(isNewerVersion('2.2.9', '2.3.0')).toBe(false);
  });
});

describe('release GitHub latest', () => {
  it('accetta solo zeno.apk + zeno.apk.sha256 di Adra02/sedici', () => {
    const parsed = release();
    expect(parsed.version).toBe('2.4.0');
    expect(parsed.apk.size).toBe(150_000_000);
    expect(parsed.apk.sha256).toBe(sha);
    expect(parsed.checksum.url).toContain('zeno.apk.sha256');
  });
  it('rifiuta draft, prerelease, tag non semver e asset di altri repo', () => {
    expect(parseLatestRelease(releaseJson({ draft: true }))).toBeNull();
    expect(parseLatestRelease(releaseJson({ prerelease: true }))).toBeNull();
    expect(parseLatestRelease(releaseJson({ tag_name: 'v2.4.0-beta' }))).toBeNull();
    expect(parseLatestRelease(releaseJson({ tag_name: 'ultima' }))).toBeNull();
    const other = releaseJson();
    (other.assets as { browser_download_url: string }[])[0].browser_download_url =
      'https://github.com/Altro/repo/releases/download/v2.4.0/zeno.apk';
    expect(parseLatestRelease(other)).toBeNull();
    const missing = releaseJson({ assets: [(releaseJson().assets as unknown[])[0]] });
    expect(parseLatestRelease(missing)).toBeNull();
    expect(parseLatestRelease(null)).toBeNull();
    expect(parseLatestRelease({})).toBeNull();
  });
  it('checksum sha256sum valido solo per zeno.apk', () => {
    expect(parseChecksumFile(`${sha}  zeno.apk\n`)).toBe(sha);
    expect(parseChecksumFile(sha.toUpperCase())).toBe(sha);
    expect(parseChecksumFile(`${sha}  altro.apk`)).toBeNull();
    expect(parseChecksumFile('non-un-hash  zeno.apk')).toBeNull();
    expect(parseChecksumFile('')).toBeNull();
  });
});

describe('rimando e throttle: niente spam', () => {
  it('Più tardi rimanda 24h quella versione, la successiva riparla', () => {
    const now = 1_000_000;
    const snooze = makeSnooze('2.4.0', now);
    expect(snooze.until).toBe(now + UPDATE_SNOOZE_MS);
    expect(isSnoozed(snooze, '2.4.0', now + 1000)).toBe(true);
    expect(isSnoozed(snooze, '2.4.0', now + UPDATE_SNOOZE_MS)).toBe(false);
    expect(isSnoozed(snooze, '2.4.1', now + 1000)).toBe(false);
    expect(isSnoozed(null, '2.4.0', now)).toBe(false);
  });
  it('controllo avvio/visibile con throttle, periodico 6 ore', () => {
    expect(UPDATE_CHECK_INTERVAL_MS).toBe(6 * 60 * 60 * 1000);
    expect(shouldCheck('startup', 0, 1000)).toBe(true);
    expect(shouldCheck('startup', 1000, 1000 + 60_000)).toBe(false);
    expect(shouldCheck('visible', 1000, 1000 + 60_000)).toBe(false);
    expect(shouldCheck('visible', 0, 31 * 60_000)).toBe(true);
    expect(shouldCheck('interval', 1000, 2000)).toBe(true);
    expect(shouldCheck('manual', 1000, 2000)).toBe(true);
  });
  it('decisione: scarica, riusa pronta, bloccata non riscarica in loop', () => {
    const now = Date.now();
    expect(decideUpdate('2.3.0', release(), null, null, now)).toBe('download');
    expect(decideUpdate('2.4.0', release(), null, null, now)).toBe('none');
    expect(decideUpdate('2.3.0', null, null, null, now)).toBe('none');
    expect(decideUpdate('2.3.0', release(), { status: 'ready', version: '2.4.0' }, null, now)).toBe('ready');
    expect(decideUpdate('2.3.0', release(), { status: 'downloading', version: '2.4.0' }, null, now)).toBe('downloading');
    expect(decideUpdate('2.3.0', release(),
      { status: 'blocked', version: '2.4.0', errorCode: 'signature_mismatch' }, null, now)).toBe('blocked');
    // Rimandata: il download in background parte lo stesso, banner nascosto.
    expect(decideUpdate('2.3.0', release(), null, makeSnooze('2.4.0', now), now)).toBe('download');
    expect(updateErrorMessage('signature_mismatch')).toContain('stessa firma');
    expect(updateErrorMessage('checksum_mismatch')).toContain('integrità');
  });
});

describe('statici: plugin nativo, UI e workflow', () => {
  const java = readFileSync(
    'native/android/app/src/main/java/app/sedici/rap/ZenoUpdatePlugin.java', 'utf8');
  const workflow = readFileSync('.github/workflows/android.yml', 'utf8');
  const app = readFileSync('src/App.tsx', 'utf8');
  const css = readFileSync('src/style.css', 'utf8');
  const update = readFileSync('src/update.ts', 'utf8');

  it('nativo: download con ripresa, verifica completa, installer e permesso', () => {
    for (const marker of ['@CapacitorPlugin(name = "ZenoUpdate")', 'getPackageArchiveInfo',
      'GET_SIGNING_CERTIFICATES', 'signature_mismatch', 'package_mismatch', 'not_newer',
      'checksum_mismatch', '"Range"', 'filesDir', 'getFilesDir()', 'FileProvider.getUriForFile',
      '.fileprovider', 'ACTION_VIEW', 'application/vnd.android.package-archive',
      'ACTION_MANAGE_UNKNOWN_APP_SOURCES', 'canRequestPackageInstalls',
      'notifiedVersion', 'snoozeVersion', 'handleUpdateIntent', 'zeno_update',
      '/Adra02/sedici/releases/download/', 'updateProgress', 'updateOpened'])
      expect(java).toContain(marker);
    expect(APP_PACKAGE_ID).toBe('app.sedici.rap');
  });

  it('UI: banner semplice, Aggiorna ora / Più tardi, testo ultimo tocco', () => {
    expect(app).toContain('startUpdateChecker');
    expect(app).toContain('Aggiorna ora');
    expect(app).toContain('Più tardi');
    expect(app).toContain('Android ti chiederà un ultimo tocco su Installa. Non disinstallare: progetti e dati restano.');
    expect(css).toContain('.update-banner');
    expect(update).toContain('api.github.com/repos/${UPDATE_REPO}/releases/latest');
    expect(update).toContain("registerPlugin<NativeUpdate>('ZenoUpdate')");
    expect(update).toContain('visibilitychange');
  });

  it('workflow: plugin registrato, FileProvider, permesso, firma stabile', () => {
    for (const marker of ['ZenoUpdatePlugin.java', 'registerPlugin(ZenoUpdatePlugin',
      'ZenoUpdatePlugin.handleUpdateIntent', 'REQUEST_INSTALL_PACKAGES',
      'FILE_PROVIDER_PATHS', 'zeno_updates', 'app.sedici.rap.fileprovider',
      'ANDROID_DEBUG_KEYSTORE_B64', 'ci/debug.keystore',
      'a91f75e6ddc445f5ee322d58fc8d4ce37e3010f7ef4ef73ec1e23715035b3c8f'])
      expect(workflow).toContain(marker);
    // Mai generare un keystore nuovo: firmerebbe diverso dall'installato.
    expect(workflow).not.toContain('genkeypair');
    // Fallback branding e tag workflow devono restare allineati a ogni
    // release (il coordinatore li alza insieme a package.json).
    expect(parseSemver(APP_VERSION_FALLBACK)).not.toBeNull();
    expect(workflow).toContain(`tags: ['v${APP_VERSION_FALLBACK}']`);
    expect(workflow).toContain(`versionName "${APP_VERSION_FALLBACK}"`);
  });
});
