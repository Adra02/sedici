package app.sedici.rap;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

/** Foreground service sobrio: tiene vivo il processo durante produzione,
 * separazione, render ed export. Il lavoro resta locale sul telefono. */
public class ZenoBackgroundService extends Service {
    public static final String ACTION_START = "app.sedici.rap.ZENO_JOB_START";
    public static final String ACTION_UPDATE = "app.sedici.rap.ZENO_JOB_UPDATE";
    public static final String ACTION_STOP = "app.sedici.rap.ZENO_JOB_STOP";
    public static final String ACTION_CANCEL = "app.sedici.rap.ZENO_JOB_CANCEL";
    public static final String EXTRA_JOB_ID = "jobId";
    public static final String EXTRA_TITLE = "title";
    public static final String EXTRA_PHASE = "phase";
    public static final String EXTRA_RATIO = "ratio";
    public static final String EXTRA_TAB = "tab";
    public static final String EXTRA_PROJECT_ID = "projectId";
    static final String CHANNEL_PROGRESS = "zeno-progress";
    static final String CHANNEL_READY = "zeno-ready";
    private static final int NOTIFICATION_ID = 2203;
    private PowerManager.WakeLock wakeLock;
    private String jobId = "";
    private String title = "ZENO sta lavorando";
    private String phase = "Produzione in corso";
    private int percent = 0;
    private String tab;
    private String projectId;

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

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        ensureChannels(this);
        if (intent != null && ACTION_CANCEL.equals(intent.getAction())) {
            ZenoBackgroundPlugin.emitCancel(intent.getStringExtra(EXTRA_JOB_ID));
            releaseWakeLock();
            stopForeground(STOP_FOREGROUND_REMOVE);
            stopSelf();
            return START_NOT_STICKY;
        }
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            releaseWakeLock();
            stopForeground(STOP_FOREGROUND_REMOVE);
            stopSelf();
            return START_NOT_STICKY;
        }
        if (intent != null) {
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
        }
        acquireWakeLock();
        Notification notification = buildNotification();
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                int type = jobId != null && jobId.startsWith("record-")
                    ? ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC | ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
                    : ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC;
                startForeground(NOTIFICATION_ID, notification, type);
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
        } catch (Exception ignored) {
            // Se Android rifiuta il foreground service, JS continua con
            // checkpoint persistenti e ripresa automatica.
            releaseWakeLock();
            stopSelf();
            return START_NOT_STICKY;
        }
        return START_STICKY;
    }

    private Notification buildNotification() {
        Intent open = openIntent(this, tab, projectId);
        PendingIntent openPending = PendingIntent.getActivity(
            this, 2203, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Intent cancel = new Intent(this, ZenoBackgroundService.class);
        cancel.setAction(ACTION_CANCEL);
        cancel.putExtra(EXTRA_JOB_ID, jobId);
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

    @Override public void onDestroy() {
        releaseWakeLock();
        super.onDestroy();
    }
}
