package dev.hatch.shell

import dev.hatch.app.core.glance.GlanceActivityFamily
import dev.hatch.app.core.glance.GlanceColor
import dev.hatch.app.core.glance.GlanceDocument
import dev.hatch.app.core.glance.GlanceNode
import dev.hatch.app.core.glance.GlanceTextStyle

/**
 * A Live Activity as a system notification shows it. Android draws no
 * layout of an app's own in a promoted notification, so the document's
 * `lock` layout is read for what a notification has room for: its most
 * prominent text is the title, the other texts and labels the line below,
 * the first progress bar or gauge the notification's own bar, the first icon
 * its icon, and the first three buttons its actions.
 */
data class GlanceNotice(
    val title: String,
    val text: String,
    /** 0-1; null without a progress bar or gauge. */
    val progress: Double?,
    /** An icon name and its color; null without one this app draws. */
    val icon: String?,
    val color: GlanceColor,
    /** What the status bar's chip shows: a compact layout's text. */
    val short: String?,
    val buttons: List<Button>,
    val route: String?,
) {
    data class Button(val label: String, val action: String)

    companion object {
        /** A notification shows no more. */
        const val MAX_BUTTONS = 3

        /** Null for a document without a `lock` layout this app can draw. */
        fun of(document: GlanceDocument, appName: String): GlanceNotice? {
            val lock = nodes(document, GlanceActivityFamily.LOCK) ?: return null
            val texts = lock.filterIsInstance<GlanceNode.Text>().map { it to document.text(it).trim() }.filter { it.second.isNotEmpty() }
            val title = texts.maxByOrNull { prominence(it.first) }
            val labels = lock.mapNotNull { node ->
                when (node) {
                    is GlanceNode.Text -> texts.firstOrNull { it.first === node && it !== title }?.second
                    is GlanceNode.Progress -> node.label
                    is GlanceNode.Gauge -> node.label
                    else -> null
                }?.trim()?.takeIf { it.isNotEmpty() }
            }
            val progress = lock.firstNotNullOfOrNull { node ->
                when (node) {
                    is GlanceNode.Progress -> document.progress(node)
                    is GlanceNode.Gauge -> document.gauge(node)
                    else -> null
                }
            }
            val compact =
                listOf(GlanceActivityFamily.COMPACT_TRAILING, GlanceActivityFamily.COMPACT_LEADING, GlanceActivityFamily.MINIMAL)
                    .flatMap { nodes(document, it).orEmpty() }
            val image = (lock + compact).filterIsInstance<GlanceNode.Image>().firstOrNull { it.icon != null }
            return GlanceNotice(
                title = title?.second ?: appName,
                text = labels.joinToString(" · "),
                progress = progress,
                icon = image?.icon,
                color = image?.color?.takeIf { it != GlanceColor.FOREGROUND && it != GlanceColor.MUTED } ?: GlanceColor.PRIMARY,
                short = compact.firstNotNullOfOrNull { node ->
                    when (node) {
                        is GlanceNode.Text -> document.text(node)
                        is GlanceNode.Gauge -> node.label
                        else -> null
                    }?.trim()?.takeIf { it.isNotEmpty() }
                },
                buttons = lock.filterIsInstance<GlanceNode.Button>().take(MAX_BUTTONS).map { Button(it.label, it.action) },
                route = document.route,
            )
        }

        /** `maxByOrNull` keeps the first of equals: the layout's order decides then. */
        private fun prominence(node: GlanceNode.Text): Int =
            when (node.style) {
                GlanceTextStyle.LARGE_TITLE -> 4
                GlanceTextStyle.TITLE -> 3
                GlanceTextStyle.HEADLINE -> 2
                GlanceTextStyle.BODY -> 1
                else -> 0
            }

        /** Every node of the layout, in reading order. */
        private fun nodes(document: GlanceDocument, family: GlanceActivityFamily): List<GlanceNode>? {
            val out = mutableListOf<GlanceNode>()
            fun walk(node: GlanceNode) {
                out += node
                if (node is GlanceNode.Stack) node.children.forEach(::walk)
            }
            walk(document.activityLayout(family)?.root ?: return null)
            return out
        }
    }
}
