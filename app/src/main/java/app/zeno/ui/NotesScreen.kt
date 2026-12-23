package app.zeno.ui

import androidx.compose.foundation.background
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
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.zeno.data.NotesRepository
import app.zeno.data.RhymingDictionary
import app.zeno.BeatPlayer
import app.zeno.data.UpdateInfo

/**
 * Blocco note libero (testo esatto, niente raggruppamenti) + rimario.
 * Le rime si aggiornano sull'ultima parola scritta; toccando una rima
 * la si aggiunge al testo. Salvataggio automatico a ogni modifica.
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
    var rhymeResults by remember { mutableStateOf<List<String>>(emptyList()) }
    var rhymeWord by remember { mutableStateOf("") }
    var searching by remember { mutableStateOf(false) }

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
            rhymeResults = emptyList(); searching=false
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

    val lineCount = if (text.isEmpty()) 0 else text.count { it == '\n' } + 1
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
            Text("$lineCount righe · $wordCount parole · salvato in automatico",color=ZenoColors.TextSecondary,fontSize=12.sp)
            if(update!=null){Spacer(Modifier.height(8.dp));Row(verticalAlignment=Alignment.CenterVertically){Text("Aggiornamento ${update.versionName}",color=ZenoColors.TextPrimary,modifier=Modifier.weight(1f));PillChip("Aggiorna",true,{onInstallUpdate(update)});Spacer(Modifier.width(8.dp));PillChip("Dopo",false,onDismissUpdate)}}
        }

        Row(Modifier.fillMaxWidth().background(ZenoColors.Surface).padding(horizontal=16.dp,vertical=8.dp),verticalAlignment=Alignment.CenterVertically){
            if(beat.name.isNotBlank()){
                PillChip(if(beat.playing)"❚❚ Pausa" else "▶ Play",beat.playing,{beat.toggle()})
                Spacer(Modifier.width(8.dp)); PillChip("↺ Da capo",false,{beat.restart()})
                Spacer(Modifier.width(8.dp)); Text(if(beat.error.isNotBlank())beat.error else beat.name,color=ZenoColors.TextSecondary,fontSize=13.sp,maxLines=1,modifier=Modifier.weight(1f))
                PillChip("Cambia",false,onImportBeat)
            }else{
                Text("Beat mentre scrivi",color=ZenoColors.TextSecondary,fontSize=13.sp,modifier=Modifier.weight(1f))
                PillChip("Metti beat",false,onImportBeat)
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
                    fontSize = 14.sp,
                    modifier = Modifier.weight(1f),
                )
                Box(modifier = Modifier.width(150.dp)) {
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
            if (rhymeResults.isEmpty()) {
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
                LazyRow {
                    items(rhymeResults) { rhyme ->
                        PillChip(
                            text = rhyme,
                            selected = false,
                            onClick = {
                                val separator = when {
                                    text.isEmpty() || text.endsWith("\n") -> ""
                                    text.endsWith(" ") -> ""
                                    else -> " "
                                }
                                text = text + separator + rhyme
                                notes.saveNote(text)
                                searchWord = ""
                            },
                            modifier = Modifier.padding(end = 8.dp),
                        )
                    }
                }
            }
        }

        // Editor libero a tutto schermo.
        TextField(
            value = text,
            onValueChange = {
                text = it
                notes.saveNote(it)
            },
            placeholder = {
                Text(
                    "Scrivi qui il tuo testo…",
                    color = ZenoColors.TextSecondary,
                    fontSize = 17.sp,
                )
            },
            textStyle = TextStyle(
                color = ZenoColors.TextPrimary,
                fontSize = 17.sp,
                lineHeight = 26.sp,
            ),
            colors = darkTextFieldColors(),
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
