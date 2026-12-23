package app.zeno.audio

import android.content.Context
import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.net.Uri
import java.io.File
import java.io.FileDescriptor
import java.io.PushbackInputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * Decode di file audio (mp3, m4a/aac, ogg, flac, wav...) a PCM Float
 * via MediaExtractor + MediaCodec. Chiamate BLOCCANTI: usarle fuori dal
 * thread UI (thread proprio o executor).
 * I WAV (anche float32/24-bit/extensible, frequenti come beat e stem)
 * passano da [WavIo] riconosciuti dai magic byte, non dall'estensione:
 * da Uri l'estensione non c'e' e MediaCodec su float WAV e' inaffidabile.
 */
object AudioDecoder {

    fun decodeFile(file: File): PcmAudio {
        if (isWav(file)) {
            try {
                return WavIo.read(file)
            } catch (e: Exception) {
                // WAV con >2 canali o variante strana: prova MediaCodec.
                // (Error, es. OOM, NON va catturato e ritentato.)
            }
        }
        val extractor = MediaExtractor()
        try {
            extractor.setDataSource(file.absolutePath)
            return decode(extractor)
        } finally {
            extractor.release()
        }
    }

    fun decodeUri(context: Context, uri: Uri): PcmAudio {
        // Sniff RIFF/WAVE sullo stream, poi decode diretto se e' WAV.
        try {
            context.contentResolver.openInputStream(uri)?.use { raw ->
                val push = PushbackInputStream(raw, 12)
                val magic = ByteArray(12)
                var got = 0
                while (got < 12) {
                    val n = push.read(magic, got, 12 - got)
                    if (n < 0) break
                    got += n
                }
                if (got == 12 &&
                    String(magic, 0, 4, Charsets.US_ASCII) == "RIFF" &&
                    String(magic, 8, 4, Charsets.US_ASCII) == "WAVE"
                ) {
                    push.unread(magic)
                    try {
                        return WavIo.read(push)
                    } catch (e: Exception) {
                        // Ripiego su MediaCodec qui sotto.
                    }
                }
            }
        } catch (e: Exception) {
            // Stream non apribile per lo sniff: MediaExtractor puo' riuscirci.
        }
        val extractor = MediaExtractor()
        try {
            extractor.setDataSource(context, uri, null)
            return decode(extractor)
        } finally {
            extractor.release()
        }
    }

    fun decodeFd(fd: FileDescriptor): PcmAudio {
        val extractor = MediaExtractor()
        try {
            extractor.setDataSource(fd)
            return decode(extractor)
        } finally {
            extractor.release()
        }
    }

    private fun isWav(file: File): Boolean = try {
        file.inputStream().use { input ->
            val magic = ByteArray(12)
            var got = 0
            while (got < 12) {
                val n = input.read(magic, got, 12 - got)
                if (n < 0) break
                got += n
            }
            got == 12 &&
                String(magic, 0, 4, Charsets.US_ASCII) == "RIFF" &&
                String(magic, 8, 4, Charsets.US_ASCII) == "WAVE"
        }
    } catch (e: Exception) {
        false
    }

    private fun decode(extractor: MediaExtractor): PcmAudio {
        var track = -1
        var format: MediaFormat? = null
        for (i in 0 until extractor.trackCount) {
            val f = extractor.getTrackFormat(i)
            val mime = f.getString(MediaFormat.KEY_MIME) ?: continue
            if (mime.startsWith("audio/")) { track = i; format = f; break }
        }
        require(track >= 0 && format != null) { "nessuna traccia audio nel file" }
        extractor.selectTrack(track)
        val mime = format.getString(MediaFormat.KEY_MIME)!!
        // Chiedi uscita float se il codec la supporta, altrimenti PCM16.
        format.setInteger(MediaFormat.KEY_PCM_ENCODING, AudioFormat.ENCODING_PCM_FLOAT)
        // Frame compressi grandi (FLAC, WAV PCM): buffer input capiente,
        // altrimenti readSampleData tronca il campione in silenzio.
        runCatching { format.setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 1_048_576) }

        val codec = MediaCodec.createDecoderByType(mime)
        try {
            codec.configure(format, null, null, 0)
            codec.start()
            return pump(extractor, codec)
        } finally {
            runCatching { codec.stop() }
            codec.release()
        }
    }

    private fun pump(extractor: MediaExtractor, codec: MediaCodec): PcmAudio {
        val chunks = ArrayList<FloatArray>()
        var totalSamples = 0
        var sampleRate = 0
        var channels = 0
        var encoding = AudioFormat.ENCODING_PCM_16BIT
        var inputDone = false
        var outputDone = false
        val info = MediaCodec.BufferInfo()
        // Anti-stallo: un codec che non progredisce non deve bloccare
        // import/export per sempre (prima: loop infinito senza timeout).
        var lastProgressNs = System.nanoTime()

        while (!outputDone) {
            if (System.nanoTime() - lastProgressNs > STALL_TIMEOUT_NS) {
                throw IllegalStateException("decode audio bloccato: file non supportato o corrotto")
            }
            if (!inputDone) {
                val inIdx = codec.dequeueInputBuffer(10_000)
                if (inIdx >= 0) {
                    val inBuf = codec.getInputBuffer(inIdx)!!
                    val sampleSize = extractor.sampleSize
                    require(sampleSize <= inBuf.capacity()) {
                        "campione audio troppo grande per il decoder ($sampleSize byte)"
                    }
                    val size = extractor.readSampleData(inBuf, 0)
                    if (size < 0) {
                        codec.queueInputBuffer(inIdx, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                        inputDone = true
                    } else {
                        codec.queueInputBuffer(inIdx, 0, size, extractor.sampleTime, 0)
                        extractor.advance()
                    }
                    lastProgressNs = System.nanoTime()
                }
            }
            val outIdx = codec.dequeueOutputBuffer(info, 10_000)
            when {
                outIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
                    val f = codec.outputFormat
                    val sr = f.getInteger(MediaFormat.KEY_SAMPLE_RATE)
                    val ch = f.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
                    val enc = if (f.containsKey(MediaFormat.KEY_PCM_ENCODING))
                        f.getInteger(MediaFormat.KEY_PCM_ENCODING)
                    else AudioFormat.ENCODING_PCM_16BIT
                    if (chunks.isNotEmpty() &&
                        (sr != sampleRate || ch != channels || enc != encoding)
                    ) {
                        throw IllegalStateException("formato audio cambiato a meta' file")
                    }
                    sampleRate = sr
                    channels = ch
                    encoding = enc
                    lastProgressNs = System.nanoTime()
                }
                outIdx >= 0 -> {
                    if (info.size > 0) {
                        check(sampleRate > 0 && channels > 0) {
                            "decoder senza formato di uscita"
                        }
                        val outBuf = codec.getOutputBuffer(outIdx)!!
                        outBuf.position(info.offset)
                        outBuf.limit(info.offset + info.size)
                        val floats = toFloats(outBuf, encoding)
                        chunks.add(floats)
                        totalSamples += floats.size
                    }
                    codec.releaseOutputBuffer(outIdx, false)
                    lastProgressNs = System.nanoTime()
                    if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) outputDone = true
                }
            }
        }

        require(sampleRate in 4000..384000 && channels >= 1) { "formato audio non valido" }
        val all = FloatArray(totalSamples)
        var pos = 0
        for (c in chunks) {
            System.arraycopy(c, 0, all, pos, c.size)
            pos += c.size
        }
        return when {
            channels == 1 -> PcmAudio(sampleRate, 1, all)
            channels == 2 -> {
                val usable = all.size - (all.size % 2)
                PcmAudio(sampleRate, 2, if (usable == all.size) all else all.copyOf(usable))
            }
            else -> {
                // >2 canali (5.1 ecc.): prima l'interleaved veniva trattato
                // come stereo = durata 3x e audio garbugliato. Tieni FL/FR
                // (primi due canali) con timing corretto.
                val frames = all.size / channels
                val stereo = FloatArray(frames * 2)
                for (i in 0 until frames) {
                    stereo[i * 2] = all[i * channels]
                    stereo[i * 2 + 1] = all[i * channels + 1]
                }
                PcmAudio(sampleRate, 2, stereo)
            }
        }
    }

    private fun toFloats(buf: ByteBuffer, encoding: Int): FloatArray {
        buf.order(ByteOrder.nativeOrder())
        val out = when (encoding) {
            AudioFormat.ENCODING_PCM_FLOAT -> {
                val fb = buf.asFloatBuffer()
                FloatArray(fb.remaining()).also { fb.get(it) }
            }
            AudioFormat.ENCODING_PCM_8BIT -> {
                val o = FloatArray(buf.remaining())
                for (i in o.indices) o[i] = ((buf.get(i).toInt() and 0xFF) - 128) / 128f
                o
            }
            // Valore costante inlined: confronto sicuro anche prima di API 31.
            AudioFormat.ENCODING_PCM_32BIT -> {
                val ib = buf.asIntBuffer()
                val o = FloatArray(ib.remaining())
                for (i in o.indices) o[i] = ib.get(i) / 2147483648f
                o
            }
            else -> { // PCM 16-bit
                val sb = buf.asShortBuffer()
                val o = FloatArray(sb.remaining())
                for (i in o.indices) o[i] = sb.get(i) / 32768f
                o
            }
        }
        for (i in out.indices) if (!out[i].isFinite()) out[i] = 0f
        return out
    }

    private const val STALL_TIMEOUT_NS = 15_000_000_000L
}
