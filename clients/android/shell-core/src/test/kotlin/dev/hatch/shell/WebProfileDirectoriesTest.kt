package dev.hatch.shell

import java.io.File
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class WebProfileDirectoriesTest {
    /**
     * A web App session the app stopped within seconds of opening left a
     * directory WebView had not yet recorded; WebView would give it to the
     * next session, with what the stopped one kept. Every profile directory
     * goes at launch, recorded or not; WebView's own data stays.
     */
    @Test
    fun everyProfileDirectoryGoesAtLaunchRecordedOrNot() {
        val data = Files.createTempDirectory("app_webview").toFile()
        try {
            File(data, "Profile 3/Local Storage").mkdirs()
            File(data, "Profile 3/Cookies").writeText("recorded")
            File(data, "Profile 4").mkdirs()
            File(data, "Profile 4/Cookies").writeText("not recorded yet")
            File(data, "Default").mkdirs()
            File(data, "pref_store").writeText("{\"profile\":{\"counter\":3,\"list\":[]}}")

            assertTrue(WebProfileDirectories.clear(data))

            assertEquals(listOf("Default", "pref_store"), data.list()!!.sorted())
            assertFalse(WebProfileDirectories.clear(data))
        } finally {
            data.deleteRecursively()
        }
    }

    @Test
    fun noWebViewDataIsNothingToClear() {
        assertFalse(WebProfileDirectories.clear(File("/nonexistent/app_webview")))
    }
}
