package app.zeno.audio

import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Build
import kotlin.math.abs

/**
 * Registrazione voce mono Float via AudioRecord.
 * Richiede il permesso RECORD_AUDIO gia' concesso (lo chiede la UI).
 * Sorgente VOICE_PERFORMANCE (API 29+, bassa latenza, niente AGC/NS
 * aggressivi) con ripiego REALE su MIC se il dispositivo non la supporta
 * a questo sample rate/formato (prima il ripiego era solo sulla carta:
 * start falliva e l'utente vedeva "microfono non disponibile").
 * start/stop sincronizzati: chiamate concorrenti (UI, fine beat, release)
 * non devono lasciare AudioRecord o thread orfani.
 */
class VoiceRecorder(val sampleRate: Int = 44100) {

    private val lock = Any()
    private var record: AudioRecord? = null
    private var thread: Thread? = null
    @Volatile private var recording = false
    @Volatile private var generation = 0
    private val chunks = ArrayList<FloatArray>()
    private var totalSamples = 0

    val isRecording: Boolean get() = recording

    /** Livello di picco ultimo blocco 0..1, per meter UI. */
    @Volatile var peakLevel: Float = 0f
        private set

    val recordedMs: Long
        get() = synchronized(chunks) { totalSamples * 1000L / sampleRate }

    /**
     * Avvia la registrazione. [onLevel] (opzionale) viene chiamato dal
     * thread di registrazione con il picco 0..1: aggiorna la UI con post.
     * Un'eccezione nel callback non uccide la registrazione.
     */
    fun start(onLevel: ((Float) -> Unit)? = null) {
        synchronized(lock) {
            check(!recording && record == null) { "registrazione gia' in corso" }
            val minBuf = AudioRecord.getMinBufferSize(
                sampleRate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_FLOAT,
            )
            check(minBuf > 0) { "AudioRecord non supportato a $sampleRate Hz" }
            val sources = if (Build.VERSION.SDK_INT >= 29) {
                intArrayOf(
                    MediaRecorder.AudioSource.VOICE_PERFORMANCE,
                    MediaRecorder.AudioSource.MIC,
                )
            } else {
                intArrayOf(MediaRecorder.AudioSource.MIC)
            }
            var lastError: Exception? = null
            for (source in sources) {
                var rec: AudioRecord? = null
                try {
                    rec = AudioRecord.Builder()
                        .setAudioSource(source)
                        .setAudioFormat(
                            AudioFormat.Builder()
                                .setSampleRate(sampleRate)
                                .setChannelMask(AudioFormat.CHANNEL_IN_MONO)
                                .setEncoding(AudioFormat.ENCODING_PCM_FLOAT)
                                .build(),
                        )
                        .setBufferSizeInBytes(maxOf(minBuf * 2, sampleRate * 4)) // ~1 s
                        .build()
                    check(rec.state == AudioRecord.STATE_INITIALIZED) {
                        "AudioRecord non inizializzato (permesso RECORD_AUDIO?)"
                    }
                    rec.startRecording()
                    check(rec.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
                        "AudioRecord non partito"
                    }
                    synchronized(chunks) { chunks.clear(); totalSamples = 0 }
                    val gen = ++generation
                    record = rec
                    recording = true
                    thread = Thread({
                        recordLoop(rec, gen, onLevel)
                    }, "zeno-recorder").apply { isDaemon = true; start() }
                    return
                } catch (e: Exception) {
                    lastError = e
                    // Mai lasciare un AudioRecord aperto: tiene il microfono.
                    runCatching { rec?.stop() }
                    runCatching { rec?.release() }
                }
            }
            throw IllegalStateException(
                "Microfono non disponibile: ${lastError?.message ?: "errore sconosciuto"}",
                lastError,
            )
        }
    }

    private fun recordLoop(rec: AudioRecord, gen: Int, onLevel: ((Float) -> Unit)?) {
        val buf = FloatArray(1024)
        while (recording && gen == generation) {
            val read = try {
                rec.read(buf, 0, buf.size, AudioRecord.READ_BLOCKING)
            } catch (e: Exception) {
                break
            }
            if (read > 0) {
                var peak = 0f
                for (i in 0 until read) {
                    if (!buf[i].isFinite()) buf[i] = 0f
                    val a = abs(buf[i])
                    if (a > peak) peak = a
                }
                if (gen != generation) break // take gia' chiusa: scarta
                peakLevel = peak
                runCatching { onLevel?.invoke(peak) }
                synchronized(chunks) {
                    if (gen == generation) {
                        chunks.add(buf.copyOf(read))
                        totalSamples += read
                    }
                }
            } else if (read < 0) {
                break
            }
        }
        // Errore di lettura: isRecording deve dirlo, non restare true.
        if (gen == generation) recording = false
    }

    /** Ferma e ritorna la voce registrata (mono, sample rate del recorder). */
    fun stop(): PcmAudio {
        synchronized(lock) {
            val rec = record ?: return PcmAudio.silence(sampleRate, 1, 0)
            recording = false
            generation++ // il thread non puo' piu' aggiungere chunk
            runCatching { rec.stop() }
            val t = thread
            if (t != null && t !== Thread.currentThread()) {
                t.join(2000)
            }
            runCatching { rec.release() }
            record = null
            thread = null
            peakLevel = 0f
            synchronized(chunks) {
                val all = FloatArray(totalSamples)
                var pos = 0
                for (c in chunks) {
                    System.arraycopy(c, 0, all, pos, c.size)
                    pos += c.size
                }
                chunks.clear()
                totalSamples = 0
                return PcmAudio(sampleRate, 1, all)
            }
        }
    }
}
