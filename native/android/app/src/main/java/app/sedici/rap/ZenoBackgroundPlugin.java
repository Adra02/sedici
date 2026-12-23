package app.sedici.rap;

import android.Manifest;
import android.app.Activity;
import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.JSONObject;

@CapacitorPlugin(name = "ZenoBackground")
public class ZenoBackgroundPlugin extends Plugin {
    private static volatile ZenoBackgroundPlugin instance;
    private static final String PREFS = "zeno-background";
    private static final int REQUEST_NOTIFICATIONS = 2203;

    @Override public void load() {
        instance = this;
        ZenoBackgroundService.ensureChannels(getContext());
        // Processo ricreato riaprendo l'app: se un watcher online era rimasto
        // attivo (o terminale non ancora notificato), il polling nativo
        // riparte subito senza aspettare che JS riprenda la produzione.
        try {
            ZenoBackgroundService.Watcher w = ZenoBackgroundService.loadWatcher(getContext());
            if (w != null && (!w.terminal() || (!w.notified && !w.jsConsumed && notificationsGranted()))) {
                Intent intent = new Intent(getContext(), ZenoBackgroundService.class);
                intent.setAction(ZenoBackgroundService.ACTION_WATCH);
                ContextCompat.startForegroundService(getContext(), intent);
            }
        } catch (Exception ignored) { }
    }

    public static void emitCancel(String jobId) {
        ZenoBackgroundPlugin plugin = instance;
        if (plugin == null) return;
        JSObject event = new JSObject();
        event.put("jobId", jobId);
        plugin.notifyListeners("backgroundCancel", event);
    }

    /** Sincronizza JS quando è vivo; se la WebView è sospesa l'evento si
     * perde senza danni: stato e notifica restano nativi/persistiti. */
    static void emitOnlineWatch(ZenoBackgroundService.Watcher w) {
        ZenoBackgroundPlugin plugin = instance;
        if (plugin == null || w == null) return;
        try { plugin.notifyListeners("onlineWatch", watcherToJS(w)); }
        catch (Exception ignored) { }
    }

    private static JSObject watcherToJS(ZenoBackgroundService.Watcher w) {
        JSObject result = new JSObject();
        result.put("found", w != null);
        if (w == null) return result;
        result.put("jobId", w.jobId);
        result.put("status", w.status);
        result.put("serverStatus", w.serverStatus);
        result.put("phase", w.phase);
        result.put("ratio", w.ratio);
        result.put("title", w.title);
        result.put("error", w.error);
        result.put("errorKind", w.errorKind);
        result.put("notified", w.notified);
        result.put("updatedAt", w.updatedAt);
        JSONObject outputs = new JSONObject();
        if (w.outputs != null && !w.outputs.isEmpty()) {
            for (String key : w.outputs.split(",")) {
                if (!key.trim().isEmpty()) {
                    try { outputs.put(key.trim(), true); } catch (Exception ignored) { }
                }
            }
        }
        result.put("outputs", outputs);
        return result;
    }

    public static void handleNotificationIntent(Context context, Intent intent) {
        if (context == null || intent == null) return;
        String tab = intent.getStringExtra("zeno_tab");
        String projectId = intent.getStringExtra("zeno_project_id");
        long at = intent.getLongExtra("zeno_notification_at", 0);
        if (tab == null && projectId == null) return;
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        prefs.edit().putString("tab", tab).putString("projectId", projectId)
            .putLong("at", at > 0 ? at : System.currentTimeMillis()).apply();
        ZenoBackgroundPlugin plugin = instance;
        if (plugin != null) {
            JSObject event = new JSObject();
            event.put("tab", tab); event.put("projectId", projectId); event.put("at", at);
            plugin.notifyListeners("notificationTarget", event);
        }
    }

    private boolean notificationsGranted() {
        if (Build.VERSION.SDK_INT < 33) return true;
        return ContextCompat.checkSelfPermission(getContext(), Manifest.permission.POST_NOTIFICATIONS)
            == PackageManager.PERMISSION_GRANTED;
    }

    @PluginMethod public void notificationPermission(PluginCall call) {
        JSObject result = new JSObject(); result.put("granted", notificationsGranted()); call.resolve(result);
    }

    @PluginMethod public void requestNotificationPermission(PluginCall call) {
        JSObject result = new JSObject();
        if (notificationsGranted()) {
            result.put("granted", true); result.put("asked", false); call.resolve(result); return;
        }
        Activity activity = getActivity();
        if (activity == null || Build.VERSION.SDK_INT < 33) {
            result.put("granted", false); result.put("asked", false); call.resolve(result); return;
        }
        // Android mostra il suo permesso; JS non blocca la produzione se negato.
        ActivityCompat.requestPermissions(activity,
            new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQUEST_NOTIFICATIONS);
        result.put("granted", false); result.put("asked", true); call.resolve(result);
    }

    private Intent serviceIntent(String action, PluginCall call) {
        Intent intent = new Intent(getContext(), ZenoBackgroundService.class);
        intent.setAction(action);
        intent.putExtra(ZenoBackgroundService.EXTRA_JOB_ID, call.getString("jobId", ""));
        String title = call.getString("title");
        if (title != null) intent.putExtra(ZenoBackgroundService.EXTRA_TITLE, title);
        String phase = call.getString("phase");
        if (phase != null) intent.putExtra(ZenoBackgroundService.EXTRA_PHASE, phase);
        Double ratio = call.getDouble("ratio");
        if (ratio != null) intent.putExtra(ZenoBackgroundService.EXTRA_RATIO, ratio);
        JSONObject target = call.getObject("target");
        if (target != null) {
            intent.putExtra(ZenoBackgroundService.EXTRA_TAB, target.optString("tab", null));
            intent.putExtra(ZenoBackgroundService.EXTRA_PROJECT_ID, target.optString("projectId", null));
        }
        return intent;
    }

    @PluginMethod public void startJob(PluginCall call) {
        ZenoBackgroundService.ensureChannels(getContext());
        boolean started = false;
        try {
            ContextCompat.startForegroundService(getContext(),
                serviceIntent(ZenoBackgroundService.ACTION_START, call));
            started = true;
        } catch (Exception ignored) { }
        JSObject result = new JSObject();
        result.put("started", started);
        result.put("notificationsGranted", notificationsGranted());
        call.resolve(result);
    }

    @PluginMethod public void updateJob(PluginCall call) {
        try {
            ContextCompat.startForegroundService(getContext(),
                serviceIntent(ZenoBackgroundService.ACTION_UPDATE, call));
        } catch (Exception ignored) { }
        call.resolve();
    }

    @PluginMethod public void stopJob(PluginCall call) {
        // Stesso processo: stop diretto, startService da background può
        // essere rifiutato da Android lasciando la notifica appesa.
        ZenoBackgroundService service = ZenoBackgroundService.instance;
        if (service != null) {
            try { service.handleStopJob(call.getString("jobId", "")); } catch (Exception ignored) { }
        } else {
            try { getContext().startService(serviceIntent(ZenoBackgroundService.ACTION_STOP, call)); }
            catch (Exception ignored) { }
        }
        call.resolve();
    }

    /** Registra il watcher nativo per un job online: URL di stato interno
     * (mai mostrato in UI), titolo traccia e target di apertura. Il service
     * controlla lo stato anche con WebView sospesa/processo JS fermo. */
    @PluginMethod public void watchOnlineJob(PluginCall call) {
        ZenoBackgroundService.ensureChannels(getContext());
        String jobId = call.getString("jobId", "");
        String statusUrl = call.getString("statusUrl", "");
        String title = call.getString("title", "");
        JSONObject target = call.getObject("target");
        String tab = target != null ? target.optString("tab", null) : null;
        String projectId = target != null ? target.optString("projectId", null) : null;
        JSObject result = new JSObject();
        if (jobId == null || jobId.isEmpty() || statusUrl == null
                || !statusUrl.startsWith("https://")) {
            result.put("watching", false);
            result.put("started", false);
            result.put("notificationsGranted", notificationsGranted());
            call.resolve(result);
            return;
        }
        ZenoBackgroundService.Watcher w = ZenoBackgroundService.registerWatcher(
            getContext(), jobId, statusUrl, title, tab, projectId);
        boolean started = false;
        if (!w.terminal() || (!w.notified && !w.jsConsumed && notificationsGranted())) {
            try {
                Intent intent = new Intent(getContext(), ZenoBackgroundService.class);
                intent.setAction(ZenoBackgroundService.ACTION_WATCH);
                ContextCompat.startForegroundService(getContext(), intent);
                started = true;
            } catch (Exception ignored) { }
        }
        result.put("watching", !w.terminal());
        result.put("started", started);
        result.put("status", w.status);
        result.put("notificationsGranted", notificationsGranted());
        call.resolve(result);
    }

    /** Cancel/stop del watcher: prefs rimosse subito, thread fermato. */
    @PluginMethod public void stopOnlineWatch(PluginCall call) {
        String jobId = call.getString("jobId", "");
        boolean stopped = ZenoBackgroundService.clearWatcher(getContext(), jobId);
        ZenoBackgroundService service = ZenoBackgroundService.instance;
        if (service != null) {
            try { service.handleWatchStop(); } catch (Exception ignored) { }
        } else {
            try {
                Intent intent = new Intent(getContext(), ZenoBackgroundService.class);
                intent.setAction(ZenoBackgroundService.ACTION_WATCH_STOP);
                getContext().startService(intent);
            } catch (Exception ignored) { }
        }
        JSObject result = new JSObject();
        result.put("stopped", stopped);
        call.resolve(result);
    }

    /** Stato nativo per la ripresa JS. Con consume=true uno stato terminale
     * viene marcato consumato da JS (resta comunque persistito). */
    @PluginMethod public void onlineWatchState(PluginCall call) {
        String jobId = call.getString("jobId", "");
        Boolean consume = call.getBoolean("consume", false);
        ZenoBackgroundService.Watcher w = Boolean.TRUE.equals(consume)
            ? ZenoBackgroundService.markJsConsumed(getContext(), jobId)
            : ZenoBackgroundService.loadWatcher(getContext());
        if (w != null && jobId != null && !jobId.isEmpty() && !w.jobId.equals(jobId)) w = null;
        call.resolve(watcherToJS(w));
    }

    /** Claim dedupe esplicita per JS: show=false se il nativo ha già
     * notificato questo job/stato. */
    @PluginMethod public void claimOnlineNotification(PluginCall call) {
        String kind = call.getString("kind", "pronta");
        String trackTitle = call.getString("trackTitle", null);
        int claim = ZenoBackgroundService.claimTerminalNotification(getContext(), kind, trackTitle);
        ZenoBackgroundService.Watcher w = ZenoBackgroundService.loadWatcher(getContext());
        JSObject result = new JSObject();
        result.put("show", claim != ZenoBackgroundService.CLAIM_SUPPRESS);
        result.put("suppressed", claim == ZenoBackgroundService.CLAIM_SUPPRESS);
        result.put("found", w != null);
        result.put("status", w != null ? w.status : null);
        call.resolve(result);
    }

    @PluginMethod public void notify(PluginCall call) {
        ZenoBackgroundService.ensureChannels(getContext());
        String kind = call.getString("kind", "pronta");
        String title = call.getString("title", "Traccia pronta");
        String body = call.getString("body", "Tocca per aprire ZENO.");
        // Dedupe con il watcher nativo: se "Traccia pronta"/errore di questo
        // job online è già uscito in background, JS non lo rimostra; se JS
        // arriva primo, il claim impedisce la replica nativa.
        if (notificationsGranted() && ("pronta".equals(kind) || "errore".equals(kind))) {
            int claim = ZenoBackgroundService.claimTerminalNotification(
                getContext(), kind, call.getString("trackTitle", null));
            if (claim == ZenoBackgroundService.CLAIM_SUPPRESS) {
                JSObject suppressed = new JSObject();
                suppressed.put("shown", false);
                suppressed.put("suppressed", true);
                call.resolve(suppressed);
                return;
            }
        }
        JSONObject target = call.getObject("target");
        String tab = target != null ? target.optString("tab", null) : null;
        String projectId = target != null ? target.optString("projectId", null) : null;
        Intent open = ZenoBackgroundService.openIntent(getContext(), tab, projectId);
        PendingIntent pending = PendingIntent.getActivity(getContext(),
            2300 + Math.abs((title + body).hashCode() % 1000), open,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Notification.Builder(getContext(), ZenoBackgroundService.CHANNEL_READY)
            : new Notification.Builder(getContext());
        Notification notification = builder
            .setSmallIcon("errore".equals(kind)
                ? android.R.drawable.stat_notify_error
                : android.R.drawable.stat_sys_download_done)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(new Notification.BigTextStyle().bigText(body))
            .setAutoCancel(true)
            .setContentIntent(pending)
            .build();
        boolean shown = false;
        try {
            NotificationManager manager = getContext().getSystemService(NotificationManager.class);
            if (manager != null && notificationsGranted()) {
                manager.notify(2400 + Math.abs(kind.hashCode() % 100), notification);
                shown = true;
            }
        } catch (Exception ignored) { }
        JSObject result = new JSObject(); result.put("shown", shown); call.resolve(result);
    }

    @PluginMethod public void consumeNotificationTarget(PluginCall call) {
        SharedPreferences prefs = getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        JSObject result = new JSObject();
        result.put("tab", prefs.getString("tab", null));
        result.put("projectId", prefs.getString("projectId", null));
        result.put("at", prefs.getLong("at", 0));
        // Solo le chiavi target: mai clear() totale (il watcher online vive
        // in prefs separate, ma qui non si deve cancellare altro stato).
        prefs.edit().remove("tab").remove("projectId").remove("at").apply();
        call.resolve(result);
    }
}
