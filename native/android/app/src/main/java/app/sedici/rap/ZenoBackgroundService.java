package app.sedici.rap;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;

/** Foreground service sobrio: tiene vivo il processo durante produzione,
 * separazione, render ed export. Per i job online fa anche da watcher
 * nativo: la WebView in background viene sospesa da Android e il polling
 * JS si ferma, quindi è questo thread (fuori dalla WebView) a controllare
 * lo stato sul server ogni ~5s, aggiornare la notifica di progresso e
 * mostrare subito "Traccia pronta"/errore una sola volta. Il watcher è
 * persistito in SharedPreferences: sopravvive a processo ucciso e viene
 * ripreso da START_STICKY o alla riapertura dell'app (plugin load).
 * L'audio NON viene scaricato nativamente: la notifica pronta basta,
 * all'apertura JS consuma lo stato nativo e scarica come sempre. */
public class ZenoBackgroundService extends Service {
    public static final String ACTION_START = "app.sedici.rap.ZENO_JOB_START";
    public static final String ACTION_UPDATE = "app.sedici.rap.ZENO_JOB_UPDATE";
    public static final String ACTION_STOP = "app.sedici.rap.ZENO_JOB_STOP";
    public static final String ACTION_CANCEL = "app.sedici.rap.ZENO_JOB_CANCEL";
    public static final String ACTION_WATCH = "app.sedici.rap.ZENO_ONLINE_WATCH";
    public static final String ACTION_WATCH_STOP = "app.sedici.rap.ZENO_ONLINE_WATCH_STOP";
    public static final String EXTRA_JOB_ID = "jobId";
    public static final String EXTRA_TITLE = "title";
    public static final String EXTRA_PHASE = "phase";
    public static final String EXTRA_RATIO = "ratio";
    public static final String EXTRA_TAB = "tab";
    public static final String EXTRA_PROJECT_ID = "projectId";
    static final String CHANNEL_PROGRESS = "zeno-progress";
    static final String CHANNEL_READY = "zeno-ready";
    private static final int NOTIFICATION_ID = 2203;
    static final String WATCH_PREFS = "zeno-online-watch";
    private static final long POLL_MS = 5000L;
    private static final long MAX_BACKOFF_MS = 60000L;
    // Oltre 6h il foreground service dataSync viene comunque fermato da
    // Android 15: chiudiamo con un errore chiaro invece di restare appesi.
    private static final long MAX_WATCH_MS = 6L * 60L * 60L * 1000L;
    // Upload fermo da un po': JS è sospeso in background, la notifica deve
    // dire di riaprire ZENO invece di sembrare bloccata senza motivo.
    private static final long UPLOAD_STALE_MS = 10L * 60L * 1000L;

    /** Stato persistito del watcher online (un job alla volta, come in UI). */
    static final class Watcher {
        String jobId = "";
        String statusUrl = "";
        String title = "";
        String tab;
        String projectId;
        String status = "watching"; // watching | done | error
        String serverStatus = "";
        String phase = "Produzione online in corso";
        double ratio = 0;
        String error;
        String errorKind; // server | expired | timeout
        String outputs = ""; // chiavi separate da virgola
        boolean notified = false;
        boolean jsConsumed = false;
        long createdAt = 0;
        long updatedAt = 0;
        long lastChangeAt = 0;
        int failures = 0;
        boolean terminal() { return "done".equals(status) || "error".equals(status); }
    }

    private static final Object LOCK = new Object();
    private static volatile int watchGeneration = 0;
    private static volatile Thread watchThread;
    private static volatile String watchThreadJobId;
    private static volatile int watchThreadGeneration = -1;

    private PowerManager.WakeLock wakeLock;
    private String jobId = "";
    private String title = "ZENO sta lavorando";
    private String phase = "Produzione in corso";
    private int percent = 0;
    private String tab;
    private String projectId;
    private volatile boolean genericActive = false;
    private boolean foreground = false;
    static volatile ZenoBackgroundService instance;

    public static void ensureChannels(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null) return;
        NotificationChannel progress = new NotificationChannel(
            CHANNEL_PROGRESS, "Produzione ZENO", NotificationManager.IMPORTANCE_LOW);
        progress.setDescription("Progresso di produzione, separazione, render ed export");
        progress.setShowBadge(false);
        manager.createNotificationChannel(progress);
        NotificationChannel ready = new NotificationChannel(
            CHANNEL_READY, "Traccia pronta", NotificationManager.IMPORTANCE_DEFAULT);
        ready.setDescription("Avvisa quando una traccia è pronta o serve una conferma");
        manager.createNotificationChannel(ready);
    }

    public static Intent openIntent(Context context, String tab, String projectId) {
        Intent intent = new Intent(context, MainActivity.class);
        intent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        intent.putExtra("zeno_tab", tab);
        intent.putExtra("zeno_project_id", projectId);
        intent.putExtra("zeno_notification_at", System.currentTimeMillis());
        return intent;
    }

    // ---- Watcher persistito: accesso solo sotto LOCK, commit sincrono ----
    // commit() e non apply(): se Android uccide il processo subito dopo
    // "done/notificato", lo stato deve essere già su disco, altrimenti la
    // notifica pronta partirebbe due volte alla ripresa.

    static Watcher loadWatcher(Context context) {
        synchronized (LOCK) { return loadWatcherLocked(context); }
    }

    private static Watcher loadWatcherLocked(Context context) {
        SharedPreferences prefs = context.getSharedPreferences(WATCH_PREFS, Context.MODE_PRIVATE);
        String jobId = prefs.getString("jobId", null);
        if (jobId == null || jobId.isEmpty()) return null;
        Watcher w = new Watcher();
        w.jobId = jobId;
        w.statusUrl = prefs.getString("statusUrl", "");
        w.title = prefs.getString("title", "");
        w.tab = prefs.getString("tab", null);
        w.projectId = prefs.getString("projectId", null);
        w.status = prefs.getString("status", "watching");
        w.serverStatus = prefs.getString("serverStatus", "");
        w.phase = prefs.getString("phase", w.phase);
        w.ratio = prefs.getFloat("ratio", 0f);
        w.error = prefs.getString("error", null);
        w.errorKind = prefs.getString("errorKind", null);
        w.outputs = prefs.getString("outputs", "");
        w.notified = prefs.getBoolean("notified", false);
        w.jsConsumed = prefs.getBoolean("jsConsumed", false);
        w.createdAt = prefs.getLong("createdAt", 0);
        w.updatedAt = prefs.getLong("updatedAt", 0);
        w.lastChangeAt = prefs.getLong("lastChangeAt", 0);
        w.failures = prefs.getInt("failures", 0);
        return w;
    }

    private static void saveWatcherLocked(Context context, Watcher w) {
        SharedPreferences prefs = context.getSharedPreferences(WATCH_PREFS, Context.MODE_PRIVATE);
        prefs.edit()
            .putString("jobId", w.jobId)
            .putString("statusUrl", w.statusUrl)
            .putString("title", w.title)
            .putString("tab", w.tab)
            .putString("projectId", w.projectId)
            .putString("status", w.status)
            .putString("serverStatus", w.serverStatus)
            .putString("phase", w.phase)
            .putFloat("ratio", (float) w.ratio)
            .putString("error", w.error)
            .putString("errorKind", w.errorKind)
            .putString("outputs", w.outputs)
            .putBoolean("notified", w.notified)
            .putBoolean("jsConsumed", w.jsConsumed)
            .putLong("createdAt", w.createdAt)
            .putLong("updatedAt", w.updatedAt)
            .putLong("lastChangeAt", w.lastChangeAt)
            .putInt("failures", w.failures)
            .commit();
    }

    /** Registra o aggiorna il watcher. Stesso jobId: conserva stato terminale
     * e flag notificata (niente doppia notifica alla ripresa), tranne il
     * timeout locale: se JS riprova davvero, il controllo riparte. */
    static Watcher registerWatcher(Context context, String jobId, String statusUrl,
            String title, String tab, String projectId) {
        synchronized (LOCK) {
            Watcher w = loadWatcherLocked(context);
            long now = System.currentTimeMillis();
            if (w == null || !w.jobId.equals(jobId)) {
                watchGeneration++;
                Thread old = watchThread;
                if (old != null) old.interrupt();
                w = new Watcher();
                w.jobId = jobId;
                w.createdAt = now;
                w.lastChangeAt = now;
            } else if ("error".equals(w.status) && "timeout".equals(w.errorKind)) {
                w.status = "watching";
                w.error = null;
                w.errorKind = null;
                w.notified = false;
                w.jsConsumed = false;
                w.createdAt = now;
                w.lastChangeAt = now;
                w.failures = 0;
            }
            w.statusUrl = statusUrl;
            if (title != null && !title.isEmpty()) w.title = title;
            w.tab = tab;
            w.projectId = projectId;
            w.updatedAt = now;
            saveWatcherLocked(context, w);
            return w;
        }
    }

    /** Cancel/stop esplicito: rimuove il watcher e ferma il thread. */
    static boolean clearWatcher(Context context, String jobId) {
        synchronized (LOCK) {
            Watcher w = loadWatcherLocked(context);
            if (w == null) return false;
            if (jobId != null && !jobId.isEmpty() && !w.jobId.equals(jobId)) return false;
            context.getSharedPreferences(WATCH_PREFS, Context.MODE_PRIVATE)
                .edit().clear().commit();
            watchGeneration++;
            Thread t = watchThread;
            if (t != null) t.interrupt();
            return true;
        }
    }

    static final int CLAIM_NONE = 0;     // nessun watcher terminale corrispondente
    static final int CLAIM_SHOW = 1;     // JS mostra la notifica, nativo non la ripete
    static final int CLAIM_SUPPRESS = 2; // nativo l'ha già mostrata: JS non duplica

    /** Dedupe atomica tra notifica nativa e notifica JS per jobId/stato. */
    static int claimTerminalNotification(Context context, String kind, String trackTitle) {
        synchronized (LOCK) {
            Watcher w = loadWatcherLocked(context);
            if (w == null || !w.terminal() || w.jsConsumed) return CLAIM_NONE;
            boolean match = ("pronta".equals(kind) && "done".equals(w.status))
                || ("errore".equals(kind) && "error".equals(w.status));
            if (!match) return CLAIM_NONE;
            if (trackTitle != null && !trackTitle.isEmpty()
                    && w.title != null && !w.title.isEmpty()
                    && !trackTitle.equals(w.title)) return CLAIM_NONE;
            w.jsConsumed = true;
            if (w.notified) {
                saveWatcherLocked(context, w);
                return CLAIM_SUPPRESS;
            }
            w.notified = true;
            saveWatcherLocked(context, w);
            return CLAIM_SHOW;
        }
    }

    static Watcher markJsConsumed(Context context, String jobId) {
        synchronized (LOCK) {
            Watcher w = loadWatcherLocked(context);
            if (w == null) return null;
            if (jobId != null && !jobId.isEmpty() && !w.jobId.equals(jobId)) return null;
            if (w.terminal() && !w.jsConsumed) {
                w.jsConsumed = true;
                saveWatcherLocked(context, w);
            }
            return w;
        }
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    boolean notificationsGranted() {
        return Build.VERSION.SDK_INT < 33
            || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                == PackageManager.PERMISSION_GRANTED;
    }

    /** Stop job generico: chiamato da intent o direttamente dal plugin
     * (stesso processo) quando startService da background verrebbe rifiutato
     * e la notifica progresso resterebbe appesa. */
    int handleStopJob(String stopJob) {
        if (stopJob == null || stopJob.isEmpty() || stopJob.equals(jobId)) {
            genericActive = false;
        }
        Watcher w = loadWatcher(this);
        if (w != null && (!w.terminal() || (!w.notified && !w.jsConsumed))) {
            applyWatcherToDisplay(w);
            if (!startForegroundNow()) return START_NOT_STICKY;
            if (w.terminal()) { finishTerminal(w); return START_NOT_STICKY; }
            startWatchThread(w.jobId);
            return START_STICKY;
        }
        if (genericActive) return START_STICKY;
        releaseWakeLock();
        stopForeground(STOP_FOREGROUND_REMOVE);
        foreground = false;
        stopSelf();
        return START_NOT_STICKY;
    }

    int handleWatchStop() {
        stopWatchThread();
        if (!genericActive) {
            releaseWakeLock();
            stopForeground(STOP_FOREGROUND_REMOVE);
            foreground = false;
            stopSelf();
            return START_NOT_STICKY;
        }
        return START_STICKY;
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        instance = this;
        ensureChannels(this);
        String action = intent != null ? intent.getAction() : null;

        if (ACTION_CANCEL.equals(action)) {
            String cancelJob = intent.getStringExtra(EXTRA_JOB_ID);
            clearWatcher(this, null);
            ZenoBackgroundPlugin.emitCancel(
                cancelJob != null && !cancelJob.isEmpty() ? cancelJob : jobId);
            genericActive = false;
            releaseWakeLock();
            stopForeground(STOP_FOREGROUND_REMOVE);
            foreground = false;
            stopSelf();
            return START_NOT_STICKY;
        }

        if (ACTION_WATCH_STOP.equals(action)) {
            // Prefs già pulite dal plugin: ferma solo il polling. Se un job
            // generico JS è attivo il service resta per lui.
            return handleWatchStop();
        }

        if (ACTION_STOP.equals(action)) {
            return handleStopJob(intent.getStringExtra(EXTRA_JOB_ID));
        }

        if (ACTION_WATCH.equals(action) || intent == null) {
            // Registrazione watcher, ripresa da plugin load o restart
            // START_STICKY con intent null dopo processo ricreato.
            Watcher w = loadWatcher(this);
            if (w == null) {
                if (genericActive) return START_STICKY;
                stopSelf();
                return START_NOT_STICKY;
            }
            applyWatcherToDisplay(w);
            if (!startForegroundNow()) return START_NOT_STICKY;
            if (w.terminal()) { finishTerminal(w); return START_NOT_STICKY; }
            startWatchThread(w.jobId);
            return START_STICKY;
        }

        // ACTION_START / ACTION_UPDATE generici da JS.
        genericActive = true;
        String nextJob = intent.getStringExtra(EXTRA_JOB_ID);
        if (nextJob != null) jobId = nextJob;
        String nextTitle = intent.getStringExtra(EXTRA_TITLE);
        if (nextTitle != null && !nextTitle.isEmpty()) title = nextTitle;
        String nextPhase = intent.getStringExtra(EXTRA_PHASE);
        if (nextPhase != null && !nextPhase.isEmpty()) phase = nextPhase;
        if (intent.hasExtra(EXTRA_RATIO)) {
            double ratio = intent.getDoubleExtra(EXTRA_RATIO, 0);
            percent = (int) Math.round(Math.max(0, Math.min(1, ratio)) * 100);
        }
        if (intent.hasExtra(EXTRA_TAB)) tab = intent.getStringExtra(EXTRA_TAB);
        if (intent.hasExtra(EXTRA_PROJECT_ID)) projectId = intent.getStringExtra(EXTRA_PROJECT_ID);
        if (!startForegroundNow()) return START_NOT_STICKY;
        Watcher w = loadWatcher(this);
        if (w != null && !w.terminal()) startWatchThread(w.jobId);
        return START_STICKY;
    }

    private void applyWatcherToDisplay(Watcher w) {
        if (title == null || title.isEmpty() || "ZENO sta lavorando".equals(title)) {
            title = w.title != null && !w.title.isEmpty()
                ? "ZENO produce online " + w.title : "ZENO produce online";
        }
        phase = w.phase;
        percent = (int) Math.round(Math.max(0, Math.min(1, w.ratio)) * 100);
        tab = w.tab;
        projectId = w.projectId;
    }

    private boolean startForegroundNow() {
        acquireWakeLock();
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                int type = jobId != null && jobId.startsWith("record-")
                    ? ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC | ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
                    : ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC;
                startForeground(NOTIFICATION_ID, buildNotification(), type);
            } else {
                startForeground(NOTIFICATION_ID, buildNotification());
            }
            foreground = true;
            return true;
        } catch (Exception ignored) {
            // Se Android rifiuta il foreground service, JS continua con
            // checkpoint persistenti e ripresa automatica; il watcher
            // resta in SharedPreferences e riparte alla riapertura.
            releaseWakeLock();
            foreground = false;
            stopSelf();
            return false;
        }
    }

    private Notification buildNotification() {
        Intent open = openIntent(this, tab, projectId);
        PendingIntent openPending = PendingIntent.getActivity(
            this, 2203, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Intent cancel = new Intent(this, ZenoBackgroundService.class);
        cancel.setAction(ACTION_CANCEL);
        Watcher w = loadWatcher(this);
        cancel.putExtra(EXTRA_JOB_ID,
            jobId != null && !jobId.isEmpty() ? jobId : (w != null ? w.jobId : ""));
        PendingIntent cancelPending = PendingIntent.getService(
            this, 2204, cancel, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Notification.Builder(this, CHANNEL_PROGRESS)
            : new Notification.Builder(this);
        return builder
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle(title)
            .setContentText(phase + " · " + percent + "%")
            .setProgress(100, percent, percent <= 0)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(openPending)
            .addAction(new Notification.Action.Builder(null, "Annulla", cancelPending).build())
            .build();
    }

    private void updateProgressNotification() {
        if (!foreground) return;
        try {
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null) manager.notify(NOTIFICATION_ID, buildNotification());
        } catch (Exception ignored) { }
    }

    // ---- Polling nativo ----

    private void startWatchThread(String watchJobId) {
        synchronized (LOCK) {
            Thread t = watchThread;
            if (t != null && t.isAlive() && watchJobId.equals(watchThreadJobId)
                    && watchThreadGeneration == watchGeneration) return;
            // Thread vecchio su altro job: la generazione nuova lo fa uscire
            // al prossimo controllo; applyServerState scarta stati di job
            // non più registrati, quindi niente doppie notifiche.
            final int generation = ++watchGeneration;
            Thread thread = new Thread(() -> watchLoop(watchJobId, generation), "zeno-online-watch");
            thread.setDaemon(true);
            watchThread = thread;
            watchThreadJobId = watchJobId;
            watchThreadGeneration = generation;
            thread.start();
        }
    }

    private void stopWatchThread() {
        synchronized (LOCK) {
            watchGeneration++;
            watchThreadJobId = null;
            Thread t = watchThread;
            if (t != null && t != Thread.currentThread()) t.interrupt();
        }
    }

    private void watchLoop(String watchJobId, int generation) {
        while (generation == watchGeneration) {
            Watcher w = loadWatcher(this);
            if (w == null || !w.jobId.equals(watchJobId)) return;
            if (w.terminal()) { finishTerminal(w); return; }
            long now = System.currentTimeMillis();
            if (w.createdAt > 0 && now - w.createdAt > MAX_WATCH_MS) {
                Watcher done = markTerminal(w.jobId, "error", "timeout",
                    "Produzione online troppo lunga: riapri ZENO per controllare il punto salvato.");
                if (done != null) finishTerminal(done);
                return;
            }
            long delay = POLL_MS;
            try {
                FetchResult result = fetchStatus(w.statusUrl);
                if (result.terminalError != null) {
                    Watcher done = markTerminal(w.jobId, "error", result.errorKind, result.terminalError);
                    if (done != null) finishTerminal(done);
                    return;
                }
                Watcher updated = applyServerState(w.jobId, result.json);
                if (updated == null) return; // watcher sostituito/cancellato
                if (!updated.phase.equals(w.phase) || updated.ratio != w.ratio
                        || !updated.status.equals(w.status)) {
                    ZenoBackgroundPlugin.emitOnlineWatch(updated);
                }
                if (updated.terminal()) { finishTerminal(updated); return; }
                applyWatcherToDisplay(updated);
                if ("upload".equals(updated.serverStatus)
                        && now - updated.lastChangeAt > UPLOAD_STALE_MS) {
                    phase = "Caricamento in pausa: riapri ZENO per continuare";
                }
                updateProgressNotification();
            } catch (Exception e) {
                // Rete assente/server lento/JSON rotto: retry con backoff,
                // mai errore terminale per un problema di connessione.
                Watcher failed = noteFailure(w.jobId);
                if (failed == null) return;
                int shift = Math.min(Math.max(failed.failures - 1, 0), 4);
                delay = Math.min(MAX_BACKOFF_MS, POLL_MS << shift);
                applyWatcherToDisplay(failed);
                phase = "Connessione assente o server lento: riprovo automaticamente";
                updateProgressNotification();
            }
            try {
                Thread.sleep(delay);
            } catch (InterruptedException e) {
                return;
            }
        }
    }

    private static final class FetchResult {
        JSONObject json;
        String terminalError;
        String errorKind;
    }

    private FetchResult fetchStatus(String statusUrl) throws Exception {
        if (statusUrl == null || !statusUrl.startsWith("https://")) {
            throw new IllegalStateException("URL stato non valido");
        }
        HttpURLConnection conn = (HttpURLConnection) URI.create(statusUrl).toURL().openConnection();
        try {
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(15000);
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("Accept", "application/json");
            conn.setRequestProperty("Cache-Control", "no-cache");
            conn.setRequestProperty("User-Agent", "ZENO Android");
            int code = conn.getResponseCode();
            String body = readBody(code >= 200 && code < 300
                ? conn.getInputStream() : conn.getErrorStream());
            FetchResult result = new FetchResult();
            if (code == 404) {
                result.terminalError = "Il lavoro online è scaduto: riapri ZENO e premi di nuovo Produci tutto.";
                result.errorKind = "expired";
                return result;
            }
            if (code == 429 || code >= 500) throw new IllegalStateException("Server lento (" + code + ")");
            if (code < 200 || code >= 300) {
                result.terminalError = "Produzione online interrotta: riapri ZENO, puoi riprovare online o usare il fallback locale.";
                result.errorKind = "server";
                return result;
            }
            result.json = new JSONObject(body.replace("\uFEFF", "").trim());
            if (!result.json.has("status")) throw new IllegalStateException("Stato senza status");
            return result;
        } finally {
            conn.disconnect();
        }
    }

    private static String readBody(InputStream stream) throws Exception {
        if (stream == null) return "";
        StringBuilder out = new StringBuilder();
        try (BufferedReader reader = new BufferedReader(
                new InputStreamReader(stream, StandardCharsets.UTF_8))) {
            char[] buffer = new char[4096];
            int read;
            while ((read = reader.read(buffer)) != -1) {
                out.append(buffer, 0, read);
                if (out.length() > 65536) break; // stato piccolo: niente corpi enormi in RAM
            }
        }
        return out.toString();
    }

    /** Applica lo stato server in modo robusto: tipi inattesi non rompono
     * il watcher, ratio è clampata e monotona, outputs può essere oggetto
     * {final:true} o array di nomi. */
    private Watcher applyServerState(String watchJobId, JSONObject json) {
        synchronized (LOCK) {
            Watcher w = loadWatcherLocked(this);
            if (w == null || !w.jobId.equals(watchJobId)) return null;
            if (w.terminal()) return w;
            String serverStatus = json.optString("status", "").trim().toLowerCase();
            double ratio = parseRatio(json.opt("ratio"), w.ratio);
            ratio = Math.max(w.ratio, Math.max(0, Math.min(1, ratio)));
            String serverPhase = json.optString("phase", "").trim();
            if (serverPhase.isEmpty()) serverPhase = defaultPhase(serverStatus);
            String outputs = parseOutputs(json.opt("outputs"));
            long now = System.currentTimeMillis();
            boolean changed = !serverStatus.equals(w.serverStatus)
                || !serverPhase.equals(w.phase) || ratio != w.ratio;
            w.serverStatus = serverStatus;
            w.phase = serverPhase;
            w.ratio = ratio;
            if (!outputs.isEmpty()) w.outputs = outputs;
            w.failures = 0;
            w.updatedAt = now;
            if (changed) w.lastChangeAt = now;
            if ("done".equals(serverStatus)) {
                w.status = "done";
                w.ratio = 1;
                if (w.phase.isEmpty()) w.phase = "Traccia pronta da scaricare";
            } else if ("error".equals(serverStatus)) {
                w.status = "error";
                w.errorKind = "server";
                w.error = parseError(json.opt("error"));
                if (w.error == null || w.error.isEmpty()) {
                    w.error = "Produzione online fallita: riapri ZENO, puoi riprovare online o usare il fallback locale.";
                }
            }
            saveWatcherLocked(this, w);
            return w;
        }
    }

    private static double parseRatio(Object value, double fallback) {
        if (value instanceof Number) return ((Number) value).doubleValue();
        if (value instanceof String) {
            try { return Double.parseDouble(((String) value).trim()); }
            catch (NumberFormatException ignored) { return fallback; }
        }
        return fallback;
    }

    private static String parseOutputs(Object value) {
        List<String> keys = new ArrayList<>();
        if (value instanceof JSONObject) {
            JSONObject obj = (JSONObject) value;
            Iterator<String> names = obj.keys();
            while (names.hasNext()) {
                String key = names.next();
                if (obj.optBoolean(key, false)) keys.add(key);
            }
        } else if (value instanceof JSONArray) {
            JSONArray arr = (JSONArray) value;
            for (int i = 0; i < arr.length(); i++) {
                String key = arr.optString(i, "").trim();
                if (!key.isEmpty()) keys.add(key);
            }
        }
        return String.join(",", keys);
    }

    private static String parseError(Object value) {
        if (value instanceof String) return ((String) value).trim();
        if (value instanceof JSONObject) {
            String message = ((JSONObject) value).optString("message", "").trim();
            if (!message.isEmpty()) return message;
            return ((JSONObject) value).optString("error", "").trim();
        }
        return null;
    }

    private static String defaultPhase(String serverStatus) {
        if ("upload".equals(serverStatus)) return "Carico la demo online";
        if ("queued".equals(serverStatus)) return "In coda sul server gratuito: puoi uscire da ZENO";
        if ("done".equals(serverStatus)) return "Traccia pronta da scaricare";
        if ("error".equals(serverStatus)) return "Produzione online interrotta";
        return "Produzione online in corso";
    }

    private Watcher noteFailure(String watchJobId) {
        synchronized (LOCK) {
            Watcher w = loadWatcherLocked(this);
            if (w == null || !w.jobId.equals(watchJobId) || w.terminal()) return null;
            w.failures = Math.min(w.failures + 1, 30);
            w.updatedAt = System.currentTimeMillis();
            saveWatcherLocked(this, w);
            return w;
        }
    }

    private Watcher markTerminal(String watchJobId, String status, String errorKind, String error) {
        synchronized (LOCK) {
            Watcher w = loadWatcherLocked(this);
            if (w == null || !w.jobId.equals(watchJobId)) return null;
            if (!w.terminal()) {
                w.status = status;
                w.errorKind = errorKind;
                w.error = error;
                w.updatedAt = System.currentTimeMillis();
                saveWatcherLocked(this, w);
            }
            return w;
        }
    }

    /** Stato terminale: notifica pronta/errore subito, una sola volta
     * (claim sotto LOCK prima di mostrarla), stato resta persistito per
     * la ripresa JS, foreground service chiuso. Se JS è vivo e scarica,
     * il suo updateJob riapre il service per la fase download. */
    private void finishTerminal(Watcher snapshot) {
        Watcher w;
        boolean shouldNotify;
        synchronized (LOCK) {
            w = loadWatcherLocked(this);
            if (w == null || !w.jobId.equals(snapshot.jobId) || !w.terminal()) return;
            // Permesso notifiche negato: non bruciare l'unica notifica,
            // resta da mostrare se Alessandro lo concede e riapre ZENO.
            shouldNotify = !w.notified && !w.jsConsumed && notificationsGranted();
            if (shouldNotify) {
                w.notified = true;
                saveWatcherLocked(this, w);
            }
        }
        ZenoBackgroundPlugin.emitOnlineWatch(w);
        if (shouldNotify) showTerminalNotification(w);
        stopWatchThread();
        releaseWakeLock();
        stopForeground(STOP_FOREGROUND_REMOVE);
        foreground = false;
        stopSelf();
    }

    private void showTerminalNotification(Watcher w) {
        ensureChannels(this);
        boolean done = "done".equals(w.status);
        String body = done
            ? (w.title != null && !w.title.isEmpty() ? w.title : "La traccia")
                + " è pronta. Tocca per aprire il risultato in ZENO."
            : (w.error != null && !w.error.isEmpty() ? w.error
                : "Riapri ZENO: puoi riprovare online o usare il fallback locale.");
        Intent open = openIntent(this, w.tab, w.projectId);
        PendingIntent pending = PendingIntent.getActivity(this,
            2500 + Math.abs(w.jobId.hashCode() % 400), open,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Notification.Builder(this, CHANNEL_READY)
            : new Notification.Builder(this);
        Notification notification = builder
            .setSmallIcon(done
                ? android.R.drawable.stat_sys_download_done
                : android.R.drawable.stat_notify_error)
            .setContentTitle(done ? "Traccia pronta" : "Produzione online ZENO interrotta")
            .setContentText(body)
            .setStyle(new Notification.BigTextStyle().bigText(body))
            .setAutoCancel(true)
            .setContentIntent(pending)
            .build();
        try {
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null) {
                manager.notify(2500 + Math.abs(w.jobId.hashCode() % 400), notification);
            }
        } catch (Exception ignored) { }
    }

    private void acquireWakeLock() {
        try {
            if (wakeLock == null) {
                PowerManager power = (PowerManager) getSystemService(POWER_SERVICE);
                if (power != null) {
                    wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "ZENO:production");
                    wakeLock.setReferenceCounted(false);
                }
            }
            if (wakeLock != null && !wakeLock.isHeld()) wakeLock.acquire(6L * 60L * 60L * 1000L);
        } catch (Exception ignored) { }
    }

    private void releaseWakeLock() {
        try { if (wakeLock != null && wakeLock.isHeld()) wakeLock.release(); }
        catch (Exception ignored) { }
    }

    /** Android 15: limite dataSync raggiunto. Stato watcher già persistito,
     * riparte alla riapertura dell'app; niente crash né notifica falsa. */
    public void onTimeout(int startId, int fgsType) {
        stopWatchThread();
        releaseWakeLock();
        try { stopForeground(STOP_FOREGROUND_REMOVE); } catch (Exception ignored) { }
        foreground = false;
        stopSelf();
    }

    @Override public void onDestroy() {
        if (instance == this) instance = null;
        stopWatchThread();
        releaseWakeLock();
        super.onDestroy();
    }
}
