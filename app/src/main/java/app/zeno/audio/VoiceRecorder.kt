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
 * aggressivi) con ripiego su MIC.
 */
class VoiceRecorder(val sampleRate: Int = 44100) {

    private var record: AudioRecord? = null
    private var thread: Thread? = null
    @Volatile private var recording = false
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
     */
    fun start(onLevel: ((Float) -> Unit)? = null) {
        check(!recording) { "registrazione gia' in corso" }
        val minBuf = AudioRecord.getMinBufferSize(
            sampleRate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_FLOAT,
        )
        check(minBuf > 0) { "AudioRecord non supportato a $sampleRate Hz" }
        val source = if (Build.VERSION.SDK_INT >= 29)
            MediaRecorder.AudioSource.VOICE_PERFORMANCE
        else MediaRecorder.AudioSource.MIC
        val rec = AudioRecord.Builder()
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
        synchronized(chunks) { chunks.clear(); totalSamples = 0 }
        record = rec
        recording = true
        rec.startRecording()
        thread = Thread({
            val buf = FloatArray(1024)
            while (recording) {
                val read = rec.read(buf, 0, buf.size, AudioRecord.READ_BLOCKING)
                if (read > 0) {
                    var peak = 0f
                    for (i in 0 until read) {
                        val a = abs(buf[i])
                        if (a > peak) peak = a
                    }
                    peakLevel = peak
                    onLevel?.invoke(peak)
                    synchronized(chunks) {
                        chunks.add(buf.copyOf(read))
                        totalSamples += read
                    }
                } else if (read < 0) {
                    break
                }
            }
        }, "zeno-recorder").apply { isDaemon = true; start() }
    }

    /** Ferma e ritorna la voce registrata (mono, sample rate del recorder). */
    fun stop(): PcmAudio {
        if (!recording && record == null) return PcmAudio.silence(sampleRate, 1, 0)
        recording = false
        runCatching { record?.stop() }
        thread?.join(1000)
        record?.release()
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
