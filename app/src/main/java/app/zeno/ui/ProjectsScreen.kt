package app.zeno.ui

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items as lazyListItems
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.zeno.data.UpdateInfo
import app.zeno.data.ZenoProject
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale

/**
 * Lista progetti come le Notes del telefono: schede in due colonne,
 * titolo dalla prima riga, anteprima, data, + per il nuovo progetto.
 * Ogni progetto ha il suo beat: sulla scheda si vede se ce l'ha.
 * Tieni premuto una scheda per eliminarla.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun ProjectsScreen(
    projects: List<ZenoProject>,
    update: UpdateInfo?,
    onOpen: (String) -> Unit,
    onNew: () -> Unit,
    onDelete: (String) -> Unit,
    onInstallUpdate: (UpdateInfo) -> Unit,
    onDismissUpdate: () -> Unit,
    pickForStudio: Boolean = false,
    loading: Boolean = false,
    modifier: Modifier = Modifier,
    updateMessage: String = "",
    trashedProjects: List<ZenoProject> = emptyList(),
    onRestore: (String) -> Unit = {},
) {
    var confirmDelete by remember { mutableStateOf<ZenoProject?>(null) }
    var showTrash by remember { mutableStateOf(false) }
    Box(
        modifier = modifier
            .fillMaxSize()
            .background(ZenoColors.Background)
            .statusBarsPadding()
            .navigationBarsPadding(),
    ) {
        Column(Modifier.fillMaxSize().padding(horizontal = 16.dp)) {
            Spacer(Modifier.height(12.dp))
            Text("Zeno Start", color = ZenoColors.TextPrimary, fontSize = 24.sp)
            Text(
                if (pickForStudio) "Scegli progetto per Zeno REC" else if (showTrash) "Progetti eliminati" else "I tuoi progetti",
                color = ZenoColors.TextSecondary,
                fontSize = 13.sp,
                modifier = Modifier.padding(top = 2.dp, bottom = 12.dp),
            )
            if (!pickForStudio) {
                TextButton(onClick = { showTrash = !showTrash }) {
                    Text(if (showTrash) "Torna ai progetti" else "Cestino (${trashedProjects.size})")
                }
            }
            if (update != null && !pickForStudio) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.padding(bottom = 12.dp),
                ) {
                    Text(
                        "Aggiornamento ${update.versionName}",
                        color = ZenoColors.TextPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    PillChip("Aggiorna", true, { onInstallUpdate(update) })
                    Spacer(Modifier.width(8.dp))
                    PillChip("Dopo", false, onDismissUpdate)
                }
            }
            if (showTrash) {
                if (trashedProjects.isEmpty()) {
                    Text("Il cestino è vuoto.", color = ZenoColors.TextSecondary, fontSize = 14.sp)
                } else {
                    LazyColumn(
                        modifier = Modifier.weight(1f).fillMaxWidth(),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                        contentPadding = PaddingValues(bottom = 24.dp),
                    ) {
                        lazyListItems(trashedProjects, key = { it.id }) { project ->
                            Row(
                                Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp))
                                    .background(ZenoColors.Surface).padding(12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(Modifier.weight(1f)) {
                                    Text(project.title, color = ZenoColors.TextPrimary, fontWeight = FontWeight.Bold)
                                    if (project.preview.isNotBlank()) {
                                        Text(project.preview, color = ZenoColors.TextSecondary, maxLines = 2)
                                    }
                                }
                                TextButton(onClick = { onRestore(project.id) }) { Text("Ripristina copia") }
                            }
                        }
                    }
                }
            } else if (projects.isEmpty()) {
                Text(
                    when {
                        loading -> "Caricamento progetti…"
                        // Nel picker non c'e' il +: non dire di toccarlo.
                        pickForStudio -> "Nessun progetto in Zeno Start. Creane uno in Zeno Start e riprova."
                        else -> "Nessun progetto. Tocca + per crearne uno."
                    },
                    color = ZenoColors.TextSecondary,
                    fontSize = 14.sp,
                )
            } else {
                LazyVerticalGrid(
                    columns = GridCells.Fixed(2),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                    // Exact remaining height: fillMaxSize inside Column could
                    // push the grid viewport past the bottom of the screen.
                    modifier = Modifier.weight(1f).fillMaxWidth(),
                    contentPadding = PaddingValues(
                        bottom = if (pickForStudio) 16.dp else 96.dp,
                    ),
                ) {
                    items(projects, key = { it.id }) { project ->
                        Column(
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Column(
                                modifier = Modifier
                                    .clip(RoundedCornerShape(18.dp))
                                    .background(ZenoColors.Surface)
                                    .border(1.dp, ZenoColors.Outline, RoundedCornerShape(18.dp))
                                    .combinedClickable(
                                        role = Role.Button,
                                        onClick = { onOpen(project.id) },
                                        onLongClick = { if (!pickForStudio) confirmDelete = project },
                                    )
                                    .padding(14.dp),
                            ) {
                                Text(
                                    project.title,
                                    color = ZenoColors.TextPrimary,
                                    fontSize = 17.sp,
                                    fontWeight = FontWeight.Bold,
                                    maxLines = 2,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                if (project.preview.isNotBlank()) {
                                    Text(
                                        project.preview,
                                        color = ZenoColors.TextSecondary,
                                        fontSize = 13.sp,
                                        maxLines = 4,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.padding(top = 6.dp),
                                    )
                                }
                                if (updateMessage.isNotBlank() && !pickForStudio) {
                                    Text(
                                        updateMessage,
                                        color = ZenoColors.TextSecondary,
                                        fontSize = 12.sp,
                                        modifier = Modifier.padding(bottom = 8.dp),
                                    )
                                }
                                Spacer(Modifier.height(10.dp))
                                if (project.hasBeat) {
                                    Text(
                                        "♪ ${project.beatName}",
                                        color = ZenoColors.WaveformBeat,
                                        fontSize = 12.sp,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                                Text(
                                    formatDate(project.updatedAt),
                                    color = ZenoColors.TextSecondary,
                                    fontSize = 12.sp,
                                    modifier = Modifier.padding(top = 2.dp),
                                )
                            }
                            if (!pickForStudio) {
                                TextButton(
                                    onClick = { confirmDelete = project },
                                    modifier = Modifier.align(Alignment.End),
                                ) { Text("Elimina") }
                            }
                        }
                    }
                }
            }
        }
        // + nuovo progetto, come nelle Notes (mai in scelta per Zeno REC).
        if (!pickForStudio && !showTrash) Box(
            modifier = Modifier
                .align(Alignment.BottomEnd)
                .padding(20.dp)
                .size(62.dp)
                .clip(CircleShape)
                .background(ZenoColors.Accent)
                .semantics { role = Role.Button; contentDescription = "Nuovo progetto" }
                .combinedClickable(role = Role.Button, onClick = onNew),
            contentAlignment = Alignment.Center,
        ) {
            Text("+", color = ZenoColors.TextPrimary, fontSize = 34.sp)
        }
    }
    confirmDelete?.let { project ->
        AlertDialog(
            onDismissRequest = { confirmDelete = null },
            title = { Text("Elimina progetto?") },
            text = { Text("Sposto “${project.title}”, il suo testo e il suo beat nel cestino. Potrai ripristinarne una copia.") },
            confirmButton = {
                TextButton(onClick = {
                    confirmDelete = null
                    onDelete(project.id)
                }) { Text("Elimina") }
            },
            dismissButton = {
                TextButton(onClick = { confirmDelete = null }) { Text("Annulla") }
            },
        )
    }
}

private fun formatDate(millis: Long): String {
    if (millis <= 0) return ""
    val cal = Calendar.getInstance()
    val nowYear = cal.get(Calendar.YEAR)
    cal.timeInMillis = millis
    val pattern = if (cal.get(Calendar.YEAR) == nowYear) "d MMMM" else "d MMMM yyyy"
    return SimpleDateFormat(pattern, Locale.ITALIAN).format(Date(millis))
        .replaceFirstChar { it.uppercase(Locale.ITALIAN) }
}
