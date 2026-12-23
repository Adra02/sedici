package app.zeno.audio

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.roundToInt
import kotlin.math.sin

/**
 * Audio PCM in memoria: campioni Float interleaved in [-1, 1].
 * [channels] 1 = mono, 2 = stereo (L,R,L,R...).
 * Trattato come IMMUTABILE da tutto il modulo: le conversioni gia' nel
 * formato giusto ritornano `this` senza copia (un brano stereo da 3 minuti
 * sono ~63 MB: copiarlo a ogni passaggio su telefono debole = OOM/jank).
 * Chi crea un PcmAudio non deve mutare [samples] dopo averlo consegnato.
 */
class PcmAudio(
    val sampleRate: Int,
    val channels: Int,
    val samples: FloatArray,
) {
    init {
        require(sampleRate > 0) { "sampleRate non valido" }
        require(channels == 1 || channels == 2) { "solo mono o stereo" }
        require(samples.size % channels == 0) { "campioni non allineati ai canali" }
    }

    val frames: Int get() = samples.size / channels
    val durationMs: Long get() = frames * 1000L / sampleRate

    fun toMono(): PcmAudio {
        if (channels == 1) return this
        val out = FloatArray(frames)
        for (i in 0 until frames) out[i] = (samples[i * 2] + samples[i * 2 + 1]) * 0.5f
        return PcmAudio(sampleRate, 1, out)
    }

    fun toStereo(): PcmAudio {
        if (channels == 2) return this
        val out = FloatArray(frames * 2)
        for (i in 0 until frames) {
            out[i * 2] = samples[i]
            out[i * 2 + 1] = samples[i]
        }
        return PcmAudio(sampleRate, 2, out)
    }

    /** Converte canali e sample rate (resample sinc finestrato, 16 tap). */
    fun converted(targetRate: Int, targetChannels: Int): PcmAudio {
        require(targetRate > 0) { "sampleRate non valido" }
        var a = when (targetChannels) {
            1 -> toMono()
            2 -> toStereo()
            else -> throw IllegalArgumentException("solo mono o stereo")
        }
        if (a.sampleRate != targetRate) a = a.resampled(targetRate)
        return a
    }

    fun resampled(targetRate: Int): PcmAudio {
        require(targetRate > 0)
        if (targetRate == sampleRate || frames == 0) {
            return if (targetRate == sampleRate) this
            else PcmAudio(targetRate, channels, FloatArray(0))
        }
        val ratio = targetRate.toDouble() / sampleRate
        val outFrames = (frames * ratio).roundToInt().coerceAtLeast(1)
        val out = FloatArray(outFrames * channels)
        // Taglio anti-alias quando si scende di frequenza.
        val cutoff = minOf(1.0, ratio)
        val halfTaps = 8
        val taps = halfTaps * 2
        // Finestra Blackman: dipende solo da k, calcolata una volta.
        val window = DoubleArray(taps) { i ->
            val k = i - halfTaps + 1
            val t = (k + halfTaps).toDouble() / (2 * halfTaps)
            0.42 - 0.5 * cos(2 * PI * t) + 0.08 * cos(4 * PI * t)
        }
        // Cache coefficienti per fase frazionaria (1024 fasi): senza, ogni
        // campione stereo ricalcolava 32 sinc+cos — 157 s 48k->44.1 stereo
        // impiegavano ~32 s sulla VM di test, inaccettabile in import.
        // L'ultimo elemento di ogni riga e' la somma (norm) per i bordi.
        val phaseCache = arrayOfNulls<DoubleArray>(PHASES)
        fun coeffsFor(phase: Int): DoubleArray {
            phaseCache[phase]?.let { return it }
            val frac = phase.toDouble() / PHASES
            val row = DoubleArray(taps + 1)
            var norm = 0.0
            for (i in 0 until taps) {
                val k = i - halfTaps + 1
                val x = frac - k
                val sinc = if (abs(x) < 1e-9) cutoff
                    else sin(PI * cutoff * x) / (PI * x)
                row[i] = sinc * window[i]
                norm += row[i]
            }
            row[taps] = norm
            phaseCache[phase] = row
            return row
        }
        for (n in 0 until outFrames) {
            val center = n / ratio
            var base = center.toInt()
            var phase = ((center - base) * PHASES).roundToInt()
            if (phase == PHASES) { phase = 0; base++ }
            val coeff = coeffsFor(phase)
            val interior = base - halfTaps + 1 >= 0 && base + halfTaps < frames
            for (c in 0 until channels) {
                var acc = 0.0
                var norm = coeff[taps]
                if (interior) {
                    var idx = (base - halfTaps + 1) * channels + c
                    for (i in 0 until taps) {
                        acc += samples[idx] * coeff[i]
                        idx += channels
                    }
                } else {
                    // Bordi: rinormalizza sui soli tap presenti (niente
                    // calo di volume sui primi/ultimi campioni).
                    norm = 0.0
                    for (i in 0 until taps) {
                        val src = base + i - halfTaps + 1
                        if (src < 0 || src >= frames) continue
                        acc += samples[src * channels + c] * coeff[i]
                        norm += coeff[i]
                    }
                }
                out[n * channels + c] = if (norm != 0.0) (acc / norm).toFloat() else 0f
            }
        }
        return PcmAudio(targetRate, channels, out)
    }

    /** Ritaglia [fromMs, toMs). */
    fun sliceMs(fromMs: Long, toMs: Long = durationMs): PcmAudio {
        // Clamp in Long prima di toInt: ms enormi overflowavano a negativo.
        val from = (fromMs.coerceIn(0L, durationMs) * sampleRate / 1000)
            .coerceIn(0L, frames.toLong()).toInt()
        val to = (toMs.coerceIn(0L, durationMs) * sampleRate / 1000)
            .coerceIn(from.toLong(), frames.toLong()).toInt()
        return PcmAudio(sampleRate, channels, samples.copyOfRange(from * channels, to * channels))
    }

    companion object {
        private const val PHASES = 1024

        fun silence(sampleRate: Int, channels: Int, frames: Int) =
            PcmAudio(sampleRate, channels, FloatArray(frames * channels))
    }
}
