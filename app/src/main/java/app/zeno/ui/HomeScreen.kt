package app.zeno.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import android.content.Context
import android.content.ContextWrapper
import androidx.activity.ComponentActivity
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import kotlinx.coroutines.delay
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.zeno.data.UpdateInfo

/**
 * Home ZENO: le 3 scelte, grandi e chiare. Nient'altro.
 */
@Composable
fun HomeScreen(
    isOnline: Boolean,
    update: UpdateInfo?,
    versionName: String,
    onOpenNotes: () -> Unit,
    onRecordNow: () -> Unit,
    onImportDemo: () -> Unit,
    onInstallUpdate: (UpdateInfo) -> Unit,
    onDismissUpdate: () -> Unit,
    modifier: Modifier = Modifier,
    openProjectTitle: String? = null,
    onResumeProject: () -> Unit = {},
) {
    Column(
        modifier = modifier
            .fillMaxSize()
            .background(ZenoColors.Background)
            .statusBarsPadding()
            .navigationBarsPadding()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 20.dp, vertical = 24.dp),
    ) {
        Text(
            text = "ZENO",
            color = ZenoColors.TextPrimary,
            fontSize = 40.sp,
            fontWeight = FontWeight.Black,
            letterSpacing = 4.sp,
        )
        Spacer(modifier = Modifier.height(4.dp))
        Text(
            text = "Scrivi, registra, suona professionale.",
            color = ZenoColors.TextSecondary,
            fontSize = 15.sp,
        )

        if (update != null) {
            Spacer(modifier = Modifier.height(20.dp))
            UpdateBanner(
                update = update,
                onInstall = { onInstallUpdate(update) },
                onDismiss = onDismissUpdate,
            )
        }

        Spacer(modifier = Modifier.height(28.dp))

        if (openProjectTitle != null) {
            HomeChoiceCard(
                symbol = "▶",
                symbolColor = ZenoColors.Success,
                title = "Torna al progetto",
                subtitle = openProjectTitle,
                onClick = onResumeProject,
            )
            Spacer(modifier = Modifier.height(14.dp))
        }

        HomeChoiceCard(
            symbol = "✎",
            symbolColor = ZenoColors.Accent,
            title = "Blocco note + rimario",
            subtitle = "Scrivi il testo e trova le rime",
            onClick = onOpenNotes,
        )
        Spacer(modifier = Modifier.height(14.dp))
        HomeChoiceCard(
            symbol = "●",
            symbolColor = ZenoColors.Record,
            title = "Registra ora",
            subtitle = "Voce sul beat, Auto-Tune e plugin",
            onClick = onRecordNow,
        )
        Spacer(modifier = Modifier.height(14.dp))
        HomeChoiceCard(
            symbol = "≋",
            symbolColor = ZenoColors.Waveform,
            title = "Demo già fatta",
            subtitle = "Importa la traccia: separo voce e beat",
            onClick = onImportDemo,
        )

        Spacer(modifier = Modifier.height(36.dp))

        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(
                modifier = Modifier
                    .size(8.dp)
                    .clip(CircleShape)
                    .background(if (isOnline) ZenoColors.Success else ZenoColors.Record),
            )
            Spacer(modifier = Modifier.width(8.dp))
            Text(
                text = if (isOnline) "Online" else "Offline",
                color = ZenoColors.TextSecondary,
                fontSize = 13.sp,
            )
            Spacer(modifier = Modifier.weight(1f))
            Text(
                text = "v$versionName",
                color = ZenoColors.TextSecondary,
                fontSize = 13.sp,
            )
        }
    }
}

@Composable
private fun HomeChoiceCard(
    symbol: String,
    symbolColor: Color,
    title: String,
    subtitle: String,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(20.dp))
            .background(ZenoColors.Surface)
            .border(1.dp, ZenoColors.Outline, RoundedCornerShape(20.dp))
            .clickable(role = Role.Button) { onClick() }
            .padding(horizontal = 20.dp, vertical = 22.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            modifier = Modifier
                .size(52.dp)
                .clip(CircleShape)
                .background(ZenoColors.SurfaceHigh),
            contentAlignment = Alignment.Center,
        ) {
            Text(text = symbol, color = symbolColor, fontSize = 24.sp, fontWeight = FontWeight.Bold)
        }
        Spacer(modifier = Modifier.width(16.dp))
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                color = ZenoColors.TextPrimary,
                fontSize = 19.sp,
                fontWeight = FontWeight.Bold,
            )
            Spacer(modifier = Modifier.height(3.dp))
            Text(text = subtitle, color = ZenoColors.TextSecondary, fontSize = 14.sp)
        }
        Text(text = "›", color = ZenoColors.TextSecondary, fontSize = 28.sp)
    }
}

@Composable
private fun UpdateBanner(
    update: UpdateInfo,
    onInstall: () -> Unit,
    onDismiss: () -> Unit,
) {
    var installing by remember(update.versionName) { mutableStateOf(false) }
    // Al ritorno in app (installer chiuso o permesso appena concesso)
    // il pulsante torna attivo: si può riprovare senza riavviare ZENO.
    // Se il download fallisce in silenzio restando in app, sblocca comunque.
    LaunchedEffect(installing) {
        if (installing) {
            delay(180_000L)
            installing = false
        }
    }
    val context = LocalContext.current
    DisposableEffect(context) {
        var ctx: Context? = context
        while (ctx is ContextWrapper && ctx !is ComponentActivity) {
            ctx = (ctx as ContextWrapper).baseContext
        }
        val activity = ctx as? ComponentActivity
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) installing = false
        }
        activity?.lifecycle?.addObserver(observer)
        onDispose { activity?.lifecycle?.removeObserver(observer) }
    }
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .background(ZenoColors.SurfaceHigh)
            .border(1.dp, ZenoColors.Accent, RoundedCornerShape(16.dp))
            .padding(16.dp),
    ) {
        Text(
            text = "Aggiornamento disponibile: v${update.versionName}",
            color = ZenoColors.TextPrimary,
            fontSize = 15.sp,
            fontWeight = FontWeight.Bold,
        )
        if (update.notes.isNotBlank()) {
            Spacer(modifier = Modifier.height(4.dp))
            Text(text = update.notes, color = ZenoColors.TextSecondary, fontSize = 13.sp)
        }
        Spacer(modifier = Modifier.height(12.dp))
        Row {
            PillChip(
                text = if (installing) "Scarico…" else "Installa",
                selected = true,
                onClick = {
                    if (!installing) {
                        installing = true
                        onInstall()
                    }
                },
            )
            Spacer(modifier = Modifier.width(10.dp))
            PillChip(
                text = "Dopo",
                selected = false,
                onClick = { if (!installing) onDismiss() },
            )
        }
    }
}
