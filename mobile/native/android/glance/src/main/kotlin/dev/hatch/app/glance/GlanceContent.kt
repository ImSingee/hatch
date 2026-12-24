package dev.hatch.app.glance

import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceModifier
import androidx.glance.Image
import androidx.glance.ImageProvider
import androidx.glance.action.Action
import androidx.glance.action.clickable
import androidx.glance.appwidget.LinearProgressIndicator
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.cornerRadius
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.ColumnScope
import androidx.glance.layout.Row
import androidx.glance.layout.RowScope
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxHeight
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.layout.width
import androidx.glance.semantics.contentDescription
import androidx.glance.semantics.semantics
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextAlign
import androidx.glance.text.TextStyle
import androidx.glance.unit.ColorProvider
import dev.hatch.app.core.GlanceActionSource
import dev.hatch.app.core.glance.GlanceAlign
import dev.hatch.app.core.glance.GlanceAxis
import dev.hatch.app.core.glance.GlanceColor
import dev.hatch.app.core.glance.GlanceDocument
import dev.hatch.app.core.glance.GlanceFamily
import dev.hatch.app.core.glance.GlanceNode
import dev.hatch.app.core.glance.GlanceSpace
import dev.hatch.app.core.glance.GlanceTextStyle
import dev.hatch.app.core.glance.GlanceWeight
import java.text.NumberFormat
import dev.hatch.app.core.glance.GlanceTheme as HatchGlanceTheme

/** Draws an icon: `(name, color as ARGB, size in dp)`; null draws nothing. */
typealias GlanceIconImage = (name: String, argb: Int, sizeDp: Int) -> ImageProvider?

/** Draws a gauge's ring: `(how full, 0-1, color as ARGB, size in dp)`; null draws only its label. */
typealias GlanceGaugeImage = (fraction: Float, argb: Int, sizeDp: Int) -> ImageProvider?

/**
 * Draws `document`'s layout for `family` with Jetpack Glance
 * (`docs/glance.md`): a widget family falls back to the first widget
 * layout the document has, a Live Activity family follows the activity
 * rules. Without a layout for it only the root (`modifier`) is drawn.
 *
 * - The root is laid out from the widget's top start corner at its own
 *   size, as on iOS. A node spreads out where iOS's would ([spread]): an
 *   aligned text and a progress bar across, a flexible spacer along its
 *   stack, and a stack wherever one of its children does.
 *   `modifier` (the host's background,
 *   corners) applies to the root; a tap outside the buttons runs
 *   `openRoute(route)` when the document has a route.
 * - A button runs [GlanceActionCallback] with `appId`, its action,
 *   `source` and the `account` it is drawn for.
 * - Spacing between a stack's children is padding (on a box around an
 *   image, gauge or button, whose size and background it would eat into;
 *   added to a fixed spacer's size), and a stack of more
 *   than 10 children is drawn with nested stacks ([chunked]): Glance drops
 *   a container's children past its tenth.
 * - The gauge is a ring bitmap ([gaugeImage]) with its label in the middle,
 *   and tells TalkBack its label and percentage; icons are bitmaps of their
 *   path data ([iconImage]).
 * - `monospacedDigits` needs nothing: Android's system font has digits of
 *   equal width. `semibold` is drawn as Glance's medium weight.
 * - Choices the format leaves open follow the iOS interpreter
 *   (`mobile/native/ios/HatchGlance`).
 */
@Composable
fun GlanceContent(
    document: GlanceDocument,
    family: GlanceFamily,
    theme: HatchGlanceTheme,
    appId: String,
    source: GlanceActionSource,
    modifier: GlanceModifier = GlanceModifier,
    account: String? = null,
    openRoute: ((route: String) -> Action)? = null,
    iconImage: GlanceIconImage = GlanceBitmaps::icon,
    gaugeImage: GlanceGaugeImage = GlanceBitmaps::ring,
) {
    val root = document.layout(family)?.root
    val drawing = Drawing(document, theme, appId, source, account, iconImage, gaugeImage)
    val route = document.route
    var rootModifier = modifier.fillMaxSize()
    if (route != null && openRoute != null) rootModifier = rootModifier.clickable(openRoute(route))
    Box(modifier = rootModifier, contentAlignment = Alignment.TopStart) {
        if (root != null) drawing.Node(root, spans(root))
    }
}

/** Glance drops a container's children past this many. */
internal const val MAX_CHILDREN = 10

/** What every node of one layout is drawn with. */
private class Drawing(
    val document: GlanceDocument,
    val theme: HatchGlanceTheme,
    val appId: String,
    val source: GlanceActionSource,
    val account: String?,
    val iconImage: GlanceIconImage,
    val gaugeImage: GlanceGaugeImage,
) {
    fun argb(color: GlanceColor): Int = theme.argb(color)

    fun provider(color: GlanceColor, alpha: Float = 1f): ColorProvider =
        ColorProvider(Color(if (alpha == 1f) argb(color) else GlanceBitmaps.withAlpha(argb(color), alpha)))

    @Composable
    fun Node(node: GlanceNode, modifier: GlanceModifier) {
        when (node) {
            is GlanceNode.Text -> TextNode(node, modifier)
            is GlanceNode.Image -> ImageNode(node, modifier)
            is GlanceNode.Stack -> StackNode(node, modifier)
            is GlanceNode.Spacer -> node.size?.let { Spacer(modifier.size(it.points.dp)) }
            is GlanceNode.Progress -> ProgressNode(node, modifier)
            is GlanceNode.Gauge -> GaugeNode(node, modifier)
            is GlanceNode.Button -> ButtonNode(node, modifier)
            is GlanceNode.Unknown -> {}
        }
    }

    @Composable
    private fun TextNode(node: GlanceNode.Text, modifier: GlanceModifier) {
        Text(
            text = document.text(node),
            modifier = modifier,
            style = textStyle(node.style, node.weight, node.color, node.resolvedAlign),
            maxLines = node.lines,
        )
    }

    fun textStyle(style: GlanceTextStyle, weight: GlanceWeight, color: GlanceColor, align: GlanceAlign = GlanceAlign.START) =
        TextStyle(
            color = provider(color),
            fontSize = style.sizeSp.sp,
            fontWeight =
                when (weight) {
                    GlanceWeight.REGULAR -> FontWeight.Normal
                    GlanceWeight.MEDIUM, GlanceWeight.SEMIBOLD -> FontWeight.Medium
                    GlanceWeight.BOLD -> FontWeight.Bold
                },
            textAlign =
                when (align) {
                    GlanceAlign.START -> TextAlign.Start
                    GlanceAlign.CENTER -> TextAlign.Center
                    GlanceAlign.END -> TextAlign.End
                },
        )

    @Composable
    private fun ImageNode(node: GlanceNode.Image, modifier: GlanceModifier) {
        val icon = node.icon ?: return
        val size = node.size.points
        val image = iconImage(icon, argb(node.color), size) ?: return
        Image(provider = image, contentDescription = null, modifier = modifier.size(size.dp))
    }

    @Composable
    private fun StackNode(stack: GlanceNode.Stack, modifier: GlanceModifier) {
        // What this interpreter cannot draw takes no place and no spacing.
        val children = chunked(stack.children.filter(::draws), stack)
        val padded = modifier.padding(stack.padding.points.dp)
        val gap = stack.spacing.points.dp
        when (stack.axis) {
            GlanceAxis.H ->
                Row(modifier = padded, verticalAlignment = vertical(stack.align)) {
                    children.forEachIndexed { index, child -> RowChild(child, if (index == 0) 0.dp else gap) }
                }
            GlanceAxis.V ->
                Column(modifier = padded, horizontalAlignment = horizontal(stack.align)) {
                    children.forEachIndexed { index, child -> ColumnChild(child, if (index == 0) 0.dp else gap) }
                }
            GlanceAxis.Z ->
                Box(modifier = padded, contentAlignment = Alignment(horizontal(stack.align), vertical(stack.align))) {
                    for (child in children) Node(child, spans(child, GlanceAxis.Z))
                }
        }
    }

    /**
     * A row's child `gap` after the one before it. The free width is shared
     * by the children that spread across; one that spreads down fills the
     * row's height.
     */
    @Composable
    private fun RowScope.RowChild(child: GlanceNode, gap: Dp) {
        val spaced = GlanceModifier.padding(start = gap)
        val spread = spread(child, GlanceAxis.H)
        when {
            child is GlanceNode.Spacer && child.size == null -> Spacer(spaced.defaultWeight())
            // A fixed spacer's own width already counts from its edge.
            child is GlanceNode.Spacer -> Spacer(GlanceModifier.width(gap + child.size!!.points.dp))
            spread.across || spread.down -> {
                var sized = spaced
                if (spread.across) sized = sized.defaultWeight()
                if (spread.down) sized = sized.fillMaxHeight()
                Node(child, sized)
            }
            else -> Spaced(child, spaced, gap)
        }
    }

    /**
     * A column's child `gap` below the one before it. The free height is
     * shared by the children that spread down; one that spreads across
     * fills the column's width.
     */
    @Composable
    private fun ColumnScope.ColumnChild(child: GlanceNode, gap: Dp) {
        val spaced = GlanceModifier.padding(top = gap)
        val spread = spread(child, GlanceAxis.V)
        when {
            child is GlanceNode.Spacer && child.size == null -> Spacer(spaced.defaultWeight())
            child is GlanceNode.Spacer -> Spacer(GlanceModifier.height(gap + child.size!!.points.dp))
            spread.across || spread.down -> {
                var sized = spaced
                if (spread.across) sized = sized.fillMaxWidth()
                if (spread.down) sized = sized.defaultWeight()
                Node(child, sized)
            }
            else -> Spaced(child, spaced, gap)
        }
    }

    /**
     * Glance's padding lies inside a view's size, background and tap area:
     * a node with a fixed size or its own background (image, gauge, button)
     * gets its gap from a box around it.
     */
    @Composable
    private fun Spaced(child: GlanceNode, spaced: GlanceModifier, gap: Dp) {
        val boxed = child is GlanceNode.Image || child is GlanceNode.Gauge || child is GlanceNode.Button
        if (boxed && gap > 0.dp) {
            Box(modifier = spaced) { Node(child, GlanceModifier) }
        } else {
            Node(child, if (gap > 0.dp) spaced else GlanceModifier)
        }
    }

    @Composable
    private fun ProgressNode(node: GlanceNode.Progress, modifier: GlanceModifier) {
        val label = node.label
        if (label == null) {
            ProgressBar(node, modifier)
        } else {
            Column(modifier = modifier) {
                Text(label, style = textStyle(GlanceTextStyle.CAPTION, GlanceWeight.REGULAR, GlanceColor.MUTED), maxLines = 1)
                ProgressBar(node, GlanceModifier.fillMaxWidth().padding(top = GlanceSpace.XS.points.dp))
            }
        }
    }

    @Composable
    private fun ProgressBar(node: GlanceNode.Progress, modifier: GlanceModifier) {
        LinearProgressIndicator(
            progress = document.progress(node).toFloat(),
            modifier = modifier,
            color = provider(node.color),
            backgroundColor = provider(node.color, TRACK_ALPHA),
        )
    }

    /**
     * The ring and its label. The ring is a bitmap, so the box tells TalkBack
     * the value: the label, if any, and the percentage in the device's locale.
     */
    @Composable
    private fun GaugeNode(node: GlanceNode.Gauge, modifier: GlanceModifier) {
        val fraction = document.gauge(node)
        val ring = gaugeImage(fraction.toFloat(), argb(node.color), GAUGE_DP)
        val percent = NumberFormat.getPercentInstance().format(fraction)
        val description = node.label?.let { "$it, $percent" } ?: percent
        Box(
            modifier = modifier.size(GAUGE_DP.dp).semantics { contentDescription = description },
            contentAlignment = Alignment.Center,
        ) {
            ring?.let { Image(provider = it, contentDescription = null, modifier = GlanceModifier.fillMaxSize()) }
            node.label?.let {
                Text(it, style = textStyle(GlanceTextStyle.CAPTION, GlanceWeight.MEDIUM, GlanceColor.FOREGROUND), maxLines = 1)
            }
        }
    }

    /**
     * A tinted capsule with the icon and the label in the button's color; a
     * tap runs the App. The tap target is at least 48 dp each way, around a
     * capsule that may be smaller: a box takes its largest child's size, so
     * a 48 dp spacer under the capsule sets the minimum.
     */
    @Composable
    private fun ButtonNode(node: GlanceNode.Button, modifier: GlanceModifier) {
        val action = actionRunCallback<GlanceActionCallback>(GlanceActionKeys.parameters(appId, node.action, source, account))
        // The capsule is filled with the color, opaque, as on iOS: its label
        // is white or black, whichever reads at 4.5:1 or better on it.
        val fill = argb(node.color) or HatchGlanceTheme.BLACK
        val label = HatchGlanceTheme.labelOn(fill)
        // Whatever of the label fits, TalkBack reads all of it.
        Box(
            modifier = modifier.clickable(action).semantics { contentDescription = node.label },
            contentAlignment = Alignment.Center,
        ) {
            Spacer(GlanceModifier.size(MIN_TOUCH_DP.dp))
            Row(
                modifier =
                    GlanceModifier
                        .background(ColorProvider(Color(fill)))
                        .cornerRadius(BUTTON_RADIUS_DP.dp)
                        .padding(horizontal = GlanceSpace.LG.points.dp, vertical = GlanceSpace.SM.points.dp + 2.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                node.icon?.let { iconImage(it, label, BUTTON_ICON_DP) }?.let {
                    Image(it, contentDescription = null, modifier = GlanceModifier.size(BUTTON_ICON_DP.dp))
                    Spacer(GlanceModifier.width(GlanceSpace.SM.points.dp))
                }
                // A long label wraps to a second line before it is cut: Glance
                // cannot shrink text to fit.
                Text(
                    node.label,
                    style =
                        textStyle(GlanceTextStyle.FOOTNOTE, GlanceWeight.SEMIBOLD, node.color)
                            .copy(color = ColorProvider(Color(label))),
                    maxLines = BUTTON_LINES,
                )
            }
        }
    }

    companion object {
        const val TRACK_ALPHA = 0.2f
        const val BUTTON_RADIUS_DP = 16
        const val BUTTON_ICON_DP = 16
        const val BUTTON_LINES = 2
        const val GAUGE_DP = 48

        /** Android's minimum touch target. */
        const val MIN_TOUCH_DP = 48
    }
}

/** Whether a node draws anything here: unknown nodes and icons do not. */
private fun draws(node: GlanceNode): Boolean =
    node !is GlanceNode.Unknown && !(node is GlanceNode.Image && node.icon == null)

/** Which ways a node takes all the room it is offered. */
internal data class Spread(val across: Boolean, val down: Boolean) {
    operator fun plus(other: Spread) = Spread(across || other.across, down || other.down)

    companion object {
        val NONE = Spread(across = false, down = false)
    }
}

/**
 * Which ways [node] spreads out in a stack of [axis] (null: the root), as
 * on iOS: SwiftUI stacks take the flexibility of their children. An
 * aligned text and a progress bar spread across; a flexible spacer along
 * its stack, both ways in a `z` stack; a stack wherever a child it draws
 * does. Everything else keeps its own size.
 */
internal fun spread(node: GlanceNode, axis: GlanceAxis? = null): Spread =
    when (node) {
        is GlanceNode.Text -> Spread(across = node.align != null, down = false)
        is GlanceNode.Progress -> Spread(across = true, down = false)
        is GlanceNode.Spacer ->
            if (node.size != null) Spread.NONE
            else
                when (axis) {
                    GlanceAxis.H -> Spread(across = true, down = false)
                    GlanceAxis.V -> Spread(across = false, down = true)
                    GlanceAxis.Z -> Spread(across = true, down = true)
                    null -> Spread.NONE
                }
        is GlanceNode.Stack -> node.children.filter(::draws).fold(Spread.NONE) { all, child -> all + spread(child, node.axis) }
        else -> Spread.NONE
    }

/** How a node spreads out in a box (the root, or a `z` stack's child). */
private fun spans(node: GlanceNode, axis: GlanceAxis? = null): GlanceModifier {
    val spread = spread(node, axis)
    var modifier: GlanceModifier = GlanceModifier
    if (spread.across) modifier = modifier.fillMaxWidth()
    if (spread.down) modifier = modifier.fillMaxHeight()
    return modifier
}

/**
 * `children` in groups Glance keeps: more than [MAX_CHILDREN] become
 * nested stacks of the same axis, spacing and alignment.
 *
 * Glance shares a row's or a column's free room equally among the children
 * that spread along it (a weight of one each). So those stay the stack's own
 * children, as they are in one stack, and only the runs of other children
 * between them are grouped; a group of those takes its content's size. When
 * the spreading children and these runs are still more than ten, they are
 * grouped by ten, and each group that spreads gets one share of the free
 * room, however many spreading children it holds.
 */
private fun chunked(children: List<GlanceNode>, stack: GlanceNode.Stack): List<GlanceNode> {
    if (children.size <= MAX_CHILDREN) return children
    val group = { nodes: List<GlanceNode> -> nodes.singleOrNull() ?: GlanceNode.Stack(stack.axis, nodes, stack.spacing, stack.align) }
    val spreading = { child: GlanceNode ->
        val spread = spread(child, stack.axis)
        when (stack.axis) {
            GlanceAxis.H -> spread.across
            GlanceAxis.V -> spread.down
            GlanceAxis.Z -> false
        }
    }
    if (children.none(spreading)) return chunked(children.chunked(MAX_CHILDREN).map(group), stack)
    val entries = mutableListOf<GlanceNode>()
    var run = mutableListOf<GlanceNode>()
    for (child in children) {
        if (!spreading(child)) {
            run.add(child)
            continue
        }
        if (run.isNotEmpty()) entries.add(group(run))
        run = mutableListOf()
        entries.add(child)
    }
    if (run.isNotEmpty()) entries.add(group(run))
    return if (entries.size <= MAX_CHILDREN) entries else chunked(entries.chunked(MAX_CHILDREN).map(group), stack)
}

private fun horizontal(align: GlanceAlign): Alignment.Horizontal =
    when (align) {
        GlanceAlign.START -> Alignment.Start
        GlanceAlign.CENTER -> Alignment.CenterHorizontally
        GlanceAlign.END -> Alignment.End
    }

private fun vertical(align: GlanceAlign): Alignment.Vertical =
    when (align) {
        GlanceAlign.START -> Alignment.Top
        GlanceAlign.CENTER -> Alignment.CenterVertically
        GlanceAlign.END -> Alignment.Bottom
    }
