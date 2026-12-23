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

/**
 * Guscio foreground per la separazione online: il lavoro (upload, poll,
 * download) gira nel processo app (EngineAdapter); questo servizio tiene
 * il processo in primo piano mentre ZENO è in background e mostra
 * progresso / esito.
 *
 * Regole Android rispettate:
 * - startForegroundService solo per avviare/aggiornare il foreground;
 *   se l'app è in background e Android lo vieta (API 31+), l'aggiornamento
 *   e soprattutto l'esito finale passano da NotificationManager.notify,
 *   così "Traccia pronta" arriva comunque e suona (canale HIGH, id
 *   separato, niente onlyAlertOnce sull'esito).
 * - START_NOT_STICKY: se il sistema uccide il processo, niente riavvio
 *   zombie con notifica "separa" senza lavoro dietro; alla riapertura
 *   EngineAdapter riprende da pending-demo / job salvato.
 */
class SeparationService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent == null) { stopSelf(); return START_NOT_STICKY }
        val title = intent.getStringExtra("title") ?: "Demo"
        val phase = intent.getStringExtra("phase") ?: "Separo voce e beat"
        val progress = intent.getIntExtra("progress", 1)
        val done = intent.getBooleanExtra("done", false)
        val error = intent.getBooleanExtra("error", false)
        ensureChannels(this)
        if (done || error) {
            notifyFinal(this, title, phase, done)
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
        } else {
            val n = buildProgress(this, title, phase, progress)
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(ID_PROGRESS, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
            } else startForeground(ID_PROGRESS, n)
        }
        return START_NOT_STICKY
    }

    companion object {
        const val CHANNEL = "zeno-separation"
        const val CHANNEL_DONE = "zeno-separation-done"
        private const val ID_PROGRESS = 42
        private const val ID_DONE = 43

        // Anti-spam: onProgress arriva a ogni poll/upload; la notifica si
        // aggiorna solo se cambia percentuale/fase o dopo 2 s.
        @Volatile private var lastKey = ""
        @Volatile private var lastAtMs = 0L

        fun ensureChannels(c: Context) {
            if (Build.VERSION.SDK_INT < 26) return
            val nm = c.getSystemService(NotificationManager::class.java)
            nm.createNotificationChannel(
                NotificationChannel(CHANNEL, "Separazione ZENO", NotificationManager.IMPORTANCE_LOW)
                    .apply { description = "Avanzamento separazione voce e beat" },
            )
            nm.createNotificationChannel(
                NotificationChannel(CHANNEL_DONE, "Traccia pronta", NotificationManager.IMPORTANCE_HIGH)
                    .apply { description = "Avviso quando voce e beat sono pronti" },
            )
        }

        private fun openIntent(c: Context): PendingIntent =
            PendingIntent.getActivity(
                c, 7,
                Intent(c, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )

        private fun buildProgress(c: Context, title: String, phase: String, progress: Int): Notification =
            NotificationCompat.Builder(c, CHANNEL)
                .setSmallIcon(android.R.drawable.stat_sys_download)
                .setContentTitle("ZENO separa $title")
                .setContentText(phase)
                .setContentIntent(openIntent(c))
                .setOnlyAlertOnce(true)
                .setOngoing(true)
                .setCategory(NotificationCompat.CATEGORY_PROGRESS)
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setProgress(100, progress.coerceIn(1, 99), false)
                .build()

        private fun notifyFinal(c: Context, title: String, phase: String, done: Boolean) {
            ensureChannels(c)
            val nm = c.getSystemService(NotificationManager::class.java)
            val n = NotificationCompat.Builder(c, CHANNEL_DONE)
                .setSmallIcon(
                    if (done) android.R.drawable.stat_sys_download_done
                    else android.R.drawable.stat_notify_error,
                )
                .setContentTitle(if (done) "Traccia pronta" else "Separazione interrotta")
                .setContentText(if (done) "$title: voce e beat pronti" else phase)
                .setContentIntent(openIntent(c))
                .setAutoCancel(true)
                .setCategory(NotificationCompat.CATEGORY_STATUS)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .build()
            // Prima via la notifica di progresso, poi l'esito con id suo:
            // suona/vibra anche se il progresso era già a schermo.
            nm.cancel(ID_PROGRESS)
            nm.notify(ID_DONE, n)
        }

        /** Annullo utente: via servizio e notifica, senza avviso di errore. */
        fun stop(c: Context) {
            runCatching { c.stopService(Intent(c, SeparationService::class.java)) }
            c.getSystemService(NotificationManager::class.java).cancel(ID_PROGRESS)
            lastKey = ""; lastAtMs = 0L
        }

        fun update(
            c: Context, title: String, phase: String, ratio: Double,
            done: Boolean = false, error: Boolean = false,
        ) {
            ensureChannels(c)
            if (done || error) {
                // Esito: mai dipendere da startForegroundService (in
                // background può essere vietato e l'avviso si perderebbe).
                notifyFinal(c, title, phase, done)
                runCatching { c.stopService(Intent(c, SeparationService::class.java)) }
                lastKey = ""; lastAtMs = 0L
                return
            }
            val progress = (ratio * 100).toInt()
            val key = "$title|$phase|$progress"
            val now = System.currentTimeMillis()
            if (key == lastKey && now - lastAtMs < 2_000) return
            lastKey = key; lastAtMs = now
            val i = Intent(c, SeparationService::class.java)
                .putExtra("title", title).putExtra("phase", phase)
                .putExtra("progress", progress)
            val started = runCatching { ContextCompat.startForegroundService(c, i) }.isSuccess
            if (!started) {
                // App in background (API 31+): aggiorna almeno la notifica.
                c.getSystemService(NotificationManager::class.java)
                    .notify(ID_PROGRESS, buildProgress(c, title, phase, progress))
            }
        }
    }
}
