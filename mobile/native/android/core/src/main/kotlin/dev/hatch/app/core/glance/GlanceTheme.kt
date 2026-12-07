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
         * the user's theme; a missing or malformed color keeps the built-in
         * one for its scheme.
         */
        fun of(hex: Map<String, String>, dark: Boolean): GlanceTheme {
            val base = builtIn(dark)
            return GlanceTheme(GlanceColor.entries.associateWith { hex[it.id]?.let(::parseHex) ?: base.argb(it) })
        }

        private fun builtIn(scheme: String): GlanceTheme {
            val hex = GlanceIcons.defaultColors.getValue(scheme)
            return GlanceTheme(
                GlanceColor.entries.associateWith {
                    parseHex(hex.getValue(it.id)) ?: error("The generated $scheme color ${it.id} is not hex.")
                }
            )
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
