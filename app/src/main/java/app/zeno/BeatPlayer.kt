package app.zeno
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaPlayer
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import app.zeno.data.cleanLocalText
import java.io.File
import java.nio.ByteOrder
import kotlin.math.abs
import kotlin.math.max

/**
 * Beat nel blocco note.
 *
 * Correzioni 3.1.13 (crash + beat che non parte):
 * - il beat importato viene copiato nella memoria privata dell'app:
 *   anche se il permesso sul file originale scade o il file si sposta,
 *   il beat resta e parte sempre;
 * - se la preparazione fallisce, Play riprova da capo invece di restare
 *   morto fino a reimportare il beat;
 * - le onde vengono decodificate una sola volta, in ritardo rispetto
 *   alla riproduzione, a bassa priorita' e con scadenza: niente seconda
 *   decodifica completa a ogni apertura che blocca telefono e beat;
 * - nessuna eccezione di import/nome/preparazione puo' far crashare l'app.
 */
class BeatPlayer(private val context: Context) {
    // Beat per progetto: preferenze e copia privata separate per ogni
    // progetto; cambiando progetto il beat cambia con lui.
    private var projectId: String = ""
    private var prefs = context.getSharedPreferences("zeno-beat", Context.MODE_PRIVATE)
    private val main = Handler(Looper.getMainLooper())
    private var player: MediaPlayer? = null
    private var currentUri: Uri? = null
    private var currentFile: File? = null
    private var generation = 0
    // wantPlay e' stato Compose: mentre il beat si prepara il pulsante
    // deve gia' mostrare Pausa, cosi' si puo' fermare prima che parta.
    var wantPlay by mutableStateOf(false); private set
    private var resumeOnFocusGain = false
    private var completed = false
    private var pendingSeekMs = 0
    private var noisyReceiverRegistered = false
    private val noisyReceiver = object : android.content.BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY &&
                (playing || wantPlay)
            ) pause()
        }
    }

    init {
        val filter = android.content.IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY)
        runCatching {
            if (android.os.Build.VERSION.SDK_INT >= 33) {
                context.registerReceiver(noisyReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
            } else {
                @Suppress("DEPRECATION")
                context.registerReceiver(noisyReceiver, filter)
            }
            noisyReceiverRegistered = true
        }
    }

    var name: String by mutableStateOf(""); private set
    var playing by mutableStateOf(false); private set
    var ready by mutableStateOf(false); private set
    var error by mutableStateOf(""); private set
    var durationMs by mutableIntStateOf(0); private set
    var positionMs by mutableIntStateOf(0); private set
    var startMs by mutableIntStateOf(0); private set
    var loop by mutableStateOf(false); private set
    var peaks by mutableStateOf<List<Float>>(emptyList()); private set

    private val listeners = mutableSetOf<() -> Unit>()
    fun addListener(l: () -> Unit) { listeners += l }
    fun removeListener(l: () -> Unit) { listeners -= l }
    private fun notifyListeners() { listeners.toList().forEach { runCatching { it() } } }

    private val ticker = object : Runnable {
        override fun run() {
            val p = player
            if (p != null && ready) {
                runCatching {
                    val pos = p.currentPosition.coerceIn(0, max(durationMs, 0))
                    if (pos != positionMs) positionMs = pos
                }
            }
            if (playing) main.postDelayed(this, 100)
        }
    }

    private val audioAttributes: AudioAttributes = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_MEDIA)
        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
        .build()
    private val audioManager: AudioManager? =
        runCatching { context.getSystemService(Context.AUDIO_SERVICE) as AudioManager }.getOrNull()
    private val focusRequest: AudioFocusRequest? = runCatching {
        AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
            .setAudioAttributes(audioAttributes)
            .setOnAudioFocusChangeListener { change ->
                main.post {
                    when (change) {
                        AudioManager.AUDIOFOCUS_LOSS -> {
                            resumeOnFocusGain = false
                            if (playing) pauseInternal(abandonFocus = true)
                        }
                        AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> {
                            // Chiamata/notifica: pausa e riparti da solo alla fine.
                            resumeOnFocusGain = playing
                            if (playing) pauseInternal(abandonFocus = false)
                        }
                        AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK ->
                            runCatching { player?.setVolume(0.3f, 0.3f) }
                        AudioManager.AUDIOFOCUS_GAIN -> {
                            runCatching { player?.setVolume(1f, 1f) }
                            if (resumeOnFocusGain) { resumeOnFocusGain = false; play() }
                        }
                    }
                }
            }
            .build()
    }.getOrNull()

    /**
     * Apri il beat di questo progetto: ferma quello precedente e carica
     * nome/file salvati per lui. Senza beat suo: vuoto, lo mette lui.
     */
    fun switchProject(id: String) {
        if (id == projectId && (player != null || name.isNotBlank())) return
        projectId = id
        prefs = context.getSharedPreferences("zeno-beat-$id", Context.MODE_PRIVATE)
        generation += 1
        releasePlayer()
        currentUri = null; currentFile = null
        wantPlay = false; playing = false; ready = false; completed = false
        error = ""; durationMs = 0; positionMs = 0; startMs = 0; loop = false
        peaks = emptyList(); pendingSeekMs = 0; resumeOnFocusGain = false
        name = cleanLocalText(prefs.getString("name", ""))
        runCatching {
            val local = prefs.getString("localPath", null)?.let { File(it) }
            val savedUri = cleanLocalText(prefs.getString("uri", null)).takeIf { it.isNotBlank() }?.let { Uri.parse(it) }
            when {
                local != null && local.isFile && local.length() > 0 -> {
                    currentUri = savedUri
                    prepare(file = local, uri = null, autoplay = false)
                }
                savedUri != null -> {
                    prepare(file = null, uri = savedUri, autoplay = false)
                    copyToPrivateStorage(savedUri)
                }
            }
        }
        notifyListeners()
    }

    /** Tornando alla lista: il beat si ferma, resta salvato nel progetto. */
    fun closeProject() {
        generation += 1
        releasePlayer()
        wantPlay = false; playing = false; ready = false
        runCatching { focusRequest?.let { audioManager?.abandonAudioFocusRequest(it) } }
        projectId = ""
        notifyListeners()
    }

    /** Copia privata del beat per "Apri in Zeno REC" (null se non ancora copiata). */
    fun beatFileForShare(): File? =
        (currentFile ?: prefs.getString("localPath", null)?.let { File(it) })
            ?.takeIf { it.isFile && it.length() > 0 }

    /** Uri originale del beat, ripiego se la copia privata non è pronta. */
    fun beatUriForShare(): Uri? = currentUri
        ?: cleanLocalText(prefs.getString("uri", null)).takeIf { it.isNotBlank() }
            ?.let { runCatching { Uri.parse(it) }.getOrNull() }

    fun import(uri: Uri) {
        runCatching {
            context.contentResolver.takePersistableUriPermission(
                uri, Intent.FLAG_GRANT_READ_URI_PERMISSION,
            )
        }
        name = queryName(uri)
        runCatching {
            prefs.edit()
                .putString("uri", uri.toString())
                .putString("name", name)
                .remove("localPath")
                .remove("peaksKey")
                .remove("peaksCache")
                .apply()
        }
        wantPlay = true
        prepare(file = null, uri = uri, autoplay = true)
        copyToPrivateStorage(uri)
    }

    private fun queryName(uri: Uri): String = runCatching {
        context.contentResolver.query(
            uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null,
        )?.use { cursor ->
            if (cursor.moveToFirst()) {
                val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (idx >= 0) cursor.getString(idx)?.takeIf { it.isNotBlank() }?.let { return@runCatching it }
            }
        }
        uri.lastPathSegment?.takeIf { it.isNotBlank() } ?: "Beat"
    }.getOrDefault("Beat")

    /** Copia il beat in memoria privata: da li' parte sempre, senza permessi. */
    private fun copyToPrivateStorage(uri: Uri) {
        val gen = generation
        val projId = projectId
        val projPrefs = prefs
        Thread {
            val copied = runCatching {
                val dir = File(context.filesDir, "beat/$projId").apply { mkdirs() }
                // Nome unico per copia: importare un secondo beat mentre il
                // primo si sta ancora copiando non deve mescolare i file.
                val stamp = System.nanoTime()
                val tmp = File(dir, "beat-copy-$stamp.tmp")
                val dest = File(dir, "beat-copy-$stamp.bin")
                try {
                var total = 0L
                val input = context.contentResolver.openInputStream(uri)
                    ?: return@runCatching null
                input.use { ins ->
                    tmp.outputStream().use { out ->
                        val buffer = ByteArray(64 * 1024)
                        while (true) {
                            val read = ins.read(buffer)
                            if (read < 0) break
                            total += read
                            if (total > MAX_BEAT_BYTES || dir.usableSpace < 20L * 1024 * 1024) {
                                tmp.delete()
                                return@runCatching null
                            }
                            out.write(buffer, 0, read)
                        }
                    }
                }
                if (total <= 0L) { tmp.delete(); return@runCatching null }
                if (!tmp.renameTo(dest)) {
                    tmp.copyTo(dest, overwrite = true); tmp.delete()
                }
                dest
                } finally {
                    // Copia fallita a meta': via il .tmp, niente accumulo.
                    runCatching { if (tmp.exists()) tmp.delete() }
                }
            }.getOrNull() ?: return@Thread
            main.post {
                // Beat sostituito mentre questa copia finiva: la copia
                // vecchia non deve diventare il beat del progetto (uri
                // salvato diverso = beat nuovo), altrimenti a Zeno REC
                // partirebbe il beat sbagliato.
                if (projPrefs.getString("uri", null) != uri.toString()) {
                    runCatching { copied.delete() }; return@post
                }
                if (projId != projectId || currentUri != uri) {
                    // Progetto cambiato o beat sostituito: salva la copia
                    // nelle preferenze del SUO progetto, senza toccare la UI.
                    if (projId != projectId) {
                        runCatching { projPrefs.edit().putString("localPath", copied.absolutePath).apply() }
                    } else {
                        runCatching { copied.delete() }
                    }
                    return@post
                }
                runCatching { prefs.edit().putString("localPath", copied.absolutePath).apply() }
                // Via le copie vecchie di QUESTO progetto (non quella in uso,
                // mai file di altri progetti).
                runCatching {
                    copied.parentFile?.listFiles()?.forEach { f ->
                        if (f.isFile && f != copied && f != currentFile) f.delete()
                    }
                }
                if (!ready && error.isNotBlank()) {
                    prepare(file = copied, uri = null, autoplay = wantPlay)
                } else if (generation == gen) {
                    currentFile = copied
                }
            }
        }.apply {
            isDaemon = true
            name = "zeno-beat-copy"
            priority = Thread.MIN_PRIORITY
        }.start()
    }

    private fun sourceKey(file: File?, uri: Uri?): String =
        // Stessa chiave da file originale e da copia privata: cache onde riusata.
        if (uri != null) "uri:$uri"
        else if (file != null) "file:${file.absolutePath}:${file.length()}"
        else "none"

    private fun cachedPeaks(key: String): List<Float> = runCatching {
        if (prefs.getString("peaksKey", null) != key) return@runCatching emptyList()
        val raw = prefs.getString("peaksCache", null) ?: return@runCatching emptyList()
        val values = raw.split(',').map { it.toFloat() }
        if (values.size == PEAK_BUCKETS && values.all { it in 0f..1f }) values else emptyList()
    }.getOrDefault(emptyList())

    private fun prepare(file: File?, uri: Uri?, autoplay: Boolean) {
        generation += 1
        val gen = generation
        releasePlayer()
        if (uri != null) currentUri = uri
        currentFile = file
        ready = false; playing = false; completed = false; error = ""
        durationMs = 0; positionMs = 0; startMs = 0; loop = false
        val key = sourceKey(file, uri ?: currentUri)
        peaks = cachedPeaks(key)
        val mp = MediaPlayer()
        try {
            mp.setAudioAttributes(audioAttributes)
            mp.setVolume(1f, 1f)
            if (file != null) mp.setDataSource(file.absolutePath)
            else mp.setDataSource(context, uri ?: currentUri ?: throw IllegalStateException("no source"))
            mp.setOnPreparedListener { prepared ->
                if (gen != generation) return@setOnPreparedListener
                ready = true
                durationMs = runCatching { prepared.duration }.getOrDefault(0).coerceAtLeast(0)
                val seek = pendingSeekMs.coerceIn(0, max(0, durationMs - 250))
                pendingSeekMs = 0
                if (seek > 0) {
                    positionMs = seek
                    runCatching { prepared.seekTo(seek) }
                }
                if (wantPlay) playInternal() else notifyListeners()
                if (peaks.isEmpty()) {
                    main.postDelayed({
                        if (gen == generation && peaks.isEmpty()) extractPeaks(gen, key, file, uri)
                    }, 700)
                }
            }
            mp.setOnCompletionListener {
                if (gen != generation) return@setOnCompletionListener
                playing = false; completed = true; wantPlay = false
                positionMs = durationMs
                main.removeCallbacks(ticker)
                notifyListeners()
            }
            mp.setOnErrorListener { _, _, _ ->
                if (gen == generation) {
                    ready = false; playing = false; wantPlay = false
                    error = "Beat non parte: tocca Play per riprovare"
                    main.removeCallbacks(ticker)
                    main.post {
                        if (gen == generation) { releasePlayer(); notifyListeners() }
                    }
                    notifyListeners()
                }
                true
            }
            player = mp
            mp.prepareAsync()
        } catch (_: Throwable) {
            runCatching { mp.release() }
            if (player === mp) player = null
            ready = false; playing = false; wantPlay = false
            error = "Beat non parte: tocca Play per riprovare"
        }
        notifyListeners()
    }

    private fun reprepare(autoplay: Boolean) {
        val file = currentFile?.takeIf { it.isFile && it.length() > 0 }
            ?: prefs.getString("localPath", null)?.let { File(it) }
                ?.takeIf { it.isFile && it.length() > 0 }
        when {
            file != null -> prepare(file = file, uri = null, autoplay = autoplay)
            currentUri != null -> prepare(file = null, uri = currentUri, autoplay = autoplay)
            else -> error = "Metti un beat"
        }
    }

    fun toggle() { if (playing || wantPlay) pause() else play() }

    fun play() {
        wantPlay = true
        resumeOnFocusGain = false
        if (player == null) {
            reprepare(autoplay = true)
            return
        }
        if (!ready) return // si sta preparando: partira' da solo, senza ricominciare
        playInternal()
    }

    private fun playInternal() {
        val p = player ?: run { reprepare(autoplay = true); return }
        if (!ready) return
        runCatching {
            focusRequest?.let { audioManager?.requestAudioFocus(it) }
        }
        val started = runCatching {
            if (completed) {
                p.seekTo(0); positionMs = 0; completed = false
            }
            p.start()
            true
        }.getOrDefault(false)
        if (!started) {
            reprepare(autoplay = true)
            return
        }
        playing = true; error = ""
        main.removeCallbacks(ticker); main.post(ticker)
        notifyListeners()
    }

    fun pause() {
        resumeOnFocusGain = false
        pauseInternal(abandonFocus = true)
    }

    private fun pauseInternal(abandonFocus: Boolean) {
        wantPlay = false
        runCatching { player?.pause() }
        playing = false
        main.removeCallbacks(ticker)
        runCatching { positionMs = player?.currentPosition ?: positionMs }
        if (abandonFocus) {
            runCatching { focusRequest?.let { audioManager?.abandonAudioFocusRequest(it) } }
        }
        notifyListeners()
    }

    /** Seek al secondo esatto e suona da li'. */
    fun playFromSecond(second: Int) {
        val ms = second.coerceAtLeast(0) * 1000
        wantPlay = true
        if (player == null) {
            pendingSeekMs = ms
            reprepare(autoplay = true)
            return
        }
        if (!ready) { pendingSeekMs = ms; return }
        val target = ms.coerceIn(0, max(0, durationMs - 250))
        positionMs = target; completed = false
        runCatching { player?.seekTo(target) }
        playInternal()
    }

    fun scrubToSecond(second: Int) {
        val ms = (second.coerceAtLeast(0) * 1000).coerceIn(0, max(0, durationMs - 250))
        positionMs = ms
        if (ready) runCatching { player?.seekTo(ms) } else pendingSeekMs = ms
        notifyListeners()
    }

    fun restart() {
        wantPlay = true
        if (player == null) {
            pendingSeekMs = 0
            reprepare(autoplay = true)
            return
        }
        if (!ready) { pendingSeekMs = 0; return }
        positionMs = 0; completed = false
        runCatching { player?.seekTo(0) }
        playInternal()
    }

    private fun releasePlayer() {
        main.removeCallbacks(ticker)
        runCatching { player?.release() }
        player = null
    }

    fun release() {
        generation += 1
        wantPlay = false
        releasePlayer()
        playing = false; ready = false
        runCatching { focusRequest?.let { audioManager?.abandonAudioFocusRequest(it) } }
        if (noisyReceiverRegistered) {
            runCatching { context.unregisterReceiver(noisyReceiver) }
            noisyReceiverRegistered = false
        }
    }

    /** Onde vere: decodifica PCM in background, una volta sola, con cache. */
    private fun extractPeaks(gen: Int, key: String, file: File?, uri: Uri?) {
        Thread {
            val result = runCatching { decodePeaks(file, uri ?: currentUri, PEAK_BUCKETS) }
                .getOrNull() ?: emptyList()
            if (result.isNotEmpty() && gen == generation) {
                runCatching {
                    prefs.edit()
                        .putString("peaksKey", key)
                        .putString("peaksCache", result.joinToString(",") { java.util.Locale.US.let { loc -> "%.3f".format(loc, it) } })
                        .apply()
                }
            }
            main.post { if (gen == generation && result.isNotEmpty()) peaks = result }
        }.apply {
            isDaemon = true
            name = "zeno-peaks"
            priority = Thread.MIN_PRIORITY
        }.start()
    }

    private fun decodePeaks(file: File?, uri: Uri?, buckets: Int): List<Float> {
        val ex = MediaExtractor()
        try {
            if (file != null) ex.setDataSource(file.absolutePath)
            else if (uri != null) ex.setDataSource(context, uri, null)
            else return emptyList()
            var track = -1
            var format: MediaFormat? = null
            for (i in 0 until ex.trackCount) {
                val f = ex.getTrackFormat(i)
                val mime = f.getString(MediaFormat.KEY_MIME) ?: ""
                if (mime.startsWith("audio/")) { track = i; format = f; break }
            }
            if (track < 0 || format == null) return emptyList()
            ex.selectTrack(track)
            val mime = format.getString(MediaFormat.KEY_MIME) ?: return emptyList()
            val durationUs =
                if (format.containsKey(MediaFormat.KEY_DURATION)) {
                    runCatching { format.getLong(MediaFormat.KEY_DURATION) }.getOrDefault(0L)
                } else 0L
            if (durationUs <= 0L || durationUs > MAX_PEAKS_DURATION_US) return emptyList()
            val peaks = FloatArray(buckets)
            val deadline = System.currentTimeMillis() + PEAKS_DEADLINE_MS
            if (mime == MediaFormat.MIMETYPE_AUDIO_RAW) {
                val buffer = java.nio.ByteBuffer.allocate(64 * 1024)
                var guard = 0
                while (guard++ < 100000 && System.currentTimeMillis() < deadline) {
                    buffer.clear()
                    val size = runCatching { ex.readSampleData(buffer, 0) }.getOrDefault(-1)
                    if (size < 0) break
                    val bucket = ((ex.sampleTime.toDouble() / durationUs) * buckets)
                        .toInt().coerceIn(0, buckets - 1)
                    buffer.position(0); buffer.limit(size); buffer.order(ByteOrder.LITTLE_ENDIAN)
                    var peak = peaks[bucket]
                    var pos = 0
                    while (pos + 2 <= size) {
                        val s = abs(buffer.getShort(pos).toInt()) / 32768f
                        if (s > peak) peak = s
                        pos += 8
                    }
                    peaks[bucket] = peak
                    if (!ex.advance()) break
                }
            } else {
                val codec = runCatching { MediaCodec.createDecoderByType(mime) }.getOrNull()
                    ?: return emptyList()
                try {
                    codec.configure(format, null, null, 0)
                    codec.start()
                    var pcmEncoding = if (format.containsKey(MediaFormat.KEY_PCM_ENCODING)) {
                        runCatching { format.getInteger(MediaFormat.KEY_PCM_ENCODING) }
                            .getOrDefault(android.media.AudioFormat.ENCODING_PCM_16BIT)
                    } else android.media.AudioFormat.ENCODING_PCM_16BIT
                    var inputDone = false
                    var outputDone = false
                    val info = MediaCodec.BufferInfo()
                    var guard = 0
                    while (!outputDone && guard++ < 60000 &&
                        System.currentTimeMillis() < deadline
                    ) {
                        if (!inputDone) {
                            val idx = runCatching { codec.dequeueInputBuffer(5000) }
                                .getOrDefault(-1)
                            if (idx >= 0) {
                                val buf = runCatching { codec.getInputBuffer(idx) }.getOrNull()
                                if (buf == null) {
                                    runCatching {
                                        codec.queueInputBuffer(
                                            idx, 0, 0, 0,
                                            MediaCodec.BUFFER_FLAG_END_OF_STREAM,
                                        )
                                    }
                                    inputDone = true
                                } else {
                                    val sampleSize = runCatching { ex.sampleSize }.getOrDefault(-1L)
                                    if (sampleSize < 0L) {
                                        runCatching {
                                            codec.queueInputBuffer(
                                                idx, 0, 0, 0,
                                                MediaCodec.BUFFER_FLAG_END_OF_STREAM,
                                            )
                                        }
                                        inputDone = true
                                    } else if (sampleSize > buf.capacity()) {
                                        runCatching {
                                            codec.queueInputBuffer(idx, 0, 0, ex.sampleTime, 0)
                                        }
                                        if (!runCatching { ex.advance() }.getOrDefault(false)) {
                                            inputDone = true
                                        }
                                    } else {
                                        val size = runCatching { ex.readSampleData(buf, 0) }
                                            .getOrDefault(-1)
                                        if (size < 0) {
                                            runCatching {
                                                codec.queueInputBuffer(
                                                    idx, 0, 0, 0,
                                                    MediaCodec.BUFFER_FLAG_END_OF_STREAM,
                                                )
                                            }
                                            inputDone = true
                                        } else {
                                            val time = ex.sampleTime
                                            runCatching {
                                                codec.queueInputBuffer(idx, 0, size, time, 0)
                                            }
                                            ex.advance()
                                        }
                                    }
                                }
                            }
                        }
                        val outIdx = runCatching { codec.dequeueOutputBuffer(info, 5000) }
                            .getOrDefault(MediaCodec.INFO_TRY_AGAIN_LATER)
                        when {
                            outIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
                                val outFormat = runCatching { codec.outputFormat }.getOrNull()
                                if (outFormat != null &&
                                    outFormat.containsKey(MediaFormat.KEY_PCM_ENCODING)
                                ) {
                                    pcmEncoding = runCatching {
                                        outFormat.getInteger(MediaFormat.KEY_PCM_ENCODING)
                                    }.getOrDefault(pcmEncoding)
                                }
                            }
                            outIdx >= 0 -> {
                                val out = runCatching { codec.getOutputBuffer(outIdx) }.getOrNull()
                                if (out != null && info.size > 0 &&
                                    info.offset >= 0 &&
                                    info.offset + info.size <= out.capacity()
                                ) {
                                    out.order(ByteOrder.LITTLE_ENDIAN)
                                    val bucket = ((info.presentationTimeUs.toDouble() / durationUs) * buckets)
                                        .toInt().coerceIn(0, buckets - 1)
                                    var peak = peaks[bucket]
                                    val end = info.offset + info.size
                                    when (pcmEncoding) {
                                        android.media.AudioFormat.ENCODING_PCM_FLOAT -> {
                                            var pos = info.offset
                                            while (pos + 4 <= end) {
                                                val s = abs(out.getFloat(pos))
                                                if (s.isFinite() && s > peak) peak = s
                                                pos += 16
                                            }
                                        }
                                        android.media.AudioFormat.ENCODING_PCM_8BIT -> {
                                            var pos = info.offset
                                            while (pos < end) {
                                                val s = abs((out.get(pos).toInt() and 0xFF) - 128) / 128f
                                                if (s > peak) peak = s
                                                pos += 4
                                            }
                                        }
                                        else -> {
                                            var pos = info.offset
                                            while (pos + 2 <= end) {
                                                val s = abs(out.getShort(pos).toInt()) / 32768f
                                                if (s > peak) peak = s
                                                pos += 8
                                            }
                                        }
                                    }
                                    peaks[bucket] = peak
                                }
                                runCatching { codec.releaseOutputBuffer(outIdx, false) }
                                if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) {
                                    outputDone = true
                                }
                            }
                        }
                    }
                } finally {
                    runCatching { codec.stop() }
                    runCatching { codec.release() }
                }
            }
            val maxPeak = peaks.maxOrNull() ?: 0f
            if (maxPeak <= 0f) return emptyList()
            var last = 0.08f
            return peaks.map {
                val v = if (it > 0f) it / maxPeak else last
                last = v
                v.coerceIn(0.06f, 1f)
            }
        } finally {
            runCatching { ex.release() }
        }
    }

    private companion object {
        const val PEAK_BUCKETS = 140
        const val PEAKS_DEADLINE_MS = 25_000L
        const val MAX_PEAKS_DURATION_US = 15L * 60L * 1_000_000L
        const val MAX_BEAT_BYTES = 300L * 1024L * 1024L
    }
}
