package app.zeno.audio

import kotlin.math.ln
import kotlin.math.pow
import kotlin.math.sqrt

/** Rilevamento pitch monofonico YIN + quantizzazione su scala. Logica pura. */
object Pitch {

    data class Estimate(val freqHz: Float, val confidence: Float, val rms: Float) {
        // Soglia RMS allineata al gate in detectYin: voce quieta ma pulita
        // (confidenza alta) deve essere intonata, non scartata due volte.
        val voiced: Boolean get() = freqHz > 0f && confidence >= 0.75f && rms >= 0.004f
    }

    val UNVOICED = Estimate(0f, 0f, 0f)

    fun freqToMidi(freqHz: Float): Float =
        (69.0 + 12.0 * (ln(freqHz / 440.0) / ln(2.0))).toFloat()

    fun midiToFreq(midi: Float): Float = (440.0 * 2.0.pow((midi - 69.0) / 12.0)).toFloat()

    /**
     * Nota MIDI (intera) piu' vicina a [midiFloat] appartenente a key+scale.
     * In caso di parita' sceglie la nota piu' bassa.
     */
    fun nearestScaleMidi(midiFloat: Float, key: MusicalKey, scale: Scale): Int {
        val allowed = BooleanArray(12)
        for (iv in scale.intervals) allowed[(key.pitchClass + iv) % 12] = true
        val center = kotlin.math.round(midiFloat).toInt()
        var best = center
        var bestDist = Float.MAX_VALUE
        for (m in center - 12..center + 12) {
            if (!allowed[((m % 12) + 12) % 12]) continue
            val d = kotlin.math.abs(m - midiFloat)
            if (d < bestDist - 1e-6f) {
                bestDist = d
                best = m
            }
        }
        return best
    }

    /**
     * Rapporto di pitch-shift da applicare a [freqHz] secondo i parametri.
     * 1.0 = nessuna correzione. Limitato a +/-4 semitoni per sicurezza.
     */
    fun correctionRatio(freqHz: Float, p: AutoTuneParams): Float {
        if (!p.enabled || !freqHz.isFinite() || freqHz <= 0f) return 1f
        val midi = freqToMidi(freqHz)
        val target = nearestScaleMidi(midi, p.key, p.scale)
        var cents = (target - midi) * 100f
        cents = if (p.hard) {
            cents // aggancio pieno
        } else {
            (cents * p.amount).coerceIn(-70f, 70f) // naturale: mai oltre 70 cent
        }
        if (p.hard) cents *= p.amount.coerceIn(0f, 1f)
        cents = cents.coerceIn(-400f, 400f)
        return 2.0.pow(cents / 1200.0).toFloat()
    }

    /**
     * YIN su [buffer] (mono). Serve una finestra di almeno ~2 periodi della
     * nota piu' bassa: con 2048 campioni a 44.1 kHz copre da ~60 Hz in su.
     * [offset]/[length] selezionano la finestra senza copiarla.
     */
    fun detectYin(
        buffer: FloatArray,
        offset: Int = 0,
        length: Int = buffer.size - offset,
        sampleRate: Int,
        minHz: Float = 60f,
        maxHz: Float = 1000f,
    ): Estimate {
        require(offset >= 0 && length >= 0 && offset + length <= buffer.size) {
            "finestra YIN fuori dal buffer"
        }
        require(sampleRate > 0 && minHz > 0f && maxHz > minHz) { "range YIN non valido" }
        val maxTau = minOf(length / 2, (sampleRate / minHz).toInt())
        val minTau = maxOf(2, (sampleRate / maxHz).toInt())
        if (maxTau <= minTau + 2) return UNVOICED

        // RMS su tutta la finestra: con la sola prima meta' un attacco nella
        // seconda meta' risultava silenzio e perdeva l'aggancio.
        var sumSq = 0.0
        for (i in 0 until length) {
            val s = buffer[offset + i].toDouble()
            if (s.isFinite()) sumSq += s * s
        }
        val rms = sqrt(sumSq / length).toFloat()
        if (rms < 0.004f) return Estimate(0f, 0f, rms)

        // Funzione differenza + media cumulativa normalizzata (CMNDF).
        val cmndf = FloatArray(maxTau + 1)
        cmndf[0] = 1f
        var runningSum = 0.0
        val w = length - maxTau
        for (tau in 1..maxTau) {
            var diff = 0.0
            var i = 0
            while (i < w) {
                val d = (buffer[offset + i] - buffer[offset + i + tau]).toDouble()
                diff += d * d
                i++
            }
            runningSum += diff
            cmndf[tau] = if (runningSum > 0.0) (diff * tau / runningSum).toFloat() else 1f
        }

        // Primo minimo sotto soglia, poi scendi fino al minimo locale.
        val threshold = 0.12f
        var tau = -1
        var t = minTau
        while (t <= maxTau) {
            if (cmndf[t] < threshold) {
                while (t + 1 <= maxTau && cmndf[t + 1] < cmndf[t]) t++
                tau = t
                break
            }
            t++
        }
        if (tau < 0) {
            // Nessun aggancio sicuro: prendi il minimo globale, confidenza bassa.
            var best = Float.MAX_VALUE
            for (i in minTau..maxTau) if (cmndf[i] < best) { best = cmndf[i]; tau = i }
            if (best > 0.35f) {
                // Attacco vocale nella seconda meta' della finestra: la
                // prima meta' (silenzio/consonante) inquina la differenza.
                // Riprova sulla sola seconda meta' (range basso ridotto,
                // ma l'aggancio arriva ~23 ms prima).
                return secondHalf(buffer, offset, length, sampleRate, minHz, maxHz)
                    ?: Estimate(0f, 0f, rms)
            }
        }

        // Interpolazione parabolica per precisione sub-campione.
        var shift = 0f
        if (tau > 0 && tau < maxTau) {
            val a = cmndf[tau - 1]; val b = cmndf[tau]; val c = cmndf[tau + 1]
            val denom = a - 2f * b + c
            // Denominatore quasi zero -> shift assurdo: un minimo locale vero
            // sta entro mezzo campione.
            if (denom != 0f) shift = (0.5f * (a - c) / denom).coerceIn(-0.5f, 0.5f)
        }
        val period = tau + shift
        if (period <= 0f) return Estimate(0f, 0f, rms)
        val freq = sampleRate / period
        val confidence = (1f - cmndf[tau]).coerceIn(0f, 1f)
        val estimate = Estimate(freq, confidence, rms)
        if (!estimate.voiced) {
            secondHalf(buffer, offset, length, sampleRate, minHz, maxHz)
                ?.let { return it }
        }
        return estimate
    }

    private fun secondHalf(
        buffer: FloatArray, offset: Int, length: Int,
        sampleRate: Int, minHz: Float, maxHz: Float,
    ): Estimate? {
        if (length < 1024) return null
        val est = detectYin(
            buffer, offset + length / 2, length / 2, sampleRate, minHz, maxHz,
        )
        return if (est.voiced) est else null
    }
}
