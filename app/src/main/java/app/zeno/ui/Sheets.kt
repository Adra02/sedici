package app.zeno.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.zeno.audio.EffectKind
import app.zeno.audio.EffectState
import app.zeno.audio.LiveVocalsState
import app.zeno.audio.MusicalKey
import app.zeno.audio.label
import app.zeno.audio.PitchMode
import app.zeno.audio.Scale

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ZenoSheet(
    onDismiss: () -> Unit,
    content: @Composable () -> Unit,
) {
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = ZenoColors.Surface,
        contentColor = ZenoColors.TextPrimary,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 20.dp)
                .padding(bottom = 24.dp),
        ) {
            content()
        }
    }
}

@Composable
private fun SheetHeader(
    title: String,
    subtitle: String? = null,
    checked: Boolean? = null,
    onCheckedChange: ((Boolean) -> Unit)? = null,
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                color = ZenoColors.TextPrimary,
                fontSize = 20.sp,
                fontWeight = FontWeight.Bold,
            )
            if (subtitle != null) {
                Text(text = subtitle, color = ZenoColors.TextSecondary, fontSize = 13.sp)
            }
        }
        if (checked != null && onCheckedChange != null) {
            Switch(
                checked = checked,
                onCheckedChange = onCheckedChange,
                colors = SwitchDefaults.colors(
                    checkedThumbColor = ZenoColors.Background,
                    checkedTrackColor = ZenoColors.TextPrimary,
                    uncheckedThumbColor = ZenoColors.TextSecondary,
                    uncheckedTrackColor = ZenoColors.SurfaceHigh,
                    uncheckedBorderColor = ZenoColors.Outline,
                ),
            )
        }
    }
}

/**
 * Live Vocals: pitch correction con intensità e Hard/Natural,
 * come Voloco. Da qui si apre anche Key & Scale.
 */
@Composable
fun LiveVocalsSheet(
    state: LiveVocalsState,
    key: MusicalKey?,
    scale: Scale,
    onStateChange: (LiveVocalsState) -> Unit,
    onOpenKeyScale: () -> Unit,
    onDismiss: () -> Unit,
) {
    ZenoSheet(onDismiss = onDismiss) {
        SheetHeader(
            title = "Live Vocals",
            subtitle = "Auto-Tune in cuffia mentre registri",
            checked = state.enabled,
            onCheckedChange = { onStateChange(state.copy(enabled = it)) },
        )
        Spacer(modifier = Modifier.height(20.dp))

        LabeledSlider(
            label = "Pitch correction",
            value = state.pitchCorrection,
            onValueChange = { onStateChange(state.copy(pitchCorrection = it)) },
            enabled = state.enabled,
        )
        Spacer(modifier = Modifier.height(6.dp))
        SegmentedTwo(
            leftLabel = "Hard",
            rightLabel = "Natural",
            leftSelected = state.mode == PitchMode.HARD,
            onSelectLeft = { onStateChange(state.copy(mode = PitchMode.HARD)) },
            onSelectRight = { onStateChange(state.copy(mode = PitchMode.NATURAL)) },
        )
        Spacer(modifier = Modifier.height(8.dp))
        Text(
            text = if (state.mode == PitchMode.HARD) {
                "Hard: correzione forte e immediata, effetto trap."
            } else {
                "Natural: correzione morbida, voce più naturale."
            },
            color = ZenoColors.TextSecondary,
            fontSize = 13.sp,
        )

        Spacer(modifier = Modifier.height(20.dp))
        LabeledSlider(
            label = "Volume in cuffia",
            value = state.monitorVolume,
            onValueChange = { onStateChange(state.copy(monitorVolume = it)) },
            enabled = state.enabled,
        )

        Spacer(modifier = Modifier.height(20.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = "Key & Scale",
                    color = ZenoColors.TextPrimary,
                    fontSize = 15.sp,
                    fontWeight = FontWeight.Medium,
                )
                Text(
                    text = "${key?.label ?: "Auto"} · ${scale.label}",
                    color = ZenoColors.TextSecondary,
                    fontSize = 13.sp,
                )
            }
            PillChip(text = "Cambia", selected = false, onClick = onOpenKeyScale)
        }

        Spacer(modifier = Modifier.height(16.dp))
        Text(
            text = "Usa le cuffie per non registrare il beat dal microfono.",
            color = ZenoColors.TextSecondary,
            fontSize = 12.sp,
        )
    }
}

/** Key & Scale con le due ruote, come Voloco. */
@Composable
fun KeyScaleSheet(
    key: MusicalKey?,
    scale: Scale,
    onKeyScaleChange: (MusicalKey?, Scale) -> Unit,
    onDismiss: () -> Unit,
) {
    ZenoSheet(onDismiss = onDismiss) {
        SheetHeader(
            title = "Key & Scale",
            subtitle = "Tonalità e scala per l'Auto-Tune",
        )
        Spacer(modifier = Modifier.height(16.dp))
        Row(modifier = Modifier.fillMaxWidth()) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = "Key",
                    color = ZenoColors.TextSecondary,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Bold,
                )
                WheelPicker(
                    items = listOf("Auto") + MusicalKey.entries.map { it.label },
                    selectedIndex = if (key == null) {
                        0
                    } else {
                        MusicalKey.entries.indexOf(key) + 1
                    },
                    onSelect = { index ->
                        onKeyScaleChange(
                            if (index == 0) null else MusicalKey.entries[index - 1],
                            scale,
                        )
                    },
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            Spacer(modifier = Modifier.width(16.dp))
            Column(modifier = Modifier.weight(1.4f)) {
                Text(
                    text = "Scale",
                    color = ZenoColors.TextSecondary,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Bold,
                )
                WheelPicker(
                    items = Scale.entries.map { it.label },
                    selectedIndex = Scale.entries.indexOf(scale),
                    onSelect = { index ->
                        onKeyScaleChange(key, Scale.entries[index])
                    },
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }
        Spacer(modifier = Modifier.height(12.dp))
        Text(
            text = if (key == null) {
                "Auto: la tonalità viene rilevata dal beat."
            } else {
                "Impostata a mano: ${key?.label} ${scale.label}."
            },
            color = ZenoColors.TextSecondary,
            fontSize = 13.sp,
        )
    }
}

/** Sheet di un singolo anello della catena (FX/Compressor/EQ/Echo/Reverb). */
@Composable
fun EffectSheet(
    kind: EffectKind,
    state: EffectState,
    onStateChange: (EffectState) -> Unit,
    onDismiss: () -> Unit,
) {
    ZenoSheet(onDismiss = onDismiss) {
        SheetHeader(
            title = kind.label,
            subtitle = effectDescription(kind),
            checked = state.enabled,
            onCheckedChange = { onStateChange(state.copy(enabled = it)) },
        )
        Spacer(modifier = Modifier.height(20.dp))
        LabeledSlider(
            label = "Intensità",
            value = state.amount,
            onValueChange = { onStateChange(state.copy(amount = it)) },
            enabled = state.enabled,
        )
        Spacer(modifier = Modifier.height(8.dp))
        Text(
            text = "Senti la modifica subito mentre la canzone suona.",
            color = ZenoColors.TextSecondary,
            fontSize = 13.sp,
        )
    }
}

private fun effectDescription(kind: EffectKind): String = when (kind) {
    EffectKind.FX -> "Effetti vocali speciali"
    EffectKind.COMPRESSOR -> "Voce più piena e costante"
    EffectKind.EQ -> "Chiarezza e presenza della voce"
    EffectKind.ECHO -> "Eco a tempo col beat"
    EffectKind.REVERB -> "Spazio e profondità"
}
