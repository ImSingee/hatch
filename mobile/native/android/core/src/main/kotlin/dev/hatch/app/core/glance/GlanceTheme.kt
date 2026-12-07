package dev.hatch.app.core.glance

/**
 * The colors a glance draws with: each [GlanceColor] as an ARGB int, from
 * the device's current Hatch theme, light or dark (`glanceThemeColors` in
 * `packages/hatch-design-tokens`). [LIGHT] and [DARK] are the built-in
 * `desk` and `desk-dark` values, for a shell that has not read the user's
 * theme.
 */
class GlanceTheme private constructor(private val colors: Map<GlanceColor, Int>) {
    /** `color` as ARGB. */
    fun argb(color: GlanceColor): Int = colors.getValue(color)

    companion object {
        val LIGHT: GlanceTheme = builtIn("light")
        val DARK: GlanceTheme = builtIn("dark")

        fun builtIn(dark: Boolean): GlanceTheme = if (dark) DARK else LIGHT

        /**
         * A theme from color names to hex (`#RRGGBB` or `#RRGGBBAA`), such as
         * the user's theme. Theme colors are opaque: a missing or malformed
         * color, or one that is not fully opaque, keeps the built-in one for
         * its scheme.
         */
        fun of(hex: Map<String, String>, dark: Boolean): GlanceTheme {
            val base = builtIn(dark)
            return GlanceTheme(
                GlanceColor.entries.associateWith { color ->
                    hex[color.id]?.let(::parseHex)?.takeIf { it ushr 24 == 0xFF } ?: base.argb(color)
                }
            )
        }

        private fun builtIn(scheme: String): GlanceTheme {
            val hex = GlanceIcons.defaultColors.getValue(scheme)
            return GlanceTheme(
                GlanceColor.entries.associateWith {
                    parseHex(hex.getValue(it.id)) ?: error("The generated $scheme color ${it.id} is not hex.")
                }
            )
        }

        const val WHITE: Int = -0x1
        const val BLACK: Int = -0x1000000

        /**
         * White or black, whichever reads better on `argb` (taken as opaque):
         * a label on a filled button. One of them is at least 4.5:1 on any color.
         */
        fun labelOn(argb: Int): Int = if (contrast(WHITE, argb) >= contrast(BLACK, argb)) WHITE else BLACK

        /** The WCAG contrast ratio of two colors, 1 to 21 (alpha ignored). */
        fun contrast(a: Int, b: Int): Double {
            val (la, lb) = luminance(a) to luminance(b)
            return (maxOf(la, lb) + 0.05) / (minOf(la, lb) + 0.05)
        }

        private fun luminance(argb: Int): Double {
            fun linear(channel: Int): Double {
                val c = channel / 255.0
                return if (c <= 0.04045) c / 12.92 else Math.pow((c + 0.055) / 1.055, 2.4)
            }
            return 0.2126 * linear((argb shr 16) and 0xFF) + 0.7152 * linear((argb shr 8) and 0xFF) + 0.0722 * linear(argb and 0xFF)
        }

        /** `#RRGGBB` or `#RRGGBBAA` (CSS order) as ARGB; null for anything else. */
        fun parseHex(text: String): Int? {
            if (!text.startsWith("#") || (text.length != 7 && text.length != 9)) return null
            val digits = text.substring(1)
            if (!digits.all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' }) return null
            val rgb = digits.substring(0, 6).toLong(16)
            val alpha = if (digits.length == 8) digits.substring(6).toLong(16) else 0xFF
            return ((alpha shl 24) or rgb).toInt()
        }
    }
}
