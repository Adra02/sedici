package app.zeno.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TextField
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.zeno.audio.AudioEngine
import app.zeno.audio.EffectKind
import app.zeno.audio.ProjectState
import app.zeno.audio.label
import app.zeno.audio.TrackId
import kotlin.math.ceil
import kotlin.math.roundToInt

private sealed interface EditorSheet {
    data object LiveVocals : EditorSheet
    data object KeyScale : EditorSheet
    data class Effect(val kind: EffectKind) : EditorSheet
}

/**
 * Editor stile Voloco: timeline grande con playhead centrale,
 * Vocals 1-4 + Beat, riga preset, catena di 5 cerchi, transport.
 * Tutta la logica audio sta in [engine]: qui solo comandi e stato.
 */
@Composable
fun EditorScreen(
    engine: AudioEngine,
    project: ProjectState,
    onBack: () -> Unit,
    onImportBeat: () -> Unit,
    modifier: Modifier = Modifier,
) {
    var sheetStack by remember { mutableStateOf<List<EditorSheet>>(emptyList()) }
    var showRename by remember { mutableStateOf(false) }
    var showBpm by remember { mutableStateOf(false) }
    var showSavePreset by remember { mutableStateOf(false) }
    var exportResult by remember { mutableStateOf<String?>(null) }
    var dpPerSec by remember { mutableFloatStateOf(28f) }

    fun pushSheet(sheet: EditorSheet) {
        sheetStack = sheetStack + sheet
    }

    fun popSheet() {
        sheetStack = sheetStack.dropLast(1)
    }

    // Indietro chiude prima lo sheet aperto, poi (handler radice) torna in home.
    BackHandler(enabled = sheetStack.isNotEmpty()) { popSheet() }
    // Durante un lavoro lungo, indietro lo annulla invece di uscire.
    BackHandler(enabled = project.isProcessing && sheetStack.isEmpty()) {
        engine.cancelProcessing()
    }

    Box(
        modifier = modifier
            .fillMaxSize()
            .background(ZenoColors.Background),
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .navigationBarsPadding(),
        ) {
            ZenoTopBar(
                title = project.title,
                subtitle = "${project.key?.label ?: "Auto"} ${project.scale.label} · ${project.bpm} BPM",
                onBack = onBack,
                onTitleClick = { showRename = true },
                actions = {
                    RoundIconButton(
                        symbol = "↩",
                        contentDescription = "Annulla ultima modifica",
                        onClick = { engine.undo() },
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    PillChip(
                        text = "Esporta",
                        selected = true,
                        onClick = {
                            engine.exportMix { uri ->
                                exportResult = uri?.toString()
                                    ?: "Esportazione fallita. Riprova."
                            }
                        },
                    )
                },
            )

            // Riga controlli rapidi: Live Vocals, Key & Scale, BPM, zoom timeline.
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                PillChip(
                    text = if (project.liveVocals.enabled) "● Live Vocals" else "Live Vocals",
                    selected = project.liveVocals.enabled,
                    onClick = { pushSheet(EditorSheet.LiveVocals) },
                )
                Spacer(modifier = Modifier.width(8.dp))
                PillChip(
                    text = "${project.key?.label ?: "Auto"} ${project.scale.label} ▾",
                    selected = false,
                    onClick = { pushSheet(EditorSheet.KeyScale) },
                )
                Spacer(modifier = Modifier.width(8.dp))
                PillChip(
                    text = "${project.bpm} BPM",
                    selected = false,
                    onClick = { showBpm = true },
                )
                Spacer(modifier = Modifier.weight(1f))
                RoundIconButton(
                    symbol = "−",
                    contentDescription = "Timeline più piccola",
                    onClick = { dpPerSec = (dpPerSec / 1.4f).coerceAtLeast(10f) },
                    sizeDp = 34,
                )
                Spacer(modifier = Modifier.width(6.dp))
                RoundIconButton(
                    symbol = "+",
                    contentDescription = "Timeline più grande",
                    onClick = { dpPerSec = (dpPerSec * 1.4f).coerceAtMost(90f) },
                    sizeDp = 34,
                )
            }

            // Riga preset.
            LazyRow(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                item { Spacer(modifier = Modifier.width(8.dp)) }
                items(engine.presets) { preset ->
                    PillChip(
                        text = preset.name,
                        selected = preset.id == project.activePresetId,
                        onClick = { engine.applyPreset(preset) },
                    )
                }
                item {
                    PillChip(
                        text = "+ Salva preset",
                        selected = false,
                        onClick = { showSavePreset = true },
                    )
                }
                item { Spacer(modifier = Modifier.width(8.dp)) }
            }

            if (!project.hasBeat) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 4.dp)
                        .clip(RoundedCornerShape(14.dp))
                        .background(ZenoColors.Surface)
                        .border(1.dp, ZenoColors.Outline, RoundedCornerShape(14.dp))
                        .padding(horizontal = 14.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = "Nessun beat nel progetto",
                        color = ZenoColors.TextSecondary,
                        fontSize = 14.sp,
                        modifier = Modifier.weight(1f),
                    )
                    PillChip(text = "Importa beat", selected = false, onClick = onImportBeat)
                }
            }

            Timeline(
                engine = engine,
                project = project,
                dpPerSec = dpPerSec,
                modifier = Modifier.weight(1f).padding(top = 6.dp),
            )

            project.clips.firstOrNull { it.id == project.selectedClipId && it.track != TrackId.BEAT }?.let { clip ->
                Column(Modifier.fillMaxWidth().padding(horizontal=12.dp,vertical=4.dp).clip(RoundedCornerShape(14.dp)).background(ZenoColors.Surface).padding(10.dp)) {
                    Row(horizontalArrangement=Arrangement.spacedBy(8.dp)) {
                        PillChip("✂ Taglia",false,{engine.splitClip(clip.id,project.positionSec)})
                        PillChip("Duplica",false,{engine.duplicateClip(clip.id)})
                        PillChip("Elimina",false,{engine.deleteClip(clip.id)})
                    }
                    Row(verticalAlignment=Alignment.CenterVertically){Text("Volume clip",color=ZenoColors.TextSecondary,fontSize=12.sp,modifier=Modifier.width(82.dp),maxLines=1);Slider(clip.volume,{engine.setClipVolume(clip.id,it)},valueRange=0f..1.5f,modifier=Modifier.weight(1f))}
                    Row(verticalAlignment=Alignment.CenterVertically){Text("Fade",color=ZenoColors.TextSecondary,fontSize=12.sp,modifier=Modifier.width(82.dp),maxLines=1);Slider(clip.fadeSec,{engine.setClipFade(clip.id,it)},valueRange=0f..3f,modifier=Modifier.weight(1f));Text("${clip.fadeSec}s",color=ZenoColors.TextSecondary,fontSize=12.sp)}
                    Text("Trascina la clip per spostarla",color=ZenoColors.TextSecondary,fontSize=12.sp,maxLines=1)
                }
            }
            // Volume della traccia selezionata.
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = project.selectedTrack.label,
                    color = ZenoColors.TextSecondary,
                    fontSize = 13.sp,
                    modifier = Modifier.width(72.dp),
                )
                Slider(
                    value = project.volumeOf(project.selectedTrack),
                    onValueChange = { engine.setTrackVolume(project.selectedTrack, it) },
                    colors = SliderDefaults.colors(
                        thumbColor = ZenoColors.TextPrimary,
                        activeTrackColor = ZenoColors.Accent,
                        inactiveTrackColor = ZenoColors.Outline,
                    ),
                    modifier = Modifier.weight(1f),
                )
                Text(
                    text = "${(project.volumeOf(project.selectedTrack) * 100).roundToInt()}%",
                    color = ZenoColors.TextSecondary,
                    fontSize = 13.sp,
                    modifier = Modifier.width(44.dp),
                    textAlign = TextAlign.End,
                )
            }

            FxChain(
                project = project,
                onOpenEffect = { pushSheet(EditorSheet.Effect(it)) },
                onToggleEffect = { kind ->
                    val current = project.fxChain.get(kind)
                    engine.setEffect(kind, current.copy(enabled = !current.enabled))
                },
            )

            Transport(engine = engine, project = project)
        }

        if (project.isProcessing) {
            ProcessingOverlay(
                label = project.processingLabel.ifBlank { "Lavoro in corso…" },
                progress = project.processingProgress,
                onCancel = { engine.cancelProcessing() },
            )
        }
    }

    // Sheet in cima alla pila.
    when (val sheet = sheetStack.lastOrNull()) {
        EditorSheet.LiveVocals -> LiveVocalsSheet(
            state = project.liveVocals,
            key = project.key,
            scale = project.scale,
            onStateChange = { engine.setLiveVocals(it) },
            onOpenKeyScale = { pushSheet(EditorSheet.KeyScale) },
            onDismiss = { popSheet() },
        )
        EditorSheet.KeyScale -> KeyScaleSheet(
            key = project.key,
            scale = project.scale,
            onKeyScaleChange = { key, scale -> engine.setKeyScale(key, scale) },
            onDismiss = { popSheet() },
        )
        is EditorSheet.Effect -> EffectSheet(
            kind = sheet.kind,
            state = project.fxChain.get(sheet.kind),
            onStateChange = { engine.setEffect(sheet.kind, it) },
            onDismiss = { popSheet() },
        )
        null -> Unit
    }

    if (showRename) {
        TextInputDialog(
            title = "Nome traccia",
            initialValue = project.title,
            confirmLabel = "Salva",
            onConfirm = {
                if (it.isNotBlank()) engine.renameProject(it.trim())
                showRename = false
            },
            onDismiss = { showRename = false },
        )
    }

    if (showSavePreset) {
        TextInputDialog(
            title = "Salva preset",
            initialValue = "",
            confirmLabel = "Salva",
            onConfirm = {
                if (it.isNotBlank()) engine.savePreset(it.trim())
                showSavePreset = false
            },
            onDismiss = { showSavePreset = false },
        )
    }

    if (showBpm) {
        BpmDialog(
            bpm = project.bpm,
            onConfirm = {
                engine.setBpm(it)
                showBpm = false
            },
            onDismiss = { showBpm = false },
        )
    }

    exportResult?.let { result ->
        AlertDialog(
            onDismissRequest = { exportResult = null },
            containerColor = ZenoColors.Surface,
            title = { Text("Esportazione", color = ZenoColors.TextPrimary) },
            text = { Text(result, color = ZenoColors.TextSecondary) },
            confirmButton = {
                TextButton(onClick = { exportResult = null }) {
                    Text("OK", color = ZenoColors.TextPrimary)
                }
            },
        )
    }

    project.errorMessage?.let { error ->
        AlertDialog(
            onDismissRequest = { engine.clearError() },
            containerColor = ZenoColors.Surface,
            title = { Text("Qualcosa è andato storto", color = ZenoColors.TextPrimary) },
            text = { Text(error, color = ZenoColors.TextSecondary) },
            confirmButton = {
                TextButton(onClick = { engine.clearError() }) {
                    Text("OK", color = ZenoColors.TextPrimary)
                }
            },
        )
    }
}

@Composable
private fun Timeline(
    engine: AudioEngine,
    project: ProjectState,
    dpPerSec: Float,
    modifier: Modifier = Modifier,
) {
    val rulerHeight = 24.dp
    val position by rememberUpdatedState(project.positionSec)
    val zoom by rememberUpdatedState(dpPerSec)
    val displayDuration = maxOf(project.durationSec, 60f)

    Row(modifier = modifier.fillMaxWidth()) {
        // Etichette tracce con Mute/Solo.
        Column(modifier = Modifier.width(96.dp).fillMaxHeight()) {
            Spacer(modifier = Modifier.height(rulerHeight))
            TrackId.entries.forEach { track ->
                TrackLabel(
                    modifier = Modifier.weight(if (track == TrackId.BEAT) 1.15f else 1f),
                    track = track,
                    selected = track == project.selectedTrack,
                    muted = track in project.mutedTracks,
                    solo = track in project.soloTracks,
                    onSelect = { engine.selectTrack(track) },
                    onToggleMute = {
                        engine.setTrackMuted(track, track !in project.mutedTracks)
                    },
                    onToggleSolo = {
                        engine.setTrackSolo(track, track !in project.soloTracks)
                    },
                )
            }
        }

        BoxWithConstraints(
            modifier = Modifier
                .weight(1f)
                .fillMaxHeight()
                .clipToBounds()
                .pointerInput(displayDuration) {
                    detectDragGestures { change, dragAmount ->
                        change.consume()
                        val deltaSec = dragAmount.x / density / zoom
                        engine.seekTo(
                            (position - deltaSec).coerceIn(0f, displayDuration),
                        )
                    }
                },
        ) {
            val timelineWidth = maxWidth
            val centerX = timelineWidth / 2
            Column(modifier = Modifier.fillMaxSize()) {
                // Righello dei secondi: tocca per spostare il playhead.
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(rulerHeight)
                        .pointerInput(Unit) {
                            detectTapGestures { offset ->
                                val deltaSec = (offset.x / density - centerX.value) / zoom
                                engine.seekTo(
                                    (position + deltaSec).coerceIn(0f, displayDuration),
                                )
                            }
                        },
                ) {
                    val stepSec = when {
                        dpPerSec < 18f -> 10
                        dpPerSec < 36f -> 5
                        else -> 2
                    }
                    var sec = 0
                    while (sec <= ceil(displayDuration).toInt()) {
                        val x = centerX + ((sec - project.positionSec) * dpPerSec).dp
                        if (x >= (-40).dp && x <= timelineWidth) {
                            Column(
                                modifier = Modifier
                                    .offset(x = x)
                                    .width(40.dp),
                            ) {
                                Text(
                                    text = "${sec}s",
                                    color = ZenoColors.TextSecondary,
                                    fontSize = 10.sp,
                                )
                                Box(
                                    modifier = Modifier
                                        .width(1.dp)
                                        .height(6.dp)
                                        .background(ZenoColors.Outline),
                                )
                            }
                        }
                        sec += stepSec
                    }
                }

                TrackId.entries.forEach { track ->
                    val selected = track == project.selectedTrack
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .weight(if (track == TrackId.BEAT) 1.15f else 1f)
                            .background(
                                if (selected) ZenoColors.LaneSelected else ZenoColors.Lane,
                            )
                            .clickable { engine.selectTrack(track) },
                    ) {
                        HorizontalDivider(
                            color = ZenoColors.Outline,
                            modifier = Modifier.align(Alignment.BottomCenter),
                        )

                        val clips = project.clipsOf(track)
                        if (clips.isEmpty() && selected && track != TrackId.BEAT) {
                            Text(
                                text = if (project.isRecording) "● REC" else "Tocca ● per registrare",
                                color = if (project.isRecording) {
                                    ZenoColors.Record
                                } else {
                                    ZenoColors.TextSecondary
                                },
                                fontSize = 12.sp,
                                modifier = Modifier.align(Alignment.Center),
                            )
                        }

                        clips.forEach { clip ->
                            val clipX = centerX +
                                ((clip.startSec - project.positionSec) * dpPerSec).dp
                            val clipWidth = (clip.durationSec * dpPerSec).dp
                                .coerceAtLeast(56.dp)
                            if (clipX + clipWidth >= 0.dp && clipX <= timelineWidth) {
                                Box(
                                    modifier = Modifier
                                        .offset(x = clipX)
                                        .width(clipWidth)
                                        .fillMaxHeight()
                                        .padding(vertical = 5.dp)
                                        .clip(RoundedCornerShape(8.dp))
                                        .background(ZenoColors.SurfaceHigh)
                                        .pointerInput(clip.id, dpPerSec) {
                                            detectDragGestures { change, drag ->
                                                change.consume()
                                                if (track != TrackId.BEAT) engine.moveClip(clip.id, drag.x / density / dpPerSec)
                                            }
                                        }
                                        .clickable { engine.selectTrack(track); if (track != TrackId.BEAT) engine.selectClip(clip.id) }
                                        .border(
                                            width = if (clip.id == project.selectedClipId) 3.dp else 1.dp,
                                            color = if (clip.id == project.selectedClipId || selected) {
                                                ZenoColors.Accent
                                            } else {
                                                ZenoColors.Outline
                                            },
                                            shape = RoundedCornerShape(8.dp),
                                        ),
                                ) {
                                    WaveformCanvas(
                                        peaks = clip.peaks,
                                        color = if (track == TrackId.BEAT) {
                                            ZenoColors.WaveformBeat
                                        } else {
                                            ZenoColors.Waveform
                                        },
                                        modifier = Modifier
                                            .fillMaxSize()
                                            .padding(vertical = 5.dp, horizontal = 3.dp),
                                    )
                                    if (clip.label.isNotBlank() && clipWidth > 72.dp) {
                                        Text(
                                            text = clip.label,
                                            color = ZenoColors.TextPrimary,
                                            fontSize = 10.sp,
                                            maxLines = 1, softWrap = false, overflow = TextOverflow.Ellipsis,
                                            modifier = Modifier
                                                .align(Alignment.TopStart)
                                                .padding(start = 6.dp, top = 2.dp),
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // Playhead centrale fisso: è la timeline che scorre sotto.
            Column(
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .fillMaxHeight(),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text(text = "▼", color = ZenoColors.TextPrimary, fontSize = 10.sp)
                Box(
                    modifier = Modifier
                        .width(2.dp)
                        .weight(1f)
                        .background(ZenoColors.TextPrimary),
                )
            }
        }
    }
}

@Composable
private fun TrackLabel(
    modifier: Modifier = Modifier,
    track: TrackId,
    selected: Boolean,
    muted: Boolean,
    solo: Boolean,
    onSelect: () -> Unit,
    onToggleMute: () -> Unit,
    onToggleSolo: () -> Unit,
) {
    Column(
        modifier = modifier
            .fillMaxWidth()
            .background(if (selected) ZenoColors.LaneSelected else ZenoColors.Lane)
            .clickable { onSelect() }
            .padding(start = 10.dp, top = 5.dp),
    ) {
        Text(
            text = track.label,
            color = if (selected) ZenoColors.TextPrimary else ZenoColors.TextSecondary,
            fontSize = 12.sp,
            fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
            maxLines = 1,
        )
        Spacer(modifier = Modifier.height(4.dp))
        Row {
            MiniToggle("M", muted, ZenoColors.Record, onToggleMute)
            Spacer(modifier = Modifier.width(5.dp))
            MiniToggle("S", solo, ZenoColors.Accent, onToggleSolo)
        }
    }
}

@Composable
private fun MiniToggle(
    label: String,
    active: Boolean,
    activeColor: Color,
    onClick: () -> Unit,
) {
    Box(
        modifier = Modifier
            .size(22.dp)
            .clip(RoundedCornerShape(6.dp))
            .background(if (active) activeColor else ZenoColors.SurfaceHigh)
            .clickable { onClick() },
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = label,
            color = ZenoColors.TextPrimary,
            fontSize = 11.sp,
            fontWeight = FontWeight.Bold,
        )
    }
}

/** Catena FX → Compressor → EQ → Echo → Reverb: 5 cerchi collegati. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun FxChain(
    project: ProjectState,
    onOpenEffect: (EffectKind) -> Unit,
    onToggleEffect: (EffectKind) -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 8.dp),
    ) {
        Text(
            text = "Catena effetti · tocca per regolare, tieni premuto per accendere/spegnere",
            color = ZenoColors.TextSecondary,
            fontSize = 11.sp,
        )
        Spacer(modifier = Modifier.height(10.dp))
        Box(modifier = Modifier.fillMaxWidth()) {
            HorizontalDivider(
                color = ZenoColors.Outline,
                thickness = 2.dp,
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .padding(horizontal = 36.dp)
                    .offset(y = 31.dp),
            )
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                EffectKind.entries.forEach { kind ->
                    val state = project.fxChain.get(kind)
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        Box(
                            modifier = Modifier
                                .size(64.dp)
                                .clip(CircleShape)
                                .background(ZenoColors.Surface)
                                .combinedClickable(
                                    onClick = { onOpenEffect(kind) },
                                    onLongClick = { onToggleEffect(kind) },
                                ),
                            contentAlignment = Alignment.Center,
                        ) {
                            Canvas(modifier = Modifier.fillMaxSize()) {
                                val stroke = 5f
                                drawCircle(
                                    color = ZenoColors.Outline,
                                    style = Stroke(width = stroke),
                                )
                                if (state.enabled && state.amount > 0f) {
                                    drawArc(
                                        color = ZenoColors.Accent,
                                        startAngle = -90f,
                                        sweepAngle = state.amount * 360f,
                                        useCenter = false,
                                        style = Stroke(width = stroke, cap = StrokeCap.Round),
                                    )
                                }
                            }
                            Text(
                                text = if (state.enabled) {
                                    "${(state.amount * 100).roundToInt()}"
                                } else {
                                    "OFF"
                                },
                                color = if (state.enabled) {
                                    ZenoColors.TextPrimary
                                } else {
                                    ZenoColors.TextSecondary
                                },
                                fontSize = if (state.enabled) 16.sp else 11.sp,
                                fontWeight = FontWeight.Bold,
                            )
                        }
                        Spacer(modifier = Modifier.height(5.dp))
                        Text(
                            text = kind.shortLabel,
                            color = if (state.enabled) {
                                ZenoColors.TextPrimary
                            } else {
                                ZenoColors.TextSecondary
                            },
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun Transport(engine: AudioEngine, project: ProjectState) {
    val transition = rememberInfiniteTransition(label = "recordPulse")
    val pulseAlpha by transition.animateFloat(
        initialValue = 1f,
        targetValue = 0.35f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 550),
            repeatMode = RepeatMode.Reverse,
        ),
        label = "recordAlpha",
    )

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 8.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(modifier = Modifier.width(58.dp)) {
            Text(
                text = formatTime(project.positionSec),
                color = ZenoColors.TextPrimary,
                fontSize = 15.sp,
                fontWeight = FontWeight.Bold,
            )
            Text(
                text = formatTime(project.durationSec),
                color = ZenoColors.TextSecondary,
                fontSize = 12.sp,
            )
        }

        Spacer(modifier = Modifier.weight(1f))
        RoundIconButton(
            symbol = "−10",
            contentDescription = "Indietro 10 secondi",
            onClick = { engine.seekTo((project.positionSec - 10f).coerceAtLeast(0f)) },
            sizeDp = 46,
            fontSizeSp = 13,
        )
        Spacer(modifier = Modifier.width(8.dp))

        // Play/Pausa: grande, bianco, immediato.
        Box(
            modifier = Modifier
                .size(68.dp)
                .clip(CircleShape)
                .background(ZenoColors.TextPrimary)
                .clickable {
                    if (project.isPlaying) engine.pause() else engine.play()
                },
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = if (project.isPlaying) "❚❚" else "▶",
                color = ZenoColors.Background,
                fontSize = 24.sp,
                fontWeight = FontWeight.Bold,
            )
        }
        Spacer(modifier = Modifier.width(8.dp))

        // Record rosso.
        Box(
            modifier = Modifier
                .size(58.dp)
                .clip(CircleShape)
                .background(ZenoColors.SurfaceHigh)
                .border(2.dp, ZenoColors.Record, CircleShape)
                .clickable {
                    if (project.isRecording) {
                        engine.stopRecording()
                    } else {
                        val track = if (project.selectedTrack == TrackId.BEAT) {
                            TrackId.VOCALS_1
                        } else {
                            project.selectedTrack
                        }
                        engine.startRecording(track)
                    }
                },
            contentAlignment = Alignment.Center,
        ) {
            Box(
                modifier = Modifier
                    .size(if (project.isRecording) 22.dp else 26.dp)
                    .alpha(if (project.isRecording) pulseAlpha else 1f)
                    .clip(
                        if (project.isRecording) {
                            RoundedCornerShape(5.dp)
                        } else {
                            CircleShape
                        },
                    )
                    .background(ZenoColors.Record),
            )
        }
        Spacer(modifier = Modifier.width(8.dp))
        RoundIconButton(
            symbol = "+10",
            contentDescription = "Avanti 10 secondi",
            onClick = {
                engine.seekTo(
                    (project.positionSec + 10f)
                        .coerceAtMost(maxOf(project.durationSec, project.positionSec)),
                )
            },
            sizeDp = 46,
            fontSizeSp = 13,
        )
        Spacer(modifier = Modifier.weight(1f))
        Spacer(modifier = Modifier.width(58.dp))
    }
}

@Composable
private fun ProcessingOverlay(
    label: String,
    progress: Float?,
    onCancel: () -> Unit,
) {
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color.Black.copy(alpha = 0.78f))
            .clickable { },
        contentAlignment = Alignment.Center,
    ) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            modifier = Modifier.padding(horizontal = 36.dp),
        ) {
            CircularProgressIndicator(color = ZenoColors.TextPrimary)
            Spacer(modifier = Modifier.height(18.dp))
            Text(
                text = label,
                color = ZenoColors.TextPrimary,
                fontSize = 17.sp,
                fontWeight = FontWeight.Bold,
                textAlign = TextAlign.Center,
            )
            if (progress != null) {
                Spacer(modifier = Modifier.height(14.dp))
                LinearProgressIndicator(
                    progress = { progress.coerceIn(0f, 1f) },
                    color = ZenoColors.Accent,
                    trackColor = ZenoColors.Outline,
                    modifier = Modifier.fillMaxWidth(),
                )
                Spacer(modifier = Modifier.height(8.dp))
                Text(
                    text = "${(progress * 100).roundToInt()}%",
                    color = ZenoColors.TextSecondary,
                    fontSize = 14.sp,
                )
            }
            Spacer(modifier = Modifier.height(22.dp))
            PillChip(text = "Annulla", selected = false, onClick = onCancel)
        }
    }
}

@Composable
private fun TextInputDialog(
    title: String,
    initialValue: String,
    confirmLabel: String,
    onConfirm: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    var value by remember { mutableStateOf(initialValue) }
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = ZenoColors.Surface,
        title = { Text(title, color = ZenoColors.TextPrimary) },
        text = {
            TextField(
                value = value,
                onValueChange = { value = it },
                singleLine = true,
                colors = darkTextFieldColors(),
            )
        },
        confirmButton = {
            TextButton(onClick = { onConfirm(value) }) {
                Text(confirmLabel, color = ZenoColors.TextPrimary)
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text("Annulla", color = ZenoColors.TextSecondary)
            }
        },
    )
}

@Composable
private fun BpmDialog(
    bpm: Int,
    onConfirm: (Int) -> Unit,
    onDismiss: () -> Unit,
) {
    var value by remember { mutableFloatStateOf(bpm.toFloat()) }
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = ZenoColors.Surface,
        title = { Text("BPM", color = ZenoColors.TextPrimary) },
        text = {
            Column {
                Text(
                    text = "${value.roundToInt()} BPM",
                    color = ZenoColors.TextPrimary,
                    fontSize = 22.sp,
                    fontWeight = FontWeight.Bold,
                )
                Slider(
                    value = value,
                    onValueChange = { value = it },
                    valueRange = 60f..180f,
                    colors = SliderDefaults.colors(
                        thumbColor = ZenoColors.TextPrimary,
                        activeTrackColor = ZenoColors.Accent,
                        inactiveTrackColor = ZenoColors.Outline,
                    ),
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    PillChip(
                        text = "−1",
                        selected = false,
                        onClick = { value = (value - 1f).coerceAtLeast(60f) },
                    )
                    PillChip(
                        text = "+1",
                        selected = false,
                        onClick = { value = (value + 1f).coerceAtMost(180f) },
                    )
                }
            }
        },
        confirmButton = {
            TextButton(onClick = { onConfirm(value.roundToInt()) }) {
                Text("Salva", color = ZenoColors.TextPrimary)
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text("Annulla", color = ZenoColors.TextSecondary)
            }
        },
    )
}
