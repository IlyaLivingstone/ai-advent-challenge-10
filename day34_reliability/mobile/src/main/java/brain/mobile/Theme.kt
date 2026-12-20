package brain.mobile

import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.ui.graphics.Color

private val light = lightColorScheme(
    primary = Color(0xFF245B4D), secondary = Color(0xFF50645A), background = Color(0xFFFAFCF9)
)

// Match the green accent and neutral greens of Web's dark palette.
private val dark = darkColorScheme(
    primary = Color(0xFFB6ED92), onPrimary = Color(0xFF182812),
    primaryContainer = Color(0xFF304925), onPrimaryContainer = Color(0xFFD3F0C3),
    secondary = Color(0xFFA8B7A5), onSecondary = Color(0xFF203222),
    secondaryContainer = Color(0xFF344534), onSecondaryContainer = Color(0xFFD4E5CF),
    background = Color(0xFF151A16), onBackground = Color(0xFFEBF1E7),
    surface = Color(0xFF1A211B), onSurface = Color(0xFFEBF1E7),
    surfaceVariant = Color(0xFF29332A), onSurfaceVariant = Color(0xFFA8B7A5),
    surfaceContainerLowest = Color(0xFF151A16), surfaceContainerLow = Color(0xFF222A22),
    surfaceContainer = Color(0xFF252F26), surfaceContainerHigh = Color(0xFF29332A),
    surfaceContainerHighest = Color(0xFF303A30),
    outline = Color(0xFF879685), outlineVariant = Color(0xFF465747),
    error = Color(0xFFFFACAA), onError = Color(0xFF571916),
    errorContainer = Color(0xFF792B2A), onErrorContainer = Color(0xFFFFDBD9),
    inverseSurface = Color(0xFFEBF1E7), inverseOnSurface = Color(0xFF202720),
    inversePrimary = Color(0xFF325A24)
)

internal fun brainColors(darkTheme: Boolean) = if (darkTheme) dark else light
