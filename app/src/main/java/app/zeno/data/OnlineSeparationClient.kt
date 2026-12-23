package app.zeno.data

import android.content.Context
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.RandomAccessFile
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.concurrent.Callable
import java.util.concurrent.CancellationException
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

/**
 * Client del servizio di separazione/produzione online esistente
 * (https://zeno-online.vercel.app), stesso protocollo di `sedici/src/online.ts`:
 *
 *   POST /api/jobs                              crea job -> {jobId, chunkBytes, chunks}
 *   POST /api/jobs/{id}?action=chunk&n=N        upload blocco (octet-stream, 3 in parallelo)
 *   POST /api/jobs/{id}?action=start            avvia (retry finché "Upload incompleto")
 *   GET  /api/jobs/{id}                         stato {status, ratio, phase, outputs, ...}
 *   GET  /api/jobs/{id}?action=download&kind=K  K = final | vocals | beat | meta
 *   POST /api/jobs/{id}?action=ack-download     ack: il server cancella subito il job
 *
 * Tutte le chiamate sono BLOCCANTI (rete+disco): eseguirle fuori dal main
 * thread. Cancellazione cooperativa tramite [CancelToken]. Retry automatici
 * su errori di rete/5xx/409 come nella versione precedente; gli errori 4xx
 * del server arrivano subito come [OnlineException] col messaggio del server.
 *
 * Ripresa: jobId+impronta (file+settings+testo) sono salvati in
 * SharedPreferences. Se l'app muore o la rete cade, richiamare [produce] con
 * gli stessi argomenti riprende lo stesso job invece di ricrearlo. Se
 * l'upload non era finito, i blocchi vengono ricaricati (idempotente lato
 * server) e poi si fa start.
 *
 * IMPORTANTE ack: chiamare [ack] SOLO dopo aver scaricato, decodificato e
 * salvato i file sul telefono: il server cancella l'intero job. Se l'ack
 * fallisce non è un problema: il job scade da solo dopo ~2 ore.
 */
class OnlineSeparationClient(
    context: Context,
    private val baseUrl: String = DEFAULT_BASE_URL,
) {
    private val prefs = context.applicationContext
        .getSharedPreferences("zeno-online", Context.MODE_PRIVATE)

    class OnlineException(message: String, val httpStatus: Int? = null) : Exception(message)

    /** Token di cancellazione cooperativa, thread-safe. */
    class CancelToken {
        @Volatile var isCancelled: Boolean = false
            private set
        fun cancel() { isCancelled = true }
        fun check() { if (isCancelled) throw CancellationException("Produzione annullata") }
    }

    data class JobState(
        val id: String,
        val status: String, // queued | running | done | error (valori del server)
        val ratio: Double,
        val phase: String,
        val error: String? = null,
        val outputs: Map<String, Boolean> = emptyMap(),
        val updatedAt: Long = 0L,
        val storageWarning: Boolean = false,
    ) {
        val isDone get() = status == "done"
        val isError get() = status == "error"
    }

    data class ProduceResult(
        val jobId: String,
        val state: JobState,
        val meta: JSONObject,
        /** kind -> file scaricato (final/vocals/beat secondo outputs e meta.formats). */
        val files: Map<String, File>,
    )

    // ------------------------------------------------------------ produce

    /**
     * Crea/riprende il job, carica la demo a blocchi, avvia e attende (poll
     * ogni 3 s) finché è done. Ritorna lo stato finale: poi scaricare con
     * [downloadMeta]/[download]/[downloadAll] e infine [ack].
     *
     * @param settings impostazioni di produzione come JSON opaco (schema del
     *   server, lo stesso oggetto che mandava la vecchia app: quality, preset,
     *   autotuneEnabled, production, ...). Il data layer non lo interpreta.
     * @param onProgress ratio 0..1 + fase in italiano, dal thread chiamante
     *   (durante l'upload da thread worker: l'UI deve fare il proprio hop).
     */
    fun produce(
        file: File,
        settings: JSONObject,
        lyrics: String,
        keyText: String,
        token: CancelToken = CancelToken(),
        onJobId: ((String) -> Unit)? = null,
        onProgress: (ratio: Double, phase: String) -> Unit = { _, _ -> },
    ): JobState {
        require(file.isFile && file.length() > 0) { "File demo vuoto o non leggibile" }
        val fp = listOf(file.name, file.length(),
            settings.toString(), lyrics, keyText).joinToString("|")

        var jobId = ""
        var chunkBytes = 0L
        var chunks = 0
        var started = false
        if (prefs.getString(KEY_FP, null) == fp) {
            jobId = prefs.getString(KEY_JOB, "") ?: ""
            chunkBytes = prefs.getLong(KEY_CHUNK_BYTES, 0)
            chunks = prefs.getInt(KEY_CHUNKS, 0)
            started = prefs.getBoolean(KEY_STARTED, false)
        }

        if (jobId.isEmpty()) {
            onProgress(0.01, "Preparo il lavoro online privato")
            val created = apiJson("POST", "/api/jobs", token, json = JSONObject()
                .put("filename", file.name)
                .put("size", file.length())
                .put("settings", settings)
                .put("lyrics", lyrics)
                .put("keyText", keyText))
            jobId = created.optString("jobId")
            chunkBytes = created.optLong("chunkBytes")
            chunks = created.optInt("chunks")
            if (jobId.isEmpty() || chunkBytes <= 0 || chunks <= 0)
                throw OnlineException("Risposta del server ZENO non valida alla creazione del lavoro")
            saveResume(fp, jobId, chunkBytes, chunks, started = false)
        } else {
            onProgress(0.09, "Riprendo la produzione online già avviata")
        }
        onJobId?.invoke(jobId)

        if (!started) {
            uploadChunks(file, jobId, chunkBytes, chunks, token, onProgress)
            startJob(jobId, token, onProgress)
            saveResume(fp, jobId, chunkBytes, chunks, started = true)
        }

        onProgress(0.09, "In coda sul server gratuito: puoi uscire da ZENO")
        var lastUpdate = System.currentTimeMillis()
        var lastPhase = ""
        var firstPoll = true
        while (true) {
            token.check()
            // Primo controllo subito, poi ogni 1,5 s: la fine si vede con
            // al massimo ~1,5 s di ritardo (prima: 3 s + 3 s iniziali).
            if (!firstPoll) sleepCancellable(1_500, token)
            firstPoll = false
            val state = try {
                parseState(apiJson("GET", "/api/jobs/${enc(jobId)}", token), jobId)
            } catch (e: OnlineException) {
                if (Regex("non trovato|scaduto", RegexOption.IGNORE_CASE).containsMatchIn(e.message ?: "")) {
                    clearResume()
                    throw OnlineException("Il lavoro online è scaduto: premi di nuovo Produci tutto.")
                }
                throw e
            }
            if (state.phase != lastPhase || state.updatedAt > lastUpdate) {
                lastPhase = state.phase
                if (state.updatedAt > 0) lastUpdate = state.updatedAt
            }
            val silentSec = (System.currentTimeMillis() - lastUpdate) / 1000
            onProgress(state.ratio,
                if (silentSec > 45) "${state.phase} · server al lavoro da ${silentSec}s senza aggiornamento, non ripartire"
                else state.phase)
            when {
                state.isError -> { clearResume(); throw OnlineException(state.error ?: "Produzione online fallita") }
                state.isDone -> { clearResume(); return state }
            }
        }
    }

    /**
     * Flusso completo: produce -> scarica meta -> scarica final/stem presenti
     * in parallelo. NON fa ack: lo deve fare il chiamante dopo aver salvato/
     * decodificato i file (vedi nota in testa alla classe).
     */
    fun produceAndDownload(
        file: File,
        settings: JSONObject,
        lyrics: String,
        keyText: String,
        destDir: File,
        token: CancelToken = CancelToken(),
        onJobId: ((String) -> Unit)? = null,
        onProgress: (ratio: Double, phase: String) -> Unit = { _, _ -> },
    ): ProduceResult {
        val state = produce(file, settings, lyrics, keyText, token, onJobId, onProgress)
        onProgress(0.97, "Scarico traccia pronta e stem dal server privato")
        val meta = downloadMeta(state.id, destDir, token)
        val formats = meta.optJSONObject("formats")
        val kinds = listOf(KIND_FINAL, KIND_VOCALS, KIND_BEAT).filter { state.outputs[it] == true }
        val files = downloadAll(state.id, kinds, destDir, token,
            extensionFor = { kind -> formats?.optString(kind)?.ifEmpty { null } ?: "wav" },
            onDone = { done, total, _ ->
                onProgress(0.97 + 0.02 * done / maxOf(1, total), "Scarico traccia e stem · $done/$total")
            })
        onProgress(1.0, "Traccia pronta da scaricare")
        return ProduceResult(state.id, state, meta, files)
    }

    // ----------------------------------------------------------- download

    /** Scarica e parsa il meta JSON (formati final/stem, progetto, metriche...). */
    fun downloadMeta(jobId: String, destDir: File, token: CancelToken = CancelToken()): JSONObject {
        val f = download(jobId, KIND_META, File(destDir, "$jobId-meta.json"), token)
        return JSONObject(f.readText(Charsets.UTF_8))
    }

    /**
     * Scarica un output su file (streaming, mai tutto in RAM), con retry.
     * Scrive su `<dest>.part` e rinomina solo a download completo e non vuoto.
     */
    fun download(
        jobId: String,
        kind: String,
        dest: File,
        token: CancelToken = CancelToken(),
        onBytes: ((downloaded: Long) -> Unit)? = null,
    ): File {
        val path = "/api/jobs/${enc(jobId)}?action=download&kind=${enc(kind)}"
        dest.parentFile?.mkdirs()
        val part = File(dest.parentFile, dest.name + ".part")
        var lastError: Exception? = null
        for (attempt in 0..4) {
            token.check()
            try {
                val conn = open(path, "GET", readTimeoutMs = 180_000)
                val status = conn.responseCode
                if (status !in 200..299) {
                    val msg = readError(conn, status)
                    conn.disconnect()
                    if (status < 500) throw OnlineException(DOWNLOAD_ERROR, status)
                    throw IOException(msg)
                }
                var total = 0L
                conn.inputStream.use { input ->
                    FileOutputStream(part).use { out ->
                        val buf = ByteArray(64 * 1024)
                        while (true) {
                            token.check()
                            val n = input.read(buf)
                            if (n < 0) break
                            out.write(buf, 0, n)
                            total += n
                            onBytes?.invoke(total)
                        }
                        out.fd.sync()
                    }
                }
                conn.disconnect()
                if (total == 0L) throw IOException("File scaricato vuoto")
                if (dest.exists()) dest.delete()
                if (!part.renameTo(dest)) { part.copyTo(dest, overwrite = true); part.delete() }
                return dest
            } catch (e: CancellationException) {
                part.delete(); throw e
            } catch (e: OnlineException) {
                part.delete(); throw e
            } catch (e: Exception) {
                lastError = e
                part.delete()
                if (attempt < 4) sleepCancellable(1_500L * (attempt + 1), token)
            }
        }
        throw OnlineException(DOWNLOAD_ERROR).apply { initCause(lastError) }
    }

    /** Scarica più output in parallelo (max 3). Ritorna kind -> file. */
    fun downloadAll(
        jobId: String,
        kinds: List<String>,
        destDir: File,
        token: CancelToken = CancelToken(),
        extensionFor: (String) -> String = { "wav" },
        onDone: ((done: Int, total: Int, kind: String) -> Unit)? = null,
    ): Map<String, File> {
        if (kinds.isEmpty()) return emptyMap()
        destDir.mkdirs()
        val done = AtomicInteger(0)
        val pool = Executors.newFixedThreadPool(minOf(3, kinds.size))
        try {
            val futures = kinds.map { kind ->
                kind to pool.submit(Callable {
                    val ext = if (kind == KIND_META) "json" else extensionFor(kind)
                    val f = download(jobId, kind, File(destDir, "$jobId-$kind.$ext"), token)
                    onDone?.invoke(done.incrementAndGet(), kinds.size, kind)
                    f
                })
            }
            // get() rilancia l'eccezione del worker (CancellationException inclusa)
            return futures.associate { (kind, future) ->
                try { kind to future.get() }
                catch (e: java.util.concurrent.ExecutionException) { throw e.cause ?: e }
            }
        } finally {
            pool.shutdownNow()
        }
    }

    /**
     * Ack finale: il server cancella subito l'intero job. Chiamare solo dopo
     * aver salvato tutto sul telefono. Non lancia mai: false = ripiego sulla
     * scadenza automatica (~2 ore).
     */
    fun ack(jobId: String): Boolean = try {
        apiJson("POST", "/api/jobs/${enc(jobId)}?action=ack-download",
            CancelToken(), retries = 2)
        true
    } catch (_: Exception) {
        false
    }

    /** Dimentica il job salvato per la ripresa (es. annullo esplicito dell'utente). */
    fun clearResume() {
        prefs.edit().remove(KEY_FP).remove(KEY_JOB)
            .remove(KEY_CHUNK_BYTES).remove(KEY_CHUNKS).remove(KEY_STARTED).apply()
    }

    // ------------------------------------------------------------ interno

    private fun uploadChunks(
        file: File, jobId: String, chunkBytes: Long, chunks: Int,
        token: CancelToken, onProgress: (Double, String) -> Unit,
    ) {
        val received = AtomicInteger(0)
        val pool = Executors.newFixedThreadPool(minOf(3, chunks))
        try {
            val futures = (0 until chunks).map { n ->
                pool.submit(Callable {
                    token.check()
                    val offset = n * chunkBytes
                    val length = minOf(chunkBytes, file.length() - offset).toInt()
                    val bytes = ByteArray(length)
                    RandomAccessFile(file, "r").use { raf ->
                        raf.seek(offset)
                        raf.readFully(bytes)
                    }
                    apiJson("POST", "/api/jobs/${enc(jobId)}?action=chunk&n=$n", token,
                        body = bytes, contentType = "application/octet-stream")
                    val doneCount = received.incrementAndGet()
                    onProgress(0.08 * minOf(1.0, doneCount.toDouble() / chunks),
                        "Carico la demo online · blocco ${minOf(chunks, doneCount)}/$chunks")
                })
            }
            futures.forEach {
                try { it.get() }
                catch (e: java.util.concurrent.ExecutionException) { throw e.cause ?: e }
            }
        } finally {
            pool.shutdownNow()
        }
    }

    private fun startJob(jobId: String, token: CancelToken, onProgress: (Double, String) -> Unit) {
        var attempt = 0
        while (true) {
            try {
                apiJson("POST", "/api/jobs/${enc(jobId)}?action=start", token)
                return
            } catch (e: OnlineException) {
                // I blocchi possono risultare ancora in propagazione sul server.
                if (attempt >= 40 ||
                    !Regex("Upload incompleto", RegexOption.IGNORE_CASE).containsMatchIn(e.message ?: "")
                ) throw e
                onProgress(0.085, "Server: confermo i blocchi caricati")
                sleepCancellable(1_000, token)
                attempt++
            }
        }
    }

    private fun parseState(json: JSONObject, jobId: String): JobState {
        val outputs = mutableMapOf<String, Boolean>()
        json.optJSONObject("outputs")?.let { o ->
            o.keys().forEach { k -> outputs[k] = o.optBoolean(k) }
        }
        return JobState(
            id = json.optString("id", jobId),
            status = json.optString("status"),
            ratio = json.optDouble("ratio", 0.0),
            phase = json.optString("phase"),
            error = json.optString("error").ifEmpty { null },
            outputs = outputs,
            updatedAt = json.optLong("updatedAt"),
            storageWarning = json.optBoolean("storageWarning"),
        )
    }

    private fun saveResume(fp: String, jobId: String, chunkBytes: Long, chunks: Int, started: Boolean) {
        prefs.edit().putString(KEY_FP, fp).putString(KEY_JOB, jobId)
            .putLong(KEY_CHUNK_BYTES, chunkBytes).putInt(KEY_CHUNKS, chunks)
            .putBoolean(KEY_STARTED, started).apply()
    }

    /**
     * Chiamata JSON con retry: rete lenta/irraggiungibile, 5xx e 409 si
     * riprovano con backoff; gli altri 4xx falliscono subito col messaggio
     * del server. Come online.ts.
     */
    private fun apiJson(
        method: String,
        path: String,
        token: CancelToken,
        json: JSONObject? = null,
        body: ByteArray? = null,
        contentType: String? = null,
        retries: Int = 4,
    ): JSONObject {
        var last: Exception? = null
        for (attempt in 0..retries) {
            token.check()
            try {
                val payload = body ?: json?.toString()?.toByteArray(Charsets.UTF_8)
                val conn = open(path, method, readTimeoutMs = 120_000)
                if (payload != null) {
                    conn.doOutput = true
                    conn.setRequestProperty("Content-Type",
                        contentType ?: "application/json")
                    conn.setFixedLengthStreamingMode(payload.size)
                    conn.outputStream.use { it.write(payload) }
                }
                val status = conn.responseCode
                val text = (if (status in 200..299) conn.inputStream else conn.errorStream)
                    ?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
                conn.disconnect()
                if (status in 200..299) {
                    return if (text.isBlank()) JSONObject() else JSONObject(text)
                }
                val serverMsg = runCatching { JSONObject(text).optString("error") }
                    .getOrNull()?.ifEmpty { null }
                val e = OnlineException(serverMsg ?: "Server ZENO non disponibile ($status)", status)
                if (status < 500 && status != 409) throw e
                last = e
            } catch (e: CancellationException) {
                throw e
            } catch (e: OnlineException) {
                throw e // 4xx definitivo (i 5xx/409 sono già in `last`, non lanciati)
            } catch (e: Exception) {
                token.check()
                last = e
                if (!isRetryableNetworkError(e)) throw e
            }
            if (attempt < retries) sleepCancellable(1_500L * (attempt + 1), token)
        }
        throw OnlineException(
            "Non riesco a collegarmi al server ZENO. Controlla internet e riprova: la demo è rimasta sul telefono.")
            .apply { initCause(last) }
    }

    private fun isRetryableNetworkError(e: Exception): Boolean =
        Regex("Failed to fetch|NetworkError|Load failed|Unable to resolve host|timeout|timed out|connection|troppo lenta|Server ZENO non disponibile",
            RegexOption.IGNORE_CASE).containsMatchIn(e.message ?: e.javaClass.simpleName) ||
            e is IOException

    private fun open(path: String, method: String, readTimeoutMs: Int): HttpURLConnection =
        (URL(baseUrl + path).openConnection() as HttpURLConnection).apply {
            requestMethod = method
            connectTimeout = 30_000
            readTimeout = readTimeoutMs
            useCaches = false
        }

    private fun readError(conn: HttpURLConnection, status: Int): String {
        val text = runCatching {
            conn.errorStream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }
        }.getOrNull() ?: ""
        return runCatching { JSONObject(text).optString("error") }.getOrNull()
            ?.ifEmpty { null } ?: "Server ZENO non disponibile ($status)"
    }

    private fun sleepCancellable(ms: Long, token: CancelToken) {
        var remaining = ms
        while (remaining > 0) {
            token.check()
            val step = minOf(remaining, 200L)
            Thread.sleep(step)
            remaining -= step
        }
        token.check()
    }

    private fun enc(s: String): String =
        URLEncoder.encode(s, "UTF-8").replace("+", "%20")

    companion object {
        const val DEFAULT_BASE_URL = "https://zeno-online.vercel.app"
        const val KIND_FINAL = "final"
        const val KIND_VOCALS = "vocals"
        const val KIND_BEAT = "beat"
        const val KIND_META = "meta"
        private const val DOWNLOAD_ERROR =
            "Non riesco a scaricare la traccia pronta. Controlla internet e riprova: la produzione resta salvata sul server per 2 ore."
        private const val KEY_FP = "job-fingerprint"
        private const val KEY_JOB = "job-id"
        private const val KEY_CHUNK_BYTES = "job-chunk-bytes"
        private const val KEY_CHUNKS = "job-chunks"
        private const val KEY_STARTED = "job-started"
    }
}
