package app.zeno.ui

import android.net.Uri
import app.zeno.audio.AudioEngine
import app.zeno.audio.ClipUi
import app.zeno.audio.EffectKind
import app.zeno.audio.EffectState
import app.zeno.audio.FxChainState
import app.zeno.audio.LiveVocalsState
import app.zeno.audio.MusicalKey
import app.zeno.audio.PitchMode
import app.zeno.audio.PresetUi
import app.zeno.audio.ProjectState
import app.zeno.audio.Scale
import app.zeno.audio.TrackId
import app.zeno.data.ConnectivityMonitor
import app.zeno.data.NotesRepository
import app.zeno.data.ZenoProject
import app.zeno.data.ProjectsRepository
import app.zeno.data.RhymeSections
import app.zeno.data.RhymingDictionary
import app.zeno.data.UpdateChecker
import app.zeno.data.UpdateInfo
import app.zeno.data.ZenoData
import java.util.Timer
import java.util.TimerTask
import kotlin.math.abs
import kotlin.math.sin

/**
 * Implementazioni finte SOLO per anteprima/prova UI senza motore vero.
 * Non usare in produzione: niente audio vero, niente DSP.
 *
 * ```
 * setContent { ZenoApp(engine = FakeAudioEngine(), data = fakeZenoData()) }
 * ```
 */
class FakeAudioEngine : AudioEngine {

    override var state: ProjectState = demoProject()
        private set

    private val listeners = mutableSetOf<() -> Unit>()
    private val timer = Timer("zeno-fake-audio", true)
    private var tickTask: TimerTask? = null
    private var recordStartSec: Float = 0f
    private var clipCounter = 100

    private val presetList = mutableListOf(
        PresetUi("clean", "Clean"),
        PresetUi("trap", "Trap"),
        PresetUi("melodic", "Melodic"),
        PresetUi("dark", "Dark"),
        PresetUi("rnb", "R&B"),
    )

    override val presets: List<PresetUi> get() = presetList.toList()

    override fun addListener(listener: () -> Unit) {
        listeners.add(listener)
    }

    override fun removeListener(listener: () -> Unit) {
        listeners.remove(listener)
    }

    private fun update(newState: ProjectState) {
        state = newState
        listeners.toList().forEach { it() }
    }

    override fun openBlankProject(title: String) {
        stopTicking()
        update(ProjectState(title = title, durationSec = 0f))
    }

    override fun importDemo(uri: Uri) {
        stopTicking()
        update(
            state.copy(
                title = uri.lastPathSegment?.substringAfterLast('/') ?: "Demo",
                isPlaying = false,
                isRecording = false,
                isProcessing = true,
                processingLabel = "Separazione voce e beat…",
                processingProgress = null,
            ),
        )
        timer.schedule(object : TimerTask() {
            override fun run() {
                update(demoProject().copy(title = state.title))
            }
        }, 2500)
    }

    override fun importBeat(uri: Uri) {
        val beat = ClipUi(
            id = "beat-${clipCounter++}",
            track = TrackId.BEAT,
            startSec = 0f,
            durationSec = 96f,
            peaks = fakePeaks(220, seed = 7),
            label = "Beat",
        )
        update(
            state.copy(
                clips = state.clips.filter { it.track != TrackId.BEAT } + beat,
                durationSec = maxOf(state.durationSec, beat.durationSec),
            ),
        )
    }

    override fun cancelProcessing() {
        update(state.copy(isProcessing = false, processingLabel = "", processingProgress = null))
    }

    override fun clearError() {
        update(state.copy(errorMessage = null))
    }

    override fun play() {
        update(state.copy(isPlaying = true))
        startTicking()
    }

    override fun pause() {
        update(state.copy(isPlaying = false, isRecording = false))
        stopTicking()
    }

    override fun seekTo(positionSec: Float) {
        update(state.copy(positionSec = positionSec.coerceAtLeast(0f)))
    }

    override fun startRecording(track: TrackId) {
        recordStartSec = state.positionSec
        update(state.copy(isRecording = true, isPlaying = true, selectedTrack = track))
        startTicking()
    }

    override fun stopRecording() {
        val duration = state.positionSec - recordStartSec
        val clips = if (duration > 0.3f) {
            state.clips + ClipUi(
                id = "clip-${clipCounter++}",
                track = state.selectedTrack,
                startSec = recordStartSec,
                durationSec = duration,
                peaks = fakePeaks(120, seed = clipCounter),
                label = state.selectedTrack.label,
            )
        } else {
            state.clips
        }
        update(
            state.copy(
                isRecording = false,
                clips = clips,
                durationSec = maxOf(state.durationSec, state.positionSec),
            ),
        )
    }

    override fun undo() {
        if (state.clips.isNotEmpty()) {
            update(state.copy(clips = state.clips.dropLast(1)))
        }
    }

    override fun renameProject(title: String) = update(state.copy(title = title))

    override fun selectTrack(track: TrackId) = update(state.copy(selectedTrack = track))

    override fun setTrackMuted(track: TrackId, muted: Boolean) {
        update(
            state.copy(
                mutedTracks = if (muted) state.mutedTracks + track else state.mutedTracks - track,
            ),
        )
    }

    override fun setTrackSolo(track: TrackId, solo: Boolean) {
        update(
            state.copy(
                soloTracks = if (solo) state.soloTracks + track else state.soloTracks - track,
            ),
        )
    }

    override fun setTrackVolume(track: TrackId, volume: Float) {
        update(state.copy(trackVolumes = state.trackVolumes + (track to volume.coerceIn(0f, 1f))))
    }

    override fun selectClip(id: String?) = update(state.copy(selectedClipId=id))
    override fun splitClip(id: String, atSec: Float) = Unit
    override fun deleteClip(id: String) = update(state.copy(clips=state.clips.filterNot{it.id==id},selectedClipId=null))
    override fun duplicateClip(id: String) = Unit
    override fun moveClip(id: String, deltaSec: Float) = Unit
    override fun setClipVolume(id: String, volume: Float) = Unit
    override fun setClipFade(id: String, fadeSec: Float) = Unit
    override fun applyPreset(preset: PresetUi) {
        val (chain, live) = when (preset.id) {
            "trap" -> FxChainState(
                fx = EffectState(true, 0.55f),
                compressor = EffectState(true, 0.7f),
                eq = EffectState(true, 0.6f),
                echo = EffectState(true, 0.35f),
                reverb = EffectState(true, 0.5f),
            ) to LiveVocalsState(true, 1f, PitchMode.HARD, 0.85f)
            "melodic" -> FxChainState(
                fx = EffectState(true, 0.35f),
                compressor = EffectState(true, 0.55f),
                eq = EffectState(true, 0.55f),
                echo = EffectState(true, 0.45f),
                reverb = EffectState(true, 0.7f),
            ) to LiveVocalsState(true, 0.8f, PitchMode.HARD, 0.85f)
            "dark" -> FxChainState(
                fx = EffectState(true, 0.65f),
                compressor = EffectState(true, 0.75f),
                eq = EffectState(true, 0.4f),
                echo = EffectState(true, 0.5f),
                reverb = EffectState(true, 0.8f),
            ) to LiveVocalsState(true, 0.9f, PitchMode.HARD, 0.85f)
            "rnb" -> FxChainState(
                fx = EffectState(true, 0.25f),
                compressor = EffectState(true, 0.5f),
                eq = EffectState(true, 0.6f),
                echo = EffectState(false, 0.25f),
                reverb = EffectState(true, 0.6f),
            ) to LiveVocalsState(true, 0.55f, PitchMode.NATURAL, 0.85f)
            else -> FxChainState() to LiveVocalsState(true, 0.4f, PitchMode.NATURAL, 0.8f)
        }
        update(state.copy(activePresetId = preset.id, fxChain = chain, liveVocals = live))
    }

    override fun savePreset(name: String) {
        val preset = PresetUi("user-${presetList.size}", name, isUserPreset = true)
        presetList.add(preset)
        update(state.copy(activePresetId = preset.id))
    }

    override fun setEffect(kind: EffectKind, state: EffectState) {
        update(this.state.copy(fxChain = this.state.fxChain.with(kind, state)))
    }

    override fun setLiveVocals(state: LiveVocalsState) {
        update(this.state.copy(liveVocals = state))
    }

    override fun setKeyScale(key: MusicalKey?, scale: Scale) {
        update(state.copy(key = key, scale = scale))
    }

    override fun setBpm(bpm: Int) = update(state.copy(bpm = bpm.coerceIn(40, 240)))

    override fun exportMix(onDone: (Uri?) -> Unit) {
        update(
            state.copy(
                isProcessing = true,
                processingLabel = "Esportazione mix…",
                processingProgress = null,
            ),
        )
        timer.schedule(object : TimerTask() {
            override fun run() {
                update(state.copy(isProcessing = false, processingLabel = ""))
                onDone(Uri.parse("content://zeno.fake/mix.wav"))
            }
        }, 1500)
    }

    override fun release() {
        stopTicking()
        timer.cancel()
        listeners.clear()
    }

    private fun startTicking() {
        if (tickTask != null) return
        val task = object : TimerTask() {
            override fun run() {
                if (!state.isPlaying) return
                val next = state.positionSec + 0.1f
                if (next >= maxOf(state.durationSec, 1f) && !state.isRecording) {
                    update(state.copy(positionSec = state.durationSec, isPlaying = false))
                    stopTicking()
                } else {
                    update(
                        state.copy(
                            positionSec = next,
                            durationSec = maxOf(state.durationSec, next),
                        ),
                    )
                }
            }
        }
        tickTask = task
        timer.scheduleAtFixedRate(task, 100, 100)
    }

    private fun stopTicking() {
        tickTask?.cancel()
        tickTask = null
    }

    private fun demoProject(): ProjectState = ProjectState(
        title = "Demo",
        durationSec = 96f,
        positionSec = 12f,
        bpm = 142,
        key = MusicalKey.C_SHARP,
        scale = Scale.MINOR_NATURAL,
        activePresetId = "trap",
        clips = listOf(
            ClipUi("v1", TrackId.VOCALS_1, 4f, 38f, fakePeaks(180, seed = 1), "Vocals 1"),
            ClipUi("v2", TrackId.VOCALS_2, 20f, 22f, fakePeaks(120, seed = 2), "Doppia"),
            ClipUi("beat", TrackId.BEAT, 0f, 96f, fakePeaks(260, seed = 7), "Beat"),
        ),
    )
}

private fun fakePeaks(count: Int, seed: Int): List<Float> =
    List(count) { i ->
        val wave = abs(sin((i + seed * 13) * 0.35f)) * 0.7f
        val detail = abs(sin((i + seed * 7) * 1.7f)) * 0.3f
        (0.12f + wave + detail).coerceIn(0.08f, 1f)
    }

fun fakeZenoData(): ZenoData {
    var note = ""
    val rhymeBank = mapOf(
        "cuore" to listOf("amore", "dolore", "rumore", "colore", "valore", "errore"),
        "notte" to listOf("botte", "rotte", "lotte", "grotte", "cotte"),
        "strada" to listOf("ballata", "serata", "giornata", "sbagliata", "armata"),
        "vita" to listOf("salita", "partita", "finita", "ferita", "uscita"),
        "flow" to listOf("show", "slow", "bro", "glow", "low"),
    )
    return ZenoData(
            projects = object : ProjectsRepository {
                override fun listProjects(): List<ZenoProject> = emptyList()
                override fun createProject(): String = "fake"
                override fun deleteProject(id: String) {}
                override fun notesFor(id: String): NotesRepository = object : NotesRepository {
            override fun loadNote(): String = note
            override fun saveNote(text: String) {
                note = text
            }
                }
                override fun isEmptyProject(id: String): Boolean = true
                override fun flush() {}
            },
        rhymes = object : RhymingDictionary {
            override fun rhymesFor(
                word: String,
                onResult: (RhymeSections) -> Unit,
            ) {
                val key = word.lowercase()
                val results = rhymeBank[key]
                    ?: rhymeBank.values.flatten().filter { it.takeLast(3) == key.takeLast(3) }
                onResult(RhymeSections(results))
            }
        },
        updates = object : UpdateChecker {
            override fun checkForUpdate(onResult: (UpdateInfo?) -> Unit) = onResult(null)
            override fun downloadAndInstall(info: UpdateInfo) = Unit
            override fun snooze(versionName: String) = Unit
        },
        connectivity = object : ConnectivityMonitor {
            override val isOnline: Boolean = true
            override fun addListener(listener: () -> Unit) = Unit
            override fun removeListener(listener: () -> Unit) = Unit
        },
    )
}
