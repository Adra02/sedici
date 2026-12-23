package app.zeno.audio

import android.net.Uri

/**
 * Contratto tra UI ZENO e motore audio.
 *
 * Regole per chi implementa [AudioEngine] (vedi README-UI.md):
 * - Niente DSP nella UI: qui arrivano solo comandi e stato già pronto da mostrare.
 * - [AudioEngine.state] è l'unica fonte di verità per la UI. Ogni cambiamento
 *   va notificato ai listener registrati con [AudioEngine.addListener].
 * - I controlli (slider, switch, preset, key/scale) devono riflettersi in
 *   [AudioEngine.state] in modo SINCRONO, anche se il DSP li applica dopo:
 *   la UI non tiene copie locali dei valori.
 * - I listener possono essere chiamati da qualsiasi thread.
 * - Play/Pausa devono rispondere subito: niente render/decode bloccanti
 *   prima di aggiornare [ProjectState.isPlaying].
 */

enum class TrackId(val label: String) {
    VOCALS_1("Vocals 1"),
    VOCALS_2("Vocals 2"),
    VOCALS_3("Vocals 3"),
    VOCALS_4("Vocals 4"),
    BEAT("Beat"),
}

enum class EffectKind(val label: String, val shortLabel: String) {
    FX("FX", "FX"),
    COMPRESSOR("Compressor", "Comp"),
    EQ("EQ", "EQ"),
    ECHO("Echo", "Echo"),
    REVERB("Reverb", "Reverb"),
}

/**
 * [MusicalKey] e [Scale] sono quelli del motore (Params.kt).
 * Nella UI, key = null significa "Auto" (rilevata dal beat).
 */
val MusicalKey.label: String
    get() = when (this) {
        MusicalKey.C -> "C"; MusicalKey.C_SHARP -> "C#"; MusicalKey.D -> "D"
        MusicalKey.D_SHARP -> "D#"; MusicalKey.E -> "E"; MusicalKey.F -> "F"
        MusicalKey.F_SHARP -> "F#"; MusicalKey.G -> "G"; MusicalKey.G_SHARP -> "G#"
        MusicalKey.A -> "A"; MusicalKey.A_SHARP -> "A#"; MusicalKey.B -> "B"
    }

val Scale.label: String
    get() = when (this) {
        Scale.MAJOR -> "Major"
        Scale.MINOR_NATURAL -> "Minor"
        Scale.MINOR_HARMONIC -> "Harmonic Minor"
        Scale.DORIAN -> "Dorian"
        Scale.PENTATONIC_MAJOR -> "Pentatonic Major"
        Scale.PENTATONIC_MINOR -> "Pentatonic Minor"
        Scale.CHROMATIC -> "Chromatic"
    }

enum class PitchMode(val label: String) {
    HARD("Hard"),
    NATURAL("Natural"),
}

/** Un pezzo audio su una traccia. [peaks] = ampiezze 0f..1f già calcolate dal motore. */
data class ClipUi(
    val id: String,
    val track: TrackId,
    val startSec: Float,
    val durationSec: Float,
    val peaks: List<Float>,
    val label: String = "",
    val volume: Float = 1f,
    val fadeSec: Float = 0f,
)

data class EffectState(
    val enabled: Boolean = true,
    /** 0f..1f */
    val amount: Float = 0.5f,
)

data class FxChainState(
    val fx: EffectState = EffectState(amount = 0.4f),
    val compressor: EffectState = EffectState(amount = 0.5f),
    val eq: EffectState = EffectState(amount = 0.5f),
    val echo: EffectState = EffectState(enabled = false, amount = 0.3f),
    val reverb: EffectState = EffectState(amount = 0.45f),
) {
    fun get(kind: EffectKind): EffectState = when (kind) {
        EffectKind.FX -> fx
        EffectKind.COMPRESSOR -> compressor
        EffectKind.EQ -> eq
        EffectKind.ECHO -> echo
        EffectKind.REVERB -> reverb
    }

    fun with(kind: EffectKind, state: EffectState): FxChainState = when (kind) {
        EffectKind.FX -> copy(fx = state)
        EffectKind.COMPRESSOR -> copy(compressor = state)
        EffectKind.EQ -> copy(eq = state)
        EffectKind.ECHO -> copy(echo = state)
        EffectKind.REVERB -> copy(reverb = state)
    }
}

data class LiveVocalsState(
    val enabled: Boolean = true,
    /** Intensità pitch correction, 0f..1f. */
    val pitchCorrection: Float = 0.7f,
    val mode: PitchMode = PitchMode.HARD,
    /** Volume di monitoraggio in cuffia, 0f..1f. */
    val monitorVolume: Float = 0.8f,
)

data class PresetUi(
    val id: String,
    val name: String,
    val isUserPreset: Boolean = false,
)

data class ProjectState(
    val title: String = "Nuovo progetto",
    val durationSec: Float = 0f,
    val positionSec: Float = 0f,
    val isPlaying: Boolean = false,
    val isRecording: Boolean = false,
    val bpm: Int = 140,
    /** null = Auto (rilevata dal beat). */
    val key: MusicalKey? = null,
    val scale: Scale = Scale.MINOR_NATURAL,
    val clips: List<ClipUi> = emptyList(),
    val selectedTrack: TrackId = TrackId.VOCALS_1,
    val selectedClipId: String? = null,
    val mutedTracks: Set<TrackId> = emptySet(),
    val soloTracks: Set<TrackId> = emptySet(),
    /** Volume per traccia, 0f..1f. Traccia assente = 1f. */
    val trackVolumes: Map<TrackId, Float> = emptyMap(),
    val activePresetId: String? = null,
    val fxChain: FxChainState = FxChainState(),
    val liveVocals: LiveVocalsState = LiveVocalsState(),
    /** Lavoro lungo in corso (separazione demo, export...): la UI mostra overlay. */
    val isProcessing: Boolean = false,
    val processingLabel: String = "",
    /** 0f..1f, oppure null se non misurabile. */
    val processingProgress: Float? = null,
    val errorMessage: String? = null,
) {
    fun volumeOf(track: TrackId): Float = trackVolumes[track] ?: 1f
    fun clipsOf(track: TrackId): List<ClipUi> = clips.filter { it.track == track }
    val hasBeat: Boolean get() = clips.any { it.track == TrackId.BEAT }
}

interface AudioEngine {
    val state: ProjectState
    val presets: List<PresetUi>

    fun addListener(listener: () -> Unit)
    fun removeListener(listener: () -> Unit)

    /** Progetto vuoto per "Registra ora". */
    fun openBlankProject(title: String = "Nuovo progetto")

    /**
     * "Demo già fatta": importa la traccia completa, separa voce/beat e
     * prepara il progetto modificabile. Aggiorna isProcessing/processingLabel.
     * L'implementazione deve prendersi il permesso persistente sull'[uri].
     */
    fun importDemo(uri: Uri)

    /** Importa/sostituisce il beat del progetto corrente. */
    fun importBeat(uri: Uri)

    fun cancelProcessing()
    fun clearError()

    fun play()
    fun pause()
    fun seekTo(positionSec: Float)
    fun startRecording(track: TrackId)
    fun stopRecording()
    fun undo()

    fun renameProject(title: String)
    fun selectTrack(track: TrackId)
    fun setTrackMuted(track: TrackId, muted: Boolean)
    fun setTrackSolo(track: TrackId, solo: Boolean)
    fun setTrackVolume(track: TrackId, volume: Float)
    fun selectClip(id: String?)
    fun splitClip(id: String, atSec: Float)
    fun deleteClip(id: String)
    fun duplicateClip(id: String)
    fun moveClip(id: String, deltaSec: Float)
    fun setClipVolume(id: String, volume: Float)
    fun setClipFade(id: String, fadeSec: Float)

    fun applyPreset(preset: PresetUi)
    fun savePreset(name: String)

    fun setEffect(kind: EffectKind, state: EffectState)
    fun setLiveVocals(state: LiveVocalsState)
    /** [key] null = Auto. */
    fun setKeyScale(key: MusicalKey?, scale: Scale)
    fun setBpm(bpm: Int)

    /** Esporta il mix finale. [onDone] riceve l'URI del file, o null se fallito. */
    fun exportMix(onDone: (Uri?) -> Unit)

    /** Da chiamare quando l'Activity viene distrutta definitivamente. */
    fun release()
}
