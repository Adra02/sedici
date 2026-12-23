package app.zeno

import android.Manifest
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import android.provider.OpenableColumns
import app.zeno.audio.AudioDecoder
import app.zeno.audio.AudioEngine
import app.zeno.audio.AutoTuneParams
import app.zeno.audio.ClipUi
import app.zeno.audio.EffectKind
import app.zeno.audio.EffectState
import app.zeno.audio.FxChainState
import app.zeno.audio.FxParams
import app.zeno.audio.LiveVocalsState
import app.zeno.audio.MusicalKey
import app.zeno.audio.PcmAudio
import app.zeno.audio.PitchMode
import app.zeno.audio.PresetUi
import app.zeno.audio.ProjectState
import app.zeno.audio.Scale
import app.zeno.audio.TrackId
import app.zeno.audio.VoiceRecorder
import app.zeno.audio.WavIo
import app.zeno.audio.ZenoAudioEngine
import app.zeno.audio.label
import app.zeno.data.OnlineSeparationClient
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.CancellationException
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import kotlin.math.abs
import kotlin.math.roundToInt

/**
 * Adattatore tra UI ([AudioEngine]) e motore vero:
 * - [ZenoAudioEngine] per playback/trasporto/export (beat + una voce);
 * - le 4 tracce Vocals sono mixate qui in un'unica voce mono per il motore,
 *   con mute/solo/volume per traccia (il beat usa `beatGain` del motore);
 * - [OnlineSeparationClient] per "Demo già fatta": separazione online,
 *   download di beat e vocals, salvataggio sul telefono e solo dopo ack;
 * - preset Modern Rap I/II, Jazz, Clean, Custom + preset utente salvati;
 * - catena FX UI -> [FxParams], Live Vocals -> [AutoTuneParams].
 *
 * [state] è l'unica fonte di verità: ogni cambio notifica i listener,
 * i controlli si riflettono subito in modo sincrono, il lavoro pesante
 * (decode, rete, mix, export) gira su un executor dedicato.
 */
class EngineAdapter(context: Context) : AudioEngine {

    private val appContext: Context = context.applicationContext
    private val engine = ZenoAudioEngine(SAMPLE_RATE)
    private val recorder = VoiceRecorder(SAMPLE_RATE)
    private val onlineClient = OnlineSeparationClient(appContext)
    private val prefs = appContext.getSharedPreferences(PREFS_PRESETS, Context.MODE_PRIVATE)

    private val executor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "zeno-engine").apply { isDaemon = true }
    }
    private val listeners = CopyOnWriteArrayList<() -> Unit>()
    private val lock = Any()

    // Audio del progetto (guardato da lock per gli scambi di riferimento;
    // PcmAudio è trattato come immutabile: ogni modifica crea una copia).
    private var beatAudio: PcmAudio? = null
    // Cache peaks beat: clipsOf() gira a ogni edit e peaksOf scansiona
    // milioni di campioni; sul thread UI era jank a ogni slider/clip.
    private var beatPeaksFor: PcmAudio? = null
    private var beatPeaks: List<Float> = emptyList()
    private val voiceTracks = mutableMapOf<TrackId, PcmAudio?>(
        TrackId.VOCALS_1 to null, TrackId.VOCALS_2 to null,
        TrackId.VOCALS_3 to null, TrackId.VOCALS_4 to null,
    )
    private data class Segment(val id:String,val track:TrackId,val startFrame:Int,val audio:PcmAudio,val volume:Float=1f,val fadeSec:Float=0f,val peaks: List<Float> = emptyList())
    private val segments=mutableListOf<Segment>()
    private var segmentSeq=0

    /** Tonalità rilevata dal server per la demo: usata quando key = null (Auto). */
    @Volatile private var detectedKey: MusicalKey? = null

    @Volatile private var released = false
    @Volatile private var processingGen = 0
    @Volatile private var currentToken: OnlineSeparationClient.CancelToken? = null
    @Volatile private var mixGen = 0

    @Volatile private var recordingActive = false
    private var recordingTrack: TrackId? = null
    private var recordStartFrame = 0L

    private data class UndoSnapshot(
        val beat: PcmAudio?,
        val voices: Map<TrackId, PcmAudio?>,
        val segments: List<Segment>,
        val title: String,
        val bpm: Int,
        val key: MusicalKey?,
        val scale: Scale,
        val selectedTrack: TrackId,
        val muted: Set<TrackId>,
        val solo: Set<TrackId>,
        val volumes: Map<TrackId, Float>,
        val fxChain: FxChainState,
        val liveVocals: LiveVocalsState,
        val activePresetId: String?,
        val detectedKey: MusicalKey?,
    )
    private val undoStack = mutableListOf<UndoSnapshot>() // guardato da lock

    private data class PresetDef(
        val id: String,
        val name: String,
        val fxChain: FxChainState,
        val liveVocals: LiveVocalsState,
        val isUserPreset: Boolean = false,
    )

    private val builtinPresets = listOf(
        PresetDef(
            id = "modern-rap-1", name = "Modern Rap I",
            fxChain = FxChainState(
                fx = EffectState(true, 0.50f),
                compressor = EffectState(true, 0.62f),
                eq = EffectState(true, 0.58f),
                echo = EffectState(true, 0.55f),
                reverb = EffectState(true, 0.50f),
            ),
            liveVocals = LiveVocalsState(true, 1f, PitchMode.HARD, 0.85f),
        ),
        PresetDef(
            id = "modern-rap-2", name = "Modern Rap II",
            fxChain = FxChainState(
                fx = EffectState(true, 0.55f),
                compressor = EffectState(true, 0.60f),
                eq = EffectState(true, 0.56f),
                echo = EffectState(true, 0.72f),
                reverb = EffectState(true, 0.68f),
            ),
            liveVocals = LiveVocalsState(true, 1f, PitchMode.HARD, 0.85f),
        ),
        PresetDef(
            id = "jazz", name = "Jazz",
            fxChain = FxChainState(
                fx = EffectState(true, 0.35f),
                compressor = EffectState(true, 0.52f),
                eq = EffectState(true, 0.50f),
                echo = EffectState(true, 0.35f),
                reverb = EffectState(true, 0.42f),
            ),
            liveVocals = LiveVocalsState(true, 0.72f, PitchMode.NATURAL, 0.85f),
        ),
        PresetDef(
            id = "clean", name = "Clean",
            fxChain = FxChainState(
                fx = EffectState(true, 0.20f),
                compressor = EffectState(true, 0.35f),
                eq = EffectState(true, 0.45f),
                echo = EffectState(false, 0.15f),
                reverb = EffectState(true, 0.25f),
            ),
            liveVocals = LiveVocalsState(true, 0.40f, PitchMode.NATURAL, 0.80f),
        ),
        // Custom: applicarlo non cambia la catena, la segna solo come attiva.
        PresetDef(
            id = PRESET_CUSTOM, name = "Custom",
            fxChain = FxChainState(), liveVocals = LiveVocalsState(),
        ),
    )
    private val userPresets = mutableListOf<PresetDef>() // guardato da lock

    @Volatile
    override var state: ProjectState = ProjectState(
        title = "Nuovo progetto",
        activePresetId = builtinPresets[0].id,
        fxChain = builtinPresets[0].fxChain,
        liveVocals = builtinPresets[0].liveVocals,
    )
        private set

    override val presets: List<PresetUi>
        get() = synchronized(lock) {
            (builtinPresets + userPresets).map { PresetUi(it.id, it.name, it.isUserPreset) }
        }

    init {
        loadUserPresets()
        prefs.getString("pending-demo", null)?.let { path ->
            val f = File(path)
            if (f.isFile) executor.execute { importDemo(Uri.fromFile(f)) }
        }
        applyDspParams(state)
        engine.onEnded = {
            if (recordingActive) {
                // Fine beat durante la registrazione: chiudi e tieni la take.
                executor.execute { stopRecording() }
            } else {
                update { it.copy(isPlaying = false, positionSec = it.durationSec) }
            }
        }
        // Playhead: aggiorna la posizione mentre suona/registra.
        Thread({
            while (!released) {
                try { Thread.sleep(33) } catch (_: InterruptedException) { break }
                val s = state
                if (s.isPlaying || s.isRecording) {
                    val pos = engine.positionMs / 1000f
                    update {
                        if (it.isRecording) {
                            it.copy(positionSec = pos, durationSec = maxOf(it.durationSec, pos))
                        } else {
                            it.copy(
                                positionSec = if (it.durationSec > 0f) {
                                    minOf(pos, it.durationSec)
                                } else pos,
                            )
                        }
                    }
                }
            }
        }, "zeno-position").apply { isDaemon = true; start() }
    }

    // ------------------------------------------------------------- listener

    override fun addListener(listener: () -> Unit) {
        if (!listeners.contains(listener)) listeners.add(listener)
    }

    override fun removeListener(listener: () -> Unit) {
        listeners.remove(listener)
    }

    private fun update(transform: (ProjectState) -> ProjectState) {
        synchronized(lock) { state = transform(state) }
        listeners.forEach { runCatching { it() } }
    }

    private fun setError(message: String) = update { it.copy(errorMessage = message) }

    override fun clearError() = update { it.copy(errorMessage = null) }

    // -------------------------------------------------------------- progetto

    override fun openBlankProject(title: String) {
        cancelProcessingInternal()
        if (recordingActive) {
            recordingActive = false
            recordingTrack = null
            runCatching { recorder.stop() }
        }
        if (hasContent()) pushUndo()
        synchronized(lock) {
            beatAudio = null
            segments.clear(); voiceTracks.keys.forEach { voiceTracks[it] = null }
        }
        detectedKey = null
        engine.pause()
        engine.setBeat(null)
        engine.setVoice(null)
        engine.seekToMs(0)
        update {
            it.copy(
                title = title.ifBlank { "Nuovo progetto" },
                durationSec = 0f, positionSec = 0f,
                isPlaying = false, isRecording = false,
                key = null, clips = emptyList(),
                selectedTrack = TrackId.VOCALS_1,
                mutedTracks = emptySet(), soloTracks = emptySet(),
                trackVolumes = emptyMap(),
                isProcessing = false, processingLabel = "", processingProgress = null,
                errorMessage = null,
            )
        }
        applyDspParams(state)
    }

    override fun renameProject(title: String) {
        val t = title.trim()
        if (t.isNotEmpty()) update { it.copy(title = t) }
    }

    override fun selectTrack(track: TrackId) = update { it.copy(selectedTrack = track) }

    // ---------------------------------------------------------------- import

    override fun importDemo(uri: Uri) {
        if (state.isProcessing) return
        takePersistable(uri)
        engine.pause()
        val gen = ++processingGen
        val token = OnlineSeparationClient.CancelToken()
        currentToken = token
        val displayName = queryDisplayName(uri)
        val title = displayName.substringBeforeLast('.').trim().ifBlank { "Demo" }
        update {
            it.copy(
                isPlaying = false, isProcessing = true,
                processingLabel = "Preparo la demo…", processingProgress = 0.01f,
                errorMessage = null,
            )
        }
        executor.execute {
            try {
                val demoFile = copyUriToImports(uri, displayName)
                prefs.edit().putString("pending-demo", demoFile.absolutePath).apply()
                SeparationService.update(appContext, title, "Separo voce e beat", 0.02)
                token.check()
                val s = state
                val keyText = s.key?.let { "${it.label} ${s.scale.label}" } ?: "Auto"
                val job = onlineClient.produce(
                    file = demoFile,
                    settings = onlineSettings(s),
                    lyrics = "",
                    keyText = keyText,
                    token = token,
                    onProgress = { ratio, phase ->
                        SeparationService.update(appContext, title, phase, ratio)
                        if (gen == processingGen) update {
                            it.copy(
                                processingLabel = phase,
                                processingProgress = ratio.toFloat().coerceIn(0f, 0.97f),
                            )
                        }
                    },
                )
                token.check()
                if (!job.outputs[OnlineSeparationClient.KIND_VOCALS].orFalse() ||
                    !job.outputs[OnlineSeparationClient.KIND_BEAT].orFalse()
                ) {
                    throw OnlineSeparationClient.OnlineException(
                        "Il server non ha restituito voce e beat separati: riprova.",
                    )
                }
                if (gen == processingGen) update {
                    it.copy(
                        processingLabel = "Scarico voce e beat separati…",
                        processingProgress = 0.97f,
                    )
                }
                val onlineDir = File(appContext.filesDir, "zeno/online").apply { mkdirs() }
                val meta = onlineClient.downloadMeta(job.id, onlineDir, token)
                val formats = meta.optJSONObject("formats")
                val files = onlineClient.downloadAll(
                    jobId = job.id,
                    kinds = listOf(
                        OnlineSeparationClient.KIND_VOCALS,
                        OnlineSeparationClient.KIND_BEAT,
                    ),
                    destDir = onlineDir,
                    token = token,
                    extensionFor = { kind ->
                        formats?.optString(kind)?.ifEmpty { null } ?: "wav"
                    },
                    onDone = { done, total, _ ->
                        if (gen == processingGen) update {
                            it.copy(
                                processingLabel = "Scarico voce e beat · $done/$total",
                                processingProgress = 0.97f + 0.02f * done / maxOf(1, total),
                            )
                        }
                    },
                )
                token.check()
                val vocalsFile = files[OnlineSeparationClient.KIND_VOCALS]
                    ?: throw OnlineSeparationClient.OnlineException(
                        "Voce separata non scaricata: riprova.",
                    )
                val beatFile = files[OnlineSeparationClient.KIND_BEAT]
                    ?: throw OnlineSeparationClient.OnlineException(
                        "Beat separato non scaricato: riprova.",
                    )
                if (gen == processingGen) update {
                    it.copy(
                        processingLabel = "Preparo il progetto modificabile…",
                        processingProgress = 0.99f,
                    )
                }
                // Decode prima dell'ack: se un file è illeggibile il job
                // resta sul server e non si perde niente.
                val beatPcm = AudioDecoder.decodeFile(beatFile).converted(SAMPLE_RATE, 2)
                val vocalsPcm = AudioDecoder.decodeFile(vocalsFile).converted(SAMPLE_RATE, 1)
                require(beatPcm.frames > 0 && vocalsPcm.frames > 0) {
                    "Stem separati vuoti"
                }
                token.check()
                // Salvataggio sul telefono prima dell'ack.
                val projectDir = projectDir().apply { mkdirs() }
                vocalsFile.copyTo(
                    File(projectDir, "vocals1.${vocalsFile.extension.ifEmpty { "wav" }}"),
                    overwrite = true,
                )
                beatFile.copyTo(
                    File(projectDir, "beat.${beatFile.extension.ifEmpty { "wav" }}"),
                    overwrite = true,
                )
                File(projectDir, "meta.json").writeText(meta.toString())

                token.check() // annullo rispettato anche dopo il salvataggio
                val (metaBpm, metaKey, metaScale) = parseMeta(meta)
                if (hasContent()) pushUndo()
                synchronized(lock) {
                    beatAudio = beatPcm
                    segments.clear(); voiceTracks.keys.forEach { voiceTracks[it] = null }
                    addSegmentLocked(TrackId.VOCALS_1,0,vocalsPcm)
                }
                detectedKey = metaKey
                engine.pause()
                engine.setBeat(beatPcm)
                rebuildVoiceMixNow(exclude = null)
                engine.seekToMs(0)
                val clips = clipsOf(beatPcm, voiceSnapshot())
                update {
                    it.copy(
                        title = title,
                        durationSec = durationSecOf(beatPcm, voiceSnapshot()),
                        positionSec = 0f, isPlaying = false, isRecording = false,
                        bpm = metaBpm ?: it.bpm,
                        // Auto: la tonalità rilevata guida l'Auto-Tune.
                        key = if (metaKey != null) null else it.key,
                        scale = metaScale ?: it.scale,
                        clips = clips, selectedTrack = TrackId.VOCALS_1,
                        mutedTracks = emptySet(), soloTracks = emptySet(),
                        trackVolumes = emptyMap(),
                        isProcessing = false, processingLabel = "",
                        processingProgress = null, errorMessage = null,
                    )
                }
                applyDspParams(state)
                prefs.edit().remove("pending-demo").apply()
                SeparationService.update(appContext, title, "Voce e beat pronti", 1.0, done = true)
                // Solo ora: tutto scaricato, decodificato e salvato.
                onlineClient.ack(job.id)
            } catch (e: CancellationException) {
                SeparationService.stop(appContext)
                if (gen == processingGen) update {
                    it.copy(isProcessing = false, processingLabel = "", processingProgress = null)
                }
            } catch (e: Exception) {
                SeparationService.update(appContext,title,"Separazione non riuscita, riprova",0.0,error=true)
                if (gen == processingGen) update {
                    it.copy(
                        isProcessing = false, processingLabel = "",
                        processingProgress = null,
                        errorMessage = friendlyError(e, "Separazione demo non riuscita. Riprova."),
                    )
                }
            } finally {
                if (currentToken === token) currentToken = null
            }
        }
    }

    override fun importBeat(uri: Uri) {
        if (state.isProcessing) return
        engine.pause(); update{it.copy(isPlaying=false)}
        takePersistable(uri)
        val gen = ++processingGen
        update {
            it.copy(
                isProcessing = true, processingLabel = "Importo il beat…",
                processingProgress = null, errorMessage = null,
            )
        }
        executor.execute {
            try {
                val beatPcm = AudioDecoder.decodeUri(appContext, uri)
                    .converted(SAMPLE_RATE, 2)
                require(beatPcm.frames > 0) { "Beat vuoto" }
                if (gen != processingGen) return@execute // annullato
                if (hasContent()) pushUndo()
                synchronized(lock) { beatAudio = beatPcm }
                engine.setBeat(beatPcm)
                runCatching {
                    WavIo.write(File(projectDir().apply { mkdirs() }, "beat.wav"), beatPcm)
                }
                val voices = voiceSnapshot()
                update {
                    it.copy(
                        clips = clipsOf(beatPcm, voices),
                        durationSec = durationSecOf(beatPcm, voices),
                        isProcessing = false, processingLabel = "",
                        processingProgress = null,
                    )
                }
                applyDspParams(state)
            } catch (e: Exception) {
                if (gen == processingGen) update {
                    it.copy(
                        isProcessing = false, processingLabel = "",
                        processingProgress = null,
                        errorMessage = "Non riesco a leggere questo beat: " +
                            "usa un file MP3, WAV, M4A o FLAC.",
                    )
                }
            }
        }
    }

    override fun cancelProcessing() {
        cancelProcessingInternal()
        update {
            it.copy(isProcessing = false, processingLabel = "", processingProgress = null)
        }
    }

    private fun cancelProcessingInternal() {
        processingGen++
        currentToken?.let {
            it.cancel()
            // Annullo esplicito: dimentica la ripresa, il prossimo import riparte pulito.
            onlineClient.clearResume()
        }
        currentToken = null
    }

    // ------------------------------------------------------------- trasporto

    override fun play() {
        val s = state
        if (s.isRecording || s.isPlaying || s.isProcessing) return
        if (s.durationSec <= 0f) return // niente da suonare
        update {
            it.copy(
                isPlaying = true, errorMessage = null,
                positionSec = if (it.positionSec >= it.durationSec) 0f else it.positionSec,
            )
        }
        engine.play()
    }

    override fun pause() {
        if (recordingActive) {
            stopRecording()
            return
        }
        update { it.copy(isPlaying = false) }
        engine.pause()
    }

    override fun seekTo(positionSec: Float) {
        if (recordingActive) return
        val s = state
        val target = positionSec.coerceIn(0f, maxOf(s.durationSec, 0f))
        update { it.copy(positionSec = target) }
        engine.seekToMs((target * 1000f).toLong())
    }

    // ----------------------------------------------------------- registrazione

    override fun startRecording(track: TrackId) {
        if (recordingActive) return
        if (state.isProcessing) {
            setError("Aspetta la fine dell'elaborazione, poi registra.")
            return
        }
        if (appContext.checkSelfPermission(Manifest.permission.RECORD_AUDIO) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            setError(
                "Permesso microfono mancante: concedilo a ZENO nelle " +
                    "impostazioni del telefono per registrare.",
            )
            return
        }
        val target = if (track == TrackId.BEAT) TrackId.VOCALS_1 else track
        var posSec = state.positionSec
        if (state.durationSec > 0f && posSec >= state.durationSec - 0.05f) posSec = 0f
        // Prima prepara tutto (undo, mix cuffia, seek, UI), poi microfono e
        // SUBITO play: prima il recorder partiva prima di seek/UI e la take
        // includeva quel ritardo, finendo fuori tempo rispetto al beat.
        pushUndo()
        recordingTrack = target
        recordStartFrame = (posSec * SAMPLE_RATE).toLong()
        // In cuffia: beat + altre voci, non la vecchia take sulla traccia.
        rebuildVoiceMixAsync(exclude = target)
        engine.seekToMs((posSec * 1000f).toLong())
        update {
            it.copy(
                isRecording = true, isPlaying = true, selectedTrack = target,
                positionSec = posSec, errorMessage = null, selectedClipId="recording",
                clips=it.clips.filterNot{c->c.id=="recording"}+ClipUi("recording",target,posSec,0.2f,listOf(0.1f),"REC"),
                durationSec=maxOf(it.durationSec,posSec+0.2f),
            )
        }
        var lastUiMs=0L
        try {
            recorder.start { peak ->
                val now=System.currentTimeMillis(); if(now-lastUiMs>=100){lastUiMs=now; val dur=maxOf(0.2f,recorder.recordedMs/1000f); update{st->st.copy(clips=st.clips.map{if(it.id=="recording")it.copy(durationSec=dur,peaks=(it.peaks+peak.coerceIn(0.02f,1f)).takeLast(160))else it},durationSec=maxOf(st.durationSec,posSec+dur))}}
            }
        } catch (e: Exception) {
            recordingTrack = null
            update { it.copy(isRecording = false, isPlaying = false,
                clips = it.clips.filterNot { c -> c.id == "recording" }, selectedClipId = null) }
            rebuildVoiceMixAsync(exclude = null)
            setError("Microfono non disponibile: controlla il permesso e riprova.")
            return
        }
        recordingActive = true
        engine.play() // anche senza beat: è l'orologio della registrazione
    }

    override fun stopRecording() {
        if (!recordingActive) return
        recordingActive = false
        val target = recordingTrack ?: TrackId.VOCALS_1
        recordingTrack = null
        // Fine sulla timeline del beat: pausa prima, poi ferma il mic e
        // taglia la coda registrata oltre il punto di stop (join del
        // recorder, ritardo executor a fine beat): la clip non deve
        // allungarsi oltre dove il beat si e' fermato.
        val endFrame = engine.positionMs * SAMPLE_RATE / 1000
        engine.pause()
        val rawRecorded = runCatching { recorder.stop() }
            .getOrElse { PcmAudio.silence(SAMPLE_RATE, 1, 0) }
        val expectedFrames = (endFrame - recordStartFrame).toInt()
        val recorded = if (expectedFrames >= SAMPLE_RATE / 10 &&
            rawRecorded.frames > expectedFrames) {
            PcmAudio(SAMPLE_RATE, 1, rawRecorded.samples.copyOf(expectedFrames))
        } else rawRecorded
        update {
            it.copy(
                isRecording = false, isPlaying = false,
                positionSec = engine.positionMs / 1000f,
            )
        }
        if (recorded.frames < SAMPLE_RATE / 10) { update{it.copy(clips=it.clips.filterNot{c->c.id=="recording"},selectedClipId=null)}
            rebuildVoiceMixAsync(exclude = null)
            return
        }
        val startFrame = recordStartFrame
        val merged: PcmAudio; val newId:String
        synchronized(lock) { replaceRegionLocked(target,startFrame.toInt(),recorded.frames); newId=addSegmentLocked(target,startFrame.toInt(),recorded).id; merged=voiceTracks[target]?:recorded }
        val voices=voiceSnapshot(); val beat=synchronized(lock){beatAudio}
        rebuildVoiceMixNow(exclude=null); engine.voiceMuted=false; engine.seekToMs(startFrame*1000L/SAMPLE_RATE)
        update{it.copy(clips=clipsOf(beat,voices),durationSec=durationSecOf(beat,voices),selectedClipId=newId,positionSec=startFrame.toFloat()/SAMPLE_RATE)}
        executor.execute { runCatching{WavIo.write(File(projectDir().apply{mkdirs()},"vocals${target.ordinal+1}.wav"),merged)} }
    }

    /** Inserisce [take] in [old] a [startFrame] (sovrascrive, allunga se serve). */
    private fun mergeAt(old: PcmAudio?, take: PcmAudio, startFrame: Long): PcmAudio {
        val start = startFrame.toInt().coerceAtLeast(0)
        val length = maxOf(old?.frames ?: 0, start + take.frames)
        val out = FloatArray(length)
        if (old != null) System.arraycopy(old.samples, 0, out, 0, old.frames)
        System.arraycopy(take.samples, 0, out, start, take.frames)
        return PcmAudio(SAMPLE_RATE, 1, out)
    }

    // ------------------------------------------------------------------ undo

    private fun hasContent(): Boolean = synchronized(lock) {
        beatAudio != null || voiceTracks.values.any { it != null }
    }

    private fun pushUndo() {
        val s = state
        synchronized(lock) {
            undoStack.add(
                UndoSnapshot(
                    beat = beatAudio,
                    voices = voiceTracks.toMap(), segments = segments.toList(),
                    title = s.title, bpm = s.bpm, key = s.key, scale = s.scale,
                    selectedTrack = s.selectedTrack,
                    muted = s.mutedTracks, solo = s.soloTracks,
                    volumes = s.trackVolumes, fxChain = s.fxChain,
                    liveVocals = s.liveVocals, activePresetId = s.activePresetId,
                    detectedKey = detectedKey,
                ),
            )
            while (undoStack.size > MAX_UNDO) undoStack.removeAt(0)
        }
    }

    override fun undo() {
        if (recordingActive || state.isProcessing) return
        val snap = synchronized(lock) {
            if (undoStack.isEmpty()) null else undoStack.removeAt(undoStack.lastIndex)
        } ?: return
        engine.pause()
        synchronized(lock) {
            beatAudio = snap.beat
            segments.clear(); segments.addAll(snap.segments)
            voiceTracks.keys.forEach { refreshTrackLocked(it) }
        }
        detectedKey = snap.detectedKey
        engine.setBeat(snap.beat)
        rebuildVoiceMixNow(exclude = null)
        engine.seekToMs(0)
        update {
            it.copy(
                title = snap.title, bpm = snap.bpm, key = snap.key, scale = snap.scale,
                durationSec = durationSecOf(snap.beat, snap.voices),
                positionSec = 0f, isPlaying = false, isRecording = false,
                clips = clipsOf(snap.beat, snap.voices),
                selectedTrack = snap.selectedTrack,
                mutedTracks = snap.muted, soloTracks = snap.solo,
                trackVolumes = snap.volumes, fxChain = snap.fxChain,
                liveVocals = snap.liveVocals, activePresetId = snap.activePresetId,
                errorMessage = null,
            )
        }
        applyDspParams(state)
    }

    // ------------------------------------------------------- tracce e mix voce

    override fun setTrackMuted(track: TrackId, muted: Boolean) {
        update {
            it.copy(
                mutedTracks = if (muted) it.mutedTracks + track else it.mutedTracks - track,
            )
        }
        onTrackGainChanged()
    }

    override fun setTrackSolo(track: TrackId, solo: Boolean) {
        update {
            it.copy(
                soloTracks = if (solo) it.soloTracks + track else it.soloTracks - track,
            )
        }
        onTrackGainChanged()
    }

    override fun setTrackVolume(track: TrackId, volume: Float) {
        update {
            it.copy(trackVolumes = it.trackVolumes + (track to volume.coerceIn(0f, 1f)))
        }
        onTrackGainChanged()
    }

    private fun onTrackGainChanged() {
        engine.beatGain = effectiveGain(TrackId.BEAT, state)
        rebuildVoiceMixAsync(exclude = if (recordingActive) recordingTrack else null)
    }

    /** Gain effettivo: mute vince, poi solo, poi volume traccia. */
    private fun effectiveGain(track: TrackId, s: ProjectState): Float = when {
        track in s.mutedTracks -> 0f
        s.soloTracks.isNotEmpty() && track !in s.soloTracks -> 0f
        else -> s.volumeOf(track)
    }

    private fun voiceSnapshot(): Map<TrackId, PcmAudio?> =
        synchronized(lock) { voiceTracks.toMap() }

    /** Rimixa le 4 voci in una, con coalescenza per gli slider di volume. */
    private fun rebuildVoiceMixAsync(exclude: TrackId?) {
        val gen = ++mixGen
        executor.execute {
            if (gen != mixGen) return@execute // superato da un cambio più recente
            try { Thread.sleep(16) } catch (_: InterruptedException) { return@execute }
            if (gen == mixGen && !released) rebuildVoiceMixNow(exclude)
        }
    }

    private fun rebuildVoiceMixNow(exclude: TrackId?) {
        val s = state
        val voices = voiceSnapshot()
        var frames = 0
        for ((track, audio) in voices) {
            if (audio != null && track != exclude) frames = maxOf(frames, audio.frames)
        }
        if (frames == 0) {
            engine.setVoice(null)
        } else {
            val mix = FloatArray(frames)
            var peak = 0f
            for ((track, audio) in voices) {
                if (audio == null || track == exclude) continue
                val gain = effectiveGain(track, s)
                if (gain == 0f) continue
                val src = audio.samples
                for (i in src.indices) mix[i] += src[i] * gain
            }
            for (v in mix) {
                val a = abs(v)
                if (a > peak) peak = a
            }
            if (peak > 1f) { // niente clip: abbassa tutto il mix in proporzione
                val scale = 1f / peak
                for (i in mix.indices) mix[i] *= scale
            }
            engine.setVoice(PcmAudio(SAMPLE_RATE, 1, mix))
        }
        engine.beatGain = effectiveGain(TrackId.BEAT, s)
    }

    // ---------------------------------------------------------------- preset

    override fun applyPreset(preset: PresetUi) {
        val def = synchronized(lock) {
            (builtinPresets + userPresets).firstOrNull { it.id == preset.id }
        } ?: return
        if (def.id == PRESET_CUSTOM) {
            update { it.copy(activePresetId = PRESET_CUSTOM) }
            return
        }
        update {
            it.copy(
                activePresetId = def.id,
                fxChain = def.fxChain, liveVocals = def.liveVocals,
            )
        }
        applyDspParams(state)
    }

    override fun savePreset(name: String) {
        val trimmed = name.trim()
        if (trimmed.isEmpty()) return
        val s = state
        val def = PresetDef(
            id = "user-${System.currentTimeMillis()}",
            name = trimmed,
            fxChain = s.fxChain, liveVocals = s.liveVocals,
            isUserPreset = true,
        )
        synchronized(lock) { userPresets.add(def) }
        persistUserPresets()
        update { it.copy(activePresetId = def.id) }
    }

    private fun loadUserPresets() {
        runCatching {
            val raw = prefs.getString(PREFS_USER_PRESETS, null) ?: return
            val array = JSONArray(raw)
            synchronized(lock) {
                for (i in 0 until array.length()) {
                    val o = array.optJSONObject(i) ?: continue
                    userPresets.add(
                        PresetDef(
                            id = o.optString("id").ifEmpty { "user-$i" },
                            name = o.optString("name").ifEmpty { "Preset" },
                            fxChain = fxChainFromJson(o.optJSONObject("fx")),
                            liveVocals = liveVocalsFromJson(o.optJSONObject("live")),
                            isUserPreset = true,
                        ),
                    )
                }
            }
        }
    }

    private fun persistUserPresets() {
        val array = JSONArray()
        synchronized(lock) {
            for (def in userPresets) {
                array.put(
                    JSONObject()
                        .put("id", def.id)
                        .put("name", def.name)
                        .put("fx", fxChainToJson(def.fxChain))
                        .put("live", liveVocalsToJson(def.liveVocals)),
                )
            }
        }
        prefs.edit().putString(PREFS_USER_PRESETS, array.toString()).apply()
    }

    private fun effectToJson(e: EffectState): JSONObject =
        JSONObject().put("enabled", e.enabled).put("amount", e.amount.toDouble())

    private fun effectFromJson(o: JSONObject?): EffectState = EffectState(
        enabled = o?.optBoolean("enabled", true) ?: true,
        amount = (o?.optDouble("amount", 0.5) ?: 0.5).toFloat().coerceIn(0f, 1f),
    )

    private fun fxChainToJson(chain: FxChainState): JSONObject = JSONObject()
        .put("fx", effectToJson(chain.fx))
        .put("compressor", effectToJson(chain.compressor))
        .put("eq", effectToJson(chain.eq))
        .put("echo", effectToJson(chain.echo))
        .put("reverb", effectToJson(chain.reverb))

    private fun fxChainFromJson(o: JSONObject?): FxChainState = FxChainState(
        fx = effectFromJson(o?.optJSONObject("fx")),
        compressor = effectFromJson(o?.optJSONObject("compressor")),
        eq = effectFromJson(o?.optJSONObject("eq")),
        echo = effectFromJson(o?.optJSONObject("echo")),
        reverb = effectFromJson(o?.optJSONObject("reverb")),
    )

    private fun liveVocalsToJson(live: LiveVocalsState): JSONObject = JSONObject()
        .put("enabled", live.enabled)
        .put("pitchCorrection", live.pitchCorrection.toDouble())
        .put("mode", live.mode.name)
        .put("monitorVolume", live.monitorVolume.toDouble())

    private fun liveVocalsFromJson(o: JSONObject?): LiveVocalsState = LiveVocalsState(
        enabled = o?.optBoolean("enabled", true) ?: true,
        pitchCorrection = (o?.optDouble("pitchCorrection", 0.7) ?: 0.7)
            .toFloat().coerceIn(0f, 1f),
        mode = if (o?.optString("mode") == PitchMode.NATURAL.name) {
            PitchMode.NATURAL
        } else PitchMode.HARD,
        monitorVolume = (o?.optDouble("monitorVolume", 0.8) ?: 0.8)
            .toFloat().coerceIn(0f, 1f),
    )

    // ------------------------------------------------------------ FX e tuning

    override fun setEffect(kind: EffectKind, state: EffectState) {
        val clamped = state.copy(amount = state.amount.coerceIn(0f, 1f))
        update {
            it.copy(fxChain = it.fxChain.with(kind, clamped), activePresetId = PRESET_CUSTOM)
        }
        applyDspParams(this.state)
    }

    override fun setLiveVocals(state: LiveVocalsState) {
        val clamped = state.copy(
            pitchCorrection = state.pitchCorrection.coerceIn(0f, 1f),
            monitorVolume = state.monitorVolume.coerceIn(0f, 1f),
        )
        update { it.copy(liveVocals = clamped, activePresetId = PRESET_CUSTOM) }
        applyDspParams(this.state)
    }

    override fun setKeyScale(key: MusicalKey?, scale: Scale) {
        update { it.copy(key = key, scale = scale) }
        applyDspParams(state)
    }

    override fun setBpm(bpm: Int) {
        update { it.copy(bpm = bpm.coerceIn(40, 240)) }
        applyDspParams(state) // il tempo dell'echo segue i BPM
    }

    private fun applyDspParams(s: ProjectState) {
        engine.updateAutoTune(autoTuneParams(s))
        engine.updateFx(fxParams(s))
        engine.voiceGain = if(s.liveVocals.enabled) s.liveVocals.monitorVolume.coerceIn(0f,1f) else 1f
        engine.beatGain = effectiveGain(TrackId.BEAT, s)
    }

    /** Live Vocals UI -> AutoTuneParams del motore. */
    private fun autoTuneParams(s: ProjectState): AutoTuneParams {
        val live = s.liveVocals
        val hard = live.mode == PitchMode.HARD
        return AutoTuneParams(
            enabled = live.enabled,
            key = s.key ?: detectedKey ?: MusicalKey.A,
            scale = s.scale,
            amount = live.pitchCorrection,
            hard = hard,
            retuneMs = if (hard) 0f else 45f,
        )
    }

    /** Catena 5 cerchi UI -> FxParams del motore (solo voce, beat intoccato). */
    private fun fxParams(s: ProjectState): FxParams {
        val chain = s.fxChain
        val fx = chain.fx
        val comp = chain.compressor
        val eq = chain.eq
        val echo = chain.echo
        val reverb = chain.reverb
        val inputGainDb = if (fx.enabled) fx.amount * 8f - 2f else 0f
        // Echo a ottavo puntato sul tempo del progetto.
        val echoTimeMs = (60_000f / s.bpm.coerceIn(40, 240) * 0.75f).coerceIn(30f, 2000f)
        return FxParams(
            enabled = true,
            inputGainDb = inputGainDb,
            highPassHz = if (fx.enabled) 60f + fx.amount * 60f else 40f,
            lowGainDb = if (eq.enabled) -(eq.amount - 0.5f) * 3f else 0f,
            midGainDb = if (eq.enabled) (eq.amount - 0.5f) * 4f else 0f,
            midFreqHz = 2800f,
            highGainDb = if (eq.enabled) (eq.amount - 0.5f) * 10f else 0f,
            compEnabled = comp.enabled,
            compThresholdDb = -8f - comp.amount * 20f,
            compRatio = 1f + comp.amount * 7f,
            compAttackMs = 5f,
            compReleaseMs = 120f,
            compMakeupDb = comp.amount * 6f,
            echoMix = if (echo.enabled) echo.amount * 0.55f else 0f,
            echoTimeMs = echoTimeMs,
            echoFeedback = 0.25f + echo.amount * 0.35f,
            reverbMix = if (reverb.enabled) reverb.amount * 0.55f else 0f,
            reverbSize = 0.35f + reverb.amount * 0.5f,
            reverbDamping = 0.6f - reverb.amount * 0.2f,
            outputGainDb = -inputGainDb * 0.5f,
        )
    }

    // ---------------------------------------------------------------- export

    override fun exportMix(onDone: (Uri?) -> Unit) {
        if (state.isProcessing) {
            onDone(null)
            return
        }
        if (recordingActive) {
            setError("Ferma la registrazione prima di esportare.")
            onDone(null)
            return
        }
        if (!hasContent()) {
            setError("Niente da esportare: importa una demo, un beat o registra la voce.")
            onDone(null)
            return
        }
        val gen = ++processingGen
        engine.pause()
        update {
            it.copy(
                isPlaying = false, isProcessing = true,
                processingLabel = "Esportazione mix…", processingProgress = null,
                errorMessage = null,
            )
        }
        executor.execute {
            try {
                rebuildVoiceMixNow(exclude = null) // gain tracce aggiornati
                val prevVoiceGain = engine.voiceGain
                // Il volume in cuffia non deve abbassare l'export.
                engine.voiceGain = 1f
                engine.beatGain = effectiveGain(TrackId.BEAT, state)
                val mix = try {
                    engine.renderMixOffline()
                } finally {
                    engine.voiceGain = prevVoiceGain
                }
                if (gen != processingGen) { // annullato durante il render
                    onDone(null)
                    return@execute
                }
                val uri = writeExportWav(mix, state.title)
                update {
                    it.copy(isProcessing = false, processingLabel = "", processingProgress = null)
                }
                onDone(uri)
            } catch (e: Exception) {
                if (gen == processingGen) update {
                    it.copy(
                        isProcessing = false, processingLabel = "",
                        processingProgress = null,
                        errorMessage = "Esportazione non riuscita. Riprova.",
                    )
                }
                onDone(null)
            }
        }
    }

    /** WAV in Music/ZENO via MediaStore (API 29+), ripiego filesDir/ZENO. */
    private fun writeExportWav(mix: PcmAudio, title: String): Uri {
        val safeTitle = title.replace(Regex("[\\\\/:*?\"<>|]"), " ").trim()
            .ifBlank { "ZENO mix" }
        val fileName = "$safeTitle.wav"
        if (Build.VERSION.SDK_INT >= 29) {
            val resolver = appContext.contentResolver
            val values = ContentValues().apply {
                put(MediaStore.Audio.Media.DISPLAY_NAME, fileName)
                put(MediaStore.Audio.Media.MIME_TYPE, "audio/wav")
                put(MediaStore.Audio.Media.RELATIVE_PATH, "Music/ZENO")
                put(MediaStore.Audio.Media.IS_PENDING, 1)
            }
            val uri = resolver.insert(
                MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, values,
            )
            if (uri != null) {
                try {
                    val out = resolver.openOutputStream(uri)
                        ?: throw IllegalStateException("MediaStore non scrivibile")
                    out.use { WavIo.write(it, mix) }
                    values.clear()
                    values.put(MediaStore.Audio.Media.IS_PENDING, 0)
                    resolver.update(uri, values, null, null)
                    return uri
                } catch (e: Exception) {
                    runCatching { resolver.delete(uri, null, null) }
                    // ripiego su filesDir qui sotto
                }
            }
        }
        val dir = File(appContext.filesDir, "ZENO").apply { mkdirs() }
        val file = File(dir, fileName)
        WavIo.write(file, mix)
        return Uri.fromFile(file)
    }

    override fun release() {
        released = true
        cancelProcessingInternal()
        if (recordingActive) {
            recordingActive = false
            runCatching { recorder.stop() }
        }
        runCatching { engine.release() }
        executor.shutdownNow()
        listeners.clear()
    }


    private fun refreshTrackLocked(track:TrackId){
        val segs=segments.filter{it.track==track}; if(segs.isEmpty()){voiceTracks[track]=null;return}
        val frames=segs.maxOf{it.startFrame+it.audio.frames}; val out=FloatArray(frames)
        for(seg in segs){ val fade=(seg.fadeSec*SAMPLE_RATE).toInt().coerceAtMost(seg.audio.frames/2)
            for(i in 0 until seg.audio.frames){ var g=seg.volume; if(fade>0){ if(i<fade)g*=i.toFloat()/fade; if(i>=seg.audio.frames-fade)g*=(seg.audio.frames-1-i).toFloat()/fade }; out[seg.startFrame+i]+=seg.audio.samples[i]*g } }
        voiceTracks[track]=PcmAudio(SAMPLE_RATE,1,out)
    }
    private fun addSegmentLocked(track:TrackId,start:Int,audio:PcmAudio,volume:Float=1f,fade:Float=0f):Segment{val seg=Segment("clip-${++segmentSeq}",track,start.coerceAtLeast(0),audio,volume,fade,peaksOf(audio));segments.add(seg);refreshTrackLocked(track);return seg}
    private fun slice(audio:PcmAudio,from:Int,to:Int)=PcmAudio(SAMPLE_RATE,1,audio.samples.copyOfRange(from.coerceIn(0,audio.frames),to.coerceIn(0,audio.frames)))
    private fun replaceRegionLocked(track:TrackId,start:Int,frames:Int){val end=start+frames;val old=segments.filter{it.track==track};segments.removeAll(old);for(seg in old){val segEnd=seg.startFrame+seg.audio.frames;if(segEnd<=start||seg.startFrame>=end){segments.add(seg)}else{if(seg.startFrame<start)segments.add(seg.copy(id="clip-${++segmentSeq}",audio=slice(seg.audio,0,start-seg.startFrame)));if(segEnd>end)segments.add(seg.copy(id="clip-${++segmentSeq}",startFrame=end,audio=slice(seg.audio,end-seg.startFrame,seg.audio.frames)))}};refreshTrackLocked(track)}
    private fun afterClipEdit(track:TrackId,selected:String?=state.selectedClipId){rebuildVoiceMixNow(null);val beat=synchronized(lock){beatAudio};val voices=voiceSnapshot();update{it.copy(clips=clipsOf(beat,voices),durationSec=durationSecOf(beat,voices),selectedClipId=selected,selectedTrack=track)}}
    override fun selectClip(id:String?){val seg=synchronized(lock){segments.firstOrNull{it.id==id}};update{it.copy(selectedClipId=id,selectedTrack=seg?.track?:it.selectedTrack)}}
    override fun splitClip(id:String,atSec:Float){if(recordingActive||state.isProcessing)return;val seg=synchronized(lock){segments.firstOrNull{it.id==id}}?:return;val cut=(atSec*SAMPLE_RATE).toInt()-seg.startFrame;if(cut<=SAMPLE_RATE/20||cut>=seg.audio.frames-SAMPLE_RATE/20){setError("Metti la linea dentro la clip per tagliarla.");return};pushUndo();var rightId="";synchronized(lock){segments.remove(seg);addSegmentLocked(seg.track,seg.startFrame,slice(seg.audio,0,cut),seg.volume,seg.fadeSec);rightId=addSegmentLocked(seg.track,seg.startFrame+cut,slice(seg.audio,cut,seg.audio.frames),seg.volume,seg.fadeSec).id};afterClipEdit(seg.track,rightId)}
    override fun deleteClip(id:String){val seg=synchronized(lock){segments.firstOrNull{it.id==id}}?:return;pushUndo();synchronized(lock){segments.remove(seg);refreshTrackLocked(seg.track)};afterClipEdit(seg.track,null)}
    override fun duplicateClip(id:String){val seg=synchronized(lock){segments.firstOrNull{it.id==id}}?:return;pushUndo();val nid=synchronized(lock){addSegmentLocked(seg.track,seg.startFrame+seg.audio.frames,seg.audio,seg.volume,seg.fadeSec).id};afterClipEdit(seg.track,nid)}
    override fun moveClip(id:String,deltaSec:Float){val seg=synchronized(lock){segments.firstOrNull{it.id==id}}?:return;synchronized(lock){segments.remove(seg);segments.add(seg.copy(startFrame=(seg.startFrame+deltaSec*SAMPLE_RATE).toInt().coerceAtLeast(0)));refreshTrackLocked(seg.track)};afterClipEdit(seg.track,id)}
    override fun setClipVolume(id:String,volume:Float){val seg=synchronized(lock){segments.firstOrNull{it.id==id}}?:return;synchronized(lock){segments.remove(seg);segments.add(seg.copy(volume=volume.coerceIn(0f,1.5f)));refreshTrackLocked(seg.track)};afterClipEdit(seg.track,id)}
    override fun setClipFade(id:String,fadeSec:Float){val seg=synchronized(lock){segments.firstOrNull{it.id==id}}?:return;synchronized(lock){segments.remove(seg);segments.add(seg.copy(fadeSec=fadeSec.coerceIn(0f,3f)));refreshTrackLocked(seg.track)};afterClipEdit(seg.track,id)}

    // --------------------------------------------------------------- utility

    private fun projectDir(): File = File(appContext.filesDir, "zeno/projects/current")

    private fun durationSecOf(beat: PcmAudio?, voices: Map<TrackId, PcmAudio?>): Float {
        var ms = beat?.durationMs ?: 0L
        for (audio in voices.values) {
            if (audio != null) ms = maxOf(ms, audio.durationMs)
        }
        return ms / 1000f
    }

    private fun clipsOf(beat: PcmAudio?, voices: Map<TrackId, PcmAudio?>): List<ClipUi> {
        val clips=mutableListOf<ClipUi>()
        synchronized(lock){ segments.sortedWith(compareBy({it.track.ordinal},{it.startFrame})).forEach{seg->
            clips.add(ClipUi(seg.id,seg.track,seg.startFrame.toFloat()/SAMPLE_RATE,seg.audio.durationMs/1000f,seg.peaks.ifEmpty{peaksOf(seg.audio)},seg.track.label,seg.volume,seg.fadeSec))
        }}
        if(beat!=null&&beat.frames>0){
            val peaks = synchronized(lock) {
                if (beatPeaksFor !== beat) { beatPeaks = peaksOf(beat); beatPeaksFor = beat }
                beatPeaks
            }
            clips.add(ClipUi("beat",TrackId.BEAT,0f,beat.durationMs/1000f,peaks,TrackId.BEAT.label))
        }
        return clips
    }

    /** Peaks 0..1 per la waveform, normalizzati sul picco della clip. */
    private fun peaksOf(audio: PcmAudio): List<Float> {
        val count = (audio.durationMs / 1000f * 5f).roundToInt().coerceIn(40, 160)
        val bucket = maxOf(1, audio.frames / count)
        val peaks = FloatArray(count)
        var globalPeak = 0f
        for (b in 0 until count) {
            val from = b * bucket
            val to = minOf(audio.frames, from + bucket)
            var peak = 0f
            for (f in from until to) {
                for (c in 0 until audio.channels) {
                    val a = abs(audio.samples[f * audio.channels + c])
                    if (a > peak) peak = a
                }
            }
            peaks[b] = peak
            if (peak > globalPeak) globalPeak = peak
        }
        val divisor = maxOf(globalPeak, 0.05f)
        return peaks.map { (it / divisor).coerceIn(0.02f, 1f) }
    }

    private fun takePersistable(uri: Uri) {
        runCatching {
            appContext.contentResolver.takePersistableUriPermission(
                uri, Intent.FLAG_GRANT_READ_URI_PERMISSION,
            )
        }
    }

    private fun queryDisplayName(uri: Uri): String {
        runCatching {
            appContext.contentResolver.query(
                uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null,
            )?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (idx >= 0) cursor.getString(idx)?.let { return it }
                }
            }
        }
        return uri.lastPathSegment?.substringAfterLast('/') ?: "Demo"
    }

    /** Copia la demo scelta in filesDir: il client online lavora su File. */
    private fun copyUriToImports(uri: Uri, displayName: String): File {
        val ext = displayName.substringAfterLast('.', "")
            .lowercase().filter { it.isLetterOrDigit() }
            .ifEmpty { extensionForMime(appContext.contentResolver.getType(uri)) }
        val base = displayName.substringBeforeLast('.')
            .replace(Regex("[^A-Za-z0-9._-]"), "_").ifBlank { "demo" }
        val dir = File(appContext.filesDir, "zeno/imports").apply { mkdirs() }
        val dest = File(dir, "$base.$ext")
        if (uri.scheme == "file" && uri.path == dest.absolutePath) return dest
        val input = appContext.contentResolver.openInputStream(uri)
            ?: throw IllegalStateException("File demo non leggibile")
        var total = 0L
        input.use { ins ->
            dest.outputStream().use { out ->
                val buf = ByteArray(64 * 1024)
                while (true) {
                    val n = ins.read(buf)
                    if (n < 0) break
                    total += n
                    if (total > MAX_DEMO_BYTES) {
                        dest.delete()
                        throw OnlineSeparationClient.OnlineException(
                            "Traccia oltre 250 MB: esportala più leggera e riprova.",
                        )
                    }
                    out.write(buf, 0, n)
                }
            }
        }
        if (total == 0L) {
            dest.delete()
            throw OnlineSeparationClient.OnlineException("File demo vuoto o non leggibile.")
        }
        return dest
    }

    private fun extensionForMime(mime: String?): String = when (mime?.lowercase()) {
        "audio/mpeg", "audio/mp3" -> "mp3"
        "audio/wav", "audio/x-wav", "audio/wave" -> "wav"
        "audio/mp4", "audio/m4a", "audio/x-m4a" -> "m4a"
        "audio/ogg" -> "ogg"
        "audio/flac", "audio/x-flac" -> "flac"
        "audio/aac" -> "aac"
        else -> "mp3"
    }

    /**
     * Impostazioni per il server online: stesso schema della vecchia app
     * (RemixSettings), produzione automatica senza doppie/sporche/armonie
     * baked: gli stem restano modificabili qui con preset e catena FX.
     */
    private fun onlineSettings(s: ProjectState): JSONObject {
        val production = JSONObject()
            .put("preset", "tutto")
            .put("separate", true)
            .put("separationOnly", true)
            .put("clean", true)
            .put("doubles", false)
            .put("doublesAmount", 0.65)
            .put("doublesWidth", 0.75)
            .put("sporche", false)
            .put("sporcheAmount", "normali")
            .put("harmonies", false)
            .put("harmoniesAmount", 0.45)
            .put("adlibEnhance", false)
            .put("voiceEffects", true)
            .put("delay", true)
            .put("reverb", true)
            .put("balanceDucking", true)
            .put("mix", true)
            .put("master", true)
            .put("finalCheck", true)
            .put("exportWav", true)
            .put("exportMp3", true)
            .put("exportStems", true)
            .put("saveProject", true)
        return JSONObject()
            .put("quality", "professionale")
            .put("preset", "professionale")
            .put("autotuneEnabled", s.liveVocals.enabled)
            .put("autotuneScope", "tutto")
            .put("tuneAmount", s.liveVocals.pitchCorrection.toDouble())
            .put("tuneSpeed", if (s.liveVocals.mode == PitchMode.HARD) 0.96 else 0.38)
            .put("mixMaster", 0.85)
            .put("space", s.fxChain.reverb.amount.toDouble())
            .put("voiceBalance", 1.0)
            .put("beatBalance", 1.0)
            .put("doubler", true)
            .put("production", production)
    }

    /** BPM/tonalità/scala dal meta del server, parsing difensivo. */
    private fun parseMeta(meta: JSONObject): Triple<Int?, MusicalKey?, Scale?> {
        var bpm: Int? = null
        val bpmRaw = meta.optDouble("bpm", 0.0)
        if (bpmRaw in 40.0..240.0) bpm = bpmRaw.roundToInt()

        var key: MusicalKey? = null
        var scale: Scale? = null
        val keyObj = meta.optJSONObject("analysis")?.optJSONObject("key")
        if (keyObj != null) {
            val root = keyObj.optInt("root", -1)
            if (root in 0..11) key = MusicalKey.values()[root]
            scale = scaleFromText(keyObj.optString("scale"))
        }
        if (key == null) {
            val label = meta.optString("keyLabel").trim()
            if (label.isNotEmpty()) {
                val parts = label.split(Regex("\\s+"), limit = 2)
                key = keyFromText(parts[0])
                if (scale == null && parts.size > 1) scale = scaleFromText(parts[1])
            }
        }
        return Triple(bpm, key, scale)
    }

    private fun keyFromText(text: String): MusicalKey? = when (
        text.trim().replace("♯", "#").replace("♭", "b")
    ) {
        "C", "Do" -> MusicalKey.C
        "C#", "Db", "Do#" -> MusicalKey.C_SHARP
        "D", "Re" -> MusicalKey.D
        "D#", "Eb", "Re#" -> MusicalKey.D_SHARP
        "E", "Mi" -> MusicalKey.E
        "F", "Fa" -> MusicalKey.F
        "F#", "Gb", "Fa#" -> MusicalKey.F_SHARP
        "G", "Sol" -> MusicalKey.G
        "G#", "Ab", "Sol#" -> MusicalKey.G_SHARP
        "A", "La" -> MusicalKey.A
        "A#", "Bb", "La#" -> MusicalKey.A_SHARP
        "B", "Si" -> MusicalKey.B
        else -> null
    }

    private fun scaleFromText(text: String): Scale? {
        val t = text.lowercase().replace('-', ' ').trim()
        if (t.isEmpty()) return null
        return when {
            "pentaton" in t && ("maggior" in t || "major" in t) -> Scale.PENTATONIC_MAJOR
            "pentaton" in t -> Scale.PENTATONIC_MINOR
            "armonic" in t || "harmonic" in t -> Scale.MINOR_HARMONIC
            "dor" in t -> Scale.DORIAN
            "cromat" in t || "chromat" in t -> Scale.CHROMATIC
            "maggior" in t || t == "major" -> Scale.MAJOR
            "minor" in t || "melodic" in t || "frig" in t || "lid" in t ||
                "misolid" in t || "locr" in t || "blues" in t -> Scale.MINOR_NATURAL
            else -> null
        }
    }

    private fun friendlyError(e: Exception, fallback: String): String =
        e.message?.takeIf { it.isNotBlank() } ?: fallback

    private fun Boolean?.orFalse(): Boolean = this == true

    companion object {
        private const val SAMPLE_RATE = 44100
        private const val MAX_UNDO = 20
        private const val MAX_DEMO_BYTES = 250L * 1024 * 1024
        private const val PRESET_CUSTOM = "custom"
        private const val PREFS_PRESETS = "zeno-presets"
        private const val PREFS_USER_PRESETS = "user-presets"
    }
}
