package app.sedici.rap;

import android.Manifest;
import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Aggiornamento automatico ZENO da GitHub Releases (Adra02/sedici).
 *
 * JS (src/update.ts) decide quando controllare e passa URL già validati;
 * qui si scarica l'APK in background (thread dedicato, ripresa con Range,
 * stato e file persistiti in filesDir/updates), si verifica dimensione,
 * SHA-256 dell'asset zeno.apk.sha256, package, versionCode maggiore e
 * firma uguale a quella installata. Se la firma è diversa si blocca tutto
 * con un messaggio semplice: mai proporre un'installazione che Android
 * rifiuterebbe o che sostituirebbe ZENO con un'altra app.
 *
 * L'ultimo passo è sempre dell'utente: ACTION_VIEW sull'installer Android
 * (con FileProvider) oppure, se manca il permesso "installa app
 * sconosciute", le impostazioni di sistema per concederlo a ZENO.
 * Aggiornare sopra conserva progetti e dati: niente disinstallazione.
 *
 * Notifiche sobrie: progresso durante il download e una sola notifica
 * "aggiornamento pronto" per versione (dedupe persistita, rispetto del
 * rimando "Più tardi"). Il tap apre ZENO sul banner di aggiornamento.
 */
@CapacitorPlugin(name = "ZenoUpdate")
public class ZenoUpdatePlugin extends Plugin {
    private static volatile ZenoUpdatePlugin instance;
    private static final String PREFS = "zeno-update";
    private static final String CHANNEL_ID = "zeno-updates";
    private static final String UPDATE_DIR = "updates";
    private static final int NOTIF_DOWNLOAD = 2401;
    private static final int NOTIF_READY = 2402;
    private static final long MAX_APK_BYTES = 600L * 1024L * 1024L;
    private static final String RELEASE_PATH_PREFIX = "/Adra02/sedici/releases/download/";

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final AtomicBoolean downloading = new AtomicBoolean(false);
    private volatile String downloadingVersion = null;
    private volatile long lastProgressEmitAt = 0;
    private volatile int lastProgressPercent = -1;
    private volatile long lastNotifAt = 0;
    private volatile int lastNotifPercent = -1;

    @Override public void load() {
        instance = this;
        ensureChannel(getContext());
        // Processo ricreato: se un aggiornamento era già pronto e mai
        // notificato (e non rimandato), la notifica parte ora, una volta.
        try {
            SharedPreferences prefs = prefs(getContext());
            if ("ready".equals(prefs.getString("status", "idle"))) {
                String version = prefs.getString("version", null);
                if (version != null && apkFile(getContext(), version).isFile()
                        && isNewerThanInstalled(getContext(), version)) {
                    notifyReady(getContext(), version);
                }
            }
        } catch (Exception ignored) { }
    }

    /** Tap sulla notifica (MainActivity inoltra l'intent): mostra il banner. */
    public static void handleUpdateIntent(Context context, Intent intent) {
        if (context == null || intent == null) return;
        if (!intent.getBooleanExtra("zeno_update", false)) return;
        // L'utente ha toccato la notifica: il rimando "Più tardi" non vale più.
        prefs(context).edit().remove("snoozeVersion").remove("snoozeUntil").apply();
        ZenoUpdatePlugin plugin = instance;
        if (plugin != null) {
            try { plugin.notifyListeners("updateOpened", plugin.stateObject()); }
            catch (Exception ignored) { }
        }
    }

    // ------------------------------------------------------------ metodi JS

    @PluginMethod public void getCurrentVersion(PluginCall call) {
        try {
            PackageInfo info = installedInfo(getContext());
            JSObject result = new JSObject();
            result.put("versionName", info.versionName == null ? "" : info.versionName);
            result.put("versionCode", longVersionCode(info));
            result.put("packageName", getContext().getPackageName());
            result.put("canInstall", canInstall(getContext()));
            call.resolve(result);
        } catch (Exception e) {
            call.reject("Versione installata non leggibile");
        }
    }

    @PluginMethod public void getState(PluginCall call) {
        call.resolve(stateObject());
    }

    @PluginMethod public void download(PluginCall call) {
        final String version = call.getString("version");
        final String url = call.getString("url");
        final String checksumUrl = call.getString("checksumUrl");
        final long expectedSize = call.getLong("expectedSize", 0L);
        final String expectedSha256 = call.getString("expectedSha256");
        if (version == null || !version.matches("\\d+\\.\\d+\\.\\d+")
                || !releaseUrlOk(url) || !releaseUrlOk(checksumUrl)
                || expectedSize <= 0 || expectedSize > MAX_APK_BYTES) {
            call.reject("Dati aggiornamento non validi");
            return;
        }
        SharedPreferences prefs = prefs(getContext());
        String status = prefs.getString("status", "idle");
        String stateVersion = prefs.getString("version", null);
        if (version.equals(stateVersion) && "blocked".equals(status)) {
            call.resolve(stateObject()); // stessa versione bloccata: niente loop
            return;
        }
        if (downloading.get() && version.equals(downloadingVersion)) {
            call.resolve(stateObject());
            return;
        }
        if (version.equals(stateVersion) && "ready".equals(status)
                && apkFile(getContext(), version).isFile()
                && apkFile(getContext(), version).length() == expectedSize) {
            // Riuso: file completo già verificato al download; install()
            // riverifica comunque firma e SHA-256 prima dell'installer.
            notifyReady(getContext(), version);
            call.resolve(stateObject());
            return;
        }
        if (!downloading.compareAndSet(false, true)) {
            call.resolve(stateObject());
            return;
        }
        downloadingVersion = version;
        saveState(getContext(), "downloading", version, null,
            partFile(getContext(), version).isFile() ? partFile(getContext(), version).length() : 0,
            expectedSize);
        prefs.edit()
            .putString("url", url).putString("checksumUrl", checksumUrl)
            .putLong("expectedSize", expectedSize)
            .putString("expectedSha256", expectedSha256 == null ? "" : expectedSha256.toLowerCase(Locale.ROOT))
            .apply();
        cleanupOtherVersions(getContext(), version);
        final Context appContext = getContext().getApplicationContext();
        executor.execute(() -> runDownload(appContext, version, url, checksumUrl, expectedSize,
            expectedSha256 == null ? "" : expectedSha256.toLowerCase(Locale.ROOT)));
        call.resolve(stateObject());
    }

    @PluginMethod public void install(PluginCall call) {
        Context context = getContext();
        SharedPreferences prefs = prefs(context);
        String version = prefs.getString("version", null);
        JSObject result = new JSObject();
        if (version == null || !"ready".equals(prefs.getString("status", "idle"))
                || !apkFile(context, version).isFile()) {
            result.put("opened", false); result.put("needsPermission", false);
            result.put("errorCode", "not_ready");
            call.resolve(result);
            return;
        }
        // Riverifica subito prima di aprire l'installer: il file potrebbe
        // essere stato sostituito dopo il download.
        String error = verifyApk(context, apkFile(context, version),
            prefs.getLong("expectedSize", 0), prefs.getString("sha256", null));
        if (error != null) {
            boolean blocked = "signature_mismatch".equals(error) || "package_mismatch".equals(error)
                || "not_newer".equals(error);
            saveState(context, blocked ? "blocked" : "error", version, error, 0,
                prefs.getLong("expectedSize", 0));
            if (blocked) deleteQuietly(apkFile(context, version));
            emitProgress();
            result.put("opened", false); result.put("needsPermission", false);
            result.put("errorCode", error);
            call.resolve(result);
            return;
        }
        if (!canInstall(context)) {
            // Guida l'utente all'impostazione giusta per ZENO, niente giri.
            try {
                Intent settings = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + context.getPackageName()));
                settings.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                context.startActivity(settings);
            } catch (Exception ignored) { }
            result.put("opened", false); result.put("needsPermission", true);
            call.resolve(result);
            return;
        }
        try {
            Uri uri = FileProvider.getUriForFile(context,
                context.getPackageName() + ".fileprovider", apkFile(context, version));
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(uri, "application/vnd.android.package-archive");
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            Activity activity = getActivity();
            if (activity != null) activity.startActivity(intent);
            else context.startActivity(intent);
            cancelNotification(context, NOTIF_READY);
            result.put("opened", true); result.put("needsPermission", false);
        } catch (Exception e) {
            result.put("opened", false); result.put("needsPermission", false);
            result.put("errorCode", "install_failed");
        }
        call.resolve(result);
    }

    @PluginMethod public void snooze(PluginCall call) {
        String version = call.getString("version");
        long until = call.getLong("until", 0L);
        if (version != null && until > 0) {
            prefs(getContext()).edit()
                .putString("snoozeVersion", version).putLong("snoozeUntil", until).apply();
            cancelNotification(getContext(), NOTIF_READY);
        }
        call.resolve();
    }

    // ------------------------------------------------------------- download

    private void runDownload(Context context, String version, String url, String checksumUrl,
            long expectedSize, String expectedSha256) {
        try {
            String checksum = fetchChecksum(checksumUrl);
            if (checksum == null) throw new UpdateException("checksum_mismatch");
            if (!expectedSha256.isEmpty() && !expectedSha256.equals(checksum))
                throw new UpdateException("checksum_mismatch");
            prefs(context).edit().putString("sha256", checksum).apply();

            File part = partFile(context, version);
            File apk = apkFile(context, version);
            // Riuso se il file completo è già lì e supera ogni verifica.
            if (apk.isFile() && apk.length() == expectedSize
                    && verifyApk(context, apk, expectedSize, checksum) == null) {
                finishReady(context, version, expectedSize);
                return;
            }
            if (apk.isFile()) deleteQuietly(apk);
            if (part.isFile() && part.length() > expectedSize) deleteQuietly(part);

            downloadWithResume(context, version, url, part, expectedSize);
            if (part.length() != expectedSize) throw new UpdateException("size_mismatch");
            String error = verifyApk(context, part, expectedSize, checksum);
            if (error != null) {
                boolean blocked = "signature_mismatch".equals(error)
                    || "package_mismatch".equals(error) || "not_newer".equals(error);
                if (blocked || "checksum_mismatch".equals(error)) deleteQuietly(part);
                saveState(context, blocked ? "blocked" : "error", version, error, 0, expectedSize);
                cancelNotification(context, NOTIF_DOWNLOAD);
                emitProgress();
                return;
            }
            if (apk.exists()) deleteQuietly(apk);
            if (!part.renameTo(apk)) throw new UpdateException("download_failed");
            finishReady(context, version, expectedSize);
        } catch (UpdateException e) {
            saveState(context, "error", version, e.code, 0, expectedSize);
            cancelNotification(context, NOTIF_DOWNLOAD);
            emitProgress();
        } catch (Exception e) {
            saveState(context, "error", version, "download_failed", 0, expectedSize);
            cancelNotification(context, NOTIF_DOWNLOAD);
            emitProgress();
        } finally {
            downloading.set(false);
            downloadingVersion = null;
        }
    }

    private void finishReady(Context context, String version, long expectedSize) {
        saveState(context, "ready", version, null, expectedSize, expectedSize);
        cancelNotification(context, NOTIF_DOWNLOAD);
        emitProgress();
        notifyReady(context, version);
    }

    private void downloadWithResume(Context context, String version, String url,
            File part, long expectedSize) throws Exception {
        long have = part.isFile() ? part.length() : 0;
        if (have == expectedSize) return;
        HttpURLConnection conn = openFollowingRedirects(url, have);
        try {
            int code = conn.getResponseCode();
            boolean append = false;
            if (code == HttpURLConnection.HTTP_PARTIAL && have > 0) {
                append = true;
            } else if (code == HttpURLConnection.HTTP_OK) {
                have = 0; // server ignora Range: si riparte puliti
            } else if (code == 416 && have == expectedSize) {
                return;
            } else {
                throw new UpdateException("download_failed");
            }
            long total = expectedSize;
            File parent = part.getParentFile();
            if (parent != null && !parent.exists()) parent.mkdirs();
            try (InputStream in = conn.getInputStream();
                 FileOutputStream out = new FileOutputStream(part, append)) {
                byte[] buffer = new byte[64 * 1024];
                long done = have;
                int read;
                while ((read = in.read(buffer)) != -1) {
                    out.write(buffer, 0, read);
                    done += read;
                    if (done > MAX_APK_BYTES || done > total) throw new UpdateException("size_mismatch");
                    reportProgress(context, version, done, total);
                }
                out.flush();
            }
        } finally {
            conn.disconnect();
        }
    }

    private void reportProgress(Context context, String version, long done, long total) {
        int percent = total > 0 ? (int) Math.min(100, done * 100 / total) : 0;
        long now = System.currentTimeMillis();
        if (percent != lastProgressPercent && (now - lastProgressEmitAt >= 500 || percent >= 100)) {
            lastProgressEmitAt = now; lastProgressPercent = percent;
            saveState(context, "downloading", version, null, done, total);
            emitProgress();
        }
        if (percent != lastNotifPercent && (now - lastNotifAt >= 2000 || percent >= 100)) {
            lastNotifAt = now; lastNotifPercent = percent;
            notifyDownloading(context, version, percent);
        }
    }

    /** Solo HTTPS e solo release di questo repo (redirect GitHub inclusi).
     * Il Range per la ripresa va rimandato anche all'URL finale firmato. */
    private HttpURLConnection openFollowingRedirects(String url, long rangeFrom) throws Exception {
        String current = url;
        for (int hop = 0; hop <= 5; hop++) {
            URL parsed = new URL(current);
            if (!"https".equals(parsed.getProtocol()) || !hostOk(parsed.getHost(), hop == 0))
                throw new UpdateException("download_failed");
            HttpURLConnection conn = (HttpURLConnection) parsed.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(20000);
            conn.setReadTimeout(60000);
            conn.setRequestProperty("User-Agent", "ZENO-Android-Updater");
            if (rangeFrom > 0) conn.setRequestProperty("Range", "bytes=" + rangeFrom + "-");
            int code = conn.getResponseCode();
            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                String location = conn.getHeaderField("Location");
                conn.disconnect();
                if (location == null) throw new UpdateException("download_failed");
                current = new URL(parsed, location).toString();
                continue;
            }
            return conn;
        }
        throw new UpdateException("download_failed");
    }

    private boolean hostOk(String host, boolean firstHop) {
        if (host == null) return false;
        String h = host.toLowerCase(Locale.ROOT);
        if (firstHop) return h.equals("github.com");
        return h.equals("github.com") || h.endsWith(".githubusercontent.com");
    }

    private boolean releaseUrlOk(String url) {
        if (url == null) return false;
        try {
            URL parsed = new URL(url);
            return "https".equals(parsed.getProtocol()) && "github.com".equals(parsed.getHost())
                && parsed.getPath().startsWith(RELEASE_PATH_PREFIX);
        } catch (Exception e) {
            return false;
        }
    }

    private String fetchChecksum(String checksumUrl) {
        try {
            HttpURLConnection conn = openFollowingRedirects(checksumUrl, 0);
            try {
                if (conn.getResponseCode() != HttpURLConnection.HTTP_OK) return null;
                try (InputStream in = conn.getInputStream()) {
                    byte[] data = new byte[4096];
                    int total = 0; int read;
                    while (total < data.length && (read = in.read(data, total, data.length - total)) != -1)
                        total += read;
                    String text = new String(data, 0, total, StandardCharsets.UTF_8).trim();
                    String[] parts = text.split("\\s+");
                    if (parts.length == 0 || !parts[0].matches("[0-9a-fA-F]{64}")) return null;
                    if (parts.length > 1 && !parts[1].replace("*", "").equals("zeno.apk")) return null;
                    return parts[0].toLowerCase(Locale.ROOT);
                }
            } finally {
                conn.disconnect();
            }
        } catch (Exception e) {
            return null;
        }
    }

    // -------------------------------------------------------------- verifica

    /**
     * Ritorna null se l'APK è installabile sopra ZENO, altrimenti il codice
     * errore. Controlla dimensione, SHA-256, package, versionCode maggiore
     * e firma (certificati) uguale a quella dell'app installata.
     */
    private String verifyApk(Context context, File file, long expectedSize, String expectedSha256) {
        try {
            if (!file.isFile()) return "download_failed";
            if (expectedSize > 0 && file.length() != expectedSize) return "size_mismatch";
            if (expectedSha256 != null && !expectedSha256.isEmpty()
                    && !expectedSha256.equalsIgnoreCase(sha256Hex(file)))
                return "checksum_mismatch";
            PackageManager pm = context.getPackageManager();
            int flags = Build.VERSION.SDK_INT >= 28
                ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
            PackageInfo archive = pm.getPackageArchiveInfo(file.getAbsolutePath(), flags);
            if (archive == null) return "package_mismatch";
            if (!context.getPackageName().equals(archive.packageName)) return "package_mismatch";
            PackageInfo installed = installedInfo(context);
            if (longVersionCode(archive) <= longVersionCode(installed)) return "not_newer";
            Set<String> archiveCerts = certFingerprints(archive);
            Set<String> installedCerts = certFingerprints(installed);
            if (archiveCerts.isEmpty() || installedCerts.isEmpty()) return "signature_mismatch";
            boolean common = false;
            for (String cert : archiveCerts) if (installedCerts.contains(cert)) common = true;
            if (!common) return "signature_mismatch";
            return null;
        } catch (Exception e) {
            return "download_failed";
        }
    }

    private Set<String> certFingerprints(PackageInfo info) throws Exception {
        Set<String> result = new HashSet<>();
        Signature[] signatures;
        if (Build.VERSION.SDK_INT >= 28 && info.signingInfo != null) {
            signatures = info.signingInfo.getApkContentsSigners();
        } else {
            signatures = info.signatures;
        }
        if (signatures == null) return result;
        for (Signature signature : signatures) {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            result.add(hex(digest.digest(signature.toByteArray())));
        }
        return result;
    }

    private PackageInfo installedInfo(Context context) throws Exception {
        int flags = Build.VERSION.SDK_INT >= 28
            ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
        return context.getPackageManager().getPackageInfo(context.getPackageName(), flags);
    }

    private long longVersionCode(PackageInfo info) {
        return Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode;
    }

    private boolean isNewerThanInstalled(Context context, String version) {
        try {
            String installed = installedInfo(context).versionName;
            return installed != null && compareVersions(version, installed) > 0;
        } catch (Exception e) {
            return false;
        }
    }

    static int compareVersions(String a, String b) {
        String[] pa = a.replaceFirst("^v", "").split("[.-]");
        String[] pb = b.replaceFirst("^v", "").split("[.-]");
        for (int i = 0; i < 3; i++) {
            int na = i < pa.length ? parseIntOrZero(pa[i]) : 0;
            int nb = i < pb.length ? parseIntOrZero(pb[i]) : 0;
            if (na != nb) return na < nb ? -1 : 1;
        }
        return 0;
    }

    private static int parseIntOrZero(String value) {
        try { return Integer.parseInt(value); } catch (Exception e) { return 0; }
    }

    private String sha256Hex(File file) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new FileInputStream(file)) {
            byte[] buffer = new byte[64 * 1024];
            int read;
            while ((read = in.read(buffer)) != -1) digest.update(buffer, 0, read);
        }
        return hex(digest.digest());
    }

    private String hex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) sb.append(String.format(Locale.ROOT, "%02x", b));
        return sb.toString();
    }

    // ---------------------------------------------------------------- stato

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private File updateDir(Context context) {
        File dir = new File(context.getFilesDir(), UPDATE_DIR);
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    private File apkFile(Context context, String version) {
        return new File(updateDir(context), "zeno-" + version + ".apk");
    }

    private File partFile(Context context, String version) {
        return new File(updateDir(context), "zeno-" + version + ".apk.part");
    }

    private void cleanupOtherVersions(Context context, String keepVersion) {
        File[] files = updateDir(context).listFiles();
        if (files == null) return;
        for (File file : files) {
            if (!file.getName().startsWith("zeno-" + keepVersion + ".apk")) deleteQuietly(file);
        }
    }

    private void deleteQuietly(File file) {
        try { if (file != null && file.exists()) file.delete(); } catch (Exception ignored) { }
    }

    private void saveState(Context context, String status, String version, String errorCode,
            long downloaded, long total) {
        prefs(context).edit()
            .putString("status", status)
            .putString("version", version)
            .putString("errorCode", errorCode == null ? "" : errorCode)
            .putLong("downloadedBytes", downloaded)
            .putLong("totalBytes", total)
            .putLong("updatedAt", System.currentTimeMillis())
            .apply();
    }

    private JSObject stateObject() {
        Context context = getContext();
        SharedPreferences prefs = prefs(context);
        String status = prefs.getString("status", "idle");
        String version = prefs.getString("version", null);
        // Download interrotto dalla morte del processo: è "partial", JS lo
        // riprende col controllo all'avvio (Range sul file .part).
        if ("downloading".equals(status) && !downloading.get()) status = "partial";
        if ("ready".equals(status) && (version == null || !apkFile(context, version).isFile()))
            status = "idle";
        long downloaded = prefs.getLong("downloadedBytes", 0);
        long total = prefs.getLong("totalBytes", 0);
        if ("partial".equals(status) && version != null && partFile(context, version).isFile())
            downloaded = partFile(context, version).length();
        JSObject result = new JSObject();
        result.put("status", status);
        if (version != null) result.put("version", version);
        result.put("downloadedBytes", downloaded);
        result.put("totalBytes", total);
        result.put("percent", total > 0 ? (int) Math.min(100, downloaded * 100 / total) : 0);
        String errorCode = prefs.getString("errorCode", "");
        if (errorCode != null && !errorCode.isEmpty()) result.put("errorCode", errorCode);
        result.put("canInstall", canInstall(context));
        try {
            PackageInfo info = installedInfo(context);
            result.put("currentVersion", info.versionName == null ? "" : info.versionName);
            result.put("currentVersionCode", longVersionCode(info));
        } catch (Exception ignored) { }
        return result;
    }

    private void emitProgress() {
        ZenoUpdatePlugin plugin = instance;
        if (plugin == null) return;
        try { plugin.notifyListeners("updateProgress", plugin.stateObject()); }
        catch (Exception ignored) { }
    }

    private boolean canInstall(Context context) {
        if (Build.VERSION.SDK_INT < 26) return true;
        return context.getPackageManager().canRequestPackageInstalls();
    }

    private boolean isSnoozed(Context context, String version) {
        SharedPreferences prefs = prefs(context);
        String snoozeVersion = prefs.getString("snoozeVersion", null);
        long until = prefs.getLong("snoozeUntil", 0);
        return snoozeVersion != null && System.currentTimeMillis() < until
            && compareVersions(version, snoozeVersion) <= 0;
    }

    // ------------------------------------------------------------ notifiche

    private void ensureChannel(Context context) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager manager =
            (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null || manager.getNotificationChannel(CHANNEL_ID) != null) return;
        NotificationChannel channel = new NotificationChannel(CHANNEL_ID,
            "Aggiornamenti ZENO", NotificationManager.IMPORTANCE_LOW);
        channel.setDescription("Download e disponibilità di nuove versioni di ZENO");
        manager.createNotificationChannel(channel);
    }

    private boolean notificationsGranted(Context context) {
        if (Build.VERSION.SDK_INT < 33) return true;
        return ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS)
            == PackageManager.PERMISSION_GRANTED;
    }

    private PendingIntent openAppIntent(Context context) {
        Intent intent = context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());
        if (intent == null) intent = new Intent(context, getActivity() == null
            ? ZenoUpdatePlugin.class : getActivity().getClass());
        intent.putExtra("zeno_update", true);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP
            | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(context, 2400, intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private Notification.Builder builder(Context context) {
        if (Build.VERSION.SDK_INT >= 26) return new Notification.Builder(context, CHANNEL_ID);
        return new Notification.Builder(context);
    }

    private void notifyDownloading(Context context, String version, int percent) {
        if (!notificationsGranted(context) || isSnoozed(context, version)) return;
        ensureChannel(context);
        Notification notification = builder(context)
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle("Scarico ZENO " + version)
            .setContentText("Aggiornamento in corso: " + percent + "%")
            .setProgress(100, percent, false)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(openAppIntent(context))
            .build();
        NotificationManager manager =
            (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager != null) manager.notify(NOTIF_DOWNLOAD, notification);
    }

    /** Una sola notifica "pronto" per versione, mai se rimandata. */
    private void notifyReady(Context context, String version) {
        SharedPreferences prefs = prefs(context);
        if (version.equals(prefs.getString("notifiedVersion", null))) return;
        if (isSnoozed(context, version)) return;
        if (!notificationsGranted(context)) return;
        ensureChannel(context);
        Notification notification = builder(context)
            .setSmallIcon(android.R.drawable.stat_sys_download_done)
            .setContentTitle("ZENO " + version + " è pronto")
            .setContentText("Tocca per aggiornare. Progetti e dati restano.")
            .setAutoCancel(true)
            .setContentIntent(openAppIntent(context))
            .build();
        NotificationManager manager =
            (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager != null) {
            manager.notify(NOTIF_READY, notification);
            prefs.edit().putString("notifiedVersion", version).apply();
        }
    }

    private void cancelNotification(Context context, int id) {
        NotificationManager manager =
            (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager != null) manager.cancel(id);
    }

    private static class UpdateException extends Exception {
        final String code;
        UpdateException(String code) { super(code); this.code = code; }
    }
}
