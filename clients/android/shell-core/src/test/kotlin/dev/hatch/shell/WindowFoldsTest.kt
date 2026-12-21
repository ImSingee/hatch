package dev.hatch.shell

import dev.hatch.app.core.Json
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull

/** `hatch.host.window.changed` (1.7): the folds as the UI reads them, and when the engine hears of them. */
class WindowFoldsTest {
    private fun folds(payload: Map<String, Any?>?): List<Map<*, *>> =
        (payload?.get("folds") as List<*>).map { it as Map<*, *> }

    private val flat = WindowFolds.Region(x = 415.0, y = 0.0, width = 20.0, height = 900.0, vertical = true, halfOpened = false, occludes = false)

    @Test
    fun reportsEachFoldAsTheUiReadsIt() {
        // A book-style foldable open flat, and a hinge across a dual-screen device, bent.
        val hinge = WindowFolds.Region(x = 0.0, y = 440.0, width = 800.0, height = 12.0, vertical = false, halfOpened = true, occludes = true)
        val read = folds(WindowFolds.payload(listOf(flat, hinge)))
        assertEquals(2, read.size)
        assertEquals(mapOf("x" to 415.0, "y" to 0.0, "width" to 20.0, "height" to 900.0), read[0]["bounds"])
        assertEquals("vertical", read[0]["orientation"])
        assertEquals("flat", read[0]["state"])
        assertEquals(false, read[0]["occludes"])
        assertEquals("horizontal", read[1]["orientation"])
        assertEquals("halfOpened", read[1]["state"])
        assertEquals(true, read[1]["occludes"])
        // A seamless fold has no width, and is still one.
        assertEquals(1, folds(WindowFolds.payload(listOf(flat.copy(width = 0.0)))).size)
        // The payload is JSON the bridge carries.
        assertEquals(1, ((Json.parse(Json.stringify(WindowFolds.payload(listOf(flat)))) as Map<*, *>)["folds"] as List<*>).size)
    }

    /**
     * A `FoldingFeature`'s bounds are in the window's pixels: less the
     * engine view's place in the window, over the density, they are in the
     * view's dp. A Pixel Fold open flat: 2208 px wide at 2.625, the fold at 1104.
     */
    @Test
    fun readsAWindowsFoldInTheViewsDp() {
        val fold = WindowFolds.inView(left = 1104, top = 0, right = 1104, bottom = 1840, viewX = 0, viewY = 0, density = 2.625, vertical = true, halfOpened = false, occludes = false)
        assertEquals(WindowFolds.Region(1104 / 2.625, 0.0, 0.0, 1840 / 2.625, vertical = true, halfOpened = false, occludes = false), fold)
        assertEquals(mapOf("x" to 420.5, "y" to 0.0, "width" to 0.0, "height" to 701.0), folds(WindowFolds.payload(listOf(fold))).single()["bounds"])
        // A view below a bar and right of a side panel sees the fold that much further up and left.
        val moved = WindowFolds.inView(left = 1300, top = 0, right = 1340, bottom = 1840, viewX = 200, viewY = 105, density = 2.0, vertical = true, halfOpened = true, occludes = true)
        assertEquals(WindowFolds.Region(550.0, -52.5, 20.0, 920.0, vertical = true, halfOpened = true, occludes = true), moved)
    }

    @Test
    fun reportsNoFoldsWhereTheDisplayDoesNotFold() {
        assertEquals(emptyList(), folds(WindowFolds.payload(emptyList())))
    }

    @Test
    fun leavesOutWhatTheUiWouldRefuse() {
        val bad =
            listOf(
                flat.copy(x = Double.NaN),
                flat.copy(width = -1.0),
                flat.copy(x = 1e9),
                flat.copy(height = Double.POSITIVE_INFINITY),
            )
        assertEquals(1, folds(WindowFolds.payload(bad + flat)).size)
        assertEquals(WindowFolds.MAX_FOLDS, folds(WindowFolds.payload(List(12) { flat })).size)
    }

    @Test
    fun sendsAgainOnlyWhenTheFoldsChange() {
        val reporter = WindowFolds.Reporter()
        assertNotNull(reporter.hello(contractMinor = 7))
        assertNull(reporter.read(emptyList()))
        assertNotNull(reporter.read(listOf(flat)))
        assertNull(reporter.read(listOf(flat)))
        // An animation's frames and rounding between reads move a fold by
        // less than half a dp: the same fold.
        assertNull(reporter.read(listOf(flat.copy(x = 415.2, height = 899.8))))
        assertNotNull(reporter.read(listOf(flat.copy(x = 415.5))))
        val bent = reporter.read(listOf(flat.copy(x = 415.5, halfOpened = true)))
        assertEquals("halfOpened", folds(bent).single()["state"])
        assertEquals(mapOf("x" to 415.5, "y" to 0.0, "width" to 20.0, "height" to 900.0), folds(bent).single()["bounds"])
        assertEquals(emptyList(), folds(reporter.read(emptyList())))
    }

    @Test
    fun helloGetsTheFoldsAsTheyAreThen() {
        val reporter = WindowFolds.Reporter()
        // Folds that change before the UI said hello reach it as they are at its hello.
        assertNull(reporter.read(listOf(flat)))
        assertNull(reporter.read(listOf(flat.copy(halfOpened = true))))
        assertEquals("halfOpened", folds(reporter.hello(contractMinor = 7)).single()["state"])
        // A hello before any read says there are none; a read of none then sends nothing.
        val fresh = WindowFolds.Reporter()
        assertEquals(emptyList(), folds(fresh.hello(contractMinor = 8)))
        assertNull(fresh.read(emptyList()))
        assertNotNull(fresh.read(listOf(flat)))
    }

    @Test
    fun aUiBeforeFoldsHearsNothing() {
        val reporter = WindowFolds.Reporter()
        assertNull(reporter.hello(contractMinor = 6))
        assertNull(reporter.hello(contractMinor = null))
        assertNull(reporter.read(listOf(flat)))
        assertNull(reporter.read(emptyList()))
    }

    /**
     * The device folded or turned before WindowManager reported its folds:
     * the folds of the display before are not told as this one's.
     */
    @Test
    fun foldsReportedForAnotherDisplayAreNotTold() {
        val inner = WindowFolds.Display(2208, 1840)
        val outer = WindowFolds.Display(1080, 2092)
        val turned = WindowFolds.Display(1840, 2208)
        val features = WindowFolds.Features<WindowFolds.Region>()
        val reporter = WindowFolds.Reporter()
        reporter.hello(contractMinor = 7)
        features.reported(listOf(flat), inner)
        assertNotNull(reporter.read(features.current(inner)))
        // Folded: the outer display has no fold, whatever was reported for the inner one.
        assertEquals(mapOf("folds" to emptyList<Any?>()), reporter.read(features.current(outer)))
        features.reported(emptyList(), outer)
        assertNull(reporter.read(features.current(outer)))
        // Unfolded and turned: the fold reported for the display upright is not where it is now.
        features.reported(listOf(flat), inner)
        assertNotNull(reporter.read(features.current(inner)))
        assertEquals(emptyList(), features.current(turned))
        // A half turn keeps the display's size, and WindowManager need not report again.
        assertEquals(listOf(flat), features.current(WindowFolds.Display(2208, 1840)))
    }
}
