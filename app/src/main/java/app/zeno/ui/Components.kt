package app.zeno.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.snapping.rememberSnapFlingBehavior
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

fun formatTime(totalSec: Float): String {
    val safe = if (totalSec.isFinite()) totalSec.coerceAtLeast(0f) else 0f
    val minutes = (safe / 60f).toInt()
    val seconds = (safe % 60f).toInt()
    val tenths = ((safe - safe.toInt()) * 10f).toInt()
    return "%d:%02d.%d".format(minutes, seconds, tenths)
}

/** Barra superiore con freccia indietro sempre presente e funzionante. */
@Composable
fun ZenoTopBar(
    title: String,
    onBack: () -> Unit,
    modifier: Modifier = Modifier,
    subtitle: String? = null,
    onTitleClick: (() -> Unit)? = null,
    actions: @Composable () -> Unit = {},
) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .statusBarsPadding()
            .padding(horizontal = 8.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RoundIconButton(symbol = "←", contentDescription = "Indietro", onClick = onBack)
        Column(
            modifier = Modifier
                .weight(1f)
                .then(if (onTitleClick != null) Modifier.clickable { onTitleClick() } else Modifier)
                .padding(horizontal = 8.dp),
        ) {
            Text(
                text = title,
                color = ZenoColors.TextPrimary,
                fontSize = 18.sp,
                fontWeight = FontWeight.Bold,
                maxLines = 1,
            )
            if (subtitle != null) {
                Text(text = subtitle, color = ZenoColors.TextSecondary, fontSize = 12.sp, maxLines = 1)
            }
        }
        actions()
    }
}

@Composable
fun RoundIconButton(
    symbol: String,
    contentDescription: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    sizeDp: Int = 40,
    background: Color = ZenoColors.SurfaceHigh,
    tint: Color = ZenoColors.TextPrimary,
    fontSizeSp: Int = 18,
) {
    Box(
        modifier = modifier
            .semantics { this.contentDescription = contentDescription }
            .size(sizeDp.dp)
            .clip(CircleShape)
            .background(background)
            .clickable(role = Role.Button) { onClick() },
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = symbol,
            color = tint,
            fontSize = fontSizeSp.sp,
            fontWeight = FontWeight.Bold,
            textAlign = TextAlign.Center,
        )
    }
}

@Composable
fun PillChip(
    text: String,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Box(
        modifier = modifier
            .clip(RoundedCornerShape(999.dp))
            .background(if (selected) ZenoColors.TextPrimary else ZenoColors.SurfaceHigh)
            .border(
                width = 1.dp,
                color = if (selected) ZenoColors.TextPrimary else ZenoColors.Outline,
                shape = RoundedCornerShape(999.dp),
            )
            .clickable(role = Role.Button) { onClick() }
            .padding(horizontal = 16.dp, vertical = 9.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = text,
            color = if (selected) ZenoColors.Background else ZenoColors.TextPrimary,
            fontSize = 14.sp,
            fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
            maxLines = 1,
        )
    }
}

/** Waveform blu a barre verticali, come Voloco. [peaks] 0f..1f. */
@Composable
fun WaveformCanvas(
    peaks: List<Float>,
    modifier: Modifier = Modifier,
    color: Color = ZenoColors.Waveform,
) {
    Canvas(modifier = modifier) {
        if (peaks.isEmpty() || size.width <= 0f) return@Canvas
        val barWidth = 3f
        val gap = 2f
        val step = barWidth + gap
        val maxBars = (size.width / step).toInt().coerceAtLeast(1)
        val centerY = size.height / 2f
        for (i in 0 until maxBars) {
            val peakIndex = (i.toFloat() / maxBars * peaks.size).toInt()
                .coerceIn(0, peaks.lastIndex)
            val amplitude = peaks[peakIndex].coerceIn(0.04f, 1f)
            val halfHeight = amplitude * (size.height / 2f - 2f)
            val x = i * step + barWidth / 2f
            drawLine(
                color = color,
                start = Offset(x, centerY - halfHeight),
                end = Offset(x, centerY + halfHeight),
                strokeWidth = barWidth,
                cap = StrokeCap.Round,
            )
        }
    }
}

@Composable
fun LabeledSlider(
    label: String,
    value: Float,
    onValueChange: (Float) -> Unit,
    modifier: Modifier = Modifier,
    valueText: String = "${((if (value.isFinite()) value else 0f) * 100).roundToInt()}%",
    enabled: Boolean = true,
) {
    val safeValue = if (value.isFinite()) value.coerceIn(0f, 1f) else 0f
    Column(modifier = modifier.fillMaxWidth()) {
        Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text(
                text = label,
                color = ZenoColors.TextPrimary,
                fontSize = 15.sp,
                fontWeight = FontWeight.Medium,
                modifier = Modifier.weight(1f),
            )
            Text(text = valueText, color = ZenoColors.TextSecondary, fontSize = 14.sp)
        }
        Slider(
            value = safeValue,
            onValueChange = onValueChange,
            enabled = enabled,
            colors = SliderDefaults.colors(
                thumbColor = ZenoColors.TextPrimary,
                activeTrackColor = ZenoColors.Accent,
                inactiveTrackColor = ZenoColors.Outline,
                disabledThumbColor = ZenoColors.TextSecondary,
                disabledActiveTrackColor = ZenoColors.Outline,
                disabledInactiveTrackColor = ZenoColors.SurfaceHigh,
            ),
        )
    }
}

/** Due grandi pulsanti affiancati (es. Hard / Natural). */
@Composable
fun SegmentedTwo(
    leftLabel: String,
    rightLabel: String,
    leftSelected: Boolean,
    onSelectLeft: () -> Unit,
    onSelectRight: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .background(ZenoColors.SurfaceHigh)
            .padding(4.dp),
    ) {
        SegmentButton(leftLabel, leftSelected, onSelectLeft, Modifier.weight(1f))
        Spacer(modifier = Modifier.width(4.dp))
        SegmentButton(rightLabel, !leftSelected, onSelectRight, Modifier.weight(1f))
    }
}

@Composable
private fun SegmentButton(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Box(
        modifier = modifier
            .clip(RoundedCornerShape(11.dp))
            .background(if (selected) ZenoColors.TextPrimary else Color.Transparent)
            .clickable(role = Role.Button) { onClick() }
            .padding(vertical = 12.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = label,
            color = if (selected) ZenoColors.Background else ZenoColors.TextSecondary,
            fontSize = 15.sp,
            fontWeight = FontWeight.Bold,
        )
    }
}

/**
 * Ruota di selezione stile Voloco (Key & Scale): scorri o tocca una voce,
 * quella al centro è selezionata e viene notificata subito.
 */
@Composable
fun WheelPicker(
    items: List<String>,
    selectedIndex: Int,
    onSelect: (Int) -> Unit,
    modifier: Modifier = Modifier,
) {
    val itemHeight = 44.dp
    val visibleItems = 5
    val density = LocalDensity.current
    val itemHeightPx = with(density) { itemHeight.toPx() }
    val listState = rememberLazyListState(
        initialFirstVisibleItemIndex = selectedIndex.coerceIn(0, (items.size - 1).coerceAtLeast(0)),
    )
    val scope = rememberCoroutineScope()

    val centeredIndex by remember {
        derivedStateOf {
            val extra = if (listState.firstVisibleItemScrollOffset > itemHeightPx / 2f) 1 else 0
            (listState.firstVisibleItemIndex + extra).coerceIn(0, (items.size - 1).coerceAtLeast(0))
        }
    }

    LaunchedEffect(centeredIndex) {
        if (items.isNotEmpty() && centeredIndex != selectedIndex) onSelect(centeredIndex)
    }

    Box(modifier = modifier.height(itemHeight * visibleItems)) {
        // Banda centrale di selezione.
        Column(
            modifier = Modifier
                .align(Alignment.Center)
                .fillMaxWidth()
                .height(itemHeight),
        ) {
            HorizontalDivider(color = ZenoColors.Outline)
            Spacer(modifier = Modifier.weight(1f))
            HorizontalDivider(color = ZenoColors.Outline)
        }
        LazyColumn(
            state = listState,
            flingBehavior = rememberSnapFlingBehavior(listState),
            contentPadding = PaddingValues(vertical = itemHeight * (visibleItems / 2)),
            modifier = Modifier.fillMaxSize(),
        ) {
            itemsIndexed(items) { index, item ->
                val isCentered = index == centeredIndex
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(itemHeight)
                        .clickable(role = Role.Button) {
                            scope.launch { listState.animateScrollToItem(index) }
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = item,
                        color = if (isCentered) ZenoColors.TextPrimary else ZenoColors.TextSecondary,
                        fontSize = if (isCentered) 21.sp else 17.sp,
                        fontWeight = if (isCentered) FontWeight.Bold else FontWeight.Normal,
                        maxLines = 1,
                    )
                }
            }
        }
    }
}
