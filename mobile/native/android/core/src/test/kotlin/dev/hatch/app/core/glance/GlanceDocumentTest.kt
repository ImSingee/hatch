package dev.hatch.app.core.glance

import dev.hatch.app.core.Json
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** The shared fixtures (`mobile/native/fixtures/glance`), as the iOS interpreter reads them too. */
class GlanceDocumentTest {
    // Gradle runs the tests in the project's directory (`android/core`).
    private val fixtures = File(System.getProperty("hatch.glance.fixtures") ?: "../../fixtures/glance")

    private fun fixture(name: String): GlanceDocument = GlanceDocument.parse(File(fixtures, name).readText())

    /** A Live Activity push's `content-state` is a glance document. */
    private fun pushed(name: String): GlanceDocument {
        val payload = Json.parse(File(fixtures, name).readText()) as Map<*, *>
        return GlanceDocument.from((payload["aps"] as Map<*, *>)["content-state"])
    }

    @Test
    fun everyFixtureParses() {
        val names = fixtures.list()!!.filter { it.endsWith(".json") }.sorted()
        assertTrue(names.size >= 7, "found the fixtures in ${fixtures.absolutePath}")
        for (name in names) {
            val document = if (name.startsWith("activity-push-")) pushed(name) else fixture(name)
            assertTrue(document.supported, name)
            assertTrue(document.layouts.isNotEmpty(), name)
        }
    }

    @Test
    fun aSmallWidgetReadsEveryField() {
        val document = fixture("widget-small.json")
        assertEquals("/today", document.route)
        val root = assertIs<GlanceNode.Stack>(document.layouts[GlanceFamily.SMALL])
        assertEquals(GlanceAxis.V, root.axis)
        assertEquals(GlanceSpace.MD, root.padding)
        assertEquals(GlanceAlign.START, root.align)
        val header = assertIs<GlanceNode.Stack>(root.children[0])
        assertEquals(GlanceAlign.CENTER, header.align)
        assertEquals(GlanceSpace.XS, header.spacing)
        assertEquals(GlanceNode.Image("droplet", GlanceIconSize.SM, GlanceColor.BLUE), header.children[0])
        val glasses = assertIs<GlanceNode.Text>(root.children[1])
        assertEquals(GlanceTextStyle.TITLE, glasses.style)
        assertEquals(GlanceWeight.BOLD, glasses.weight)
        assertTrue(glasses.monospacedDigits)
        assertEquals("5 of 8", document.text(glasses))
        assertEquals(GlanceNode.Spacer(null), root.children[2])
        assertEquals(0.625, document.progress(assertIs(root.children[3])))
    }

    @Test
    fun defaultsApplyToWhatANodeLeavesOut() {
        val text = GlanceNode.from(mapOf("type" to "text", "text" to "Hi")) as GlanceNode.Text
        assertEquals(GlanceNode.Text("Hi", null, GlanceTextStyle.BODY, GlanceWeight.REGULAR, GlanceColor.FOREGROUND, 2, null, false), text)
        assertEquals(GlanceAlign.START, text.resolvedAlign)
        assertEquals(GlanceNode.Image("bell", GlanceIconSize.MD, GlanceColor.FOREGROUND), GlanceNode.from(mapOf("type" to "image", "icon" to "bell")))
        val row = GlanceNode.from(mapOf("type" to "stack", "axis" to "h", "children" to emptyList<Any>())) as GlanceNode.Stack
        assertEquals(GlanceSpace.SM, row.spacing)
        assertEquals(GlanceSpace.NONE, row.padding)
        assertEquals(GlanceAlign.START, row.align)
        val layers = GlanceNode.from(mapOf("type" to "stack", "axis" to "z", "children" to emptyList<Any>())) as GlanceNode.Stack
        assertEquals(GlanceAlign.CENTER, layers.align)
        assertEquals(GlanceColor.PRIMARY, (GlanceNode.from(mapOf("type" to "progress", "value" to 0.5)) as GlanceNode.Progress).color)
        val gauge = GlanceNode.from(mapOf("type" to "gauge", "value" to 0.5)) as GlanceNode.Gauge
        assertEquals(0.0 to 1.0, gauge.min to gauge.max)
        assertEquals(GlanceColor.PRIMARY, gauge.color)
        assertEquals(
            GlanceNode.Button("Go", "go", null, GlanceColor.PRIMARY),
            GlanceNode.from(mapOf("type" to "button", "label" to "Go", "action" to "go")),
        )
    }

    /** A newer platform's document: unknown types, fields, values and families are skipped, the rest drawn. */
    @Test
    fun unknownPartsAreSkippedAndTheRestKept() {
        val document = fixture("forward-unknown.json")
        assertEquals(setOf(GlanceFamily.SMALL), document.layouts.keys)
        val root = assertIs<GlanceNode.Stack>(document.layouts[GlanceFamily.SMALL])
        assertEquals(GlanceAxis.V, root.axis)
        assertEquals(GlanceNode.Unknown("map"), root.children[0])
        assertEquals("Still shown", document.text(assertIs(root.children[1])))
        // An icon this interpreter does not carry draws nothing.
        assertNull(assertIs<GlanceNode.Image>(root.children[2]).icon)
        assertEquals(GlanceValue.Number(1.0), document.data["x"])
    }

    @Test
    fun unknownValuesTakeTheirDefaults() {
        val text =
            GlanceNode.from(
                mapOf("type" to "text", "text" to "x", "style" to "huge", "weight" to "black", "color" to "gold", "align" to "justify", "lines" to "3")
            ) as GlanceNode.Text
        assertEquals(GlanceTextStyle.BODY, text.style)
        assertEquals(GlanceWeight.REGULAR, text.weight)
        assertEquals(GlanceColor.FOREGROUND, text.color)
        assertEquals(GlanceAlign.START, text.resolvedAlign)
        assertEquals(2, text.lines)
        // Lines outside 1-4 are clamped.
        assertEquals(4, (GlanceNode.from(mapOf("type" to "text", "lines" to 9)) as GlanceNode.Text).lines)
        assertEquals(1, (GlanceNode.from(mapOf("type" to "text", "lines" to 0)) as GlanceNode.Text).lines)
        // A stack without a known axis is not drawn; one without children is empty.
        assertEquals(GlanceNode.Unknown("stack"), GlanceNode.from(mapOf("type" to "stack", "axis" to "d")))
        assertEquals(GlanceNode.Stack(GlanceAxis.V, emptyList()), GlanceNode.from(mapOf("type" to "stack", "axis" to "v")))
        assertEquals(GlanceNode.Spacer(null), GlanceNode.from(mapOf("type" to "spacer", "size" to "xxl")))
        // A button without its label or action is not drawn; an unknown icon is left out.
        assertEquals(GlanceNode.Unknown("button"), GlanceNode.from(mapOf("type" to "button", "label" to "Go")))
        assertEquals(GlanceNode.Unknown("button"), GlanceNode.from(mapOf("type" to "button", "action" to "go")))
        assertNull((GlanceNode.from(mapOf("type" to "button", "label" to "Go", "action" to "go", "icon" to "ghost")) as GlanceNode.Button).icon)
        assertEquals(GlanceNode.Unknown(null), GlanceNode.from("text"))
    }

    @Test
    fun onlyAJsonObjectIsADocument() {
        assertFailsWith<GlanceFormatException> { GlanceDocument.parse("[]") }
        assertFailsWith<GlanceFormatException> { GlanceDocument.parse("{") }
        // Without `v` a document is version 1.
        val empty = GlanceDocument.parse("{}")
        assertTrue(empty.supported)
        assertTrue(empty.layouts.isEmpty())
    }

    /** A document of a newer version may mean something this interpreter would draw wrong: it draws nothing. */
    @Test
    fun anotherVersionDrawsNothing() {
        val document = GlanceDocument.parse("""{"v":2,"layouts":{"small":{"type":"text","text":"x"}}}""")
        assertFalse(document.supported)
        assertNull(document.widgetLayout(GlanceWidgetFamily.SMALL))
        assertNull(document.activityLayout(GlanceActivityFamily.LOCK))
    }

    @Test
    fun aWidgetFallsBackToTheFirstFamilyItHas() {
        val everyNode = fixture("widget-every-node.json")
        assertEquals(GlanceFamily.MEDIUM, everyNode.widgetLayout(GlanceWidgetFamily.SMALL)?.family)
        assertEquals(GlanceFamily.MEDIUM, everyNode.widgetLayout(GlanceWidgetFamily.MEDIUM)?.family)
        assertEquals(GlanceFamily.LARGE, everyNode.widgetLayout(GlanceWidgetFamily.LARGE)?.family)
        val small = fixture("widget-small.json")
        for (family in GlanceWidgetFamily.entries) assertEquals(GlanceFamily.SMALL, small.widgetLayout(family)?.family)
        // A Live Activity's document has no widget layout.
        assertNull(fixture("activity-delivery.json").widgetLayout(GlanceWidgetFamily.SMALL))
        assertEquals(GlanceFamily.MEDIUM, everyNode.layout(GlanceFamily.SMALL)?.family)
    }

    @Test
    fun anActivityDrawsItsPresentationOrLock() {
        val delivery = fixture("activity-delivery.json")
        for (presentation in GlanceActivityFamily.entries) {
            assertEquals(presentation.family, delivery.activityLayout(presentation)?.family)
        }
        val lockOnly = GlanceDocument.parse("""{"v":1,"layouts":{"lock":{"type":"text","text":"x"}}}""")
        assertEquals(GlanceFamily.LOCK, lockOnly.activityLayout(GlanceActivityFamily.LOCK)?.family)
        assertEquals(GlanceFamily.LOCK, lockOnly.activityLayout(GlanceActivityFamily.EXPANDED)?.family)
        assertNull(lockOnly.activityLayout(GlanceActivityFamily.COMPACT_LEADING))
        assertNull(lockOnly.activityLayout(GlanceActivityFamily.COMPACT_TRAILING))
        assertNull(lockOnly.activityLayout(GlanceActivityFamily.MINIMAL))
        assertNull(lockOnly.widgetLayout(GlanceWidgetFamily.SMALL))
        assertFalse(GlanceLiveActivities.supported)
        assertTrue(GlanceLiveActivities.reason.isNotEmpty())
    }

    @Test
    fun theWidgetFamilyFollowsItsSize() {
        assertEquals(GlanceWidgetFamily.SMALL, GlanceWidgetFamily.forSize(150f, 150f))
        assertEquals(GlanceWidgetFamily.SMALL, GlanceWidgetFamily.forSize(150f, 400f))
        assertEquals(GlanceWidgetFamily.MEDIUM, GlanceWidgetFamily.forSize(320f, 150f))
        assertEquals(GlanceWidgetFamily.LARGE, GlanceWidgetFamily.forSize(320f, 320f))
    }

    @Test
    fun aBoundValueWinsOverTheNodesOwn() {
        val everyNode = fixture("widget-every-node.json")
        val medium = everyNode.layouts.getValue(GlanceFamily.MEDIUM) as GlanceNode.Stack
        val status = (medium.children[1] as GlanceNode.Stack).children[1] as GlanceNode.Text
        assertEquals("Idle since 09:12", everyNode.text(status))
        // A missing key and a null value both leave the node's own text.
        assertEquals("Fallback text", everyNode.text(everyNode.layouts.getValue(GlanceFamily.LARGE) as GlanceNode.Text))
        assertFalse("note" in everyNode.data)
        assertEquals("Fallback", everyNode.text(GlanceNode.Text("Fallback", "note")))
        assertEquals("", everyNode.text(GlanceNode.Text(null, "missing")))
        // Text shows numbers and booleans.
        assertEquals("true", everyNode.text(GlanceNode.Text(null, "healthy")))
        assertEquals("42.5", everyNode.text(GlanceNode.Text(null, "load")))
        // The delivery's three updates.
        assertEquals(listOf("12 min", "3 min", "Delivered"), listOf("start", "update", "end").map { event ->
            val document = pushed("activity-push-$event.json")
            val lock = document.activityLayout(GlanceActivityFamily.LOCK)!!.root as GlanceNode.Stack
            document.text((lock.children[0] as GlanceNode.Stack).children[3] as GlanceNode.Text)
        })
    }

    @Test
    fun numbersShowAsJavaScriptShowsThem() {
        // Each text node's own text is what JS `String()` makes of its bound number.
        val document = fixture("widget-number-text.json")
        val stack = document.layouts.getValue(GlanceFamily.SMALL) as GlanceNode.Stack
        assertEquals(document.data.size, stack.children.size)
        for (child in stack.children) {
            val text = child as GlanceNode.Text
            assertEquals(text.text, document.text(GlanceNode.Text(null, text.bind)), text.bind)
        }
    }

    @Test
    fun valuesShowAsText() {
        assertEquals("5", GlanceValue.Number(5.0).text)
        assertEquals("-3", GlanceValue.Number(-3.0).text)
        assertEquals("0", GlanceValue.Number(0.0).text)
        assertEquals("0.625", GlanceValue.Number(0.625).text)
        assertEquals("1e+21", GlanceValue.Number(1e21).text)
        assertEquals("1.5e-7", GlanceValue.Number(1.5e-7).text)
        assertEquals("12345678.5", GlanceValue.Number(12345678.5).text)
        assertEquals("0.000001", GlanceValue.Number(1e-6).text)
        assertEquals("100000000000000000000", GlanceValue.Number(1e20).text)
        assertEquals("true", GlanceValue.Bool(true).text)
        assertEquals("false", GlanceValue.Bool(false).text)
        // Whatever number type the JSON parser chose (Android's and the JVM's differ).
        assertEquals(GlanceValue.Number(8.0), GlanceValue.of(8))
        assertEquals(GlanceValue.Number(8.0), GlanceValue.of(8L))
        assertEquals(GlanceValue.Number(0.5), GlanceValue.of(java.math.BigDecimal("0.5")))
        assertNull(GlanceValue.of(null))
        assertNull(GlanceValue.of(listOf(1)))
        val document = GlanceDocument.parse("""{"v":1,"layouts":{},"data":{"n":7,"f":7.0,"big":12345678901}}""")
        assertEquals("7", document.text(GlanceNode.Text(null, "n")))
        assertEquals("7", document.text(GlanceNode.Text(null, "f")))
        assertEquals("12345678901", document.text(GlanceNode.Text(null, "big")))
    }

    @Test
    fun progressIsClamped() {
        val document = GlanceDocument.parse("""{"v":1,"layouts":{},"data":{"over":1.5,"under":-2,"word":"half","yes":true}}""")
        assertEquals(1.0, document.progress(GlanceNode.Progress(bind = "over")))
        assertEquals(0.0, document.progress(GlanceNode.Progress(bind = "under")))
        // Only a number binds; anything else leaves the node's own value.
        assertEquals(0.25, document.progress(GlanceNode.Progress(value = 0.25, bind = "word")))
        assertEquals(0.25, document.progress(GlanceNode.Progress(value = 0.25, bind = "yes")))
        assertEquals(0.25, document.progress(GlanceNode.Progress(value = 0.25, bind = "missing")))
        assertEquals(0.0, document.progress(GlanceNode.Progress()))
        assertEquals(1.0, document.progress(GlanceNode.Progress(value = 3.0)))
    }

    @Test
    fun aGaugeShowsItsShareOfTheRange() {
        val everyNode = fixture("widget-every-node.json")
        val medium = everyNode.layouts.getValue(GlanceFamily.MEDIUM) as GlanceNode.Stack
        val cpu = assertIs<GlanceNode.Gauge>(medium.children[0])
        assertEquals(0.0 to 100.0, cpu.min to cpu.max)
        assertEquals(0.425, everyNode.gauge(cpu), 1e-9)
        val document = GlanceDocument.parse("""{"v":1,"layouts":{},"data":{"t":30}}""")
        assertEquals(0.5, document.gauge(GlanceNode.Gauge(bind = "t", min = 20.0, max = 40.0)))
        assertEquals(1.0, document.gauge(GlanceNode.Gauge(value = 50.0, min = 20.0, max = 40.0)))
        assertEquals(0.0, document.gauge(GlanceNode.Gauge(value = 10.0, min = 20.0, max = 40.0)))
        assertEquals(0.0, document.gauge(GlanceNode.Gauge()))
        // A range that is empty or backwards shows nothing.
        assertEquals(0.0, document.gauge(GlanceNode.Gauge(value = 5.0, min = 5.0, max = 5.0)))
        assertEquals(0.0, document.gauge(GlanceNode.Gauge(value = 5.0, min = 10.0, max = 0.0)))
    }

    /** A filled button's label reads at 4.5:1 or better on every theme color, and on any color. */
    @Test
    fun aButtonLabelReadsOnItsColor() {
        for (theme in listOf(GlanceTheme.LIGHT, GlanceTheme.DARK)) {
            for (color in GlanceColor.entries) {
                val fill = theme.argb(color)
                assertTrue(GlanceTheme.contrast(GlanceTheme.labelOn(fill), fill) >= 4.5, color.id)
            }
        }
        for (step in 0..255) {
            for (fill in listOf(step * 0x010101, (step shl 16) or 0x8000, (step shl 8) or (255 - step))) {
                val opaque = fill or GlanceTheme.BLACK
                assertTrue(GlanceTheme.contrast(GlanceTheme.labelOn(opaque), opaque) >= 4.5, Integer.toHexString(opaque))
            }
        }
    }

    @Test
    fun theThemeGivesEveryColor() {
        assertEquals(0xFF1E2230.toInt(), GlanceTheme.LIGHT.argb(GlanceColor.FOREGROUND))
        assertEquals(0xFFECEAE4.toInt(), GlanceTheme.DARK.argb(GlanceColor.FOREGROUND))
        assertEquals(GlanceTheme.DARK, GlanceTheme.builtIn(dark = true))
        for (color in GlanceColor.entries) {
            assertEquals(0xFF, GlanceTheme.LIGHT.argb(color) ushr 24, color.id)
            assertEquals(0xFF, GlanceTheme.DARK.argb(color) ushr 24, color.id)
        }
        val user =
            GlanceTheme.of(
                mapOf("primary" to "#112233", "green" to "#445566FF", "blue" to "#11223380", "red" to "#FFFFFF00", "muted" to "grey"),
                dark = true,
            )
        assertEquals(0xFF112233.toInt(), user.argb(GlanceColor.PRIMARY))
        assertEquals(0xFF445566.toInt(), user.argb(GlanceColor.GREEN))
        // What the user's theme leaves out or gets wrong keeps the built-in
        // color, and so does a color that is not opaque: theme colors are.
        assertEquals(GlanceTheme.DARK.argb(GlanceColor.BLUE), user.argb(GlanceColor.BLUE))
        assertEquals(GlanceTheme.DARK.argb(GlanceColor.RED), user.argb(GlanceColor.RED))
        assertEquals(GlanceTheme.DARK.argb(GlanceColor.MUTED), user.argb(GlanceColor.MUTED))
        assertEquals(GlanceTheme.DARK.argb(GlanceColor.ORANGE), user.argb(GlanceColor.ORANGE))
        assertNull(GlanceTheme.parseHex("#12345"))
        assertNull(GlanceTheme.parseHex("#GGGGGG"))
        assertNull(GlanceTheme.parseHex("112233"))
    }
}
