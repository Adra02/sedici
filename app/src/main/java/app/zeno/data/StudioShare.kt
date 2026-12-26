package app.zeno.data

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean

/**
 * "Apri in Zeno REC": prepara testo.txt + copia del beat in
 * filesDir/studio-share/<stamp>/ e li manda con ACTION_SEND_MULTIPLE
 * all'app separata (package app.zeno.studio, esplicito: nessun'altra app
 * puo' ricevere testo e beat), che crea il progetto da sola.
 * Nessun account, nessuna rete. Se Zeno REC manca o e' vecchia: errore
 * chiaro, niente chooser a vuoto. Preparazione fuori dal main thread;
 * callback sempre sul main thread. Ritorna una funzione di annullo:
 * se l'utente torna indietro mentre si prepara, Zeno REC NON si apre.
 */
object StudioShare {
    const val STUDIO_PACKAGE = "app.zeno.studio"
    private const val MAX_BEAT_BYTES = 300L * 1024 * 1024
    private const val STAGING_KEEP_MS = 24L * 60 * 60 * 1000
    private val main = Handler(Looper.getMainLooper())

    private class ShareException(message: String) : Exception(message)

    fun isStudioInstalled(context: Context): Boolean = runCatching {
        context.packageManager.getApplicationInfo(STUDIO_PACKAGE, 0).enabled
    }.getOrDefault(false)

    /**
     * [beatFile] copia privata del beat se c'e'; altrimenti [beatUri]
     * originale (copia privata non ancora pronta): copiato ora in staging.
     * Se il progetto ha un beat ma non si riesce a leggerlo, errore chiaro
     * e niente invio a meta': mai mandare solo il testo facendo credere
     * che il beat sia arrivato.
     */
    fun openInStudio(
        context: Context, text: String,
        beatFile: File?, beatUri: Uri?, beatName: String,
        onError: (String) -> Unit,
        onSuccess: () -> Unit = {},
        // true dal picker quando la scheda progetto mostrava un testo:
        // se il testo caricato risulta vuoto, errore chiaro e NIENTE
        // invio col solo beat (il testo sembrerebbe sparito in Studio).
        requireText: Boolean = false,
        syncId: String? = null,
        syncUserId: String? = null,
    ): () -> Unit {
        val app = context.applicationContext
        val cancelled = AtomicBoolean(false)
        val beatExpected = beatName.isNotBlank() || beatFile != null || beatUri != null
        // Prima l'errore sul progetto (testo vuoto), poi Studio assente:
        // il messaggio deve dire la cosa da correggere per prima.
        ShareNames.sendBlockReason(text, beatExpected, requireText)?.let { reason ->
            main.post { if (!cancelled.get()) onError(reason) }
            return { cancelled.set(true) }
        }
        if (!isStudioInstalled(app)) {
            main.post { if (!cancelled.get()) onError("Zeno REC non è installata o è da aggiornare.") }
            return { cancelled.set(true) }
        }
        Thread {
            val result = runCatching {
                // Stamp unico anche per due invii nello stesso millisecondo
                // (picker + pulsante, due finestre): mai stessa cartella.
                val stamp = System.currentTimeMillis().toString(36) +
                    "-" + System.nanoTime().toString(36)
                val base = File(app.filesDir, "studio-share").apply { mkdirs() }
                // Via solo staging vecchi di un giorno: quello dell'invio
                // precedente puo' servire ancora a Studio che importa.
                val cutoff = System.currentTimeMillis() - STAGING_KEEP_MS
                base.listFiles()?.filter { it.isDirectory && it.lastModified() < cutoff }
                    ?.forEach { runCatching { it.deleteRecursively() } }
                val dir = File(base, stamp).apply { mkdirs() }
                val uris = ArrayList<Uri>()
                if (text.isNotBlank()) {
                    val txt = File(dir, "testo.txt")
                    java.io.FileOutputStream(txt).use { out ->
                        out.write(text.toByteArray(Charsets.UTF_8)); out.fd.sync()
                    }
                    // Verifica vera prima di inviare: il file in staging
                    // deve contenere ESATTAMENTE il testo, altrimenti
                    // errore chiaro e niente invio col solo beat.
                    val written = runCatching { txt.readText(Charsets.UTF_8) }.getOrNull()
                    if (written != text || txt.length() <= 0)
                        throw ShareException(
                            "Non riesco a preparare il testo per Zeno REC. Riprova.")
                    uris += ShareFileProvider.uriFor(app, stamp, txt)
                }
                var hasBeat = false
                if (beatExpected) {
                    val beatDest = File(dir, ShareNames.beatFileName(beatName.ifBlank { "beat" }))
                    try {
                        // Copia privata prima; se e' illeggibile o tronca
                        // si ripiega sull'Uri originale, mai invio a meta'.
                        var copied = false
                        if (beatFile != null && beatFile.isFile && beatFile.length() > 0) {
                            if (beatFile.length() > MAX_BEAT_BYTES)
                                throw ShareException("Beat troppo grande per Zeno REC.")
                            copied = runCatching {
                                beatFile.copyTo(beatDest, overwrite = true)
                                beatDest.length() == beatFile.length()
                            }.getOrDefault(false)
                            if (!copied) runCatching { beatDest.delete() }
                        }
                        if (!copied) {
                            if (beatUri != null) {
                                if (!copyUri(app, beatUri, beatDest))
                                    throw ShareException(
                                        "Non riesco a leggere il beat. Aprilo in Zeno Start e rimettilo.")
                            } else if (beatFile == null) throw ShareException(
                                "Il beat di questo progetto non si trova più. Rimettilo in Zeno Start.")
                            else throw ShareException(
                                "Non riesco a leggere il beat. Aprilo in Zeno Start e rimettilo.")
                        }
                    } catch (e: ShareException) {
                        runCatching { beatDest.delete() }; throw e
                    } catch (e: Exception) {
                        runCatching { beatDest.delete() }
                        throw ShareException(
                            "Non riesco a leggere il beat. Aprilo in Zeno Start e rimettilo.")
                    }
                    if (!beatDest.isFile || beatDest.length() <= 0) {
                        runCatching { beatDest.delete() }
                        throw ShareException(
                            "Il beat di questo progetto è vuoto. Rimettilo in Zeno Start.")
                    }
                    hasBeat = true
                    uris += ShareFileProvider.uriFor(app, stamp, beatDest)
                }
                if (uris.isEmpty()) throw ShareException("Niente da mandare a Zeno REC.")
                Triple(uris, text.isNotBlank(), hasBeat)
            }
            main.post {
                if (cancelled.get()) return@post
                result.onSuccess { (uris, hasText, hasBeat) ->
                    runCatching {
                        // Permesso di lettura esplicito SOLO a Zeno REC, su
                        // ogni URI: resta valido anche dopo che il picker
                        // si chiude e per l'import asincrono di Zeno REC.
                        uris.forEach {
                            app.grantUriPermission(STUDIO_PACKAGE, it,
                                Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        }
                        val intent = Intent(Intent.ACTION_SEND_MULTIPLE).apply {
                            type = ShareNames.mimeFor(hasText, hasBeat)
                            // Componente esplicita: consegna diretta alla
                            // MainActivity di Zeno REC, senza dipendere dal
                            // matching dei suoi intent-filter/MIME.
                            setClassName(STUDIO_PACKAGE, "$STUDIO_PACKAGE.MainActivity")
                            putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris)
                            putExtra(Intent.EXTRA_SUBJECT, ShareNames.titleOf(text))
                            if (!syncId.isNullOrBlank() && !syncUserId.isNullOrBlank()) {
                                putExtra("app.zeno.extra.SYNC_ID", syncId)
                                putExtra("app.zeno.extra.SYNC_USER_ID", syncUserId)
                            }
                            // Testo enorme: niente EXTRA_TEXT (Binder), il
                            // testo completo e' gia' nel file testo.txt.
                            val extraText = ShareNames.extraTextOrNull(text)
                            extraText?.let {
                                putExtra(Intent.EXTRA_TEXT, it)
                                // Canale dedicato Zeno Start->Zeno REC: se un
                                // telefono filtra EXTRA_TEXT/ClipData,
                                // il testo arriva comunque da qui.
                                putExtra("app.zeno.extra.TESTO", it)
                            }
                            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or
                                Intent.FLAG_ACTIVITY_NEW_TASK)
                            // Terzo canale per il testo (oltre a EXTRA_TEXT
                            // e testo.txt): anche come item testuale della
                            // ClipData, che Zeno REC legge come riserva.
                            clipData = ClipData.newUri(app.contentResolver, "Progetto Zeno Start", uris[0])
                                .apply {
                                    uris.drop(1).forEach { addItem(ClipData.Item(it)) }
                                    extraText?.let { addItem(ClipData.Item(it)) }
                                }
                        }
                        app.startActivity(intent); onSuccess()
                    }.onFailure {
                        onError(if (it is ActivityNotFoundException || it is SecurityException)
                            "Zeno REC non è installata o è da aggiornare."
                        else "Non riesco ad aprire Zeno REC. Riprova.")
                    }
                }.onFailure {
                    onError((it as? ShareException)?.message
                        ?: "Non riesco a preparare il progetto. Riprova.")
                }
            }
        }.apply { isDaemon = true; name = "zeno-studio-share" }.start()
        return { cancelled.set(true) }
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
                    if (total > MAX_BEAT_BYTES)
                        throw ShareException("Beat troppo grande per Zeno REC.")
                    out.write(buf, 0, r)
                }
            }
        }
        if (total <= 0L) { dest.delete(); return false }
        return true
    }
}
