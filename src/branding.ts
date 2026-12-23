/**
 * Identità visibile ZENO.
 *
 * Compatibilità: il rebranding non cambia package Android
 * `app.sedici.rap`, database IndexedDB `sedici`, formati interni
 * `sedici-backup` / `sedici-voice-training`, import legacy
 * `.sedici.json` o nomi plugin nativi. Così ZENO aggiorna Sedici
 * senza perdere progetti, take o backup.
 */
export const APP_NAME = 'ZENO';
export const APP_MARK = 'Z';
export const APP_SLUG = 'zeno';
export const APP_TAGLINE = 'Studio rap personale · sul tuo telefono';
export const APP_THEME_COLOR = '#07080a';
export const APP_BRAND_PRIMARY = '#d7dae0';
export const APP_BRAND_SECONDARY = '#b7ff2e';
export const APP_BRAND_ACCENT = '#42ff9e';
/**
 * Versione di ripiego per il controllo aggiornamenti, usata solo se il
 * plugin nativo non risponde con la versione installata (PackageInfo).
 * Il coordinatore la aggiorna a ogni release, insieme a package.json e
 * al workflow Android: deve restare uguale alla versionName dell'APK.
 */
export const APP_VERSION_FALLBACK = '2.10.0';
/** Package Android invariato: aggiornare sopra conserva progetti e dati. */
export const APP_PACKAGE_ID = 'app.sedici.rap';
