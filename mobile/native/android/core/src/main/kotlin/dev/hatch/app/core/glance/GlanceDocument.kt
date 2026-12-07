package dev.hatch.app.core.glance

import dev.hatch.app.core.Json

/**
 * A glance document (`docs/glance.md`, `packages/hatch-platform-api/glance.ts`):
 * one layout per family, the data its nodes bind to and the route a tap
 * outside the buttons opens.
 *
 * The platform refuses anything it does not know; this interpreter does the
 * opposite, so a newer platform never breaks an older shell: it skips node
 * types and families it does not know, ignores unknown fields and uses the
 * documented default for an unknown value. Only a document that is not a
 * JSON object fails to parse.
 */
class GlanceDocument(
    /** `v` (1 when absent); a later version draws nothing ([supported]). */
    val version: Int,
    val layouts: Map<GlanceFamily, GlanceNode>,
    /** `data` without its null values: a null binds like a missing key. */
    val data: Map<String, GlanceValue>,
    val route: String?,
) {
    /** Whether this interpreter draws the document: not a later version than [VERSION]. */
    val supported: Boolean
        get() = version <= VERSION

    /**
     * The layout a widget of `family` draws: its own, or else the first of
     * `small`, `medium`, `large` the document has. Null when it has none.
     */
    fun widgetLayout(family: GlanceWidgetFamily): GlanceLayout? {
        if (!supported) return null
        val chosen = family.family.takeIf { it in layouts } ?: GlanceWidgetFamily.entries.map { it.family }.firstOrNull { it in layouts }
        return chosen?.let { GlanceLayout(it, layouts.getValue(it)) }
    }

    /**
     * The layout a Live Activity draws in `presentation`: `lock` on the lock
     * screen and in the banner, `expanded` or else `lock` when the island is
     * held open, and the compact and minimal families or nothing.
     */
    fun activityLayout(presentation: GlanceActivityFamily): GlanceLayout? {
        if (!supported) return null
        val family = presentation.family
        val chosen =
            when (presentation) {
                GlanceActivityFamily.EXPANDED -> family.takeIf { it in layouts } ?: GlanceFamily.LOCK.takeIf { it in layouts }
                else -> family.takeIf { it in layouts }
            }
        return chosen?.let { GlanceLayout(it, layouts.getValue(it)) }
    }

    /** The layout for any family: a widget's fallback or a Live Activity's selection. */
    fun layout(family: GlanceFamily): GlanceLayout? =
        GlanceWidgetFamily.of(family)?.let(::widgetLayout) ?: GlanceActivityFamily.of(family)?.let(::activityLayout)

    /** What `text` shows: its bound value as text, or else its own text. */
    fun text(node: GlanceNode.Text): String = node.bind?.let { data[it] }?.text ?: node.text ?: ""

    /** How full `progress` is, 0-1: its bound number, or else its own value (0 without either). */
    fun progress(node: GlanceNode.Progress): Double = clampUnit(number(node.bind) ?: node.value ?: 0.0)

    /**
     * How full `gauge` is: `(value - min) / (max - min)`, clamped to 0-1 (0
     * when `max` is not above `min`, or so far above it that the span is not
     * a finite number). A numerator that overflows keeps its sign and clamps.
     */
    fun gauge(node: GlanceNode.Gauge): Double {
        val value = number(node.bind) ?: node.value ?: node.min
        val span = node.max - node.min
        if (!(span > 0.0) || !span.isFinite()) return 0.0
        return clampUnit((value - node.min) / span)
    }

    /** The number bound to `key`; a value of another kind binds like a missing one. */
    private fun number(key: String?): Double? = (key?.let { data[it] } as? GlanceValue.Number)?.value

    companion object {
        const val VERSION = 1

        /** Parses a document from JSON text; throws [GlanceFormatException] for anything but a JSON object. */
        fun parse(json: String): GlanceDocument {
            val value =
                try {
                    Json.parse(json)
                } catch (error: Exception) {
                    throw GlanceFormatException("A glance document must be JSON: ${error.message}")
                }
            return from(value)
        }

        /**
         * A document from decoded JSON (maps, lists, strings, numbers,
         * booleans and null, as [Json.parse] and NSH hand them over), such
         * as a Live Activity push's `content-state`.
         */
        fun from(value: Any?): GlanceDocument {
            val map = value as? Map<*, *> ?: throw GlanceFormatException("A glance document must be a JSON object.")
            val layouts = linkedMapOf<GlanceFamily, GlanceNode>()
            (map["layouts"] as? Map<*, *>)?.forEach { (name, layout) ->
                val family = (name as? String)?.let(GlanceFamily::of) ?: return@forEach
                layouts[family] = GlanceNode.from(layout)
            }
            val data = linkedMapOf<String, GlanceValue>()
            (map["data"] as? Map<*, *>)?.forEach { (key, item) ->
                if (key is String) GlanceValue.of(item)?.let { data[key] = it }
            }
            return GlanceDocument(
                version = (map["v"] as? Number)?.toDouble()?.takeIf { it % 1.0 == 0.0 }?.toInt() ?: VERSION,
                layouts = layouts,
                data = data,
                route = map["route"] as? String,
            )
        }

        internal fun clampUnit(value: Double): Double = if (value.isNaN()) 0.0 else value.coerceIn(0.0, 1.0)
    }
}

/** A document that is not a JSON object. */
class GlanceFormatException(message: String) : IllegalArgumentException(message)

/** The family a layout was chosen from, and its tree. */
data class GlanceLayout(val family: GlanceFamily, val root: GlanceNode)

/** A value a node can bind to (`data[key]`); null values are left out of [GlanceDocument.data]. */
sealed class GlanceValue {
    /** The value as a text node shows it. */
    abstract val text: String

    data class Text(val value: String) : GlanceValue() {
        override val text: String
            get() = value
    }

    data class Number(val value: Double) : GlanceValue() {
        /**
         * As JavaScript's `String(value)` shows it (the Swift interpreter and
         * `mobile/native/fixtures/glance/widget-number-text.json` agree): the
         * shortest digits that read back as the same number, in plain
         * decimal from 1e-6 up to 1e21 and with an exponent (`1e-7`,
         * `1e+21`) outside. The digits are found here, not taken from
         * `Double.toString`, which is not always the shortest (`4.9E-324`).
         * Of the decimals with the fewest digits that read back as the
         * number, the one closest to it: at a power of two the numbers
         * that read back reach twice as far above it as below, so the
         * nearest decimal of some length can miss while the next one up
         * of that length reads back (2^-24 is `5.960464477539063e-8`).
         */
        override val text: String
            get() {
                if (value.isNaN()) return "NaN"
                if (value.isInfinite()) return if (value < 0) "-Infinity" else "Infinity"
                if (value == 0.0) return "0"
                val magnitude = kotlin.math.abs(value)
                val exact = java.math.BigDecimal(magnitude)
                val shortest = (1..17).firstNotNullOf { closestOf(exact, magnitude, it) }.stripTrailingZeros()
                val digits = shortest.unscaledValue().toString()
                val count = digits.length
                // value = 0.digits × 10^point
                val point = count - shortest.scale()
                val body =
                    when {
                        point in count..21 -> digits + "0".repeat(point - count)
                        point in 1..21 -> digits.substring(0, point) + "." + digits.substring(point)
                        point in -5..0 -> "0." + "0".repeat(-point) + digits
                        else -> {
                            val power = point - 1
                            val shown = if (count == 1) digits else digits.substring(0, 1) + "." + digits.substring(1)
                            shown + "e" + (if (power < 0) "-" else "+") + kotlin.math.abs(power)
                        }
                    }
                return if (value < 0) "-$body" else body
            }

        private companion object {
            /**
             * The decimal of `digits` significant digits closest to `exact`
             * (ties to even) that reads back as `magnitude`, or null when
             * neither neighbor of that length does.
             */
            fun closestOf(exact: java.math.BigDecimal, magnitude: Double, digits: Int): java.math.BigDecimal? {
                fun rounded(mode: java.math.RoundingMode) = exact.round(java.math.MathContext(digits, mode))
                val nearest = rounded(java.math.RoundingMode.HALF_EVEN)
                if (nearest.toDouble() == magnitude) return nearest
                val down = rounded(java.math.RoundingMode.DOWN)
                val other = if (nearest.compareTo(down) == 0) rounded(java.math.RoundingMode.UP) else down
                return other.takeIf { it.toDouble() == magnitude }
            }
        }
    }

    data class Bool(val value: Boolean) : GlanceValue() {
        override val text: String
            get() = if (value) "true" else "false"
    }

    companion object {
        /** A decoded JSON value; null for null and for anything that is not a string, number or boolean. */
        fun of(value: Any?): GlanceValue? =
            when (value) {
                is String -> Text(value)
                is Boolean -> Bool(value)
                is kotlin.Number -> value.toDouble().takeIf { it.isFinite() }?.let(::Number)
                else -> null
            }
    }
}

/** Every family a document may carry: widget sizes and Live Activity presentations. */
enum class GlanceFamily(val id: String) {
    SMALL("small"),
    MEDIUM("medium"),
    LARGE("large"),
    LOCK("lock"),
    COMPACT_LEADING("compactLeading"),
    COMPACT_TRAILING("compactTrailing"),
    MINIMAL("minimal"),
    EXPANDED("expanded");

    companion object {
        fun of(id: String): GlanceFamily? = entries.firstOrNull { it.id == id }
    }
}

/** Home-screen widget sizes, in fallback order. */
enum class GlanceWidgetFamily(val family: GlanceFamily) {
    SMALL(GlanceFamily.SMALL),
    MEDIUM(GlanceFamily.MEDIUM),
    LARGE(GlanceFamily.LARGE);

    companion object {
        fun of(family: GlanceFamily): GlanceWidgetFamily? = entries.firstOrNull { it.family == family }

        /** Below this width (dp) a widget is `small`; below this height a wide one is `medium`. */
        const val WIDE_DP = 250

        /**
         * The family for a widget of `widthDp` x `heightDp`: `small` up to
         * about 3 x 2 cells, `medium` when wide, `large` when wide and tall.
         */
        fun forSize(widthDp: Float, heightDp: Float): GlanceWidgetFamily =
            when {
                widthDp < WIDE_DP -> SMALL
                heightDp < WIDE_DP -> MEDIUM
                else -> LARGE
            }
    }
}

/** Live Activity presentations. */
enum class GlanceActivityFamily(val family: GlanceFamily) {
    LOCK(GlanceFamily.LOCK),
    COMPACT_LEADING(GlanceFamily.COMPACT_LEADING),
    COMPACT_TRAILING(GlanceFamily.COMPACT_TRAILING),
    MINIMAL(GlanceFamily.MINIMAL),
    EXPANDED(GlanceFamily.EXPANDED);

    companion object {
        fun of(family: GlanceFamily): GlanceActivityFamily? = entries.firstOrNull { it.family == family }
    }
}

/**
 * Android has no Live Activity: the closest system surface is a promoted
 * `ProgressStyle` notification, and the platform has no FCM to reach
 * Android devices, so the platform reports Android as `unsupported`.
 */
object GlanceLiveActivities {
    const val supported = false
    const val reason =
        "Android has no Live Activity, and the platform has no FCM to start or update one on an Android device."
}
