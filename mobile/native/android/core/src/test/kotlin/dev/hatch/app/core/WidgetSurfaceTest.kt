package dev.hatch.app.core

import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull

class WidgetSurfaceTest {
    private val account = File("/tmp/account")
    private val cache = File("/tmp/cache")

    /**
     * A widget engine starts with its surface and units, may post the widget
     * calls, and keeps `Storage` per placement: two engines never write one
     * NSH storage directory. Its heap is a third of an App's: a Desk runs up
     * to 12 widgets.
     */
    @Test
    fun aWidgetEngineRunsItsSurfaceWithStorageOfItsOwn() {
        val widget = WidgetSurface.of("counter", "p_1-A", 4, 3)!!
        val setup = EngineSetup.of("android", "", 7, "app1", account, cache, NativeGrants.NONE, widget)
        assertEquals("widget:counter", setup.params["surface"])
        assertEquals(mapOf("w" to 4, "h" to 3), setup.params["units"])
        assertEquals("/tmp/account/widget-storage/app1/p_1-A", setup.storageDirectory.path)
        assertEquals(HostCalls.names + HostCalls.widgetNames, (Json.parse(setup.grant) as Map<*, *>)["host"])
        assertEquals(32, setup.heapMegabytes)

        val app = EngineSetup.of("android", "", 7, "app1", account, cache, NativeGrants.NONE)
        assertNull(app.params["surface"])
        assertEquals("/tmp/account/storage/app1", app.storageDirectory.path)
        assertEquals(HostCalls.grant(NativeGrants.NONE), app.grant)
        assertEquals(96, app.heapMegabytes)
    }

    /**
     * The App and its widgets start with the theme the host has: `@hatch/ui`
     * draws its first frame before `hatch.theme.get` answers. Without one, or
     * one that does not read, the App has its built-in theme.
     */
    @Test
    fun anEngineStartsWithTheThemeItsFirstFrameDrawsIn() {
        val theme = """{"cssVars":{"light":{"background":"#1B2A27"}}}"""
        for (widget in listOf(null, WidgetSurface.of("counter", "p1", 4, 3))) {
            val setup = EngineSetup.of("android", "", 7, "app1", account, cache, NativeGrants.NONE, widget, theme)
            assertEquals(mapOf("cssVars" to mapOf("light" to mapOf("background" to "#1B2A27"))), setup.params["theme"])
        }
        for (none in listOf(null, "", "null", "{")) {
            val setup = EngineSetup.of("android", "", 7, "app1", account, cache, NativeGrants.NONE, themeJson = none)
            assertFalse("theme" in setup.params, none)
        }
    }

    /** The placement names a directory: anything but a plain name, or units off the grid, runs nothing. */
    @Test
    fun refusesPlacementsThatAreNotPlainNames() {
        // As long as the Desk and an App's manifest let ids be.
        assertEquals("w".repeat(191), WidgetSurface.of("w".repeat(191), "p".repeat(191), 1, 1)?.widgetId)
        for (placement in listOf("", "..", "a/b", "a.b", "%2e", "a".repeat(192), "é")) {
            assertNull(WidgetSurface.of("w", placement, 1, 1), placement)
        }
        assertNull(WidgetSurface.of("w/x", "p", 1, 1))
        assertNull(WidgetSurface.of("w", "p", 13, 1))
        assertNull(WidgetSurface.of("w", "p", 1, 0))
        assertNull(WidgetSurface.of("w", "p", 1, 101))
    }
}
