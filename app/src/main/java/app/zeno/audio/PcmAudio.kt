package app.zeno.audio

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin

/**
 * Audio PCM in memoria: campioni Float interleaved in [-1, 1].
 * [channels] 1 = mono, 2 = stereo (L,R,L,R...).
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
    val durationMs: Long get() = if (sampleRate == 0) 0 else frames * 1000L / sampleRate

    fun toMono(): PcmAudio {
        if (channels == 1) return PcmAudio(sampleRate, 1, samples.copyOf())
        val out = FloatArray(frames)
        for (i in 0 until frames) out[i] = (samples[i * 2] + samples[i * 2 + 1]) * 0.5f
        return PcmAudio(sampleRate, 1, out)
    }

    fun toStereo(): PcmAudio {
        if (channels == 2) return PcmAudio(sampleRate, 2, samples.copyOf())
        val out = FloatArray(frames * 2)
        for (i in 0 until frames) {
            out[i * 2] = samples[i]
            out[i * 2 + 1] = samples[i]
        }
        return PcmAudio(sampleRate, 2, out)
    }

    /** Converte canali e sample rate (resample sinc finestrato, 16 tap). */
    fun converted(targetRate: Int, targetChannels: Int): PcmAudio {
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
        if (targetRate == sampleRate) return PcmAudio(sampleRate, channels, samples.copyOf())
        val ratio = targetRate.toDouble() / sampleRate
        val outFrames = (frames * ratio).toInt().coerceAtLeast(1)
        val out = FloatArray(outFrames * channels)
        // Taglio anti-alias quando si scende di frequenza.
        val cutoff = minOf(1.0, ratio)
        val halfTaps = 8
        for (n in 0 until outFrames) {
            val center = n / ratio
            val base = center.toInt()
            for (c in 0 until channels) {
                var acc = 0.0
                var norm = 0.0
                for (k in -halfTaps + 1..halfTaps) {
                    val idx = base + k
                    if (idx < 0 || idx >= frames) continue
                    val x = center - idx
                    val sinc = if (abs(x) < 1e-9) cutoff
                        else sin(PI * cutoff * x) / (PI * x)
                    // Finestra Blackman.
                    val t = (k + halfTaps).toDouble() / (2 * halfTaps)
                    val w = 0.42 - 0.5 * cos(2 * PI * t) + 0.08 * cos(4 * PI * t)
                    val coeff = sinc * w
                    acc += samples[idx * channels + c] * coeff
                    norm += coeff
                }
                out[n * channels + c] = if (norm != 0.0) (acc / norm).toFloat() else 0f
            }
        }
        return PcmAudio(targetRate, channels, out)
    }

    /** Ritaglia [fromMs, toMs). */
    fun sliceMs(fromMs: Long, toMs: Long = durationMs): PcmAudio {
        val from = (fromMs * sampleRate / 1000).toInt().coerceIn(0, frames)
        val to = (toMs * sampleRate / 1000).toInt().coerceIn(from, frames)
        return PcmAudio(sampleRate, channels, samples.copyOfRange(from * channels, to * channels))
    }

    companion object {
        fun silence(sampleRate: Int, channels: Int, frames: Int) =
            PcmAudio(sampleRate, channels, FloatArray(frames * channels))
    }
}
