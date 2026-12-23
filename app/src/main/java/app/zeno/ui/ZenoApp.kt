package app.zeno.ui

import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import app.zeno.audio.AudioEngine
import app.zeno.data.UpdateInfo
import app.zeno.data.ZenoData

private enum class Screen { HOME, NOTES, EDITOR }

/**
 * Radice UI ZENO. Da chiamare da MainActivity con le implementazioni vere:
 *
 * ```
 * setContent {
 *     ZenoApp(engine = audioEngine, data = zenoData, versionName = "3.0.0")
 * }
 * ```
 *
 * Navigazione: Home → Blocco note / Editor. Il tasto indietro (di sistema e
 * freccia a schermo) torna sempre in Home; dentro l'editor chiude prima gli
 * sheet aperti. In Home l'indietro resta quello di sistema (esce dall'app).
 */
@Composable
fun ZenoApp(
    engine: AudioEngine,
    data: ZenoData,
    versionName: String = "1.0.0",
    modifier: Modifier = Modifier,
) {
    ZenoTheme {
        var screenName by rememberSaveable { mutableStateOf(Screen.HOME.name) }
        val screen = Screen.valueOf(screenName)

        var project by remember { mutableStateOf(engine.state) }
        DisposableEffect(engine) {
            val listener: () -> Unit = { project = engine.state }
            engine.addListener(listener)
            project = engine.state
            onDispose { engine.removeListener(listener) }
        }

        var isOnline by remember { mutableStateOf(data.connectivity.isOnline) }
        DisposableEffect(data.connectivity) {
            val listener: () -> Unit = { isOnline = data.connectivity.isOnline }
            data.connectivity.addListener(listener)
            isOnline = data.connectivity.isOnline
            onDispose { data.connectivity.removeListener(listener) }
        }

        var update by remember { mutableStateOf<UpdateInfo?>(null) }
        var updateDismissed by rememberSaveable { mutableStateOf(false) }
        LaunchedEffect(Unit) {
            data.updates.checkForUpdate { info -> update = info }
        }

        val demoLauncher = rememberLauncherForActivityResult(
            contract = ActivityResultContracts.OpenDocument(),
        ) { uri ->
            if (uri != null) {
                engine.importDemo(uri)
                screenName = Screen.EDITOR.name
            }
        }
        val beatLauncher = rememberLauncherForActivityResult(
            contract = ActivityResultContracts.OpenDocument(),
        ) { uri ->
            if (uri != null) engine.importBeat(uri)
        }

        // Indietro da Note/Editor torna in Home. Gli sheet dell'editor hanno
        // il loro handler più interno e vengono chiusi per primi.
        BackHandler(enabled = screen != Screen.HOME) {
            screenName = Screen.HOME.name
        }

        Box(
            modifier = modifier
                .fillMaxSize()
                .background(ZenoColors.Background),
        ) {
            when (screen) {
                Screen.HOME -> HomeScreen(
                    isOnline = isOnline,
                    update = if (updateDismissed) null else update,
                    versionName = versionName,
                    onOpenNotes = { screenName = Screen.NOTES.name },
                    onRecordNow = {
                        engine.openBlankProject()
                        screenName = Screen.EDITOR.name
                    },
                    onImportDemo = { demoLauncher.launch(arrayOf("audio/*")) },
                    onInstallUpdate = { info -> data.updates.downloadAndInstall(info) },
                    onDismissUpdate = { updateDismissed = true },
                )
                Screen.NOTES -> NotesScreen(
                    notes = data.notes,
                    rhymes = data.rhymes,
                    onBack = { screenName = Screen.HOME.name },
                )
                Screen.EDITOR -> EditorScreen(
                    engine = engine,
                    project = project,
                    onBack = { screenName = Screen.HOME.name },
                    onImportBeat = { beatLauncher.launch(arrayOf("audio/*")) },
                )
            }
        }
    }
}
