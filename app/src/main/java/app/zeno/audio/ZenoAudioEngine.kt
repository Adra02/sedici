package app.zeno.audio

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.os.Build
import java.io.File
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

/**
 * Motore ZENO: playback AudioTrack con beat e voce separati.
 *
 * - Beat: mai processato (solo gain), sommato com'e'.
 * - Voce: Auto-Tune + FX in tempo reale a blocchi di 512 frame (~12 ms);
 *   i parametri si aggiornano atomicamente mentre suona con
 *   [updateAutoTune]/[updateFx] e valgono dal blocco successivo.
 * - Play/pausa immediati (AudioTrack.play/pause, posizione conservata).
 * - La latenza Auto-Tune (~35 ms) e' compensata leggendo la voce in
 *   anticipo con pre-roll a ogni seek: voce e beat restano allineati.
 *
 * Tutti i metodi pubblici sono chiamabili da qualsiasi thread.
 * [onEnded] viene chiamato dal thread audio: aggiorna la UI con post.
 */
class ZenoAudioEngine(val sampleRate: Int = 44100) {

    companion object {
        private const val BLOCK_FRAMES = 512
        private const val PREROLL_FRAMES = 8192
    }

    private val autoTuneParams = AtomicReference(AutoTuneParams())
    private val fxParams = AtomicReference(FxParams())

    @Volatile private var beat: PcmAudio? = null   // stereo, sampleRate motore
    @Volatile private var voice: PcmAudio? = null  // mono, sampleRate motore

    /** Gain lineari 0..1.5 (NaN/Inf scartati). Beat intoccato a 1.0. */
    @Volatile var beatGain: Float = 1f
        set(value) { field = value.finiteOr(1f).coerceIn(0f, 1.5f) }
    @Volatile var voiceGain: Float = 1f
        set(value) { field = value.finiteOr(1f).coerceIn(0f, 1.5f) }

    /** Se true il beat gira in loop e la riproduzione non finisce da sola. */
    @Volatile var loopBeat: Boolean = false

    /** Silenzia la voce in playback (usato durante la registrazione). */
    @Volatile var voiceMuted: Boolean = false

    /** Chiamato a fine brano (thread audio). */
    @Volatile var onEnded: (() -> Unit)? = null

    private val processor = VoiceProcessor(sampleRate)
    private val transportLock = Any()
    private var track: AudioTrack? = null
    private var writer: Thread? = null
    @Volatile private var running = false
    @Volatile private var playing = false
    @Volatile private var seekDirty = true
    private val framesRendered = AtomicLong(0)
    // Generazione seek: senza, il writer che stava renderizzando un blocco
    // sovrascriveva framesRendered dopo un seek e la posizione tornava
    // indietro (seek durante il play perso a intermittenza).
    private val seekGen = AtomicLong(0)
    private var voiceReadPos = 0L // solo thread writer

    val isPlaying: Boolean get() = playing

    /** Frequenza voce rilevata ora (0 = non intonato). Per mostrare la nota. */
    val currentVoiceFreqHz: Float get() = processor.lastFreqHz

    val durationMs: Long
        get() {
            val b = beat?.durationMs ?: 0
            val v = voice?.durationMs ?: 0
            return maxOf(b, v)
        }

    val positionMs: Long get() = framesRendered.get() * 1000 / sampleRate

    // ---- Sorgenti ----

    fun setBeat(audio: PcmAudio?) {
        beat = audio?.converted(sampleRate, 2)
    }

    fun setVoice(audio: PcmAudio?) {
        voice = audio?.converted(sampleRate, 1)
        seekDirty = true
    }

    fun hasBeat(): Boolean = beat != null
    fun hasVoice(): Boolean = voice != null

    // ---- Parametri live (atomici) ----

    fun updateAutoTune(params: AutoTuneParams) = autoTuneParams.set(params.clamped())
    fun currentAutoTune(): AutoTuneParams = autoTuneParams.get()
    fun updateFx(params: FxParams) = fxParams.set(params.clamped())
    fun currentFx(): FxParams = fxParams.get()

    // ---- Trasporto ----

    fun play() {
        synchronized(transportLock) {
            ensureTrackAndWriter()
            if (!loopBeat && durationMs > 0 && positionMs >= durationMs) seekToMsLocked(0)
            playing = true
            track?.play()
        }
    }

    /** Pausa immediata, posizione conservata. */
    fun pause() {
        synchronized(transportLock) {
            playing = false
            runCatching { track?.pause() }
        }
    }

    fun togglePlayPause() = if (playing) pause() else play()

    fun stop() {
        pause()
        seekToMs(0)
    }

    fun seekToMs(ms: Long) {
        synchronized(transportLock) { seekToMsLocked(ms) }
    }

    private fun seekToMsLocked(ms: Long) {
        // Clamp alla durata (o a 0 senza sorgenti): niente posizioni oltre
        // fine che fanno scattare onEnded a vuoto. In loop il beat puo'
        // andare oltre la sua durata, ma non oltre la voce piu' lunga.
        val maxMs = durationMs
        val targetMs = if (maxMs > 0) ms.coerceIn(0, maxMs) else 0L
        val target = targetMs * sampleRate / 1000
        val wasPlaying = playing
        if (wasPlaying) runCatching { track?.pause() }
        runCatching { track?.flush() }
        seekGen.incrementAndGet()
        framesRendered.set(target)
        seekDirty = true
        if (wasPlaying) runCatching { track?.play() }
    }

    fun release() {
        synchronized(transportLock) {
            playing = false
            running = false
            runCatching { track?.pause(); track?.flush(); track?.stop() }
            val w = writer
            if (w != null && w !== Thread.currentThread()) w.join(2000)
            runCatching { track?.release() }
            track = null
            // Se il writer e' ancora vivo (write bloccata) non perderne il
            // riferimento: ensureTrackAndWriter lo riusa invece di crearne
            // un secondo che scrive in parallelo sullo stesso motore.
            if (w?.isAlive != true) writer = null
        }
    }

    // ---- Registrazione sopra il beat ----

    /**
     * Parte dal beat (da 0, voce mutata) e registra. Serve RECORD_AUDIO.
     * [trimMs] in [stopTake] compensa la latenza del dispositivo.
     */
    fun startTake(recorder: VoiceRecorder, onLevel: ((Float) -> Unit)? = null) {
        voiceMuted = true
        seekToMs(0)
        try {
            recorder.start(onLevel)
        } catch (e: Exception) {
            voiceMuted = false // niente voce mutata per sempre se il mic fallisce
            throw e
        }
        play()
    }

    /** Ferma beat+registrazione, imposta la voce registrata e la ritorna. */
    fun stopTake(recorder: VoiceRecorder, trimMs: Long = 0): PcmAudio {
        pause()
        val recorded = try {
            recorder.stop()
        } finally {
            voiceMuted = false
        }
        val trimmed = if (trimMs > 0) recorded.sliceMs(trimMs) else recorded
        setVoice(trimmed)
        seekToMs(0)
        return trimmed
    }

    // ---- Export offline ----

    /**
     * Mix offline: beat intoccato (solo [beatGain]) + voce processata con
     * i parametri correnti + coda echo/riverbero. Clamp solo sopra 0 dBFS.
     * Bloccante: chiamare fuori dal thread UI.
     */
    fun renderMixOffline(tailSeconds: Float = 1.5f): PcmAudio {
        val b = beat
        val v = voice
        val processedVoice = v?.let {
            VoiceProcessor(sampleRate).processAll(
                it, autoTuneParams.get(), fxParams.get(), tailSeconds,
            )
        }
        val frames = maxOf(b?.frames ?: 0, processedVoice?.frames ?: 0)
        val out = FloatArray(frames * 2)
        if (b != null) {
            val g = beatGain
            for (i in b.samples.indices) out[i] += b.samples[i] * g
        }
        if (processedVoice != null) {
            val g = voiceGain
            for (i in processedVoice.samples.indices) out[i] += processedVoice.samples[i] * g
        }
        for (i in out.indices) out[i] = if (out[i].isFinite()) out[i].coerceIn(-1f, 1f) else 0f
        return PcmAudio(sampleRate, 2, out)
    }

    /** Export WAV 16-bit del mix. Bloccante: fuori dal thread UI. */
    fun exportWav(file: File, tailSeconds: Float = 1.5f): File {
        WavIo.write(file, renderMixOffline(tailSeconds))
        return file
    }

    // ---- Interno ----

    private fun ensureTrackAndWriter() {
        if (track == null) {
            val minBuf = AudioTrack.getMinBufferSize(
                sampleRate, AudioFormat.CHANNEL_OUT_STEREO, AudioFormat.ENCODING_PCM_FLOAT,
            )
            val builder = AudioTrack.Builder()
                .setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                        .build(),
                )
                .setAudioFormat(
                    AudioFormat.Builder()
                        .setSampleRate(sampleRate)
                        .setChannelMask(AudioFormat.CHANNEL_OUT_STEREO)
                        .setEncoding(AudioFormat.ENCODING_PCM_FLOAT)
                        .build(),
                )
                .setBufferSizeInBytes(maxOf(minBuf, BLOCK_FRAMES * 2 * 4 * 4))
                .setTransferMode(AudioTrack.MODE_STREAM)
            if (Build.VERSION.SDK_INT >= 26) {
                builder.setPerformanceMode(AudioTrack.PERFORMANCE_MODE_LOW_LATENCY)
            }
            val built = builder.build()
            check(built.state == AudioTrack.STATE_INITIALIZED) {
                runCatching { built.release() }
                "AudioTrack non inizializzata"
            }
            track = built
        }
        if (writer?.isAlive != true) {
            running = true
            writer = Thread({ writerLoop() }, "zeno-audio").apply {
                isDaemon = true
                priority = Thread.MAX_PRIORITY - 1
                start()
            }
        } else {
            running = true // writer sopravvissuto a release(): riusalo
        }
    }

    private fun writerLoop() {
        val mix = FloatArray(BLOCK_FRAMES * 2)
        val voiceBlock = FloatArray(BLOCK_FRAMES)
        val voiceOut = FloatArray(BLOCK_FRAMES * 2)
        while (running) {
            if (!playing) {
                try { Thread.sleep(5) } catch (_: InterruptedException) { }
                continue
            }
            val gen = seekGen.get()
            val pos = framesRendered.get()
            val totalFrames = maxOf(beat?.frames ?: 0, voice?.frames ?: 0).toLong()
            if (!loopBeat && totalFrames > 0 && pos >= totalFrames) {
                playing = false
                runCatching { track?.pause() }
                runCatching { onEnded?.invoke() }
                continue
            }
            if (seekDirty) {
                preroll(pos)
                if (seekGen.get() != gen) continue // seek nel preroll: rifallo
                seekDirty = false
            }
            renderBlock(pos, mix, voiceBlock, voiceOut)
            // Seek durante il render: scarta il blocco vecchio invece di
            // scriverlo e sovrascrivere la nuova posizione.
            if (seekGen.get() != gen) continue
            framesRendered.set(pos + BLOCK_FRAMES)
            // WRITE_BLOCKING: detta il ritmo, niente busy-wait.
            val written = try {
                track?.write(mix, 0, mix.size, AudioTrack.WRITE_BLOCKING) ?: -1
            } catch (e: Exception) {
                -1
            }
            if (written < 0) {
                // Track in errore/rilasciata: niente spin a piena CPU con
                // posizione che corre a fine brano in un istante.
                try { Thread.sleep(10) } catch (_: InterruptedException) { }
            }
        }
    }

    /** Pre-carica il processore voce prima di [pos] per allineare la latenza. */
    private fun preroll(pos: Long) {
        processor.reset()
        val target = pos + processor.latencySamples
        var p = maxOf(0L, target - PREROLL_FRAMES)
        val discard = FloatArray(BLOCK_FRAMES * 2)
        val inBuf = FloatArray(BLOCK_FRAMES)
        val v = voice
        while (p < target) {
            val n = minOf(BLOCK_FRAMES.toLong(), target - p).toInt()
            inBuf.fill(0f)
            if (v != null && p < v.frames) {
                val copy = minOf(n.toLong(), v.frames - p).toInt()
                System.arraycopy(v.samples, p.toInt(), inBuf, 0, copy)
            }
            processor.processBlock(
                inBuf, 0, n, discard, 0, autoTuneParams.get(), fxParams.get(),
            )
            p += n
        }
        voiceReadPos = target
    }

    private fun renderBlock(
        pos: Long,
        mix: FloatArray,
        voiceBlock: FloatArray,
        voiceOut: FloatArray,
    ) {
        mix.fill(0f)
        val b = beat
        if (b != null && b.frames > 0) {
            val g = beatGain
            for (n in 0 until BLOCK_FRAMES) {
                val framePos = pos + n
                val idx = if (loopBeat) (framePos % b.frames).toInt()
                    else if (framePos < b.frames) framePos.toInt() else -1
                if (idx >= 0) {
                    mix[n * 2] += b.samples[idx * 2] * g
                    mix[n * 2 + 1] += b.samples[idx * 2 + 1] * g
                }
            }
        }
        val v = voice
        voiceBlock.fill(0f)
        if (v != null && voiceReadPos < v.frames) {
            val copy = minOf(BLOCK_FRAMES.toLong(), v.frames - voiceReadPos).toInt()
            if (copy > 0) System.arraycopy(v.samples, voiceReadPos.toInt(), voiceBlock, 0, copy)
        }
        voiceReadPos += BLOCK_FRAMES
        processor.processBlock(
            voiceBlock, 0, BLOCK_FRAMES, voiceOut, 0,
            autoTuneParams.get(), fxParams.get(),
        )
        if (!voiceMuted) {
            val g = voiceGain
            for (i in mix.indices) mix[i] += voiceOut[i] * g
        }
        for (i in mix.indices) mix[i] = if (mix[i].isFinite()) mix[i].coerceIn(-1f, 1f) else 0f
    }
}
