package app.zeno.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp

/** Design Voloco: nero piatto, bianco, blu waveform, rosso record. Niente gradienti. */
object ZenoColors {
    val Background = Color(0xFF000000)
    val Surface = Color(0xFF111111)
    val SurfaceHigh = Color(0xFF1C1C1C)
    val Lane = Color(0xFF0D0D0D)
    val LaneSelected = Color(0xFF161616)
    val Outline = Color(0xFF2A2A2A)
    val TextPrimary = Color(0xFFFFFFFF)
    val TextSecondary = Color(0xFF9A9A9A)
    val Waveform = Color(0xFF3B82F6)
    val WaveformBeat = Color(0xFF60A5FA)
    val Accent = Color(0xFF2E7CF6)
    val Record = Color(0xFFFF2D2D)
    val Success = Color(0xFF34C759)
}

private val ZenoColorScheme = darkColorScheme(
    primary = ZenoColors.TextPrimary,
    onPrimary = ZenoColors.Background,
    secondary = ZenoColors.Accent,
    onSecondary = ZenoColors.TextPrimary,
    background = ZenoColors.Background,
    onBackground = ZenoColors.TextPrimary,
    surface = ZenoColors.Surface,
    onSurface = ZenoColors.TextPrimary,
    surfaceVariant = ZenoColors.SurfaceHigh,
    onSurfaceVariant = ZenoColors.TextSecondary,
    outline = ZenoColors.Outline,
    error = ZenoColors.Record,
    onError = ZenoColors.TextPrimary,
)

@Composable
fun ZenoTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = ZenoColorScheme,
        typography = Typography(),
        shapes = Shapes(
            small = RoundedCornerShape(10.dp),
            medium = RoundedCornerShape(16.dp),
            large = RoundedCornerShape(24.dp),
        ),
        content = content,
    )
}
