package app.zeno.audio

import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.InputStream
import java.io.OutputStream
import kotlin.math.roundToInt

/** Lettura/scrittura WAV PCM 16-bit (scrittura) e 16/24-bit + float32 (lettura). */
object WavIo {

    fun write(file: File, audio: PcmAudio) {
        file.parentFile?.mkdirs()
        FileOutputStream(file).use { write(it, audio) }
    }

    fun write(out: OutputStream, audio: PcmAudio) {
        val dataBytes = audio.samples.size * 2
        val byteRate = audio.sampleRate * audio.channels * 2
        val header = ByteArray(44)
        fun putStr(off: Int, s: String) { for (i in s.indices) header[off + i] = s[i].code.toByte() }
        fun putInt(off: Int, v: Int) {
            header[off] = v.toByte(); header[off + 1] = (v shr 8).toByte()
            header[off + 2] = (v shr 16).toByte(); header[off + 3] = (v shr 24).toByte()
        }
        fun putShort(off: Int, v: Int) {
            header[off] = v.toByte(); header[off + 1] = (v shr 8).toByte()
        }
        putStr(0, "RIFF"); putInt(4, 36 + dataBytes); putStr(8, "WAVE")
        putStr(12, "fmt "); putInt(16, 16); putShort(20, 1) // PCM
        putShort(22, audio.channels); putInt(24, audio.sampleRate)
        putInt(28, byteRate); putShort(32, audio.channels * 2); putShort(34, 16)
        putStr(36, "data"); putInt(40, dataBytes)
        out.write(header)
        val buf = ByteArray(8192)
        var bi = 0
        for (s in audio.samples) {
            val v = (s.coerceIn(-1f, 1f) * 32767f).roundToInt()
            buf[bi++] = v.toByte(); buf[bi++] = (v shr 8).toByte()
            if (bi == buf.size) { out.write(buf); bi = 0 }
        }
        if (bi > 0) out.write(buf, 0, bi)
        out.flush()
    }

    fun read(file: File): PcmAudio = FileInputStream(file).use { read(it) }

    fun read(input: InputStream): PcmAudio {
        val bytes = input.readBytes()
        require(bytes.size >= 44) { "file WAV troppo corto" }
        fun str(off: Int, len: Int) = String(bytes, off, len, Charsets.US_ASCII)
        fun intLE(off: Int) =
            (bytes[off].toInt() and 0xFF) or ((bytes[off + 1].toInt() and 0xFF) shl 8) or
                ((bytes[off + 2].toInt() and 0xFF) shl 16) or ((bytes[off + 3].toInt() and 0xFF) shl 24)
        fun shortLE(off: Int) = (bytes[off].toInt() and 0xFF) or ((bytes[off + 1].toInt() and 0xFF) shl 8)
        require(str(0, 4) == "RIFF" && str(8, 4) == "WAVE") { "non e' un WAV" }

        var format = 1; var channels = 1; var sampleRate = 44100; var bits = 16
        var dataOff = -1; var dataLen = 0
        var pos = 12
        while (pos + 8 <= bytes.size) {
            val id = str(pos, 4); val size = intLE(pos + 4)
            when (id) {
                "fmt " -> {
                    format = shortLE(pos + 8)
                    channels = shortLE(pos + 10)
                    sampleRate = intLE(pos + 12)
                    bits = shortLE(pos + 22)
                }
                "data" -> { dataOff = pos + 8; dataLen = minOf(size, bytes.size - dataOff) }
            }
            if (dataOff >= 0 && format != -1) break
            pos += 8 + size + (size and 1)
        }
        require(dataOff >= 0) { "WAV senza chunk data" }
        require(channels == 1 || channels == 2) { "WAV con $channels canali non supportato" }

        val bytesPerSample = bits / 8
        require(bytesPerSample > 0) { "WAV bits=$bits non supportato" }
        val count = dataLen / bytesPerSample
        val samples = FloatArray(count)
        for (i in 0 until count) {
            val o = dataOff + i * bytesPerSample
            samples[i] = when {
                format == 3 && bits == 32 ->
                    Float.fromBits(intLE(o)).coerceIn(-1f, 1f)
                bits == 16 -> ((bytes[o].toInt() and 0xFF) or (bytes[o + 1].toInt() shl 8)) / 32768f
                bits == 24 -> {
                    val v = (bytes[o].toInt() and 0xFF) or ((bytes[o + 1].toInt() and 0xFF) shl 8) or
                        (bytes[o + 2].toInt() shl 16)
                    v / 8388608f
                }
                bits == 8 -> ((bytes[o].toInt() and 0xFF) - 128) / 128f
                else -> throw IllegalArgumentException("WAV format=$format bits=$bits non supportato")
            }
        }
        return PcmAudio(sampleRate, channels, samples)
    }
}
