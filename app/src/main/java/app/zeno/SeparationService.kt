package app.zeno

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat

class SeparationService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val title = intent?.getStringExtra("title") ?: "Demo"
        val phase = intent?.getStringExtra("phase") ?: "Separo voce e beat"
        val progress = intent?.getIntExtra("progress", 1) ?: 1
        val done = intent?.getBooleanExtra("done", false) ?: false
        val error = intent?.getBooleanExtra("error", false) ?: false
        ensureChannel(this)
        val open = PendingIntent.getActivity(this, 7,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val n = NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle(when { done -> "Traccia pronta"; error -> "Separazione interrotta"; else -> "ZENO separa $title" })
            .setContentText(if (done) "$title: voce e beat pronti" else phase)
            .setContentIntent(open).setOnlyAlertOnce(true)
            .setOngoing(!done && !error)
            .apply { if (!done && !error) setProgress(100, progress.coerceIn(1,99), false) }
            .build()
        if (done || error) {
            getSystemService(NotificationManager::class.java).notify(42, n)
            stopForeground(STOP_FOREGROUND_DETACH); stopSelf()
        } else if (Build.VERSION.SDK_INT >= 29) {
            startForeground(42, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } else startForeground(42, n)
        return START_STICKY
    }
    companion object {
        const val CHANNEL = "zeno-separation"
        fun ensureChannel(c: Context) {
            if (Build.VERSION.SDK_INT >= 26) c.getSystemService(NotificationManager::class.java)
                .createNotificationChannel(NotificationChannel(CHANNEL, "Separazione ZENO", NotificationManager.IMPORTANCE_DEFAULT))
        }
        fun update(c: Context, title: String, phase: String, ratio: Double, done: Boolean = false, error: Boolean = false) {
            ensureChannel(c)
            val i = Intent(c, SeparationService::class.java)
                .putExtra("title", title).putExtra("phase", phase)
                .putExtra("progress", (ratio*100).toInt()).putExtra("done", done).putExtra("error", error)
            runCatching { ContextCompat.startForegroundService(c, i) }
        }
    }
}
