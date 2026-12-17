package brain.mobile

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import org.junit.Assert.assertTrue
import org.junit.Test

class ThemeTest {
    @Test fun textControlsAndSystemBarsHaveContrastInBothThemes() {
        for (dark in listOf(false, true)) {
            val c = brainColors(dark)
            val textPairs = listOf(
                c.onBackground to c.background, c.onSurface to c.surface, c.onSurface to c.surfaceContainerLow,
                c.onSurfaceVariant to c.surface, c.onSurfaceVariant to c.surfaceContainer,
                c.primary to c.background, c.primary to c.surfaceContainerLow, c.onPrimary to c.primary,
                c.onSecondaryContainer to c.secondaryContainer, c.error to c.background, c.error to c.surfaceContainerLow,
                (if (dark) Color.White else Color.Black) to c.background
            )
            for ((foreground, background) in textPairs) checkContrast(foreground, background, 4.5f)
            checkContrast(c.outline, c.background, 3f)
        }
    }

    private fun checkContrast(foreground: Color, background: Color, min: Float) {
        val a = foreground.luminance() + 0.05f
        val b = background.luminance() + 0.05f
        val ratio = maxOf(a, b) / minOf(a, b)
        assertTrue("$foreground on $background: $ratio < $min", ratio >= min)
    }
}
