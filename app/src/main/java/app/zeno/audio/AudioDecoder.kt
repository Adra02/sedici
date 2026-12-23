package app.zeno.audio

import android.content.Context
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.net.Uri
import java.io.File
import java.io.FileDescriptor
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * Decode di file audio (mp3, m4a/aac, ogg, flac, wav...) a PCM Float
 * via MediaExtractor + MediaCodec. Chiamate BLOCCANTI: usarle fuori dal
 * thread UI (thread proprio o executor).
 */
object AudioDecoder {

    fun decodeFile(file: File): PcmAudio {
        if (file.extension.equals("wav", ignoreCase = true)) {
            runCatching { return WavIo.read(file) } // WAV: lettura diretta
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
        format.setInteger(MediaFormat.KEY_PCM_ENCODING, android.media.AudioFormat.ENCODING_PCM_FLOAT)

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
        var sampleRate = 44100
        var channels = 2
        var encoding = android.media.AudioFormat.ENCODING_PCM_16BIT
        var inputDone = false
        var outputDone = false
        val info = MediaCodec.BufferInfo()

        while (!outputDone) {
            if (!inputDone) {
                val inIdx = codec.dequeueInputBuffer(10_000)
                if (inIdx >= 0) {
                    val inBuf = codec.getInputBuffer(inIdx)!!
                    val size = extractor.readSampleData(inBuf, 0)
                    if (size < 0) {
                        codec.queueInputBuffer(inIdx, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                        inputDone = true
                    } else {
                        codec.queueInputBuffer(inIdx, 0, size, extractor.sampleTime, 0)
                        extractor.advance()
                    }
                }
            }
            val outIdx = codec.dequeueOutputBuffer(info, 10_000)
            when {
                outIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
                    val f = codec.outputFormat
                    sampleRate = f.getInteger(MediaFormat.KEY_SAMPLE_RATE)
                    channels = f.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
                    encoding = if (f.containsKey(MediaFormat.KEY_PCM_ENCODING))
                        f.getInteger(MediaFormat.KEY_PCM_ENCODING)
                    else android.media.AudioFormat.ENCODING_PCM_16BIT
                }
                outIdx >= 0 -> {
                    if (info.size > 0) {
                        val outBuf = codec.getOutputBuffer(outIdx)!!
                        outBuf.position(info.offset)
                        outBuf.limit(info.offset + info.size)
                        val floats = toFloats(outBuf, encoding)
                        chunks.add(floats)
                        totalSamples += floats.size
                    }
                    codec.releaseOutputBuffer(outIdx, false)
                    if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) outputDone = true
                }
            }
        }

        val all = FloatArray(totalSamples)
        var pos = 0
        for (c in chunks) {
            System.arraycopy(c, 0, all, pos, c.size)
            pos += c.size
        }
        val ch = if (channels == 1) 1 else 2
        val usable = all.size - (all.size % ch)
        return PcmAudio(sampleRate, ch, if (usable == all.size) all else all.copyOf(usable))
    }

    private fun toFloats(buf: ByteBuffer, encoding: Int): FloatArray {
        buf.order(ByteOrder.nativeOrder())
        return if (encoding == android.media.AudioFormat.ENCODING_PCM_FLOAT) {
            val fb = buf.asFloatBuffer()
            FloatArray(fb.remaining()).also { fb.get(it) }
        } else {
            val sb = buf.asShortBuffer()
            val out = FloatArray(sb.remaining())
            for (i in out.indices) out[i] = sb.get(i) / 32768f
            out
        }
    }
}
