package app.zeno.data

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Handler
import android.os.Looper
import java.io.File

/**
 * "Apri in Studio": prepara testo.txt + copia del beat in
 * filesDir/studio-share/<stamp>/ e li manda con ACTION_SEND_MULTIPLE
 * all'app separata (package app.zeno.studio), che crea il progetto da sola.
 * Nessun account, nessuna rete. Se Studio non è installata: errore chiaro,
 * niente chooser a vuoto. La preparazione (copia beat) è fuori dal main thread.
 */
object StudioShare {
    const val STUDIO_PACKAGE = "app.zeno.studio"
    private const val MAX_BEAT_BYTES = 300L * 1024 * 1024
    private val main = Handler(Looper.getMainLooper())

    fun isStudioInstalled(context: Context): Boolean = runCatching {
        context.packageManager.getPackageInfo(STUDIO_PACKAGE, 0); true
    }.getOrDefault(false)

    /**
     * [beatFile] copia privata del beat se c'è; altrimenti [beatUri] originale
     * (copia privata non ancora pronta): viene copiato ora in staging.
     * [onError] arriva sul main thread; in caso di successo si apre Studio.
     */
    fun openInStudio(
        context: Context, text: String,
        beatFile: File?, beatUri: Uri?, beatName: String,
        onError: (String) -> Unit,
        onSuccess: () -> Unit = {},
    ) {
        val app = context.applicationContext
        if (!isStudioInstalled(app)) {
            onError("Studio non è installata su questo telefono.")
            return
        }
        if (text.isBlank() && beatFile == null && beatUri == null) {
            onError("Scrivi qualcosa o metti un beat prima.")
            return
        }
        Thread {
            val result = runCatching {
                val stamp = System.currentTimeMillis().toString(36)
                val base = File(app.filesDir, "studio-share").apply { mkdirs() }
                // Via staging vecchi: non accumulare copie del beat.
                base.listFiles()?.filter { it.isDirectory && it.name != stamp }
                    ?.forEach { runCatching { it.deleteRecursively() } }
                val dir = File(base, stamp).apply { mkdirs() }
                val uris = ArrayList<Uri>()
                if (text.isNotBlank()) {
                    val txt = File(dir, "testo.txt")
                    txt.writeText(text, Charsets.UTF_8)
                    uris += ShareFileProvider.uriFor(app, stamp, txt)
                }
                val beatDest = File(dir, ShareNames.beatFileName(beatName.ifBlank { "beat" }))
                val copied = when {
                    beatFile != null && beatFile.isFile && beatFile.length() > 0 -> {
                        beatFile.copyTo(beatDest, overwrite = true); true
                    }
                    beatUri != null -> copyUri(app, beatUri, beatDest)
                    else -> false
                }
                if (copied) uris += ShareFileProvider.uriFor(app, stamp, beatDest)
                require(uris.isNotEmpty()) { "Niente da mandare a Studio" }
                uris
            }
            main.post {
                result.onSuccess { uris ->
                    runCatching {
                        uris.forEach {
                            app.grantUriPermission(STUDIO_PACKAGE, it,
                                Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        }
                        val intent = Intent(Intent.ACTION_SEND_MULTIPLE).apply {
                            type = "*/*"
                            setPackage(STUDIO_PACKAGE)
                            putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris)
                            putExtra(Intent.EXTRA_SUBJECT, ShareNames.titleOf(text))
                            if (text.isNotBlank()) putExtra(Intent.EXTRA_TEXT, text)
                            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or
                                Intent.FLAG_ACTIVITY_NEW_TASK)
                            clipData = ClipData.newUri(app.contentResolver, "Progetto ZENO", uris[0])
                                .apply { uris.drop(1).forEach { addItem(ClipData.Item(it)) } }
                        }
                        app.startActivity(intent); onSuccess()
                    }.onFailure {
                        onError(if (it is ActivityNotFoundException)
                            "Studio non è installata su questo telefono."
                        else "Non riesco ad aprire Studio: ${it.message}")
                    }
                }.onFailure { onError("Non riesco a preparare il progetto: ${it.message}") }
            }
        }.apply { isDaemon = true; name = "zeno-studio-share" }.start()
    }

    private fun copyUri(context: Context, uri: Uri, dest: File): Boolean {
        val input = context.contentResolver.openInputStream(uri) ?: return false
        var total = 0L
        input.use { ins ->
            dest.outputStream().use { out ->
                val buf = ByteArray(64 * 1024)
                while (true) {
                    val r = ins.read(buf); if (r < 0) break
                    total += r
                    require(total <= MAX_BEAT_BYTES) { "Beat troppo grande" }
                    out.write(buf, 0, r)
                }
            }
        }
        if (total <= 0L) { dest.delete(); return false }
        return true
    }
}
