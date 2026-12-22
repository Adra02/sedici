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
    }

    public static void emitCancel(String jobId) {
        ZenoBackgroundPlugin plugin = instance;
        if (plugin == null) return;
        JSObject event = new JSObject();
        event.put("jobId", jobId);
        plugin.notifyListeners("backgroundCancel", event);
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
        try { getContext().startService(serviceIntent(ZenoBackgroundService.ACTION_STOP, call)); }
        catch (Exception ignored) { }
        call.resolve();
    }

    @PluginMethod public void notify(PluginCall call) {
        ZenoBackgroundService.ensureChannels(getContext());
        String kind = call.getString("kind", "pronta");
        String title = call.getString("title", "Traccia pronta");
        String body = call.getString("body", "Tocca per aprire ZENO.");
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
        prefs.edit().clear().apply();
        call.resolve(result);
    }
}
