package app.zeno.audio

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.tanh

/** Biquad RBJ (Direct Form I), stato per canale. */
internal class Biquad {
    var b0 = 1.0; var b1 = 0.0; var b2 = 0.0; var a1 = 0.0; var a2 = 0.0
    private var x1 = 0.0; private var x2 = 0.0; private var y1 = 0.0; private var y2 = 0.0

    fun setCoeffs(b0: Double, b1: Double, b2: Double, a0: Double, a1: Double, a2: Double) {
        this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0
        this.a1 = a1 / a0; this.a2 = a2 / a0
    }

    fun reset() { x1 = 0.0; x2 = 0.0; y1 = 0.0; y2 = 0.0 }

    fun process(x: Double): Double {
        val y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
        x2 = x1; x1 = x; y2 = y1; y1 = y
        return y
    }
}

internal object BiquadDesign {
    fun highPass(f: Biquad, freq: Double, q: Double, sr: Int) {
        val w = 2 * PI * freq / sr; val alpha = sin(w) / (2 * q); val c = cos(w)
        f.setCoeffs((1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + alpha, -2 * c, 1 - alpha)
    }

    fun lowShelf(f: Biquad, freq: Double, gainDb: Double, sr: Int) {
        val a = 10.0.pow(gainDb / 40); val w = 2 * PI * freq / sr
        val alpha = sin(w) / 2 * kotlin.math.sqrt(2.0); val c = cos(w)
        val s = 2 * kotlin.math.sqrt(a) * alpha
        f.setCoeffs(
            a * ((a + 1) - (a - 1) * c + s), 2 * a * ((a - 1) - (a + 1) * c),
            a * ((a + 1) - (a - 1) * c - s), (a + 1) + (a - 1) * c + s,
            -2 * ((a - 1) + (a + 1) * c), (a + 1) + (a - 1) * c - s,
        )
    }

    fun highShelf(f: Biquad, freq: Double, gainDb: Double, sr: Int) {
        val a = 10.0.pow(gainDb / 40); val w = 2 * PI * freq / sr
        val alpha = sin(w) / 2 * kotlin.math.sqrt(2.0); val c = cos(w)
        val s = 2 * kotlin.math.sqrt(a) * alpha
        f.setCoeffs(
            a * ((a + 1) + (a - 1) * c + s), -2 * a * ((a - 1) + (a + 1) * c),
            a * ((a + 1) + (a - 1) * c - s), (a + 1) - (a - 1) * c + s,
            2 * ((a - 1) - (a + 1) * c), (a + 1) - (a - 1) * c - s,
        )
    }

    fun peaking(f: Biquad, freq: Double, gainDb: Double, q: Double, sr: Int) {
        val a = 10.0.pow(gainDb / 40); val w = 2 * PI * freq / sr
        val alpha = sin(w) / (2 * q); val c = cos(w)
        f.setCoeffs(1 + alpha * a, -2 * c, 1 - alpha * a, 1 + alpha / a, -2 * c, 1 - alpha / a)
    }
}

/**
 * Catena FX stereo streaming (solo voce): gain, passa-alto, EQ 3 bande,
 * compressore linked, echo con feedback filtrato, riverbero Schroeder
 * (4 comb + 2 allpass per canale), gain out, limiter morbido anti-clip.
 * I parametri possono cambiare a ogni blocco senza click di stato
 * (i coefficienti EQ si ricalcolano solo se cambiano).
 * Non thread-safe: un'istanza per flusso.
 */
class FxChain(private val sampleRate: Int = 44100) {

    private val hp = Array(2) { Biquad() }
    private val low = Array(2) { Biquad() }
    private val mid = Array(2) { Biquad() }
    private val high = Array(2) { Biquad() }
    private var lastEqParams: FxParams? = null

    private var compEnv = 0.0
    private var compGainSmooth = 1.0
    private var wasEnabled = true
    // Gain precedente per rampa anti-zipper tra blocchi (NaN = aggancia).
    private var prevInGain = Double.NaN
    private var prevOutGain = Double.NaN

    // Echo: linea di ritardo stereo max 2 s.
    private val echoBuf = Array(2) { FloatArray(sampleRate * 2) }
    private var echoPos = 0
    private val echoLp = DoubleArray(2)

    // Riverbero Schroeder.
    private class Comb(val buf: FloatArray, var feedback: Double, var damp: Double) {
        var pos = 0; var lp = 0.0
        fun process(x: Double): Double {
            val y = buf[pos].toDouble()
            lp = y * (1 - damp) + lp * damp
            buf[pos] = (x + lp * feedback).toFloat()
            pos = (pos + 1) % buf.size
            return y
        }
        fun reset() { buf.fill(0f); lp = 0.0; pos = 0 }
    }

    private class Allpass(val buf: FloatArray, val gain: Double) {
        var pos = 0
        fun process(x: Double): Double {
            val buffered = buf[pos].toDouble()
            val y = -x + buffered
            buf[pos] = (x + buffered * gain).toFloat()
            pos = (pos + 1) % buf.size
            return y
        }
        fun reset() { buf.fill(0f); pos = 0 }
    }

    private val combBase = intArrayOf(1557, 1617, 1491, 1422) // a 44.1 kHz
    private val combs: Array<Array<Comb>> = Array(2) { ch ->
        Array(combBase.size) { i ->
            val len = (combBase[i] * sampleRate / 44100) + ch * 23
            Comb(FloatArray(len.coerceAtLeast(64)), 0.84, 0.2)
        }
    }
    private val allpasses: Array<Array<Allpass>> = Array(2) { ch ->
        arrayOf(
            Allpass(FloatArray((225 * sampleRate / 44100 + ch * 11).coerceAtLeast(32)), 0.5),
            Allpass(FloatArray((556 * sampleRate / 44100 + ch * 17).coerceAtLeast(32)), 0.5),
        )
    }

    fun reset() {
        for (arr in arrayOf(hp, low, mid, high)) arr.forEach { it.reset() }
        compEnv = 0.0; compGainSmooth = 1.0
        prevInGain = Double.NaN; prevOutGain = Double.NaN
        echoBuf.forEach { it.fill(0f) }; echoPos = 0; echoLp.fill(0.0)
        combs.forEach { c -> c.forEach { it.reset() } }
        allpasses.forEach { a -> a.forEach { it.reset() } }
        lastEqParams = null
    }

    /** Processa in-place [frames] frame stereo interleaved in [buf] da [offset]. */
    fun processStereoInPlace(buf: FloatArray, offset: Int, frames: Int, params: FxParams) {
        val p = params.clamped()
        if (!p.enabled) {
            // Bypass: azzera lo stato una volta, altrimenti echo/riverbero
            // restano "congelati" e riappaiono vecchi alla riattivazione.
            if (wasEnabled) { reset(); wasEnabled = false }
            for (i in 0 until frames * 2) {
                val s = buf[offset + i]
                buf[offset + i] = if (s.isFinite()) softLimit(s.toDouble()).toFloat() else 0f
            }
            return
        }
        wasEnabled = true
        updateEqIfNeeded(p)
        val inGain = dbToLin(p.inputGainDb)
        val outGain = dbToLin(p.outputGainDb)
        if (prevInGain.isNaN()) { prevInGain = inGain; prevOutGain = outGain }
        if (p.echoMix <= 0f) echoLp.fill(0.0)
        val makeup = dbToLin(p.compMakeupDb)
        val threshold = dbToLin(p.compThresholdDb)
        val attackCoeff = coeff(p.compAttackMs)
        val releaseCoeff = coeff(p.compReleaseMs)
        val echoDelay = (p.echoTimeMs * sampleRate / 1000f).toInt().coerceIn(1, echoBuf[0].size - 1)
        val reverbFeedback = 0.70 + 0.28 * p.reverbSize
        val reverbDamp = 0.05 + 0.55 * p.reverbDamping
        for (ch in 0..1) for (c in combs[ch]) { c.feedback = reverbFeedback; c.damp = reverbDamp }

        for (n in 0 until frames) {
            val i = offset + n * 2
            // Rampa lineare dei gain sul blocco: slider senza zipper/click.
            val t = (n + 1).toDouble() / frames
            val gIn = prevInGain + (inGain - prevInGain) * t
            val gOut = prevOutGain + (outGain - prevOutGain) * t
            val rawL = buf[i]; val rawR = buf[i + 1]
            var l = (if (rawL.isFinite()) rawL.toDouble() else 0.0) * gIn
            var r = (if (rawR.isFinite()) rawR.toDouble() else 0.0) * gIn
            l = high[0].process(mid[0].process(low[0].process(hp[0].process(l))))
            r = high[1].process(mid[1].process(low[1].process(hp[1].process(r))))

            if (p.compEnabled) {
                val level = maxOf(abs(l), abs(r))
                val c = if (level > compEnv) attackCoeff else releaseCoeff
                compEnv = c * compEnv + (1 - c) * level
                val targetGain = if (compEnv > threshold && compEnv > 1e-9) {
                    val overDb = 20 * kotlin.math.log10(compEnv / threshold)
                    val reductionDb = overDb * (1 - 1.0 / p.compRatio)
                    10.0.pow(-reductionDb / 20)
                } else 1.0
                val gc = if (targetGain < compGainSmooth) attackCoeff else releaseCoeff
                compGainSmooth = gc * compGainSmooth + (1 - gc) * targetGain
                l *= compGainSmooth * makeup
                r *= compGainSmooth * makeup
            } else {
                // Inviluppo sempre aggiornato: alla riattivazione il
                // compressore non parte da un livello vecchio.
                val level = maxOf(abs(l), abs(r))
                val c = if (level > compEnv) attackCoeff else releaseCoeff
                compEnv = c * compEnv + (1 - c) * level
                compGainSmooth = releaseCoeff * compGainSmooth + (1 - releaseCoeff)
            }

            // Echo (ping-pong leggero: il feedback incrocia i canali).
            if (p.echoMix > 0f) {
                val readPos = (echoPos - echoDelay + echoBuf[0].size) % echoBuf[0].size
                val echoL = echoBuf[0][readPos].toDouble()
                val echoR = echoBuf[1][readPos].toDouble()
                echoLp[0] += 0.35 * (echoR - echoLp[0])
                echoLp[1] += 0.35 * (echoL - echoLp[1])
                echoBuf[0][echoPos] = (l + echoLp[0] * p.echoFeedback).toFloat()
                echoBuf[1][echoPos] = (r + echoLp[1] * p.echoFeedback).toFloat()
                l += echoL * p.echoMix
                r += echoR * p.echoMix
            } else {
                echoBuf[0][echoPos] = l.toFloat()
                echoBuf[1][echoPos] = r.toFloat()
            }
            echoPos = (echoPos + 1) % echoBuf[0].size

            // Riverbero SEMPRE processato, anche a mix 0: prima lo stato
            // restava congelato e rialzando il mix usciva la coda vecchia
            // a pieno volume (misurato: silenzio -> RMS 0,62, picco 1,0).
            var wetL = 0.0; var wetR = 0.0
            for (c in combs[0]) wetL += c.process(l)
            for (c in combs[1]) wetR += c.process(r)
            wetL *= 0.25; wetR *= 0.25
            for (a in allpasses[0]) wetL = a.process(wetL)
            for (a in allpasses[1]) wetR = a.process(wetR)
            if (p.reverbMix > 0f) {
                l += wetL * p.reverbMix
                r += wetR * p.reverbMix
            }

            buf[i] = softLimit(l * gOut).toFloat()
            buf[i + 1] = softLimit(r * gOut).toFloat()
        }
        prevInGain = inGain
        prevOutGain = outGain
    }

    private fun updateEqIfNeeded(p: FxParams) {
        val last = lastEqParams
        if (last != null &&
            last.highPassHz == p.highPassHz && last.lowGainDb == p.lowGainDb &&
            last.midGainDb == p.midGainDb && last.midFreqHz == p.midFreqHz &&
            last.highGainDb == p.highGainDb
        ) return
        lastEqParams = p
        for (ch in 0..1) {
            BiquadDesign.highPass(hp[ch], p.highPassHz.toDouble(), 0.707, sampleRate)
            BiquadDesign.lowShelf(low[ch], 200.0, p.lowGainDb.toDouble(), sampleRate)
            BiquadDesign.peaking(mid[ch], p.midFreqHz.toDouble(), p.midGainDb.toDouble(), 1.0, sampleRate)
            BiquadDesign.highShelf(high[ch], 6000.0, p.highGainDb.toDouble(), sampleRate)
        }
    }

    private fun coeff(ms: Float): Double =
        exp(-1.0 / (ms / 1000.0 * sampleRate))

    companion object {
        fun dbToLin(db: Float): Double = 10.0.pow(db / 20.0)

        /** Limiter morbido: lineare fino a 0.89, poi satura dolcemente verso 1. */
        fun softLimit(x: Double): Double {
            val a = abs(x)
            if (a <= 0.89) return x
            val s = if (x < 0) -1.0 else 1.0
            return s * (0.89 + 0.11 * tanh((a - 0.89) / 0.11))
        }
    }
}
