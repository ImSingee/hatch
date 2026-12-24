package dev.hatch.shell

import dev.hatch.app.core.glance.GlanceTheme

/**
 * What a glance is drawn with and on, from the user's theme: the colors by
 * name (`glanceThemeColors` in `packages/hatch-design-tokens`, computed here
 * from the resolved theme the same way) and the [card] behind them, one of
 * the surfaces those colors are checked on. All are `#RRGGBB`.
 */
data class GlanceSurface(val dark: Boolean, val card: String, val colors: Map<String, String>) {
    fun json(): Map<String, Any?> = mapOf("dark" to dark, "card" to card, "colors" to colors)

    companion object {
        /** The ramp shades text may use, the first that reads being used. */
        private val TEXT_SHADES = listOf(7, 8, 9)
        private const val READABLE = 4.5
        private val HUES = listOf("primary", "red", "orange", "amber", "green", "teal", "blue", "violet", "pink")

        /** The built-in theme's card, behind its built-in colors ([GlanceTheme.LIGHT]). */
        const val BUILT_IN_CARD = "#FFFFFF"

        /**
         * From `GetTheme`'s `resolved`. Null when a color is missing or not
         * opaque: the built-in theme is drawn then, whole, since its colors
         * are checked on its own surfaces only.
         */
        fun of(resolved: Map<*, *>?): GlanceSurface? {
            val colors = resolved?.get("colors") as? Map<*, *> ?: return null
            val ramps = resolved["ramps"] as? Map<*, *> ?: return null
            fun color(name: String) = (colors[name] as? String)?.takeIf { opaque(it) != null }
            val card = color("card") ?: return null
            val surfaces = listOf(color("background"), card, color("muted")).map { opaque(it ?: return null)!! }
            val named =
                linkedMapOf(
                    "foreground" to (color("foreground") ?: return null),
                    "muted" to (color("muted-foreground") ?: return null),
                    "destructive" to (color("destructive-text") ?: return null),
                )
            for (hue in HUES) {
                val shades = (ramps[hue] as? Map<*, *>)?.get("shades") as? List<*> ?: return null
                val candidates = TEXT_SHADES.map { (shades.getOrNull(it) as? String)?.takeIf { hex -> opaque(hex) != null } ?: return null }
                named[hue] =
                    candidates.firstOrNull { hex -> surfaces.all { GlanceTheme.contrast(opaque(hex)!!, it) >= READABLE } } ?: candidates.last()
            }
            return GlanceSurface(resolved["appearance"] == "dark", card, named)
        }

        fun from(value: Any?): GlanceSurface? {
            val map = value as? Map<*, *> ?: return null
            val colors = (map["colors"] as? Map<*, *>)?.entries?.associate { (name, hex) -> name.toString() to hex.toString() } ?: return null
            return GlanceSurface(map["dark"] == true, map["card"] as? String ?: return null, colors)
        }

        private fun opaque(hex: String): Int? = GlanceTheme.parseHex(hex)?.takeIf { it ushr 24 == 0xFF }
    }
}
