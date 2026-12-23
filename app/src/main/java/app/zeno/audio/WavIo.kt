package app.zeno.audio

import java.io.EOFException
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.InputStream
import java.io.OutputStream
import kotlin.math.roundToInt

/**
 * Lettura/scrittura WAV.
 * Scrittura: PCM 16-bit. Lettura: PCM 8/16/24/32-bit e float32/64,
 * anche WAVE_FORMAT_EXTENSIBLE (export DAW/Windows) e chunk `data`
 * prima di `fmt `. Lettura in streaming a blocchi: prima l'intero file
 * finiva in RAM due volte (byte + Float) — con le tracce float32 stereo
 * da ~3 minuti sono ~70+70 MB, rischio OOM su telefono debole.
 * File malformati: errore pulito, mai loop infiniti su chunk size rotti.
 */
object WavIo {

    fun write(file: File, audio: PcmAudio) {
        file.parentFile?.mkdirs()
        FileOutputStream(file).use { write(it, audio) }
    }

    fun write(out: OutputStream, audio: PcmAudio) {
        val dataBytesLong = audio.samples.size.toLong() * 2
        require(dataBytesLong <= Int.MAX_VALUE - 36L) {
            "WAV oltre 2 GB non supportato: esporta una traccia piu' corta"
        }
        val dataBytes = dataBytesLong.toInt()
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
            // NaN/Inf -> silenzio: roundToInt(NaN) lanciava e l'export moriva.
            val v = ((if (s.isFinite()) s else 0f).coerceIn(-1f, 1f) * 32767f).roundToInt()
            buf[bi++] = v.toByte(); buf[bi++] = (v shr 8).toByte()
            if (bi == buf.size) { out.write(buf); bi = 0 }
        }
        if (bi > 0) out.write(buf, 0, bi)
        out.flush()
    }

    fun read(file: File): PcmAudio = FileInputStream(file).use { read(it) }

    private class Fmt(val format: Int, val channels: Int, val sampleRate: Int, val bits: Int) {
        val bytesPerSample: Int get() = (bits + 7) / 8
        val supported: Boolean get() =
            (format == 1 && bits in intArrayOf(8, 16, 24, 32)) ||
                (format == 3 && (bits == 32 || bits == 64))
    }

    fun read(input: InputStream): PcmAudio {
        val header = ByteArray(12)
        readFully(input, header, 0, 12)
        require(String(header, 0, 4, Charsets.US_ASCII) == "RIFF" &&
            String(header, 8, 4, Charsets.US_ASCII) == "WAVE") { "non e' un WAV" }

        var fmt: Fmt? = null
        var pendingData: ByteArray? = null // data visto prima di fmt (raro)

        while (true) {
            val chunkHeader = ByteArray(8)
            val got = readUpTo(input, chunkHeader, 0, 8)
            if (got == 0) break
            require(got == 8) { "WAV troncato (header chunk incompleto)" }
            val id = String(chunkHeader, 0, 4, Charsets.US_ASCII)
            val sizeUnsigned = intLE(chunkHeader, 4).toLong() and 0xFFFFFFFFL
            // data con size 0xFFFFFFFF = "fino a fine file" (streaming/RF64
            // senza ds64): prima diventava 0 frame in silenzio.
            val size = if (id == "data" && sizeUnsigned == 0xFFFFFFFFL) -1L else sizeUnsigned
            require(size == -1L || size <= Int.MAX_VALUE) { "chunk WAV $id troppo grande" }

            when (id) {
                "fmt " -> {
                    require(size in 16..4096) { "chunk fmt WAV non valido (size=$size)" }
                    val body = ByteArray(size.toInt())
                    readFully(input, body, 0, body.size)
                    fmt = parseFmt(body)
                    if (size % 2L == 1L) skipFully(input, 1)
                    val pending = pendingData
                    if (pending != null) return decodeBytes(pending, fmt)
                }
                "data" -> {
                    val f = fmt
                    if (f != null) {
                        return if (size >= 0) decodeStream(input, size, f)
                        else decodeBytes(input.readBytes(), f)
                    }
                    // fmt non ancora visto: tieni i byte e continua a cercare.
                    pendingData = if (size >= 0) {
                        val body = ByteArray(size.toInt())
                        readFully(input, body, 0, body.size)
                        if (size % 2L == 1L) skipFully(input, 1)
                        body
                    } else input.readBytes()
                    if (size < 0) break
                }
                else -> {
                    require(size >= 0) { "chunk WAV $id con size non valida" }
                    skipFully(input, size + (size and 1L))
                }
            }
        }
        val f = fmt ?: throw IllegalArgumentException("WAV senza chunk fmt")
        val pending = pendingData ?: throw IllegalArgumentException("WAV senza chunk data")
        return decodeBytes(pending, f)
    }

    private fun parseFmt(body: ByteArray): Fmt {
        var format = shortLE(body, 0)
        val channels = shortLE(body, 2)
        val sampleRate = intLE(body, 4)
        var bits = shortLE(body, 14)
        if (format == 0xFFFE && body.size >= 40) {
            // WAVE_FORMAT_EXTENSIBLE: il vero formato e' nel SubFormat GUID
            // (primi 2 byte a offset 24: 1=PCM, 3=float), valid bits a 18.
            format = shortLE(body, 24)
            val validBits = shortLE(body, 18)
            if (validBits > 0) bits = validBits
            // bits resta la dimensione del contenitore per il passo campione:
            // se validBits < bits (es. 20 in 24) il passo e' quello pieno.
            val containerBits = shortLE(body, 14)
            if (containerBits > bits) bits = containerBits
        }
        require(channels == 1 || channels == 2) { "WAV con $channels canali non supportato" }
        require(sampleRate in 4000..384000) { "WAV sampleRate=$sampleRate non supportato" }
        val f = Fmt(format, channels, sampleRate, bits)
        require(f.supported) { "WAV format=$format bits=$bits non supportato" }
        return f
    }

    private fun decodeBytes(bytes: ByteArray, f: Fmt): PcmAudio {
        val frameBytes = f.bytesPerSample * f.channels
        val frames = bytes.size / frameBytes
        val samples = FloatArray(frames * f.channels)
        for (i in samples.indices) {
            samples[i] = sampleAt(bytes, i * f.bytesPerSample, f)
        }
        return PcmAudio(f.sampleRate, f.channels, samples)
    }

    /** Decode streaming: mai l'intero file in RAM come byte[]. */
    private fun decodeStream(input: InputStream, dataBytes: Long, f: Fmt): PcmAudio {
        val frameBytes = f.bytesPerSample * f.channels
        val framesLong = dataBytes / frameBytes
        require(framesLong <= Int.MAX_VALUE / f.channels) { "WAV troppo lungo" }
        val samples = FloatArray(framesLong.toInt() * f.channels)
        val block = ByteArray(64 * 1024 / frameBytes * frameBytes)
        var remaining = framesLong * frameBytes
        var samplePos = 0
        while (remaining > 0) {
            val want = minOf(block.size.toLong(), remaining).toInt()
            readFully(input, block, 0, want)
            val count = want / f.bytesPerSample
            for (i in 0 until count) {
                samples[samplePos++] = sampleAt(block, i * f.bytesPerSample, f)
            }
            remaining -= want
        }
        return PcmAudio(f.sampleRate, f.channels, samples)
    }

    private fun sampleAt(bytes: ByteArray, o: Int, f: Fmt): Float {
        val v = when {
            f.format == 3 && f.bits == 32 -> Float.fromBits(intLE(bytes, o))
            f.format == 3 && f.bits == 64 -> {
                var bits = 0L
                for (k in 7 downTo 0) bits = (bits shl 8) or (bytes[o + k].toLong() and 0xFF)
                Double.fromBits(bits).toFloat()
            }
            f.bits == 16 ->
                ((bytes[o].toInt() and 0xFF) or (bytes[o + 1].toInt() shl 8)) / 32768f
            f.bits == 24 -> {
                val x = (bytes[o].toInt() and 0xFF) or ((bytes[o + 1].toInt() and 0xFF) shl 8) or
                    (bytes[o + 2].toInt() shl 16)
                x / 8388608f
            }
            f.bits == 32 -> intLE(bytes, o) / 2147483648f
            f.bits == 8 -> ((bytes[o].toInt() and 0xFF) - 128) / 128f
            else -> throw IllegalArgumentException("WAV format=${f.format} bits=${f.bits} non supportato")
        }
        return if (v.isFinite()) v.coerceIn(-1f, 1f) else 0f
    }

    private fun intLE(b: ByteArray, off: Int): Int =
        (b[off].toInt() and 0xFF) or ((b[off + 1].toInt() and 0xFF) shl 8) or
            ((b[off + 2].toInt() and 0xFF) shl 16) or ((b[off + 3].toInt() and 0xFF) shl 24)

    private fun shortLE(b: ByteArray, off: Int): Int =
        (b[off].toInt() and 0xFF) or ((b[off + 1].toInt() and 0xFF) shl 8)

    private fun readFully(input: InputStream, buf: ByteArray, off: Int, len: Int) {
        var done = 0
        while (done < len) {
            val n = input.read(buf, off + done, len - done)
            if (n < 0) throw EOFException("WAV troncato")
            done += n
        }
    }

    private fun readUpTo(input: InputStream, buf: ByteArray, off: Int, len: Int): Int {
        var done = 0
        while (done < len) {
            val n = input.read(buf, off + done, len - done)
            if (n < 0) break
            done += n
        }
        return done
    }

    private fun skipFully(input: InputStream, bytes: Long) {
        var remaining = bytes
        val scratch = ByteArray(8192)
        while (remaining > 0) {
            val skipped = input.skip(remaining)
            if (skipped > 0) {
                remaining -= skipped
            } else {
                val n = input.read(scratch, 0, minOf(scratch.size.toLong(), remaining).toInt())
                if (n < 0) throw EOFException("WAV troncato")
                remaining -= n
            }
        }
    }
}
