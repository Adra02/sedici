package app.zeno.ui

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
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.runtime.Composable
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
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.platform.LocalContext
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.view.HapticFeedbackConstants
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
    modifier: Modifier = Modifier,
) {
    var text by remember { mutableStateOf(notes.loadNote()) }
    var searchWord by remember { mutableStateOf("") }
    var rhymeResults by remember { mutableStateOf(RhymeSections()) }
    var rhymeWord by remember { mutableStateOf("") }
    var searching by remember { mutableStateOf(false) }
    var generating by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val pendingCursorEnd = remember { object { var value = false } }
    // Ultimo testo gia' presente nell'editor: evita di ricopiare tutto
    // il testo a ogni ricomposizione (col beat che suona sono 10/s).
    val editorText = remember { object { var value: String? = null } }
    val editorRef = remember { object { var value: EditText? = null } }
    val undoStack = remember { ArrayDeque<String>() }
    val applyingUndo = remember { object { var value = false } }
    val context = LocalContext.current
    var canUndo by remember { mutableStateOf(false) }

    val lastWord = remember(text) {
        text.trimEnd()
            .split(Regex("[\\s\\n]+"))
            .lastOrNull()
            ?.trim { !it.isLetterOrDigit() && it != '\'' }
            .orEmpty()
    }
    val effectiveWord = if (searchWord.isNotBlank()) searchWord.trim() else lastWord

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
    val lineCount = text.lines().count { it.isNotBlank() }
    val wordCount = remember(text) {
        text.split(Regex("\\s+")).count { it.isNotBlank() }
    }

    Column(
        modifier = modifier
            .fillMaxSize()
            .background(ZenoColors.Background)
            .navigationBarsPadding()
            .imePadding(),
    ) {
        Column(Modifier.fillMaxWidth().padding(horizontal=16.dp,vertical=12.dp)){
            Text("ZENO",color=ZenoColors.TextPrimary,fontSize=24.sp)
            Text("$lineCount barre · $wordCount parole · salvato in automatico",color=ZenoColors.TextSecondary,fontSize=12.sp)
            if(update!=null){Spacer(Modifier.height(8.dp));Row(verticalAlignment=Alignment.CenterVertically){Text("Aggiornamento ${update.versionName}",color=ZenoColors.TextPrimary,modifier=Modifier.weight(1f));PillChip("Aggiorna",true,{onInstallUpdate(update)});Spacer(Modifier.width(8.dp));PillChip("Dopo",false,onDismissUpdate)}}
        }


        // Piccoli strumenti testo: selezione, copia/taglia/incolla,
        // annulla e condividi. Sempre visibili, una riga scorribile.
        LazyRow(
            Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            item {
                PillChip("Seleziona tutto", false, {
                    editorRef.value?.let { e ->
                        e.isFocusable = true; e.isFocusableInTouchMode = true
                        e.requestFocus()
                        e.setSelection(0, e.text.length)
                    }
                }, Modifier.padding(end = 8.dp))
            }
            item {
                PillChip("Copia", false, {
                    editorRef.value?.let { e ->
                        val a = minOf(e.selectionStart, e.selectionEnd).coerceAtLeast(0)
                        val b = maxOf(e.selectionStart, e.selectionEnd).coerceAtLeast(0)
                        val chosen = if (b > a) e.text.substring(a, b) else e.text.toString()
                        if (chosen.isNotEmpty()) {
                            val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                            cm.setPrimaryClip(ClipData.newPlainText("ZENO", chosen))
                        }
                    }
                }, Modifier.padding(end = 8.dp))
            }
            item {
                PillChip("Taglia", false, {
                    editorRef.value?.let { e ->
                        val a = minOf(e.selectionStart, e.selectionEnd).coerceAtLeast(0)
                        val b = maxOf(e.selectionStart, e.selectionEnd).coerceAtLeast(0)
                        if (b > a) {
                            val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                            cm.setPrimaryClip(ClipData.newPlainText("ZENO", e.text.substring(a, b)))
                            e.text.delete(a, b)
                            e.setSelection(a.coerceIn(0, e.text.length))
                        }
                    }
                }, Modifier.padding(end = 8.dp))
            }
            item {
                PillChip("Incolla", false, {
                    editorRef.value?.let { e ->
                        val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                        val clip = cm.primaryClip?.takeIf { it.itemCount > 0 }
                            ?.getItemAt(0)?.coerceToText(context)?.toString().orEmpty()
                        if (clip.isNotEmpty()) {
                            e.isFocusable = true; e.isFocusableInTouchMode = true
                            e.requestFocus()
                            val a = minOf(e.selectionStart, e.selectionEnd).coerceAtLeast(0)
                            val b = maxOf(e.selectionStart, e.selectionEnd).coerceAtLeast(0)
                            e.text.replace(a, b, clip)
                            e.setSelection((a + clip.length).coerceIn(0, e.text.length))
                        }
                    }
                }, Modifier.padding(end = 8.dp))
            }
            item {
                PillChip("↩ Annulla", canUndo, {
                    if (undoStack.isNotEmpty()) {
                        val previous = undoStack.removeLast()
                        canUndo = undoStack.isNotEmpty()
                        applyingUndo.value = true
                        text = previous
                        runCatching { notes.saveNote(previous) }
                        editorRef.value?.let { e ->
                            val cursor = e.selectionStart.coerceIn(0, previous.length)
                            e.setText(previous)
                            e.setSelection(cursor)
                        }
                        applyingUndo.value = false
                    }
                }, Modifier.padding(end = 8.dp))
            }
            item {
                PillChip("Condividi", false, {
                    if (text.isNotBlank()) {
                        val send = Intent(Intent.ACTION_SEND).apply {
                            type = "text/plain"
                            putExtra(Intent.EXTRA_TEXT, text)
                        }
                        runCatching {
                            context.startActivity(Intent.createChooser(send, "Condividi testo"))
                        }
                    }
                })
            }
        }

        Row(Modifier.fillMaxWidth().background(ZenoColors.Surface).padding(horizontal=16.dp,vertical=8.dp),verticalAlignment=Alignment.CenterVertically){
            if(beat.name.isNotBlank()){
                PillChip(if(beat.playing)"❚❚ Pausa" else "▶ Play",beat.playing,{beat.toggle()})
                Spacer(Modifier.width(8.dp)); PillChip("↺ Da capo",false,{beat.restart()})
                Spacer(Modifier.width(8.dp)); Text(if(beat.error.isNotBlank())beat.error else beat.name,color=ZenoColors.TextSecondary,fontSize=13.sp,maxLines=1,overflow=TextOverflow.Ellipsis,modifier=Modifier.weight(1f))
                PillChip("Cambia",false,onImportBeat)
            }else{
                Text("Beat mentre scrivi",color=ZenoColors.TextSecondary,fontSize=13.sp,modifier=Modifier.weight(1f))
                PillChip("Metti beat",false,onImportBeat)
            }
        }
        if(beat.name.isNotBlank()&&beat.durationMs>0){
            Column(Modifier.fillMaxWidth().background(ZenoColors.Surface).padding(horizontal=16.dp,vertical=4.dp)){
                var scrubSecond by remember(beat.name){mutableStateOf<Int?>(null)}
                val shownMs=(scrubSecond?.times(1000))?:beat.positionMs
                Canvas(Modifier.fillMaxWidth().height(32.dp)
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
                    text = if (rhymeWord.isBlank()) "Rime" else "Rime con “$rhymeWord”",
                    color = ZenoColors.TextPrimary,
                    fontSize = 14.sp,maxLines=1,overflow=TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                Box(modifier = Modifier.width(132.dp)) {
                    TextField(
                        value = searchWord,
                        onValueChange = { searchWord = it },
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
                                if (undoStack.lastOrNull() != snapshot) {
                                    undoStack.addLast(snapshot)
                                    while (undoStack.size > 60) undoStack.removeFirst()
                                    canUndo = true
                                }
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
                EditText(context).apply {
                    editorRef.value = this
                    setTextIsSelectable(true)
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
                    setPadding(48, 32, 48, 96)
                    // Scorrimento fluido: trascinare scorre soltanto e non
                    // apre la tastiera; solo un tocco breve mette il cursore
                    // e apre la tastiera.
                    isFocusable = false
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
                        if (end > start) editor.setSelection(start, end)
                        else editor.setSelection(offset)
                        // Menu nativo Android: Copia / Taglia / Incolla / Seleziona tutto.
                        runCatching { editor.performLongClick() }
                        if (!editor.hasSelection() && end > start) editor.setSelection(start, end)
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
                                if (longPressFired) return@setOnTouchListener false
                                if (!dragging && (kotlin.math.abs(event.y - downY) > touchSlop ||
                                        kotlin.math.abs(event.x - downX) > touchSlop)) {
                                    pendingLongPress?.let { editor.removeCallbacks(it) }
                                    dragging = true
                                    // Se la tastiera era aperta, chiudila: sta scorrendo.
                                    if (editor.isFocused) {
                                        val imm = context.getSystemService(android.content.Context.INPUT_METHOD_SERVICE) as InputMethodManager
                                        imm.hideSoftInputFromWindow(editor.windowToken, 0)
                                        editor.clearFocus()
                                        editor.isFocusable = false
                                        editor.isFocusableInTouchMode = false
                                    }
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
                                    imm.showSoftInput(editor, InputMethodManager.SHOW_IMPLICIT)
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
                            val previousText = editorText.value
                            editorText.value = newText
                            if (newText != text) {
                                if (!applyingUndo.value && previousText != null &&
                                    previousText != newText &&
                                    undoStack.lastOrNull() != previousText) {
                                    undoStack.addLast(previousText)
                                    while (undoStack.size > 60) undoStack.removeFirst()
                                    canUndo = true
                                }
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
                    editor.post {
                        runCatching {
                            editor.isFocusable = true
                            editor.isFocusableInTouchMode = true
                            editor.requestFocus()
                            editor.setSelection(editor.text.length)
                            editor.bringPointIntoView(editor.text.length)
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
