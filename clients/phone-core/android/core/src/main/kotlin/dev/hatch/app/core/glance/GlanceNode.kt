package dev.hatch.app.core.glance

/**
 * A node of a glance layout, with every default applied
 * (`docs/glance.md`, "Defaults"). A value this interpreter does not know
 * takes the default; a node it cannot draw is [Unknown] and draws nothing.
 */
sealed class GlanceNode {
    data class Text(
        /** Shown when `bind` is absent or its key has no value. */
        val text: String?,
        val bind: String?,
        val style: GlanceTextStyle = GlanceTextStyle.BODY,
        val weight: GlanceWeight = GlanceWeight.REGULAR,
        val color: GlanceColor = GlanceColor.FOREGROUND,
        /** Most lines shown, 1-4. */
        val lines: Int = DEFAULT_LINES,
        /**
         * The alignment asked for: the text then spans its container's width,
         * aligned within it. Null keeps the text at its own width ([resolvedAlign]).
         */
        val align: GlanceAlign? = null,
        val monospacedDigits: Boolean = false,
    ) : GlanceNode() {
        val resolvedAlign: GlanceAlign
            get() = align ?: GlanceAlign.START

        companion object {
            const val DEFAULT_LINES = 2
        }
    }

    /** An icon; `icon` is null for a name this interpreter does not carry, which draws nothing. */
    data class Image(
        val icon: String?,
        val size: GlanceIconSize = GlanceIconSize.MD,
        val color: GlanceColor = GlanceColor.FOREGROUND,
    ) : GlanceNode()

    data class Stack(
        val axis: GlanceAxis,
        val children: List<GlanceNode>,
        val spacing: GlanceSpace = GlanceSpace.SM,
        /** Cross-axis alignment (both axes for `z`). */
        val align: GlanceAlign = if (axis == GlanceAxis.Z) GlanceAlign.CENTER else GlanceAlign.START,
        val padding: GlanceSpace = GlanceSpace.NONE,
    ) : GlanceNode()

    /** A fixed gap of `size`, or (null) the free space. */
    data class Spacer(val size: GlanceSpace? = null) : GlanceNode()

    data class Progress(
        val value: Double? = null,
        val bind: String? = null,
        val label: String? = null,
        val color: GlanceColor = GlanceColor.PRIMARY,
    ) : GlanceNode()

    data class Gauge(
        val value: Double? = null,
        val bind: String? = null,
        val min: Double = 0.0,
        val max: Double = 1.0,
        /** Short text in the gauge's center. */
        val label: String? = null,
        val color: GlanceColor = GlanceColor.PRIMARY,
    ) : GlanceNode()

    /** A tap runs the App without opening it, with `action`. */
    data class Button(
        val label: String,
        val action: String,
        /** Null without an icon or for a name this interpreter does not carry. */
        val icon: String? = null,
        val color: GlanceColor = GlanceColor.PRIMARY,
    ) : GlanceNode()

    /**
     * A node this interpreter does not draw: an unknown `type` (from a newer
     * platform), a stack without a known axis, or a button without its label
     * or action.
     */
    data class Unknown(val type: String?) : GlanceNode()

    companion object {
        /** A node from decoded JSON; anything it cannot draw is [Unknown]. */
        fun from(value: Any?): GlanceNode {
            val node = value as? Map<*, *> ?: return Unknown(null)
            val type = node["type"] as? String
            val color = { fallback: GlanceColor -> known(node["color"], GlanceColor.entries) ?: fallback }
            return when (type) {
                "text" ->
                    Text(
                        text = node["text"] as? String,
                        bind = node["bind"] as? String,
                        style = known(node["style"], GlanceTextStyle.entries) ?: GlanceTextStyle.BODY,
                        weight = known(node["weight"], GlanceWeight.entries) ?: GlanceWeight.REGULAR,
                        color = color(GlanceColor.FOREGROUND),
                        lines = lines(node["lines"]),
                        align = known(node["align"], GlanceAlign.entries),
                        monospacedDigits = node["monospacedDigits"] == true,
                    )
                "image" ->
                    Image(
                        icon = icon(node["icon"]),
                        size = known(node["size"], GlanceIconSize.entries) ?: GlanceIconSize.MD,
                        color = color(GlanceColor.FOREGROUND),
                    )
                "stack" -> {
                    // A stack without a known axis cannot be laid out.
                    val axis = known(node["axis"], GlanceAxis.entries) ?: return Unknown(type)
                    Stack(
                        axis = axis,
                        children = (node["children"] as? List<*>).orEmpty().map(::from),
                        spacing = known(node["spacing"], GlanceSpace.entries) ?: GlanceSpace.SM,
                        align =
                            known(node["align"], GlanceAlign.entries)
                                ?: if (axis == GlanceAxis.Z) GlanceAlign.CENTER else GlanceAlign.START,
                        padding = known(node["padding"], GlanceSpace.entries) ?: GlanceSpace.NONE,
                    )
                }
                "spacer" -> Spacer(known(node["size"], GlanceSpace.entries))
                "progress" ->
                    Progress(
                        value = number(node["value"]),
                        bind = node["bind"] as? String,
                        label = node["label"] as? String,
                        color = color(GlanceColor.PRIMARY),
                    )
                "gauge" ->
                    Gauge(
                        value = number(node["value"]),
                        bind = node["bind"] as? String,
                        min = number(node["min"]) ?: 0.0,
                        max = number(node["max"]) ?: 1.0,
                        label = node["label"] as? String,
                        color = color(GlanceColor.PRIMARY),
                    )
                "button" -> {
                    val label = node["label"] as? String
                    val action = node["action"] as? String
                    // A button that cannot say what it does is not drawn.
                    if (label == null || action.isNullOrEmpty()) {
                        Unknown(type)
                    } else {
                        Button(label, action, icon(node["icon"]), color(GlanceColor.PRIMARY))
                    }
                }
                else -> Unknown(type)
            }
        }

        /** The vocabulary entry named `value`; null for a name this interpreter does not know. */
        private fun <T : GlanceVocabulary> known(value: Any?, entries: List<T>): T? = entries.firstOrNull { it.id == value }

        private fun number(value: Any?): Double? = (value as? Number)?.toDouble()?.takeIf { it.isFinite() }

        /** 1-4: a number outside is clamped, anything else is the default. */
        private fun lines(value: Any?): Int =
            number(value)?.toInt()?.coerceIn(1, 4) ?: Text.DEFAULT_LINES

        private fun icon(value: Any?): String? = (value as? String)?.takeIf { it in GlanceIcons.paths }
    }
}

/** A value of one of the format's fixed vocabularies, by its JSON name. */
interface GlanceVocabulary {
    val id: String
}

enum class GlanceAxis(override val id: String) : GlanceVocabulary {
    /** A row. */
    H("h"),
    /** A column. */
    V("v"),
    /** Layers, the first child at the back. */
    Z("z"),
}

enum class GlanceTextStyle(override val id: String, val sizeSp: Int) : GlanceVocabulary {
    CAPTION("caption", 11),
    FOOTNOTE("footnote", 13),
    BODY("body", 15),
    HEADLINE("headline", 15),
    TITLE("title", 20),
    LARGE_TITLE("largeTitle", 28),
}

enum class GlanceWeight(override val id: String) : GlanceVocabulary {
    REGULAR("regular"),
    MEDIUM("medium"),
    SEMIBOLD("semibold"),
    BOLD("bold"),
}

enum class GlanceAlign(override val id: String) : GlanceVocabulary {
    START("start"),
    CENTER("center"),
    END("end"),
}

/** Spacing in points (dp on Android). */
enum class GlanceSpace(override val id: String, val points: Int) : GlanceVocabulary {
    NONE("none", 0),
    XS("xs", 2),
    SM("sm", 4),
    MD("md", 8),
    LG("lg", 12),
    XL("xl", 16),
}

/** Icon sizes in points (dp on Android). */
enum class GlanceIconSize(override val id: String, val points: Int) : GlanceVocabulary {
    SM("sm", 14),
    MD("md", 20),
    LG("lg", 28),
}

/** The theme's roles and hues; [GlanceTheme] gives each a color. */
enum class GlanceColor(override val id: String) : GlanceVocabulary {
    FOREGROUND("foreground"),
    MUTED("muted"),
    PRIMARY("primary"),
    DESTRUCTIVE("destructive"),
    RED("red"),
    ORANGE("orange"),
    AMBER("amber"),
    GREEN("green"),
    TEAL("teal"),
    BLUE("blue"),
    VIOLET("violet"),
    PINK("pink"),
}
