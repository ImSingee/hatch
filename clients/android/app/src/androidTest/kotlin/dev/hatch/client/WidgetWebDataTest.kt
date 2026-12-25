package dev.hatch.client

import android.webkit.CookieManager
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.webkit.WebViewFeature
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlinx.coroutines.runBlocking
import org.junit.Test
import org.junit.runner.RunWith

/** What a web widget's page left in WebView's default profile (its cookie, local storage, IndexedDB, Cache Storage) is gone once it is cleared. */
@RunWith(AndroidJUnit4::class)
class WidgetWebDataTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()

    private fun <T> onMain(block: () -> T): T {
        var result: Result<T>? = null
        instrumentation.runOnMainSync { result = runCatching(block) }
        return result!!.getOrThrow()
    }

    /** Runs [script] in a page on [ORIGIN] and answers what it leaves in `window.__out`. */
    private fun run(script: String): String {
        val loaded = CountDownLatch(1)
        val view =
            onMain {
                WebView(instrumentation.targetContext).apply {
                    settings.javaScriptEnabled = true
                    settings.domStorageEnabled = true
                    webViewClient =
                        object : WebViewClient() {
                            override fun onPageFinished(view: WebView, url: String) {
                                loaded.countDown()
                            }
                        }
                    loadDataWithBaseURL("$ORIGIN/mobile/widget/d1/p1", "<html><body></body></html>", "text/html", "utf-8", null)
                }
            }
        // A WebView just installed starts slowly.
        assertTrue(loaded.await(30, TimeUnit.SECONDS))
        onMain { view.evaluateJavascript("window.__out = null; (async () => { window.__out = String(await (async () => { $script })()); })(); true", null) }
        var out = "null"
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(30)
        while (System.nanoTime() < deadline) {
            val read = CountDownLatch(1)
            onMain { view.evaluateJavascript("window.__out") { out = it; read.countDown() } }
            read.await(5, TimeUnit.SECONDS)
            if (out != "null") break
            Thread.sleep(50)
        }
        onMain { view.destroy() }
        return out
    }

    private val idb =
        """
        const db = await new Promise((ok, no) => { const r = indexedDB.open('w', 1); r.onupgradeneeded = () => r.result.createObjectStore('s'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
        """.trimIndent()

    @Test
    fun clearingRemovesTheWidgetsCookiesAndStorage() {
        val stored = CountDownLatch(1)
        onMain { CookieManager.getInstance().setCookie(ORIGIN, "better-auth.session_token=s1; Path=/; Max-Age=3600; HttpOnly") { stored.countDown() } }
        assertTrue(stored.await(5, TimeUnit.SECONDS))
        val written =
            run(
                """
                localStorage.setItem('k', 'x');
                $idb
                await new Promise((ok) => { const t = db.transaction('s', 'readwrite'); t.objectStore('s').put('x', 'k'); t.oncomplete = ok; });
                await (await caches.open('c')).put('/k', new Response('x'));
                return 'written';
                """.trimIndent(),
            )
        assertEquals("\"written\"", written)

        val clears = WebViewFeature.isFeatureSupported(WebViewFeature.DELETE_BROWSING_DATA)
        assertEquals(clears, runBlocking { WidgetWebData.clear() }, "whether the clear was confirmed")

        assertTrue(onMain { CookieManager.getInstance().getCookie(ORIGIN) }.isNullOrEmpty(), "the session cookie is still there")
        val left =
            run(
                """
                $idb
                const value = await new Promise((ok) => { const r = db.transaction('s').objectStore('s').get('k'); r.onsuccess = () => ok(r.result); r.onerror = () => ok('error'); });
                const cached = (await caches.keys()).length;
                return (localStorage.getItem('k') ?? '-') + '/' + (value ?? '-') + '/' + cached;
                """.trimIndent(),
            )
        // An older WebView keeps Cache Storage, which is why its clear is not confirmed.
        assertEquals(if (clears) "\"-/-/0\"" else "\"-/-/1\"", left)
    }

    private companion object {
        const val ORIGIN = "http://localhost:3000"
    }
}
