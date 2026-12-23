package app.zeno.audio

/** NaN/Inf -> [fallback]: `coerceIn` da solo lascia passare NaN. */
internal fun Float.finiteOr(fallback: Float): Float = if (isFinite()) this else fallback

/** Tonalita': [pitchClass] 0 = Do (C), 1 = Do#, ... 11 = Si (B). */
enum class MusicalKey(val pitchClass: Int) {
    C(0), C_SHARP(1), D(2), D_SHARP(3), E(4), F(5),
    F_SHARP(6), G(7), G_SHARP(8), A(9), A_SHARP(10), B(11)
}

/** Scala come intervalli in semitoni dalla tonica. */
enum class Scale(val intervals: IntArray) {
    MAJOR(intArrayOf(0, 2, 4, 5, 7, 9, 11)),
    MINOR_NATURAL(intArrayOf(0, 2, 3, 5, 7, 8, 10)),
    MINOR_HARMONIC(intArrayOf(0, 2, 3, 5, 7, 8, 11)),
    DORIAN(intArrayOf(0, 2, 3, 5, 7, 9, 10)),
    PENTATONIC_MAJOR(intArrayOf(0, 2, 4, 7, 9)),
    PENTATONIC_MINOR(intArrayOf(0, 3, 5, 7, 10)),
    CHROMATIC(intArrayOf(0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11)),
}

/**
 * Parametri Auto-Tune (solo voce). Immutabili: per cambiarli mentre suona
 * passa una nuova istanza a ZenoAudioEngine.updateAutoTune().
 *
 * @param amount 0..1 forza della correzione (0 = nessuna, 1 = piena).
 * @param hard true = aggancio secco tipo effetto robotico (retune effettivo <= 8 ms,
 *             correzione piena); false = naturale (correzione limitata a 70 cent
 *             e scalata da [amount], retune come impostato).
 * @param retuneMs velocita' di aggancio alla nota: 0 = istantaneo, 100+ = lento/morbido.
 */
data class AutoTuneParams(
    val enabled: Boolean = true,
    val key: MusicalKey = MusicalKey.A,
    val scale: Scale = Scale.MINOR_NATURAL,
    val amount: Float = 0.9f,
    val hard: Boolean = false,
    val retuneMs: Float = 25f,
) {
    fun clamped() = copy(
        // NaN/Inf (slider o calcoli UI rotti) non devono mai entrare nel DSP:
        // un solo NaN avvelena echo/riverbero/compressore per sempre.
        amount = amount.finiteOr(0.9f).coerceIn(0f, 1f),
        retuneMs = retuneMs.finiteOr(25f).coerceIn(0f, 400f),
    )
}

/**
 * Parametri catena FX (solo voce): gain -> passa-alto -> EQ 3 bande ->
 * compressore -> echo -> riverbero -> gain out -> limiter morbido.
 * Immutabili: aggiornali con ZenoAudioEngine.updateFx() mentre suona.
 * Mix echo/reverb 0..1 (0 = spento). Gain in dB.
 */
data class FxParams(
    val enabled: Boolean = true,
    val inputGainDb: Float = 0f,
    val highPassHz: Float = 70f,
    val lowGainDb: Float = 0f,
    val midGainDb: Float = 0f,
    val midFreqHz: Float = 1000f,
    val highGainDb: Float = 0f,
    val compEnabled: Boolean = true,
    val compThresholdDb: Float = -18f,
    val compRatio: Float = 3f,
    val compAttackMs: Float = 5f,
    val compReleaseMs: Float = 120f,
    val compMakeupDb: Float = 3f,
    val echoMix: Float = 0f,
    val echoTimeMs: Float = 375f,
    val echoFeedback: Float = 0.35f,
    val reverbMix: Float = 0.15f,
    val reverbSize: Float = 0.5f,
    val reverbDamping: Float = 0.5f,
    val outputGainDb: Float = 0f,
) {
    fun clamped() = copy(
        inputGainDb = inputGainDb.finiteOr(0f).coerceIn(-24f, 24f),
        highPassHz = highPassHz.finiteOr(70f).coerceIn(20f, 500f),
        lowGainDb = lowGainDb.finiteOr(0f).coerceIn(-15f, 15f),
        midGainDb = midGainDb.finiteOr(0f).coerceIn(-15f, 15f),
        midFreqHz = midFreqHz.finiteOr(1000f).coerceIn(200f, 6000f),
        highGainDb = highGainDb.finiteOr(0f).coerceIn(-15f, 15f),
        compThresholdDb = compThresholdDb.finiteOr(-18f).coerceIn(-48f, 0f),
        compRatio = compRatio.finiteOr(3f).coerceIn(1f, 20f),
        compAttackMs = compAttackMs.finiteOr(5f).coerceIn(0.1f, 200f),
        compReleaseMs = compReleaseMs.finiteOr(120f).coerceIn(10f, 1000f),
        compMakeupDb = compMakeupDb.finiteOr(3f).coerceIn(0f, 24f),
        echoMix = echoMix.finiteOr(0f).coerceIn(0f, 0.9f),
        echoTimeMs = echoTimeMs.finiteOr(375f).coerceIn(30f, 2000f),
        echoFeedback = echoFeedback.finiteOr(0.35f).coerceIn(0f, 0.85f),
        reverbMix = reverbMix.finiteOr(0.15f).coerceIn(0f, 0.9f),
        reverbSize = reverbSize.finiteOr(0.5f).coerceIn(0f, 1f),
        reverbDamping = reverbDamping.finiteOr(0.5f).coerceIn(0f, 1f),
        outputGainDb = outputGainDb.finiteOr(0f).coerceIn(-24f, 24f),
    )

    companion object {
        /** Nessun effetto: voce pulita (resta solo il limiter anti-clip). */
        val BYPASS = FxParams(
            enabled = false, highPassHz = 20f, compEnabled = false,
            echoMix = 0f, reverbMix = 0f,
        )
    }
}
