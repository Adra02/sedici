package app.zeno.audio

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.ln

/**
 * Auto-Tune streaming solo voce: pitch detect YIN ogni 256 campioni +
 * pitch-shift PSOLA (grani Hann lunghi 2 periodi, agganciati al picco
 * glottale, riposizionati al periodo corretto). Uscita della stessa
 * lunghezza dell'ingresso, ritardata di [LATENCY_SAMPLES] (~46 ms a
 * 44.1 kHz): chi chiama compensa leggendo la voce in anticipo
 * (lo fa gia' ZenoAudioEngine). Le formanti restano quelle della voce.
 * Non thread-safe: un'istanza per flusso, chiamate dallo stesso thread.
 */
class AutoTune(private val sampleRate: Int = 44100) {

    companion object {
        const val GRAIN = 1024
        const val HOP = 256
        const val ANALYSIS = 2048
        const val LATENCY_SAMPLES = 2048
        private const val RING = 32768
        private const val MASK = RING - 1
    }

    private val inRing = FloatArray(RING)
    private val olaRing = FloatArray(RING)
    private val winRing = FloatArray(RING)
    private val analysisBuf = FloatArray(ANALYSIS)

    private var inputEnd = 0L      // prossimo campione da scrivere in ingresso
    private var outputPos = 0L     // prossimo campione da produrre
    private var nextGrainCenter = 0.0 // centro (timeline uscita) del prossimo grano PSOLA
    private var currentPeriod = 0.0   // periodo rilevato in campioni, 0 = non intonato
    private var nextAnalysis = 0L
    private var logRatio = 0.0     // rapporto corrente (dominio log)
    private var targetLogRatio = 0.0

    /** Ultima frequenza rilevata (0 = non intonato/silenzio). Per UI/debug. */
    @Volatile var lastFreqHz: Float = 0f
        private set

    fun reset() {
        inRing.fill(0f); olaRing.fill(0f); winRing.fill(0f)
        inputEnd = 0; outputPos = 0; nextGrainCenter = 0.0; nextAnalysis = 0; currentPeriod = 0.0
        logRatio = 0.0; targetLogRatio = 0.0; lastFreqHz = 0f
    }

    /** Processa [length] campioni mono da [input] in [out]. Stessa lunghezza. */
    fun process(
        input: FloatArray, inputOffset: Int, length: Int,
        out: FloatArray, outOffset: Int,
        params: AutoTuneParams,
    ) {
        val p = params.clamped()
        for (i in 0 until length) {
            inRing[((inputEnd + i) and MASK.toLong()).toInt()] = input[inputOffset + i]
        }
        inputEnd += length

        // Analisi pitch a hop fissi sull'ultima finestra disponibile.
        while (nextAnalysis + HOP <= inputEnd) {
            nextAnalysis += HOP
            analyze(p)
            val retuneEff = if (p.hard) minOf(p.retuneMs, 8f) else maxOf(p.retuneMs, 5f)
            val hopMs = HOP * 1000.0 / sampleRate
            val coeff = if (retuneEff <= 1f) 1.0 else 1.0 - exp(-hopMs / retuneEff)
            logRatio += (targetLogRatio - logRatio) * coeff
        }

        // Sintesi PSOLA: grani finche' coprono l'uscita da produrre.
        while (true) {
            val voiced = currentPeriod > 0.0
            val period = if (voiced) currentPeriod else GRAIN / 2.0
            if (nextGrainCenter - period > inputEnd) break
            synthesizeGrain(nextGrainCenter, period, voiced)
            val ratio = exp(logRatio)
            nextGrainCenter += if (voiced) period / ratio else HOP.toDouble()
        }

        for (i in 0 until length) {
            val idx = (outputPos and MASK.toLong()).toInt()
            val w = winRing[idx]
            out[outOffset + i] = if (w > 1e-4f) olaRing[idx] / w else 0f
            olaRing[idx] = 0f
            winRing[idx] = 0f
            outputPos++
        }
    }

    fun process(input: FloatArray, params: AutoTuneParams): FloatArray {
        val out = FloatArray(input.size)
        process(input, 0, input.size, out, 0, params)
        return out
    }

    private fun analyze(p: AutoTuneParams) {
        if (!p.enabled || inputEnd < ANALYSIS) {
            targetLogRatio = 0.0
            currentPeriod = 0.0
            if (!p.enabled) lastFreqHz = 0f
            return
        }
        val start = inputEnd - ANALYSIS
        for (i in 0 until ANALYSIS) {
            analysisBuf[i] = inRing[((start + i) and MASK.toLong()).toInt()]
        }
        val est = Pitch.detectYin(analysisBuf, 0, ANALYSIS, sampleRate)
        if (est.voiced) {
            lastFreqHz = est.freqHz
            val period = sampleRate.toDouble() / est.freqHz
            currentPeriod = if (currentPeriod > 0.0)
                currentPeriod * 0.6 + period * 0.4 else period
            targetLogRatio = ln(Pitch.correctionRatio(est.freqHz, p).toDouble())
        } else {
            lastFreqHz = 0f
            currentPeriod = 0.0
            targetLogRatio = 0.0 // consonanti/silenzio: nessuna correzione
        }
    }

    private fun synthesizeGrain(centerOut: Double, period: Double, voiced: Boolean) {
        val halfLen = period.toInt().coerceIn(32, 1024) // grano lungo 2 periodi
        var centerIn = (centerOut - LATENCY_SAMPLES).toLong()
        if (voiced) centerIn = snapToPeak(centerIn, halfLen / 2)
        val len = halfLen * 2
        for (i in 0 until len) {
            val w = (0.5 - 0.5 * cos(2.0 * PI * i / (len - 1))).toFloat()
            if (w < 1e-4f) continue
            val inPos = centerIn - halfLen + i
            val s = if (inPos in 0 until inputEnd)
                inRing[(inPos and MASK.toLong()).toInt()] else 0f
            val outPos = centerOut.toLong() - halfLen + i
            if (outPos < 0) continue
            val idx = (outPos and MASK.toLong()).toInt()
            olaRing[idx] += s * w
            winRing[idx] += w
        }
    }

    /** Aggancia il centro del grano al picco piu' vicino (fase glottale). */
    private fun snapToPeak(center: Long, radius: Int): Long {
        var best = center
        var bestVal = Float.NEGATIVE_INFINITY
        var p = center - radius
        val end = center + radius
        while (p <= end) {
            if (p in 0 until inputEnd) {
                val v = inRing[(p and MASK.toLong()).toInt()]
                if (v > bestVal) { bestVal = v; best = p }
            }
            p++
        }
        return best
    }
}
