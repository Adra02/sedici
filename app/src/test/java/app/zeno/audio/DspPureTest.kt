package app.zeno.audio

import java.io.File
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin

/**
 * Test logica pura, nessuna dipendenza (niente JUnit): eseguibile con
 * kotlinc + java, vedi README-DSP.md. Fallisce con AssertionError.
 */
private var checks = 0

private fun check(cond: Boolean, msg: String) {
    checks++
    if (!cond) throw AssertionError("FAIL: $msg")
    println("ok - $msg")
}

private fun sine(freq: Double, seconds: Double, sr: Int = 44100, amp: Float = 0.5f): PcmAudio {
    val n = (seconds * sr).toInt()
    return PcmAudio(sr, 1, FloatArray(n) { (amp * sin(2 * PI * freq * it / sr)).toFloat() })
}

private fun rms(a: FloatArray, from: Int = 0, to: Int = a.size): Double {
    var s = 0.0
    for (i in from until to) s += a[i].toDouble() * a[i]
    return kotlin.math.sqrt(s / (to - from))
}

fun main() {
    // YIN su sinusoidi pulite.
    for (f in listOf(110.0, 220.0, 440.0, 659.25)) {
        val a = sine(f, 0.2)
        val est = Pitch.detectYin(a.samples, 0, 2048, 44100)
        check(est.voiced && abs(est.freqHz - f) / f < 0.01, "YIN $f Hz -> ${est.freqHz}")
    }
    val silence = Pitch.detectYin(FloatArray(2048), 0, 2048, 44100)
    check(!silence.voiced, "YIN silenzio non intonato")

    // Quantizzazione scala: La minore = A B C D E F G.
    check(Pitch.nearestScaleMidi(61f, MusicalKey.A, Scale.MINOR_NATURAL) == 60,
        "Do# in La minore -> Do (60)")
    check(Pitch.nearestScaleMidi(63f, MusicalKey.A, Scale.MINOR_NATURAL) == 62,
        "Re# in La minore -> Re (62)")
    check(Pitch.nearestScaleMidi(69f, MusicalKey.A, Scale.MINOR_NATURAL) == 69,
        "La resta La")
    // 233 Hz (La#) in Do maggiore, hard: deve salire/scendere verso Si o La.
    val ratio = Pitch.correctionRatio(
        240f, AutoTuneParams(key = MusicalKey.C, scale = Scale.MAJOR, amount = 1f, hard = true),
    )
    check(ratio > 1.0f && ratio < 1.06f, "240 Hz -> Si (ratio $ratio)")
    val ratioOff = Pitch.correctionRatio(240f, AutoTuneParams(enabled = false))
    check(ratioOff == 1f, "Auto-Tune spento ratio=1")
    val ratioNatural = Pitch.correctionRatio(
        240f, AutoTuneParams(key = MusicalKey.C, scale = Scale.MAJOR, amount = 1f, hard = false),
    )
    check(ratioNatural <= 1.041f, "naturale limitato a 70 cent (ratio $ratioNatural)")

    // Auto-Tune end-to-end: 240 Hz sostenuto -> vicino a Si 246.94 Hz.
    val vp = VoiceProcessor(44100)
    val tuned = vp.processAll(
        sine(240.0, 1.0),
        AutoTuneParams(key = MusicalKey.C, scale = Scale.MAJOR, amount = 1f, hard = true, retuneMs = 0f),
        FxParams.BYPASS, tailSeconds = 0f,
    )
    val monoOut = tuned.toMono()
    val estOut = Pitch.detectYin(monoOut.samples, 22050, 2048, 44100)
    check(estOut.voiced && abs(estOut.freqHz - 246.94f) < 4f,
        "Auto-Tune 240 -> ${estOut.freqHz} Hz (atteso ~246.94)")
    check(rms(monoOut.samples, 22050, 40000) > 0.2, "Auto-Tune non ammutolisce")

    // Voce gia' intonata (La 220 in La minore): resta ~220.
    val inTune = VoiceProcessor(44100).processAll(
        sine(220.0, 1.0),
        AutoTuneParams(key = MusicalKey.A, scale = Scale.MINOR_NATURAL, amount = 1f, hard = true),
        FxParams.BYPASS, tailSeconds = 0f,
    ).toMono()
    val estIn = Pitch.detectYin(inTune.samples, 22050, 2048, 44100)
    check(abs(estIn.freqHz - 220f) < 3f, "La intonato resta La (${estIn.freqHz})")

    // Shift verso il basso: 180 Hz in La minore -> Fa 174.61 Hz.
    val down = VoiceProcessor(44100).processAll(
        sine(180.0, 1.0),
        AutoTuneParams(key = MusicalKey.A, scale = Scale.MINOR_NATURAL, amount = 1f, hard = true, retuneMs = 0f),
        FxParams.BYPASS, tailSeconds = 0f,
    ).toMono()
    val estDown = Pitch.detectYin(down.samples, 22050, 2048, 44100)
    check(abs(estDown.freqHz - 174.61f) < 4f, "Auto-Tune 180 -> ${estDown.freqHz} Hz (atteso ~174.61)")

    // Segnale armonico tipo voce (fondamentale + armoniche): 240 -> Si.
    val harmonic = PcmAudio(44100, 1, FloatArray(44100) { i ->
        val t = i / 44100.0
        (0.4 * sin(2 * PI * 240 * t) + 0.2 * sin(2 * PI * 480 * t) +
            0.1 * sin(2 * PI * 720 * t)).toFloat()
    })
    val harmOut = VoiceProcessor(44100).processAll(
        harmonic,
        AutoTuneParams(key = MusicalKey.C, scale = Scale.MAJOR, amount = 1f, hard = true, retuneMs = 0f),
        FxParams.BYPASS, tailSeconds = 0f,
    ).toMono()
    val estHarm = Pitch.detectYin(harmOut.samples, 22050, 2048, 44100)
    check(abs(estHarm.freqHz - 246.94f) < 5f, "Auto-Tune armonico 240 -> ${estHarm.freqHz} Hz")

    // FX: echo produce coda dopo la fine del segnale; limiter <= 1.
    val burst = PcmAudio(44100, 1, FloatArray(44100) {
        if (it < 4410) (0.8 * sin(2 * PI * 440.0 * it / 44100)).toFloat() else 0f
    })
    val echoed = VoiceProcessor(44100).processAll(
        burst, AutoTuneParams(enabled = false),
        FxParams(compEnabled = false, highPassHz = 20f, echoMix = 0.6f, echoTimeMs = 200f, echoFeedback = 0.5f, reverbMix = 0f),
        tailSeconds = 1f,
    ).toMono()
    // Ripetizioni a 200/400 ms dopo la fine del burst (100 ms): segnale chiaro.
    val echoRms = rms(echoed.samples, 13000, 26000)
    check(echoRms > 0.05, "echo: ripetizioni presenti (rms $echoRms)")
    val tailRms = rms(echoed.samples, 44100 + 8000, 44100 + 16000)
    check(tailRms > 0.0005, "echo: coda lunga presente (rms $tailRms)")
    check(echoed.samples.all { abs(it) <= 1f }, "FX: uscita entro [-1,1]")

    // Compressore: segnale forte ridotto rispetto a bypass.
    val loud = sine(440.0, 0.5, amp = 0.95f)
    val comp = VoiceProcessor(44100).processAll(
        loud, AutoTuneParams(enabled = false),
        FxParams(compThresholdDb = -20f, compRatio = 10f, reverbMix = 0f),
        tailSeconds = 0f,
    ).toMono()
    check(rms(comp.samples, 10000, 20000) < rms(loud.samples, 10000, 20000) * 0.8,
        "compressore riduce il segnale forte")

    // Resample + canali.
    val half = sine(440.0, 1.0, sr = 22050).converted(44100, 2)
    check(half.sampleRate == 44100 && half.channels == 2 && abs(half.frames - 44100) < 100,
        "resample 22050->44100 stereo (${half.frames} frame)")

    // WAV roundtrip.
    val tmp = File.createTempFile("zeno-test", ".wav")
    try {
        val orig = sine(330.0, 0.25).toStereo()
        WavIo.write(tmp, orig)
        val back = WavIo.read(tmp)
        check(back.sampleRate == 44100 && back.channels == 2 && back.frames == orig.frames,
            "WAV roundtrip formato")
        var maxErr = 0f
        for (i in orig.samples.indices) maxErr = maxOf(maxErr, abs(orig.samples[i] - back.samples[i]))
        check(maxErr < 0.001f, "WAV roundtrip errore max $maxErr")
    } finally {
        tmp.delete()
    }

    // Mix offline: beat intoccato se voce assente/muta, voce processata sommata.
    val engine = ZenoAudioEngine(44100)
    val beat = sine(110.0, 0.5, amp = 0.4f).toStereo()
    engine.setBeat(beat)
    engine.updateAutoTune(AutoTuneParams(enabled = false))
    engine.updateFx(FxParams.BYPASS)
    val mixBeatOnly = engine.renderMixOffline(tailSeconds = 0f)
    var beatErr = 0f
    for (i in beat.samples.indices) beatErr = maxOf(beatErr, abs(beat.samples[i] - mixBeatOnly.samples[i]))
    check(beatErr == 0f, "mix senza voce: beat identico campione per campione")
    engine.setVoice(sine(220.0, 0.5, amp = 0.3f))
    val mixBoth = engine.renderMixOffline(tailSeconds = 0f)
    check(rms(mixBoth.samples) > rms(mixBeatOnly.samples), "mix con voce piu' forte del solo beat")

    // Parametri atomici: update + lettura coerenti.
    engine.updateAutoTune(AutoTuneParams(key = MusicalKey.F_SHARP, amount = 2f))
    check(engine.currentAutoTune().key == MusicalKey.F_SHARP &&
        engine.currentAutoTune().amount == 1f, "updateAutoTune atomico + clamp")

    // --- Regressioni audit DSP/record/decode/export ---
    // NaN nei parametri: clamp li sostituisce, non li lascia passare.
    check(AutoTuneParams(amount = Float.NaN, retuneMs = Float.POSITIVE_INFINITY)
        .clamped().let { it.amount.isFinite() && it.retuneMs.isFinite() },
        "clamp AutoTune NaN/Inf -> valori finiti")
    check(FxParams(echoMix = Float.NaN, inputGainDb = Float.NaN)
        .clamped().let { it.echoMix.isFinite() && it.inputGainDb.isFinite() },
        "clamp FX NaN -> valori finiti")
    check(Pitch.correctionRatio(Float.NaN, AutoTuneParams()) == 1f,
        "correctionRatio NaN = 1")
    // Un campione NaN nella voce non avvelena tutta l'uscita.
    val nanVoice = VoiceProcessor(44100).processAll(
        PcmAudio(44100, 1, FloatArray(44100) {
            if (it == 10000) Float.NaN else (0.5 * sin(2 * PI * 220 * it / 44100)).toFloat()
        }),
        AutoTuneParams(enabled = false), FxParams(), tailSeconds = 0f,
    )
    check(nanVoice.samples.none { it.isNaN() }, "campione NaN non avvelena FX")
    // Export WAV con NaN: silenzio, non eccezione.
    val nanTmp = File.createTempFile("zeno-nan", ".wav")
    try {
        WavIo.write(nanTmp, PcmAudio(44100, 1, floatArrayOf(Float.NaN, 0.5f)))
        check(WavIo.read(nanTmp).samples[0] == 0f, "WAV write NaN -> 0")
    } finally { nanTmp.delete() }

    // WAV: data prima di fmt, extensible float, PCM32, frame dispari.
    fun wavBytes(format: Int, ch: Int, sr: Int, bits: Int, data: ByteArray,
                 fmtFirst: Boolean = true, fmtExtra: ByteArray = ByteArray(0)): ByteArray {
        val ba = java.io.ByteArrayOutputStream()
        fun le32(v: Int) { ba.write(v); ba.write(v shr 8); ba.write(v shr 16); ba.write(v shr 24) }
        fun le16(v: Int) { ba.write(v); ba.write(v shr 8) }
        ba.write("RIFF".toByteArray()); le32(36 + data.size + fmtExtra.size)
        ba.write("WAVE".toByteArray())
        fun fmt() {
            ba.write("fmt ".toByteArray()); le32(16 + fmtExtra.size); le16(format); le16(ch)
            le32(sr); le32(sr * ch * bits / 8); le16(ch * bits / 8); le16(bits); ba.write(fmtExtra)
        }
        fun dat() {
            ba.write("data".toByteArray()); le32(data.size); ba.write(data)
            if (data.size % 2 == 1) ba.write(0)
        }
        if (fmtFirst) { fmt(); dat() } else { dat(); fmt() }
        return ba.toByteArray()
    }
    fun f32le(vararg v: Float): ByteArray {
        val b = ByteArray(v.size * 4)
        v.forEachIndexed { i, x -> for (k in 0..3) b[i * 4 + k] = (x.toBits() shr (8 * k)).toByte() }
        return b
    }
    val dataFirst = WavIo.read(java.io.ByteArrayInputStream(
        wavBytes(3, 2, 48000, 32, f32le(0.1f, -0.2f, 0.3f, -0.4f), fmtFirst = false)))
    check(dataFirst.sampleRate == 48000 && dataFirst.channels == 2 &&
        abs(dataFirst.samples[1] + 0.2f) < 0.001f, "WAV data prima di fmt letto giusto")
    // Extensible: fmt 40 byte, SubFormat float (3) a offset 24 del fmt body.
    val extExtra = ByteArray(24)
    extExtra[0] = 22 // cbSize
    extExtra[2] = 32 // validBits
    extExtra[8] = 3  // SubFormat GUID primo byte: float
    val extensible = WavIo.read(java.io.ByteArrayInputStream(
        wavBytes(0xFFFE, 2, 44100, 32, f32le(0.25f, -0.25f), fmtExtra = extExtra)))
    check(abs(extensible.samples[0] - 0.25f) < 0.001f, "WAV extensible float letto")
    val pcm32 = WavIo.read(java.io.ByteArrayInputStream(
        wavBytes(1, 1, 44100, 32, byteArrayOf(0, 0, 0, 0x40)))) // 0x40000000 = 0.5
    check(abs(pcm32.samples[0] - 0.5f) < 0.001f, "WAV PCM32 letto")
    val oddStereo = WavIo.read(java.io.ByteArrayInputStream(
        wavBytes(3, 2, 44100, 32, f32le(0.1f, -0.2f, 0.3f))))
    check(oddStereo.frames == 1, "WAV stereo dispari troncato a frame interi")
    // Chunk malformato (size negativa): errore, mai loop infinito.
    val malformed = java.io.ByteArrayOutputStream().apply {
        write("RIFF".toByteArray()); write(byteArrayOf(100, 0, 0, 0))
        write("WAVE".toByteArray()); write("JUNK".toByteArray())
        write(byteArrayOf(-8, -1, -1, -1)); write(ByteArray(64))
    }.toByteArray()
    check(runCatching {
        WavIo.read(java.io.ByteArrayInputStream(malformed))
    }.isFailure, "WAV chunk malformato -> errore pulito")

    // Auto-Tune: chiamata unica lunga == streaming a blocchi.
    val longSrc = sine(240.0, 1.0)
    val hardParams = AutoTuneParams(
        key = MusicalKey.C, scale = Scale.MAJOR, amount = 1f, hard = true, retuneMs = 0f)
    val singleCall = AutoTune(44100).process(longSrc.samples, hardParams)
    val blockedOut = FloatArray(longSrc.samples.size)
    val atBlocked = AutoTune(44100)
    var bp = 0
    while (bp < longSrc.samples.size) {
        val n = minOf(512, longSrc.samples.size - bp)
        atBlocked.process(longSrc.samples, bp, n, blockedOut, bp, hardParams)
        bp += n
    }
    var blockDiff = 0f
    for (i in singleCall.indices) blockDiff = maxOf(blockDiff, abs(singleCall[i] - blockedOut[i]))
    check(blockDiff == 0f, "Auto-Tune chiamata unica == blocchi (diff $blockDiff)")

    // Riverbero a mix 0: la coda decade, non resta congelata.
    val fx = FxChain(44100)
    val fxBuf = FloatArray(512 * 2)
    fun fxBlock(mix: Float, fill: (Int) -> Float): FloatArray {
        for (i in 0 until 512) { val v = fill(i); fxBuf[i * 2] = v; fxBuf[i * 2 + 1] = v }
        fx.processStereoInPlace(fxBuf, 0, 512, FxParams(
            compEnabled = false, highPassHz = 20f, echoMix = 0f,
            reverbMix = mix, reverbSize = 0.9f))
        return fxBuf.copyOf()
    }
    repeat(20) { fxBlock(0.6f) { (0.8 * sin(2 * PI * 220 * it / 44100)).toFloat() } }
    repeat(344) { fxBlock(0f) { 0f } } // ~4 s di silenzio a mix 0 (coda decade)
    val backOn = fxBlock(0.6f) { 0f }
    check(rms(backOn) < 0.05, "riverbero non congelato (rms riaccensione ${rms(backOn)})")

    // Voce vuota: niente coda fantasma nell'export.
    check(VoiceProcessor(44100).processAll(
        PcmAudio(44100, 1, FloatArray(0)), AutoTuneParams(), FxParams(), 1.5f,
    ).frames == 0, "voce vuota -> uscita vuota")
    val engineEmpty = ZenoAudioEngine(44100)
    engineEmpty.setBeat(sine(110.0, 0.5, amp = 0.4f).toStereo())
    engineEmpty.setVoice(PcmAudio(44100, 1, FloatArray(0)))
    check(engineEmpty.renderMixOffline().frames == 22050,
        "export beat+voce vuota = lunghezza beat")

    // Resample: vuoto resta vuoto, 48k->44.1 mantiene frequenza e livello.
    check(PcmAudio(48000, 2, FloatArray(0)).converted(44100, 2).frames == 0,
        "resample vuoto = 0 frame")
    val rs48 = sine(1000.0, 1.0, sr = 48000).resampled(44100)
    val estRs = Pitch.detectYin(rs48.samples, 22050, 2048, 44100)
    check(abs(estRs.freqHz - 1000f) < 5f && rms(rs48.samples, 10000, 30000) > 0.3,
        "resample 48k->44.1 1kHz ok (${estRs.freqHz} Hz)")

    // YIN: attacco nella seconda meta' della finestra rilevato.
    val secondHalf = FloatArray(2048) {
        if (it >= 1024) (0.5 * sin(2 * PI * 220 * it / 44100)).toFloat() else 0f
    }
    check(Pitch.detectYin(secondHalf, 0, 2048, 44100).voiced,
        "YIN attacco seconda meta' finestra")

    println("TUTTI I TEST PASSATI ($checks controlli)")
}
