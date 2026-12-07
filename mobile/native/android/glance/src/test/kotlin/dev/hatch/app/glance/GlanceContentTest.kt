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
import androidx.glance.testing.GlanceNodeMatcher
import androidx.glance.testing.unit.hasAnyDescendant
import androidx.glance.testing.unit.hasText
import androidx.glance.testing.unit.hasTextEqualTo
import dev.hatch.app.core.GlanceActionSource
import dev.hatch.app.core.glance.GlanceColor
import dev.hatch.app.core.glance.GlanceDocument
import dev.hatch.app.core.glance.GlanceFamily
import dev.hatch.app.core.glance.GlanceTheme
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** The shared fixtures (`mobile/native/fixtures/glance`) drawn with Glance, on the JVM. */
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
}
