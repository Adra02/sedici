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
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.view.ActionMode
import android.view.HapticFeedbackConstants
import android.view.Menu
import android.view.MenuItem
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.view.Gravity
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.inputmethod.InputMethodManager
import android.widget.OverScroller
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
) {
    var text by remember { mutableStateOf(notes.loadNote()) }
    var searchWord by remember { mutableStateOf("") }
    var rhymeResults by remember { mutableStateOf(RhymeSections()) }
    var rhymeWord by remember { mutableStateOf("") }
    var searching by remember { mutableStateOf(false) }
    var generating by remember { mutableStateOf(false) }
    var confirmDeleteAll by remember { mutableStateOf(false) }
    var studioMessage by remember { mutableStateOf("") }
    var openingStudio by remember { mutableStateOf(false) }
    // Invio a Zeno REC in preparazione: uscendo dal progetto si annulla,
    // Zeno REC non deve aprirsi da solo dopo.
    val studioCancel = remember { object { var value: (() -> Unit)? = null } }
    DisposableEffect(Unit) { onDispose { studioCancel.value?.invoke() } }
    val appContext = LocalContext.current.applicationContext
    val scope = rememberCoroutineScope()
    val pendingCursorEnd = remember { object { var value = false; var showKeyboard = false } }
    // Parola al cursore: se Alessandro torna indietro a correggere una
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

    val lastWord = remember(text) {
        text.trimEnd()
            .split(Regex("[\\s\\n]+"))
            .lastOrNull()
            ?.trim { !it.isLetterOrDigit() && it != '\'' }
            .orEmpty()
    }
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
    val usedEndings = remember(text) {
        text.lines().map { line ->
            line.trim().split(Regex("\\s+")).lastOrNull()
                ?.trim { !it.isLetterOrDigit() && it != '\'' }?.lowercase().orEmpty()
        }.filter { it.isNotBlank() }.toSet()
    }
    val lineCount = remember(text) { text.lines().count { it.isNotBlank() } }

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


        if(confirmDeleteAll){
            AlertDialog(
                onDismissRequest={confirmDeleteAll=false},
                title={Text("Cancella tutto?")},
                text={Text("Cancelli tutto il testo scritto.")},
                confirmButton={TextButton(onClick={
                    confirmDeleteAll=false
                    editorRef.value?.let{editor->runCatching{editor.text.clear();editor.setSelection(0)}}
                    text="";runCatching{notes.saveNote("")};searchWord=""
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
                        drawLine(if(i.toFloat()/bars.size<=progress)ZenoColors.Accent else ZenoColors.Outline,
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
                                pendingCursorEnd.value = true
                                // Tastiera com'era: aperta resta aperta, chiusa resta chiusa.
                                pendingCursorEnd.showKeyboard = imeVisible
                                text = text + separator + generated
                                runCatching { notes.saveNote(text) }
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
                    setTextIsSelectable(true)
                    // Nel menu selezione nativo aggiungi Cancella tutto.
                    customSelectionActionModeCallback = object : ActionMode.Callback {
                        override fun onCreateActionMode(mode: ActionMode?, menu: Menu?): Boolean {
                            menu?.add(Menu.NONE, 9001, Menu.NONE, "Cancella tutto")
                            return true
                        }
                        override fun onPrepareActionMode(mode: ActionMode?, menu: Menu?) = false
                        override fun onActionItemClicked(mode: ActionMode?, item: MenuItem?): Boolean {
                            if (item?.itemId == 9001) {
                                setText(""); setSelection(0); mode?.finish(); return true
                            }
                            return false
                        }
                        override fun onDestroyActionMode(mode: ActionMode?) {}
                    }
                    layoutParams = ViewGroup.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT,
                    )
                    setText(text)
                    editorText.value = text
                    setSelection(text.length)
                    hint = "Scrivi qui il tuo testo…"
                    setHintTextColor(0xFF9A9A9A.toInt())
                    setTextColor(0xFFFFFFFF.toInt())
                    textSize = 17f
                    setLineSpacing(0f, 1.35f)
                    gravity = Gravity.TOP or Gravity.START
                    background = null
                    inputType = InputType.TYPE_CLASS_TEXT or
                        InputType.TYPE_TEXT_FLAG_MULTI_LINE or
                        InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
                    isSingleLine = false
                    maxLines = Int.MAX_VALUE
                    isVerticalScrollBarEnabled = true
                    scrollBarStyle = android.view.View.SCROLLBARS_INSIDE_OVERLAY
                    overScrollMode = android.view.View.OVER_SCROLL_ALWAYS
                    isNestedScrollingEnabled = true
                    // Padding in dp veri, non pixel: uguale su ogni telefono.
                    val pad = context.resources.displayMetrics.density
                    setPadding((16 * pad).toInt(), (12 * pad).toInt(), (16 * pad).toInt(), (36 * pad).toInt())
                    // Scorrimento fluido: trascinare scorre soltanto e non
                    // apre la tastiera; solo un tocco breve mette il cursore
                    // e apre la tastiera.
                    // Focalizzabile per accessibilita'/tastiera fisica, ma il
                    // tocco lo gestiamo noi: niente tastiera da trascinamento.
                    isFocusable = true
                    isFocusableInTouchMode = false
                    val touchSlop = ViewConfiguration.get(context).scaledTouchSlop
                    val scroller = OverScroller(context).apply { setFriction(0.008f) }
                    var downY = 0f
                    var lastY = 0f
                    var dragging = false
                    var tracker: VelocityTracker? = null
                    var longPressFired = false
                    var downX = 0f
                    var lastTapTime = 0L
                    var lastTapX = 0f
                    var lastTapY = 0f
                    var pendingLongPress: Runnable? = null
                    var selectionAnchorStart = 0
                    var selectionAnchorEnd = 0
                    fun startFallbackSelectionMenu(editor: EditText) {
                        // Se il menu nativo non parte (anche a tastiera aperta),
                        // menu equivalente: selezione parziale resta evidenziata,
                        // Seleziona tutto e Cancella tutto sempre disponibili.
                        val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                        editor.startActionMode(object : ActionMode.Callback {
                            override fun onCreateActionMode(mode: ActionMode?, menu: Menu?): Boolean {
                                // Anche su spazio vuoto/testo vuoto: Incolla deve esserci.
                                if (editor.hasSelection()) {
                                    menu?.add(Menu.NONE, 1, 0, "Copia")
                                    menu?.add(Menu.NONE, 2, 1, "Taglia")
                                }
                                val hasClip = clipboard.primaryClip?.takeIf { it.itemCount > 0 }
                                    ?.getItemAt(0)?.coerceToText(context)?.isNotEmpty() == true
                                if (hasClip) menu?.add(Menu.NONE, 3, 2, "Incolla")
                                if (editor.text.isNotEmpty()) {
                                    menu?.add(Menu.NONE, 4, 3, "Seleziona tutto")
                                    menu?.add(Menu.NONE, 5, 4, "Cancella tutto")
                                }
                                return (menu?.size() ?: 0) > 0
                            }
                            override fun onPrepareActionMode(mode: ActionMode?, menu: Menu?) = false
                            override fun onActionItemClicked(mode: ActionMode?, item: MenuItem?): Boolean {
                                val start = minOf(editor.selectionStart, editor.selectionEnd).coerceAtLeast(0)
                                val end = maxOf(editor.selectionStart, editor.selectionEnd).coerceAtLeast(start)
                                when (item?.itemId) {
                                    1 -> if (end > start) clipboard.setPrimaryClip(
                                        ClipData.newPlainText("Zeno Start", editor.text.subSequence(start, end)))
                                    2 -> if (end > start) {
                                        clipboard.setPrimaryClip(
                                            ClipData.newPlainText("Zeno Start", editor.text.subSequence(start, end)))
                                        editor.text.delete(start, end)
                                    }
                                    3 -> clipboard.primaryClip?.takeIf { it.itemCount > 0 }
                                        ?.getItemAt(0)?.coerceToText(context)?.let { pasted ->
                                            editor.text.replace(start, end, pasted)
                                        }
                                    4 -> {
                                        editor.setSelection(0, editor.text.length)
                                        mode?.finish()
                                        // Menu nuovo con Copia/Taglia ora che c'e' selezione.
                                        editor.post { runCatching { startFallbackSelectionMenu(editor) } }
                                        return true
                                    }
                                    5 -> { editor.text.clear(); editor.setSelection(0) }
                                    else -> return false
                                }
                                mode?.finish(); return true
                            }
                            override fun onDestroyActionMode(mode: ActionMode?) {}
                        }, ActionMode.TYPE_FLOATING)
                    }
                    fun selectWordAt(editor: EditText, x: Float, y: Float) {
                        editor.isFocusable = true
                        editor.isFocusableInTouchMode = true
                        editor.requestFocus()
                        val offset = runCatching { editor.getOffsetForPosition(x, y) }
                            .getOrDefault(editor.text.length)
                            .coerceIn(0, editor.text.length)
                        val content = editor.text.toString()
                        var start = offset
                        var end = offset
                        while (start > 0 && !content[start - 1].isWhitespace()) start--
                        while (end < content.length && !content[end].isWhitespace()) end++
                        selectionAnchorStart = start
                        selectionAnchorEnd = end
                        if (end > start) editor.setSelection(start, end)
                        else editor.setSelection(offset)
                        // Menu nativo Android: Copia / Taglia / Incolla /
                        // Seleziona tutto / Cancella tutto. La tastiera resta
                        // aperta: non nasconderla e non togliere il focus.
                        val nativeStarted = runCatching { editor.performLongClick() }
                            .getOrDefault(false)
                        if (!editor.hasSelection() && end > start) editor.setSelection(start, end)
                        // Niente menu nativo (spazio vuoto, testo vuoto, OEM):
                        // menu nostro sempre, cosi' Incolla/Seleziona tutto ci sono.
                        if (!nativeStarted) {
                            runCatching { startFallbackSelectionMenu(editor) }
                        }
                        editor.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
                    }
                    fun maxScrollY(): Int {
                        val content = layout?.height ?: 0
                        return maxOf(0, content + paddingTop + paddingBottom - height)
                    }
                    fun flingStep() {
                        if (scroller.computeScrollOffset()) {
                            scrollY = scroller.currY.coerceIn(0, maxScrollY())
                            postOnAnimation { flingStep() }
                        }
                    }
                    setOnTouchListener { view, event ->
                        val editor = view as EditText
                        // Con una selezione attiva comanda Android: maniglie,
                        // menu Copia/Taglia/Incolla/Seleziona tutto.
                        if (editor.hasSelection() &&
                            event.actionMasked != MotionEvent.ACTION_DOWN) {
                            return@setOnTouchListener false
                        }
                        when (event.actionMasked) {
                            MotionEvent.ACTION_DOWN -> {
                                if (editor.hasSelection()) {
                                    // Tocco sulle maniglie/selezione: nativo.
                                    return@setOnTouchListener false
                                }
                                scroller.forceFinished(true)
                                downX = event.x
                                downY = event.y; lastY = event.y; dragging = false
                                longPressFired = false
                                tracker?.recycle(); tracker = VelocityTracker.obtain()
                                tracker?.addMovement(event)
                                pendingLongPress?.let { editor.removeCallbacks(it) }
                                val pressX = event.x; val pressY = event.y
                                val runnable = Runnable {
                                    if (!dragging) {
                                        longPressFired = true
                                        selectWordAt(editor, pressX, pressY)
                                    }
                                }
                                pendingLongPress = runnable
                                editor.postDelayed(runnable, 380)
                                true
                            }
                            MotionEvent.ACTION_MOVE -> {
                                tracker?.addMovement(event)
                                if (longPressFired) {
                                    // Pressione lunga + trascina: allarga la selezione.
                                    val offset = runCatching {
                                        editor.getOffsetForPosition(event.x, event.y)
                                    }.getOrDefault(selectionAnchorEnd)
                                        .coerceIn(0, editor.text.length)
                                    when {
                                        offset < selectionAnchorStart ->
                                            editor.setSelection(offset, selectionAnchorEnd)
                                        offset > selectionAnchorEnd ->
                                            editor.setSelection(selectionAnchorStart, offset)
                                        selectionAnchorEnd > selectionAnchorStart ->
                                            editor.setSelection(selectionAnchorStart, selectionAnchorEnd)
                                    }
                                    // Vicino ai bordi: scorri per selezionare oltre.
                                    val edge = 48 * context.resources.displayMetrics.density
                                    if (event.y < edge) {
                                        editor.scrollY = (editor.scrollY - 24).coerceAtLeast(0)
                                    } else if (event.y > editor.height - edge) {
                                        editor.scrollY = (editor.scrollY + 24).coerceAtMost(maxScrollY())
                                    }
                                    return@setOnTouchListener true
                                }
                                // Solo trascinamento verticale = scorrimento. Orizzontale
                                // non deve chiudere tastiera ne' far saltare il testo.
                                if (!dragging && kotlin.math.abs(event.y - downY) > touchSlop &&
                                    kotlin.math.abs(event.y - downY) > kotlin.math.abs(event.x - downX)) {
                                    pendingLongPress?.let { editor.removeCallbacks(it) }
                                    dragging = true
                                    // Tastiera aperta (editor o ricerca rime): chiudila,
                                    // sta scorrendo. Prima con la ricerca aperta restava.
                                    val imm = context.getSystemService(android.content.Context.INPUT_METHOD_SERVICE) as InputMethodManager
                                    imm.hideSoftInputFromWindow(editor.windowToken, 0)
                                    focusManager.clearFocus(force = true)
                                    editor.clearFocus()
                                    editor.isFocusableInTouchMode = false
                                } else if (!dragging && kotlin.math.abs(event.x - downX) > touchSlop) {
                                    pendingLongPress?.let { editor.removeCallbacks(it) }
                                }
                                if (dragging) {
                                    val dy = (lastY - event.y) * 1.18f
                                    editor.scrollY = (editor.scrollY + dy.roundToInt()).coerceIn(0, maxScrollY())
                                }
                                lastY = event.y
                                true
                            }
                            MotionEvent.ACTION_UP -> {
                                pendingLongPress?.let { editor.removeCallbacks(it) }
                                if (longPressFired) {
                                    tracker?.recycle(); tracker = null
                                    return@setOnTouchListener true
                                }
                                tracker?.addMovement(event)
                                if (dragging) {
                                    tracker?.computeCurrentVelocity(1000)
                                    val velocity = (-(tracker?.yVelocity ?: 0f) * 1.18f).roundToInt()
                                    if (kotlin.math.abs(velocity) > ViewConfiguration.get(context).scaledMinimumFlingVelocity) {
                                        scroller.fling(0, editor.scrollY, 0, velocity, 0, 0, 0, maxScrollY())
                                        editor.postOnAnimation { flingStep() }
                                    }
                                } else if (System.currentTimeMillis() - lastTapTime < 320 &&
                                    kotlin.math.abs(event.x - lastTapX) < touchSlop * 3 &&
                                    kotlin.math.abs(event.y - lastTapY) < touchSlop * 3) {
                                    // Doppio tocco: seleziona la parola.
                                    lastTapTime = 0L
                                    selectWordAt(editor, event.x, event.y)
                                } else {
                                    lastTapTime = System.currentTimeMillis()
                                    lastTapX = event.x; lastTapY = event.y
                                    // Tocco breve: cursore lì e tastiera aperta.
                                    editor.isFocusable = true
                                    editor.isFocusableInTouchMode = true
                                    editor.requestFocus()
                                    val offset = runCatching {
                                        editor.getOffsetForPosition(event.x, event.y)
                                    }.getOrDefault(editor.text.length)
                                    editor.setSelection(offset.coerceIn(0, editor.text.length))
                                    val imm = context.getSystemService(android.content.Context.INPUT_METHOD_SERVICE) as InputMethodManager
                                    // Tocco esplicito: riapri anche se l'aveva chiusa col tasto indietro.
                                    imm.showSoftInput(editor, 0)
                                    val tappedOffset = editor.selectionEnd
                                    editor.postDelayed({
                                        runCatching {
                                            if (editor.isFocused && !editor.hasSelection() &&
                                                editor.selectionEnd == tappedOffset) {
                                                editor.bringPointIntoView(tappedOffset)
                                            }
                                        }
                                    }, 350)
                                }
                                tracker?.recycle(); tracker = null
                                true
                            }
                            MotionEvent.ACTION_CANCEL -> {
                                pendingLongPress?.let { editor.removeCallbacks(it) }
                                tracker?.recycle(); tracker = null
                                true
                            }
                            else -> true
                        }
                    }
                    addTextChangedListener(object : TextWatcher {
                        override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
                        override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
                        override fun afterTextChanged(editable: Editable?) {
                            val newText = editable?.toString().orEmpty()
                            editorText.value = newText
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
                // testo/cursore mentre Alessandro scrive o scorre.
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
