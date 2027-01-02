package app.zeno.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.clickable
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import android.content.Context
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.view.Gravity
import android.view.ViewGroup
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import app.zeno.data.NotesRepository
import app.zeno.data.RhymeSections
import app.zeno.data.RhymingDictionary
import app.zeno.data.VerseGenerator
import app.zeno.BeatPlayer
import app.zeno.data.StudioShare
import androidx.compose.ui.platform.LocalContext
import app.zeno.data.UpdateInfo
import kotlin.math.roundToInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal data class EditorTextStats(val lastWord: String, val usedEndings: Set<String>, val lineCount: Int)

internal fun analyzeEditorText(text: String): EditorTextStats {
    val endings = mutableSetOf<String>()
    var lines = 0
    text.lineSequence().forEach { line ->
        val trimmed = line.trim()
        if (trimmed.isNotEmpty()) {
            lines++
            val ending = trimmed.substring(trimmed.indexOfLast { it.isWhitespace() } + 1)
                .trim { !it.isLetterOrDigit() && it != '\'' }.lowercase()
            if (ending.isNotBlank()) endings += ending
        }
    }
    var end = text.length
    while (end > 0 && text[end - 1].isWhitespace()) end--
    var start = end
    while (start > 0 && !text[start - 1].isWhitespace()) start--
    val last = text.substring(start, end).trim { !it.isLetterOrDigit() && it != '\'' }
    return EditorTextStats(last, endings, lines)
}

internal fun undoRhymedText(currentText: String, previousText: String, generatedText: String): String? =
    previousText.takeIf { currentText == generatedText }

/**
 * Blocco note libero (testo esatto, niente raggruppamenti) + rimario.
 * Le rime si aggiornano sull'ultima parola scritta; toccando una rima
 * crea la barra successiva adatta al testo, chiusa con quella rima.
 * Salvataggio automatico a ogni modifica.
 */
@Composable
fun NotesScreen(
    notes: NotesRepository,
    rhymes: RhymingDictionary,
    beat: BeatPlayer,
    update: UpdateInfo?,
    onImportBeat: () -> Unit,
    onInstallUpdate: (UpdateInfo) -> Unit,
    onDismissUpdate: () -> Unit,
    onBack: () -> Unit = {},
    modifier: Modifier = Modifier,
    updateMessage: String = "",
) {
    var text by remember { mutableStateOf(notes.loadNote()) }
    var searchWord by remember { mutableStateOf("") }
    var rhymeResults by remember { mutableStateOf(RhymeSections()) }
    var rhymeWord by remember { mutableStateOf("") }
    var searching by remember { mutableStateOf(false) }
    var generating by remember { mutableStateOf(false) }
    var rhymeUndo by remember { mutableStateOf<Pair<String, String>?>(null) }
    var confirmDeleteAll by remember { mutableStateOf(false) }
    var undoClearAvailable by remember { mutableStateOf(false) }
    var clearMessage by remember { mutableStateOf("") }
    var studioMessage by remember { mutableStateOf("") }
    var openingStudio by remember { mutableStateOf(false) }
    // Invio a Zeno REC in preparazione: uscendo dal progetto si annulla,
    // Zeno REC non deve aprirsi da solo dopo.
    val studioCancel = remember { object { var value: (() -> Unit)? = null } }
    DisposableEffect(Unit) { onDispose { studioCancel.value?.invoke() } }
    val appContext = LocalContext.current.applicationContext
    val scope = rememberCoroutineScope()
    val pendingCursorEnd = remember { object { var value = false; var showKeyboard = false } }
    // Parola al cursore: se utente torna indietro a correggere una
    // barra vecchia, le rime devono seguire quella parola, non la fine.
    val cursorWordState = remember { mutableStateOf("") }
    val hasSelectionState = remember { mutableStateOf(false) }
    val focusManager = LocalFocusManager.current
    val density = LocalDensity.current
    val imeVisible = WindowInsets.ime.getBottom(density) > 0
    // Telefono in orizzontale con tastiera aperta: spazio pochissimo,
    // testata e onde si nascondono per lasciare posto a scrivere.
    val compact = imeVisible && LocalConfiguration.current.screenHeightDp < 500
    // Ultimo testo gia' presente nell'editor: evita di ricopiare tutto
    // il testo a ogni ricomposizione (col beat che suona sono 10/s).
    val editorText = remember { object { var value: String? = null } }
    val editorRef = remember { object { var value: EditText? = null } }

    var textStats by remember { mutableStateOf(EditorTextStats("", emptySet(), 0)) }
    LaunchedEffect(text) {
        val snapshot = text
        val stats = withContext(Dispatchers.Default) { analyzeEditorText(snapshot) }
        if (text == snapshot) textStats = stats
    }
    val lastWord = textStats.lastWord
    val effectiveWord = when {
        searchWord.isNotBlank() -> searchWord.trim()
        cursorWordState.value.isNotBlank() -> cursorWordState.value
        else -> lastWord
    }

    // Parola corrente sempre aggiornata per il callback asincrono:
    // confrontare con valori catturati al lancio lascerebbe passare
    // risposte stantie (effectiveWord == lastWord catturati sono uguali).
    val currentWord by rememberUpdatedState(effectiveWord)
    LaunchedEffect(effectiveWord) {
        if (effectiveWord.length < 2) {
            rhymeResults = RhymeSections(); searching=false
            rhymeWord = effectiveWord
        } else {
            val requestedWord = effectiveWord; searching=true
            rhymes.rhymesFor(requestedWord) { results ->
                if (requestedWord == currentWord) {
                    rhymeResults = results; searching=false
                    rhymeWord = requestedWord
                }
            }
        }
    }

    // Finali gia' usati: calcolati solo quando il testo cambia, non a
    // ogni ricomposizione (con testo lungo bloccava la schermata).
    val usedEndings = textStats.usedEndings
    val lineCount = textStats.lineCount

    // Tastiera aperta/chiusa: l'editor cambia altezza. Senza questo il
    // cursore puo' finire nascosto sotto la tastiera o restare spazio
    // vuoto in fondo quando la tastiera si chiude.
    LaunchedEffect(imeVisible) {
        editorRef.value?.post {
            val editor = editorRef.value ?: return@post
            runCatching {
                val content = editor.layout?.height ?: 0
                val maxScroll = maxOf(0, content + editor.paddingTop + editor.paddingBottom - editor.height)
                if (editor.scrollY > maxScroll) editor.scrollY = maxScroll
                // Solo all'apertura: alla chiusura non strappare la vista
                // da dove sta leggendo per riportarla al cursore.
                if (imeVisible && editor.isFocused && !editor.hasSelection()) {
                    editor.bringPointIntoView(editor.selectionEnd.coerceAtLeast(0))
                }
            }
        }
    }
    // Indietro con selezione attiva: chiudi la selezione, non l'app.
    BackHandler(enabled = hasSelectionState.value) {
        editorRef.value?.let { editor ->
            runCatching { editor.setSelection(editor.selectionEnd.coerceAtLeast(0)) }
        }
    }

    Column(
        modifier = modifier
            .fillMaxSize()
            .background(ZenoColors.Background)
            .statusBarsPadding()
            .navigationBarsPadding()
            .imePadding(),
    ) {
        if(!compact) Column(Modifier.fillMaxWidth().padding(horizontal=16.dp,vertical=12.dp)){
            Row(verticalAlignment=Alignment.Top){
                Text("‹",color=ZenoColors.TextPrimary,fontSize=28.sp,modifier=Modifier.semantics{role=Role.Button;contentDescription="Torna ai progetti"}.clickable{onBack()}.padding(start=4.dp,end=16.dp,top=10.dp,bottom=10.dp))
                Text("Zeno Start",color=ZenoColors.TextPrimary,fontSize=24.sp,modifier=Modifier.weight(1f))
                Column(horizontalAlignment=Alignment.End){
                    Text("$lineCount barre",color=ZenoColors.TextSecondary,fontSize=12.sp)
                    if(text.isNotEmpty()) Text("Cancella tutto",color=Color(0xFFFF6B6B),fontSize=12.sp,modifier=Modifier.semantics{role=Role.Button}.clickable{confirmDeleteAll=true}.padding(top=14.dp,bottom=14.dp,start=12.dp))
                }
            }
            if(update!=null){Spacer(Modifier.height(8.dp));Row(verticalAlignment=Alignment.CenterVertically){Text("Aggiornamento ${update.versionName}",color=ZenoColors.TextPrimary,maxLines=1,overflow=TextOverflow.Ellipsis,modifier=Modifier.weight(1f));PillChip("Aggiorna",true,{onInstallUpdate(update)});Spacer(Modifier.width(8.dp));PillChip("Dopo",false,onDismissUpdate)}}
            if(updateMessage.isNotBlank()) Text(updateMessage,color=ZenoColors.TextSecondary,fontSize=12.sp,modifier=Modifier.padding(top=4.dp))
            Spacer(Modifier.height(8.dp))
            Row(verticalAlignment=Alignment.CenterVertically){
                PillChip(if(openingStudio)"Apro Zeno REC…" else "Apri in Zeno REC",true,{
                    if(!openingStudio){
                        openingStudio=true; studioMessage=""
                        // Fotografia di adesso: il testo VERO a schermo
                        // nell'EditText (fonte primaria), con lo stato
                        // Compose come riserva: mai mandare il solo beat
                        // se a schermo c'e' un testo.
                        // Vuoto a schermo = vuoto vero (testo cancellato):
                        // mai ripiegare sullo stato Compose, potrebbe
                        // essere il testo vecchio gia' cancellato.
                        val onScreen=runCatching{editorRef.value?.text?.toString()}.getOrNull()
                        val snapshot=onScreen ?: text
                        val beatFile=beat.beatFileForShare()
                        val beatUri=beat.beatUriForShare()
                        val beatName=beat.name
                        scope.launch{
                            // Flush vero su disco prima di inviare (fuori
                            // dal main): niente testo solo in debounce.
                            withContext(Dispatchers.IO){
                                runCatching{notes.saveNote(snapshot);notes.flush()}
                            }
                            studioCancel.value=StudioShare.openInStudio(
                                appContext,snapshot,beatFile,beatUri,beatName,
                                onError={err->openingStudio=false;studioMessage=err},
                                onSuccess={
                                    // Sblocco solo a Zeno REC aperta davvero:
                                    // niente timer che riabilita il pulsante
                                    // mentre un beat grande si sta copiando
                                    // (doppio tocco = doppio invio).
                                    openingStudio=false
                                    if(beat.playing||beat.wantPlay)beat.pause()
                                },requireText=true)
                        }
                    }
                })
                if(studioMessage.isNotBlank()){Spacer(Modifier.width(8.dp));Text(studioMessage,color=Color(0xFFFF6B6B),fontSize=12.sp,modifier=Modifier.weight(1f))}
            }
        }

        if (undoClearAvailable || clearMessage.isNotBlank()) {
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (clearMessage.isNotBlank()) {
                    Text(clearMessage, color = Color(0xFFFF6B6B), modifier = Modifier.weight(1f))
                } else {
                    Text("Testo cancellato.", color = ZenoColors.TextSecondary, modifier = Modifier.weight(1f))
                    TextButton(onClick = {
                        scope.launch {
                            val restored = withContext(Dispatchers.IO) { notes.restoreClearedNote() }
                            if (restored != null) {
                                text = restored
                                editorRef.value?.let { editor ->
                                    editor.setText(restored)
                                    editor.setSelection(restored.length)
                                }
                                undoClearAvailable = false
                                clearMessage = ""
                            } else {
                                clearMessage = "Non riesco a ripristinare la copia."
                            }
                        }
                    }) { Text("Annulla") }
                }
            }
        }

        if(confirmDeleteAll){
            AlertDialog(
                onDismissRequest={confirmDeleteAll=false},
                title={Text("Cancella tutto?")},
                text={Text("Cancelli tutto il testo scritto. Prima ne salvo una copia ripristinabile.")},
                confirmButton={TextButton(onClick={
                    confirmDeleteAll=false
                    clearMessage = ""
                    scope.launch {
                        val cleared = withContext(Dispatchers.IO) { notes.clearWithUndo() }
                        if (cleared) {
                            editorRef.value?.let { editor ->
                                runCatching { editor.text.clear(); editor.setSelection(0) }
                            }
                            text = ""
                            searchWord = ""
                            undoClearAvailable = true
                        } else {
                            clearMessage = "Non posso cancellare il testo senza aver verificato la copia."
                        }
                    }
                }){Text("Cancella tutto")}},
                dismissButton={TextButton(onClick={confirmDeleteAll=false}){Text("Annulla")}},
            )
        }
        Row(Modifier.fillMaxWidth().background(ZenoColors.Surface).padding(horizontal=16.dp,vertical=8.dp),verticalAlignment=Alignment.CenterVertically){
            if(beat.name.isNotBlank()){
                PillChip(if(beat.playing||beat.wantPlay)"❚❚ Pausa" else "▶ Play",beat.playing||beat.wantPlay,{beat.toggle()})
                Spacer(Modifier.width(8.dp)); PillChip("↺ Da capo",false,{beat.restart()})
                Spacer(Modifier.width(8.dp)); Text(if(beat.error.isNotBlank())beat.error else beat.name,color=ZenoColors.TextSecondary,fontSize=13.sp,maxLines=1,overflow=TextOverflow.Ellipsis,modifier=Modifier.weight(1f))
                PillChip("Cambia",false,onImportBeat)
            }else{
                Text("Beat mentre scrivi",color=ZenoColors.TextSecondary,fontSize=13.sp,modifier=Modifier.weight(1f))
                PillChip("Metti beat",false,onImportBeat)
            }
        }
        if(!compact&&beat.name.isNotBlank()&&beat.durationMs>0){
            Column(Modifier.fillMaxWidth().background(ZenoColors.Surface).padding(horizontal=16.dp,vertical=4.dp)){
                var scrubSecond by remember(beat.name){mutableStateOf<Int?>(null)}
                val shownMs=(scrubSecond?.times(1000))?:beat.positionMs
                Canvas(Modifier.fillMaxWidth().height(48.dp)
                    .semantics{contentDescription="Barra del beat: tocca o scorri per partire da quel secondo"}
                    .pointerInput(beat.durationMs){
                        detectTapGestures{off->
                            val sec=((off.x/size.width)*beat.durationMs/1000f).roundToInt()
                            scrubSecond=sec; beat.playFromSecond(sec); scrubSecond=null
                        }
                    }
                    .pointerInput(beat.durationMs){
                        detectDragGestures(
                            onDragStart={off->scrubSecond=((off.x/size.width)*beat.durationMs/1000f).roundToInt()},
                            onDrag={change,_->
                                change.consume()
                                scrubSecond=((change.position.x/size.width)*beat.durationMs/1000f).roundToInt()
                                    .coerceIn(0,beat.durationMs/1000)
                            },
                            onDragEnd={scrubSecond?.let{beat.playFromSecond(it)};scrubSecond=null},
                            onDragCancel={scrubSecond=null},
                        )
                    }){
                    val bars=if(beat.peaks.isNotEmpty())beat.peaks else List(70){0.25f}
                    val step=size.width/bars.size
                    val progress=if(beat.durationMs>0)shownMs.toFloat()/beat.durationMs else 0f
                    bars.forEachIndexed{i,peak->
                        val x=step*i+step/2; val half=peak.coerceIn(0.06f,1f)*(size.height/2-2f)
                        drawLine(if(i.toFloat()/bars.size<=progress)ZenoColors.WaveformBeat else ZenoColors.Waveform,
                            Offset(x,size.height/2-half),Offset(x,size.height/2+half),strokeWidth=2.5f,cap=StrokeCap.Round)
                    }
                }
                Text("${fmtSec(shownMs)} / ${fmtSec(beat.durationMs)}",color=ZenoColors.TextSecondary,fontSize=12.sp,maxLines=1)
            }
        }
        // Barra rimario.
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .background(ZenoColors.Surface)
                .padding(horizontal = 16.dp, vertical = 10.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = when {
                        generating -> "Creo la frase…"
                        rhymeWord.isBlank() -> "Rime"
                        else -> "Rime con “$rhymeWord”"
                    },
                    color = ZenoColors.TextPrimary,
                    fontSize = 14.sp,maxLines=1,overflow=TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                Box(modifier = Modifier.width(132.dp)) {
                    TextField(
                        value = searchWord,
                        onValueChange = { searchWord = it.replace(Regex("[\\s]+"), " ").take(40) },
                        keyboardOptions = KeyboardOptions(
                            capitalization = KeyboardCapitalization.None,
                            autoCorrectEnabled = false,
                            imeAction = ImeAction.Search,
                        ),
                        keyboardActions = KeyboardActions(onSearch = { focusManager.clearFocus() }),
                        placeholder = {
                            Text("Cerca rima…", color = ZenoColors.TextSecondary, fontSize = 13.sp)
                        },
                        singleLine = true,
                        textStyle = TextStyle(color = ZenoColors.TextPrimary, fontSize = 14.sp),
                        colors = darkTextFieldColors(),
                    )
                }
            }
            Spacer(modifier = Modifier.height(8.dp))
            rhymeUndo?.let { (previousText, generatedText) ->
                if (generatedText == text) {
                    TextButton(
                        modifier = Modifier.align(Alignment.End),
                        onClick = {
                            val restored = undoRhymedText(text, previousText, generatedText)
                            if (restored != null) {
                                pendingCursorEnd.value = true
                                pendingCursorEnd.showKeyboard = imeVisible
                                text = restored
                                runCatching { notes.saveNote(restored) }
                            }
                            rhymeUndo = null
                        },
                    ) { Text("Annulla rima") }
                }
            }
            if (rhymeResults.perfect.isEmpty() && rhymeResults.imperfect.isEmpty()) {
                Text(
                    text = if (effectiveWord.length < 2) {
                        "Scrivi una parola e qui compaiono le rime."
                    } else if (searching) {
                        "Cerco rime…"
                    } else {
                        "Nessuna rima trovata."
                    },
                    color = ZenoColors.TextSecondary,
                    fontSize = 13.sp,
                )
            } else {
                // Come cercarime.it: prima le perfette, poi le imperfette separate.
                val onRhymeTap: (String) -> Unit = { rhyme ->
                    // Tocco rima: crea la barra successiva adatta al testo
                    // e chiusa con la rima scelta. Generazione fuori dal
                    // thread principale: prima bloccava l'app fino al crash.
                    if (!generating) {
                        generating = true
                        val snapshot = text
                        scope.launch {
                            val generated = withContext(Dispatchers.Default) {
                                runCatching { VerseGenerator.nextLine(snapshot, rhyme) }
                                    .getOrDefault(rhyme)
                            }
                            generating = false
                            // Se nel frattempo ha scritto altro, non toccare nulla.
                            if (text == snapshot && generated.isNotBlank()) {
                                val separator = when {
                                    text.isEmpty() || text.endsWith("\n") -> ""
                                    else -> "\n"
                                }
                                val updatedText = text + separator + generated
                                rhymeUndo = text to updatedText
                                pendingCursorEnd.value = true
                                // Tastiera com'era: aperta resta aperta, chiusa resta chiusa.
                                pendingCursorEnd.showKeyboard = imeVisible
                                text = updatedText
                                runCatching { notes.saveNote(updatedText) }
                                searchWord = ""
                            }
                        }
                    }
                }
                // Rime già usate come finale nelle sue barre: in fondo e segnalate.
                val perfectShown = remember(rhymeResults, usedEndings) {
                    rhymeResults.perfect.sortedBy { it.lowercase() in usedEndings }
                }
                val imperfectShown = remember(rhymeResults, usedEndings) {
                    rhymeResults.imperfect.sortedBy { it.lowercase() in usedEndings }
                }
                if (perfectShown.isNotEmpty()) {
                    Text("Perfette", color = ZenoColors.TextSecondary, fontSize = 12.sp)
                    Spacer(modifier = Modifier.height(4.dp))
                    LazyRow {
                        items(perfectShown) { rhyme ->
                            PillChip(
                                text = if (rhyme.lowercase() in usedEndings) "$rhyme · già usata" else rhyme,
                                selected = false,
                                onClick = { onRhymeTap(rhyme) },
                                modifier = Modifier.padding(end = 8.dp),
                            )
                        }
                    }
                }
                if (imperfectShown.isNotEmpty()) {
                    Spacer(modifier = Modifier.height(8.dp))
                    Text("Imperfette", color = ZenoColors.TextSecondary, fontSize = 12.sp)
                    Spacer(modifier = Modifier.height(4.dp))
                    LazyRow {
                        items(imperfectShown) { rhyme ->
                            PillChip(
                                text = if (rhyme.lowercase() in usedEndings) "$rhyme · già usata" else rhyme,
                                selected = false,
                                onClick = { onRhymeTap(rhyme) },
                                modifier = Modifier.padding(end = 8.dp),
                            )
                        }
                    }
                }
            }
        }

        // Editor libero a tutto schermo: EditText nativo con altezza
        // limitata all'area rimasta (anche con tastiera aperta), così
        // trascinando in alto/basso il testo scorre davvero e Android
        // mantiene sempre visibile il cursore mentre si scrive.
        AndroidView(
            factory = { context ->
                // Sottoclasse solo per sapere parola al cursore e selezione attiva.
                object : EditText(context) {
                    override fun onSelectionChanged(selStart: Int, selEnd: Int) {
                        super.onSelectionChanged(selStart, selEnd)
                        hasSelectionState.value = selEnd > selStart
                        // Niente copia integrale del testo a ogni movimento
                        // del cursore: si legge l'Editable sul posto.
                        val content = text ?: run { cursorWordState.value = ""; return }
                        if (content.isEmpty()) { cursorWordState.value = ""; return }
                        val word = if (selEnd > selStart) {
                            content.subSequence(
                                selStart.coerceIn(0, content.length),
                                selEnd.coerceIn(0, content.length),
                            ).toString().trim()
                        } else {
                            var a = selStart.coerceIn(0, content.length)
                            var b = a
                            while (a > 0 && !content[a - 1].isWhitespace()) a--
                            while (b < content.length && !content[b].isWhitespace()) b++
                            // Cursore su uno spazio: parola precedente.
                            if (a == b) {
                                var end = a
                                while (end > 0 && content[end - 1].isWhitespace()) end--
                                var start = end
                                while (start > 0 && !content[start - 1].isWhitespace()) start--
                                content.subSequence(start, end).toString()
                            } else content.subSequence(a, b).toString()
                        }.trim { !it.isLetterOrDigit() && it != '\'' }
                        // Solo parole singole: una selezione lunga non e' una ricerca rime.
                        cursorWordState.value =
                            if (word.isNotBlank() && word.none { it.isWhitespace() }) word else ""
                    }
                }.apply {
                    editorRef.value = this
                    isFocusable = true
                    isFocusableInTouchMode = true
                    addTextChangedListener(object : TextWatcher {
                        override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
                        override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
                        override fun afterTextChanged(editable: Editable?) {
                            val newText = editable?.toString().orEmpty()
                            editorText.value = newText
                            if (rhymeUndo?.second != newText) rhymeUndo = null
                            if (newText != text) {
                                text = newText
                                notes.saveNote(newText)
                            }
                        }
                    })
                }
            },
            update = { editor ->
                // Solo modifiche esterne (frase da rima): mai resettare
                // testo/cursore mentre utente scrive o scorre.
                // Niente setText di tutto il testo: si aggiunge solo la
                // parte nuova, cosi' l'editor non rifa' il layout intero.
                if (editorText.value != text) {
                    runCatching {
                        val current = editor.text.toString()
                        when {
                            current == text -> Unit
                            text.startsWith(current) ->
                                editor.append(text.substring(current.length))
                            else -> editor.setText(text)
                        }
                        editorText.value = text
                    }
                }
                if (pendingCursorEnd.value) {
                    pendingCursorEnd.value = false
                    val showKeyboard = pendingCursorEnd.showKeyboard
                    editor.post {
                        runCatching {
                            editor.setSelection(editor.text.length)
                            editor.bringPointIntoView(editor.text.length)
                            editor.scrollY = editor.scrollY.coerceAtLeast(0)
                            if (showKeyboard) {
                                editor.isFocusable = true
                                editor.isFocusableInTouchMode = true
                                editor.requestFocus()
                                editor.setSelection(editor.text.length)
                                val imm = editor.context.getSystemService(
                                    android.content.Context.INPUT_METHOD_SERVICE,
                                ) as InputMethodManager
                                imm.showSoftInput(editor, 0)
                            }
                        }
                    }
                }
            },
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f),
        )
    }
}

@Composable
fun darkTextFieldColors() = TextFieldDefaults.colors(
    focusedContainerColor = Color.Transparent,
    unfocusedContainerColor = Color.Transparent,
    disabledContainerColor = Color.Transparent,
    focusedIndicatorColor = Color.Transparent,
    unfocusedIndicatorColor = Color.Transparent,
    disabledIndicatorColor = Color.Transparent,
    cursorColor = ZenoColors.Accent,
    focusedTextColor = ZenoColors.TextPrimary,
    unfocusedTextColor = ZenoColors.TextPrimary,
)

private fun fmtSec(ms:Int):String{val t=(ms/1000).coerceAtLeast(0);return "%d:%02d".format(t/60,t%60)}
