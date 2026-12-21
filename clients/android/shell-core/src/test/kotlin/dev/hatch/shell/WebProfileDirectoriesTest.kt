package dev.hatch.shell

import java.io.File
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import org.junit.Assume.assumeTrue

class WebProfileDirectoriesTest {
    private fun temporary(name: String) = Files.createTempDirectory(name).toFile()

    /**
     * A web App session the app stopped within seconds of opening left a
     * directory WebView had not yet recorded; WebView would give it to the
     * next session, with what the stopped one kept, its HTTP cache too.
     * Every profile directory goes at launch, in the data and the cache,
     * recorded or not; WebView's own data stays.
     */
    @Test
    fun everyProfileDirectoryGoesAtLaunchRecordedOrNotWithItsCache() {
        val data = temporary("app_webview")
        val cache = temporary("WebView")
        try {
            File(data, "Profile 3/Local Storage").mkdirs()
            File(data, "Profile 3/Cookies").writeText("recorded")
            File(data, "Profile 4").mkdirs()
            File(data, "Profile 4/Cookies").writeText("not recorded yet")
            File(data, "Default").mkdirs()
            File(data, "pref_store").writeText("{\"profile\":{\"counter\":3,\"list\":[]}}")
            File(cache, "Profile 4/HTTP Cache").mkdirs()
            File(cache, "Profile 4/HTTP Cache/index").writeText("a page of the App")
            File(cache, "Default/HTTP Cache").mkdirs()

            assertEquals(WebProfileDirectories.Cleared(found = true, left = emptyList()), WebProfileDirectories.clear(data, cache))

            assertEquals(listOf("Default", "pref_store"), data.list()!!.sorted())
            assertEquals(listOf("Default"), cache.list()!!.sorted())
            assertFalse(WebProfileDirectories.clear(data, cache).found)
        } finally {
            data.deleteRecursively()
            cache.deleteRecursively()
        }
    }

    /** One directory that cannot be deleted does not keep the others, and is reported. */
    @Test
    fun aDirectoryThatStaysKeepsNoOtherAndIsReported() {
        // Permissions are how the deletion is made to fail; root ignores them.
        assumeTrue(System.getProperty("user.name") != "root")
        val data = temporary("app_webview")
        val cache = temporary("WebView")
        val stuck = File(data, "Profile 3").apply { mkdirs() }
        File(stuck, "Cookies").writeText("kept")
        File(cache, "Profile 3/HTTP Cache").mkdirs()
        File(cache, "Profile 3/HTTP Cache/index").writeText("goes")
        stuck.setWritable(false)
        try {
            val cleared = WebProfileDirectories.clear(data, cache)
            assertTrue(cleared.found)
            assertEquals(listOf("Profile 3"), cleared.left)
            assertFalse(File(cache, "Profile 3").exists())
        } finally {
            stuck.setWritable(true)
            data.deleteRecursively()
            cache.deleteRecursively()
        }
    }

    @Test
    fun noWebViewDataIsNothingToClear() {
        assertEquals(WebProfileDirectories.Cleared(found = false, left = emptyList()), WebProfileDirectories.clear(File("/nonexistent/app_webview")))
    }

    /** A directory it cannot look into may hold a profile: reported as left, not as clean. */
    @Test
    fun aRootItCannotListIsNotClean() {
        val data = temporary("app_webview")
        val cache = temporary("WebView")
        File(cache, "Profile 2").mkdirs()
        try {
            data.setReadable(false)
            // Permissions are how the listing is made to fail; root ignores them.
            assumeTrue(data.listFiles() == null)
            val cleared = WebProfileDirectories.clear(data, cache)
            assertEquals(listOf(data.name), cleared.left)
            assertTrue(cleared.found)
            assertFalse(File(cache, "Profile 2").exists())
        } finally {
            data.setReadable(true)
            data.deleteRecursively()
            cache.deleteRecursively()
        }
    }
}
