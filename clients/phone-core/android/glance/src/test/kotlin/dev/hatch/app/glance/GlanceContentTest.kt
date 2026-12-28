package dev.hatch.app.glance

import android.content.Context
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.glance.GlanceId
import androidx.glance.ImageProvider
import androidx.glance.action.ActionParameters
import androidx.glance.action.actionParametersOf
import androidx.glance.appwidget.action.ActionCallback
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.testing.unit.GlanceAppWidgetUnitTest
import androidx.glance.appwidget.testing.unit.hasRunCallbackClickAction
import androidx.glance.appwidget.testing.unit.isLinearProgressIndicator
import androidx.glance.appwidget.testing.unit.runGlanceAppWidgetUnitTest
import androidx.glance.layout.HeightModifier
import androidx.glance.layout.WidthModifier
import androidx.glance.testing.GlanceNodeMatcher
import androidx.glance.testing.unit.MappedNode
import androidx.glance.testing.unit.hasAnyDescendant
import androidx.glance.testing.unit.hasContentDescriptionEqualTo
import androidx.glance.testing.unit.hasText
import androidx.glance.testing.unit.hasTextEqualTo
import androidx.glance.unit.Dimension
import dev.hatch.app.core.GlanceActionSource
import dev.hatch.app.core.glance.GlanceColor
import dev.hatch.app.core.glance.GlanceDocument
import dev.hatch.app.core.glance.GlanceFamily
import dev.hatch.app.core.glance.GlanceTheme
import java.io.File
import java.text.NumberFormat
import java.util.Locale
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals
import kotlin.test.assertTrue

/** The shared fixtures (`clients/phone-core/fixtures/glance`) drawn with Glance, on the JVM. */
class GlanceContentTest {
    // Gradle runs the tests in the project's directory (`android/glance`).
    private val fixtures = File(System.getProperty("hatch.glance.fixtures") ?: "../../fixtures/glance")

    private fun fixture(name: String) = GlanceDocument.parse(File(fixtures, name).readText())

    private val widget = GlanceActionSource.Widget("status")

    /** Images by what was asked for; no Android bitmap is drawn. */
    private class Images {
        val icons = mutableListOf<Triple<String, Int, Int>>()
        val gauges = mutableListOf<Float>()

        fun icon(name: String, argb: Int, sizeDp: Int): ImageProvider {
            icons.add(Triple(name, argb, sizeDp))
            return ImageProvider(1)
        }

        fun gauge(fraction: Float, argb: Int, sizeDp: Int): ImageProvider {
            gauges.add(fraction)
            return ImageProvider(2)
        }
    }

    /** Stands in for the host app's route action. */
    class OpenRoute : ActionCallback {
        override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {}
    }

    private val routeKey = ActionParameters.Key<String>("route")

    private fun draw(
        document: GlanceDocument,
        family: GlanceFamily,
        images: Images = Images(),
        source: GlanceActionSource = widget,
        size: DpSize = DpSize(320.dp, 160.dp),
        check: GlanceAppWidgetUnitTest.() -> Unit,
    ) = runGlanceAppWidgetUnitTest {
        setAppWidgetSize(size)
        provideComposable {
            GlanceContent(
                document = document,
                family = family,
                theme = GlanceTheme.LIGHT,
                appId = "app1",
                source = source,
                openRoute = { route -> actionRunCallback<OpenRoute>(actionParametersOf(routeKey to route)) },
                iconImage = images::icon,
                gaugeImage = images::gauge,
            )
        }
        check()
    }

    @Test
    fun aSmallWidgetShowsItsBoundTextIconAndProgress() {
        val images = Images()
        draw(fixture("widget-small.json"), GlanceFamily.SMALL, images) {
            onNode(hasTextEqualTo("Water")).assertExists()
            onNode(hasTextEqualTo("5 of 8")).assertExists()
            onNode(hasTextEqualTo("0")).assertDoesNotExist()
            onNode(isLinearProgressIndicator(0.625f)).assertExists()
            // A tap outside the buttons opens the document's route.
            onNode(hasRunCallbackClickAction<OpenRoute>(actionParametersOf(routeKey to "/today"))).assertExists()
        }
        assertEquals(setOf(Triple("droplet", GlanceTheme.LIGHT.argb(GlanceColor.BLUE), 14)), images.icons.toSet())
    }

    @Test
    fun everyNodeTypeIsDrawn() {
        val images = Images()
        draw(fixture("widget-every-node.json"), GlanceFamily.MEDIUM, images) {
            onNode(hasTextEqualTo("Build server")).assertExists()
            onNode(hasTextEqualTo("Idle since 09:12")).assertExists()
            onNode(hasTextEqualTo("OK")).assertExists()
            onNode(hasTextEqualTo("CPU")).assertExists()
            // The button runs the App with its action, from this widget.
            onNode(
                hasRunCallbackClickAction<GlanceActionCallback>(GlanceActionKeys.parameters("app1", "server.restart", widget),
                )
            ).assert(hasAnyDescendant(hasTextEqualTo("Restart")))
        }
        // Glance may compose more than once: what was drawn, not how often.
        assertEquals(setOf(0.425f), images.gauges.toSet())
        assertEquals(setOf("circle-check", "refresh"), images.icons.map { it.first }.toSet())
        // A document without a route has no tap outside the buttons.
        draw(fixture("widget-every-node.json"), GlanceFamily.MEDIUM) {
            onNode(hasRunCallbackClickAction<OpenRoute>(actionParametersOf(routeKey to "/today"))).assertDoesNotExist()
        }
    }

    @Test
    fun aWidgetFallsBackToTheFamilyTheDocumentHas() {
        draw(fixture("widget-every-node.json"), GlanceFamily.SMALL) {
            onNode(hasTextEqualTo("Build server")).assertExists()
        }
        draw(fixture("widget-every-node.json"), GlanceFamily.LARGE) {
            onNode(hasTextEqualTo("Fallback text")).assertExists()
            onNode(hasTextEqualTo("Build server")).assertDoesNotExist()
        }
        for (family in listOf(GlanceFamily.MEDIUM, GlanceFamily.LARGE)) {
            draw(fixture("widget-small.json"), family) { onNode(hasTextEqualTo("5 of 8")).assertExists() }
        }
    }

    @Test
    fun unknownNodesAndIconsAreSkipped() {
        val images = Images()
        draw(fixture("forward-unknown.json"), GlanceFamily.SMALL, images) {
            onNode(hasTextEqualTo("Still shown")).assertExists()
            onNode(hasTextEqualTo("Unknown family")).assertDoesNotExist()
        }
        assertTrue(images.icons.isEmpty())
    }

    @Test
    fun aDocumentWithoutTheLayoutDrawsOnlyItsRoot() {
        draw(fixture("activity-delivery.json"), GlanceFamily.SMALL) {
            onNode(hasText("Order")).assertDoesNotExist()
            // The root still opens the document's route.
            onNode(hasRunCallbackClickAction<OpenRoute>(actionParametersOf(routeKey to "/orders/1042"))).assertExists()
        }
    }

    /** An activity's layout draws the same way (Android shows none today; the interpreter is ready). */
    @Test
    fun anActivityLayoutCarriesItsSourceToItsButtons() {
        val activity = GlanceActionSource.Activity("01JDELIVERYACT0000000000CD")
        draw(fixture("activity-delivery.json"), GlanceFamily.LOCK, source = activity) {
            onNode(hasTextEqualTo("Order #1042")).assertExists()
            onNode(hasTextEqualTo("12 min")).assertExists()
            onNode(isLinearProgressIndicator(0.4f)).assertExists()
            onNode(hasTextEqualTo("On its way")).assertExists()
            for ((action, label) in listOf("driver.call" to "Call driver", "order.done" to "Done")) {
                onNode(hasRunCallbackClickAction<GlanceActionCallback>(GlanceActionKeys.parameters("app1", action, activity)))
                    .assert(hasAnyDescendant(hasTextEqualTo(label)))
            }
        }
        draw(fixture("activity-delivery.json"), GlanceFamily.COMPACT_TRAILING, source = activity) {
            onNode(hasTextEqualTo("12 min")).assertExists()
            onNode(hasTextEqualTo("Order #1042")).assertDoesNotExist()
        }
    }

    /** Glance drops a container's children past its tenth: a longer stack is drawn in groups. */
    @Test
    fun aStackOfManyChildrenKeepsThemAll() {
        val texts = (1..23).map { """{"type":"text","text":"item $it"}""" }
        val document = GlanceDocument.parse("""{"v":1,"layouts":{"large":{"type":"stack","axis":"v","children":[${texts.joinToString(",")}]}}}""")
        draw(document, GlanceFamily.LARGE, size = DpSize(320.dp, 320.dp)) {
            for (index in 1..23) onNode(hasTextEqualTo("item $index")).assertExists()
            onAllNodes(GlanceNodeMatcher("has more than $MAX_CHILDREN children") { it.children().size > MAX_CHILDREN })
                .assertCountEquals(0)
        }
    }

    /**
     * Glance shares a column's free room equally among its weighted
     * children. A long stack is drawn in groups, but its flexible spacers
     * stay its own children, weighted alike, with the rows between them in a
     * group of their content's size: the free room is shared as in one
     * stack, so the rows stay centered.
     */
    @Test
    fun aLongStackSharesItsFreeRoomAmongItsOwnSpacers() {
        val rows = (1..12).joinToString(",") { """{"type":"text","text":"row $it"}""" }
        val document = GlanceDocument.parse(
            """{"v":1,"layouts":{"large":{"type":"stack","axis":"v","children":[{"type":"spacer"},$rows,{"type":"spacer"}]}}}"""
        )
        val weighted = GlanceNodeMatcher<MappedNode>("is weighted down") { node ->
            node.value.emittable.modifier.any { it is HeightModifier && it.height is Dimension.Expand }
        }
        draw(document, GlanceFamily.LARGE, size = DpSize(320.dp, 480.dp)) {
            for (index in 1..12) onNode(hasTextEqualTo("row $index")).assertExists()
            onAllNodes(GlanceNodeMatcher("has more than $MAX_CHILDREN children") { it.children().size > MAX_CHILDREN })
                .assertCountEquals(0)
            // Only the two spacers take a share, and they share one parent.
            onAllNodes(weighted).assertCountEquals(2)
            onNode(GlanceNodeMatcher("holds both spacers") { node -> node.children().count { weighted.matches(it) } == 2 })
                .assertExists()
        }
    }

    /** The container among whose own children is the text [text]. */
    private fun holding(text: String) =
        GlanceNodeMatcher<MappedNode>("holds \"$text\"") { node -> node.children().any { hasTextEqualTo(text).matches(it) } }

    /** Whether a node takes all the room it is offered: across, down. */
    private fun spreadOf(node: androidx.glance.testing.GlanceNode<MappedNode>): Pair<Boolean, Boolean> {
        val modifier = node.value.emittable.modifier
        val greedy = { dimension: Dimension -> dimension is Dimension.Fill || dimension is Dimension.Expand }
        return modifier.any { it is WidthModifier && greedy(it.width) } to modifier.any { it is HeightModifier && greedy(it.height) }
    }

    private fun spreads(across: Boolean, down: Boolean) =
        GlanceNodeMatcher<MappedNode>("spreads across $across, down $down") { spreadOf(it) == (across to down) }

    /** As on iOS: a stack spreads out where a child it draws does, and the root otherwise keeps its own size. */
    @Test
    fun stacksSpreadOutWhereTheirChildrenDo() {
        val progress = GlanceDocument.parse(
            """{"v":1,"layouts":{"medium":{"type":"stack","axis":"v","align":"center","children":[
              {"type":"text","text":"Title"},
              {"type":"stack","axis":"v","children":[{"type":"text","text":"Inner"},{"type":"progress","value":0.5}]}]}}}"""
        )
        draw(progress, GlanceFamily.MEDIUM) {
            // The progress bar spreads its stack across, and so the root.
            onNode(holding("Inner")).assert(spreads(across = true, down = false))
            onNode(holding("Title")).assert(spreads(across = true, down = false))
        }
        val plain = GlanceDocument.parse(
            """{"v":1,"layouts":{"medium":{"type":"stack","axis":"v","align":"center","children":[
              {"type":"text","text":"Short"},{"type":"text","text":"A longer line"}]}}}"""
        )
        draw(plain, GlanceFamily.MEDIUM) {
            // Nothing in it spreads: it sits at the top start corner at its own size.
            onNode(holding("Short")).assert(spreads(across = false, down = false))
        }
        val spaced = GlanceDocument.parse(
            """{"v":1,"layouts":{"medium":{"type":"stack","axis":"h","children":[
              {"type":"stack","axis":"v","children":[{"type":"text","text":"Top"},{"type":"spacer"},{"type":"text","text":"Bottom"}]},
              {"type":"text","text":"Side"}]}}}"""
        )
        draw(spaced, GlanceFamily.MEDIUM) {
            // A column's flexible spacer spreads it, and the row around it, down.
            onNode(holding("Top")).assert(spreads(across = false, down = true))
            onNode(holding("Side")).assert(spreads(across = false, down = true))
        }
    }

    /** The ring is a bitmap: the gauge tells TalkBack its label and percentage, in the device's locale. */
    @Test
    fun aGaugeTellsTalkBackItsValue() {
        val document = GlanceDocument.parse(
            """{"v":1,"layouts":{"medium":{"type":"stack","axis":"h","children":[
              {"type":"gauge","value":0.42},{"type":"gauge","value":7,"max":10,"label":"CPU"}]}}}"""
        )
        val locale = Locale.getDefault()
        try {
            Locale.setDefault(Locale.US)
            draw(document, GlanceFamily.MEDIUM) {
                onNode(hasContentDescriptionEqualTo("42%")).assertExists()
                onNode(hasContentDescriptionEqualTo("CPU, 70%")).assertExists()
            }
            Locale.setDefault(Locale.GERMANY)
            val german = NumberFormat.getPercentInstance(Locale.GERMANY).format(0.42)
            assertNotEquals("42%", german)
            draw(document, GlanceFamily.MEDIUM) { onNode(hasContentDescriptionEqualTo(german)).assertExists() }
        } finally {
            Locale.setDefault(locale)
        }
    }
}
