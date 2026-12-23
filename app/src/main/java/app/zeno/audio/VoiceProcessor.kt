package app.zeno.audio

/**
 * Voce mono -> Auto-Tune -> FX stereo. Streaming a blocchi, parametri
 * passati a ogni blocco (aggiornabili mentre suona senza riavviare nulla).
 * Non thread-safe: un'istanza per flusso.
 */
class VoiceProcessor(val sampleRate: Int = 44100) {

    private val autoTune = AutoTune(sampleRate)
    private val fx = FxChain(sampleRate)
    private var monoScratch = FloatArray(4096)

    /** Ritardo introdotto dall'Auto-Tune, in campioni. */
    val latencySamples: Int get() = AutoTune.LATENCY_SAMPLES

    /** Ultima frequenza rilevata sulla voce (0 = non intonato). */
    val lastFreqHz: Float get() = autoTune.lastFreqHz

    fun reset() {
        autoTune.reset()
        fx.reset()
    }

    /**
     * Processa [frames] campioni mono da [voiceMono] e scrive [frames] frame
     * stereo interleaved in [outStereo] da [outOffset].
     */
    fun processBlock(
        voiceMono: FloatArray, voiceOffset: Int, frames: Int,
        outStereo: FloatArray, outOffset: Int,
        autoTuneParams: AutoTuneParams, fxParams: FxParams,
    ) {
        require(frames >= 0 && voiceOffset >= 0 && voiceOffset + frames <= voiceMono.size &&
            outOffset >= 0 && outOffset + frames * 2 <= outStereo.size) {
            "blocco VoiceProcessor fuori dai buffer"
        }
        if (monoScratch.size < frames) monoScratch = FloatArray(frames)
        autoTune.process(voiceMono, voiceOffset, frames, monoScratch, 0, autoTuneParams)
        for (i in 0 until frames) {
            outStereo[outOffset + i * 2] = monoScratch[i]
            outStereo[outOffset + i * 2 + 1] = monoScratch[i]
        }
        fx.processStereoInPlace(outStereo, outOffset, frames, fxParams)
    }

    /**
     * Processa un'intera voce offline, compensando la latenza Auto-Tune
     * (l'uscita resta allineata all'ingresso) e aggiungendo [tailSeconds]
     * di coda per echo/riverbero. Ritorna stereo.
     */
    fun processAll(
        voice: PcmAudio,
        autoTuneParams: AutoTuneParams,
        fxParams: FxParams,
        tailSeconds: Float = 1.5f,
    ): PcmAudio {
        val mono = voice.converted(sampleRate, 1)
        // Voce vuota = uscita vuota: prima uscivano 1,5 s di coda silenzio
        // che allungavano anche l'export del solo beat.
        if (mono.frames == 0) return PcmAudio(sampleRate, 2, FloatArray(0))
        val tailFrames = (tailSeconds.finiteOr(0f) * sampleRate).toInt().coerceAtLeast(0)
        val totalIn = mono.frames + latencySamples + tailFrames
        val out = FloatArray(totalIn * 2)
        reset()
        val block = 512
        val inBuf = FloatArray(block)
        var pos = 0
        while (pos < totalIn) {
            val n = minOf(block, totalIn - pos)
            inBuf.fill(0f)
            if (pos < mono.frames) {
                val copy = minOf(n, mono.frames - pos)
                System.arraycopy(mono.samples, pos, inBuf, 0, copy)
            }
            processBlock(inBuf, 0, n, out, pos * 2, autoTuneParams, fxParams)
            pos += n
        }
        // Scarta i primi latencySamples (ritardo Auto-Tune): allineamento ok.
        val aligned = out.copyOfRange(latencySamples * 2, out.size)
        return PcmAudio(sampleRate, 2, aligned)
    }
}
