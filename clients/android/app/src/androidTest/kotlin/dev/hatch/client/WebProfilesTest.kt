package dev.hatch.client

import android.webkit.WebView
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.webkit.ProfileStore
import androidx.webkit.WebViewCompat
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.test.assertNotEquals
import kotlin.test.assertTrue
import kotlinx.coroutines.runBlocking
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

/** A web App session's browser session ends with it, although WebView keeps its profile until the process ends. */
@RunWith(AndroidJUnit4::class)
class WebProfilesTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()

    private fun <T> onMain(block: () -> T): T {
        var result: Result<T>? = null
        instrumentation.runOnMainSync { result = runCatching(block) }
        return result!!.getOrThrow()
    }

    private fun cookie(name: String): String? = onMain {
        ProfileStore.getInstance().getProfile(name)?.cookieManager?.getCookie(PAGE)
    }

    @Test
    fun endingASessionSignsItsProfileOut() {
        assumeTrue(onMain { WebProfiles.supported })
        assertTrue(runBlocking { WebProfiles.ready(instrumentation.targetContext) })
        val name = onMain { WebProfiles.create() }
        val stored = CountDownLatch(1)
        onMain {
            val view = WebView(instrumentation.targetContext)
            WebViewCompat.setProfile(view, name)
            val cookies = ProfileStore.getInstance().getProfile(name)!!.cookieManager
            cookies.setCookie(PAGE, "better-auth.session_token=s1; Path=/") { stored.countDown() }
            view.destroy()
        }
        assertTrue(stored.await(5, TimeUnit.SECONDS))
        assertNotEquals(null, cookie(name))

        onMain { WebProfiles.end(name) }

        // Cookies are removed on WebView's own thread.
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
        while (cookie(name) != null && System.nanoTime() < deadline) Thread.sleep(50)
        assertTrue(cookie(name).isNullOrEmpty(), "the session's cookie is still there")
    }

    private companion object {
        const val PAGE = "http://localhost:3000/app/trail-log/embed/"
    }
}
