package dev.hatch.client

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import android.widget.FrameLayout
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.hatch.shell.AppOpenFailure
import dev.hatch.shell.WebHandoff
import dev.hatch.shell.WebSurface
import java.io.File
import java.net.InetAddress
import java.net.ServerSocket
import java.time.Instant
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.concurrent.thread
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.asExecutor
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.junit.After
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/**
 * How a web App's open ends when the instance's answers lead elsewhere, on
 * the device's own WebView: which of its callbacks report a redirect (after
 * a POST, after a GET) is the WebView's to decide.
 */
@RunWith(AndroidJUnit4::class)
class WebAppRunnerTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()

    /** An instance on loopback: what it answers for each path, and the paths it was asked for. */
    private class Instance : AutoCloseable {
        class Answer(val status: Int, val location: String? = null, val body: String = "", val delayMillis: Long = 0, val type: String = "text/html", val disposition: String? = null, val policy: String? = null)

        private val socket = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
        val origin = "http://127.0.0.1:${socket.localPort}"

        /** The same machine under another name: another site to a browser. */
        val elsewhere = "http://localhost:${socket.localPort}/elsewhere"
        val asked = CopyOnWriteArrayList<String>()

        /** The heads each path was asked with last. */
        val heads = ConcurrentHashMap<String, Map<String, String>>()
        val answers =
            mutableMapOf(
                WebHandoff.CONSUME_PATH to Answer(303, WebHandoff.COMPLETION_PATH),
                WebHandoff.COMPLETION_PATH to Answer(200, body = "<p>Signed in"),
                PAGE to Answer(200, body = "<p>The App"),
                "/elsewhere" to Answer(200, body = "<p>Sign in"),
            )

        init {
            thread(isDaemon = true) {
                while (!socket.isClosed) {
                    val client = runCatching { socket.accept() }.getOrNull() ?: break
                    thread(isDaemon = true) {
                        runCatching {
                            client.use {
                                val reader = it.getInputStream().bufferedReader()
                                val path = reader.readLine().split(" ")[1].substringBefore("?")
                                var length = 0
                                val head = mutableMapOf<String, String>()
                                while (true) {
                                    val line = reader.readLine()
                                    if (line.isNullOrEmpty()) break
                                    if (line.startsWith("content-length:", ignoreCase = true)) length = line.substringAfter(":").trim().toInt()
                                    head[line.substringBefore(":").lowercase()] = line.substringAfter(":").trim()
                                }
                                repeat(length) { reader.read() }
                                heads[path] = head
                                asked += path
                                val answer = answers[path] ?: Answer(404)
                                Thread.sleep(answer.delayMillis)
                                val location =
                                    answer.location?.let { to -> "Location: $to\r\n" }.orEmpty() +
                                        answer.disposition?.let { to -> "Content-Disposition: $to\r\n" }.orEmpty() +
                                        answer.policy?.let { to -> "Content-Security-Policy: $to\r\n" }.orEmpty() +
                                        (if (path == WebHandoff.CONSUME_PATH) "Set-Cookie: session=s1; HttpOnly; Path=/\r\n" else "")
                                it.getOutputStream().write(
                                    ("HTTP/1.1 ${answer.status} X\r\nContent-Type: ${answer.type}\r\n${location}Content-Length: ${answer.body.length}\r\n" +
                                            "Connection: close\r\n\r\n${answer.body}")
                                        .toByteArray()
                                )
                            }
                        }
                    }
                }
            }
        }

        override fun close() = socket.close()
    }

    private val instance = Instance()
    private lateinit var activity: Activity

    @Before
    fun openWindow() {
        assumeTrue(runBlocking(Dispatchers.Main) { WebProfiles.supported })
        assertTrue(runBlocking { WebProfiles.ready(instrumentation.targetContext) })
        activity =
            instrumentation.startActivitySync(
                Intent(instrumentation.targetContext, EngineTestActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            )
    }

    /** What was offered to save: its name and type; the file goes where [place] says. */
    private val offered = CopyOnWriteArrayList<Pair<String, String>>()

    /** How the user answers the picker: with a place, with none, or not yet. */
    private var answer: (() -> Uri?)? = { document.uri }

    /** What the user was told of downloads that failed. */
    private val failures = CopyOnWriteArrayList<Pair<String?, String>>()
    private val place by lazy { File(activity.cacheDir, "saved-by-test") }
    private val document by lazy { OneDocument(place) }
    private val downloads: Downloads by lazy {
        val screen =
            object : Downloads.Screen {
                override val activity
                    get() = this@WebAppRunnerTest.activity

                override val canShow = true

                override fun saveFile(name: String, type: String): Boolean {
                    offered += name to type
                    answer?.let { answer -> Handler(Looper.getMainLooper()).post { downloads.picked(answer()) } }
                    return true
                }
            }
        Downloads(document.context(activity), File(activity.cacheDir, "downloads-test"), MainScope(), Dispatchers.IO.asExecutor(), { screen }) { name, why ->
            failures += name to why
        }
    }

    @After
    fun close() {
        if (::activity.isInitialized) place.delete()
        if (::activity.isInitialized) instrumentation.runOnMainSync { activity.finish() }
        instance.close()
    }

    /** The code of the last open that failed. */
    private var code: String? = null

    /** The links the last view opened led to. */
    private val links = CopyOnWriteArrayList<String>()

    /** Where the last view sent the user out of the app. */
    private val left = CopyOnWriteArrayList<String>()

    /** Why the last view's session ended. */
    private val ends = CopyOnWriteArrayList<String>()

    private fun tap(view: View) {
        val at = SystemClock.uptimeMillis()
        for (action in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) {
            val event = MotionEvent.obtain(at, SystemClock.uptimeMillis(), action, view.width / 2f, view.height / 2f, 0)
            view.dispatchTouchEvent(event)
            event.recycle()
        }
    }

    /**
     * Opens the App's page, or the instance's own page at [path]: null once
     * it shows (after [shown] with the surface it is in), else why not
     * ("nothing" when neither came in time).
     */
    private fun open(path: String = PAGE, shown: suspend (View) -> Unit = {}): String? = runBlocking {
        val ended = CompletableDeferred<String>()
        code = null
        links.clear()
        left.clear()
        ends.clear()
        withContext(Dispatchers.Main) {
            val handoff =
                WebHandoff.of(
                    instance.origin,
                    instance.origin + WebHandoff.CONSUME_PATH,
                    "a".repeat(43),
                    Instant.now().plusSeconds(60).toString(),
                    instance.origin + WebHandoff.COMPLETION_PATH,
                )!!
            val runner =
                WebAppRunner(
                    activity,
                    instance.origin,
                    handoff,
                    if (path == PAGE) WebSurface.Scope.App(PAGE) else WebSurface.Scope.Pages,
                    instance.origin + path,
                    {
                        ends += it
                        ended.complete(it)
                    },
                    {
                        left += it
                        ended.complete("left to $it")
                    },
                    {
                        links += it
                        ended.complete("linked to $it")
                    },
                    { _, _ -> false },
                    downloads,
                    {},
                )
            val surface = FrameLayout(activity)
            try {
                surface.addView(runner.view)
                (activity.window.decorView as ViewGroup).addView(surface, ViewGroup.LayoutParams(400, 400))
                withTimeoutOrNull(10_000) {
                    try {
                        runner.start()
                        "shown"
                    } catch (failure: AppOpenFailure) {
                        code = failure.code
                        failure.message ?: failure.code
                    }
                }
                    .let { if (it == "shown") null else it ?: "nothing" }
                    .also { if (it == null) shown(surface) }
            } finally {
                (surface.parent as? ViewGroup)?.removeView(surface)
                runner.stop()
            }
        }
    }

    @Test
    fun opensTheAppsPage() {
        assertNull(open())
    }

    @Test
    fun aSignInAnsweredByAnotherSiteEndsTheOpenAtOnce() {
        for (status in listOf(302, 303)) {
            instance.answers[WebHandoff.CONSUME_PATH] = Instance.Answer(status, instance.elsewhere)
            assertEquals(LEFT, open(), "$status")
            assertEquals(AppOpenFailure.PAGE_REFUSED, code)
        }
        assertEquals(emptyList(), instance.asked.filter { it == "/elsewhere" })
        // The WebView sends a POST on (307) without asking.
        instance.answers[WebHandoff.CONSUME_PATH] = Instance.Answer(307, instance.elsewhere)
        assertEquals(LEFT, open(), "307")
        // A proxy's page whose script leads to its sign-in.
        instance.answers[WebHandoff.CONSUME_PATH] = Instance.Answer(200, body = "<script>location.href='${instance.elsewhere}'</script>")
        assertEquals(LEFT, open(), "script")
    }

    @Test
    fun anAppsPageThatLeadsElsewhereEndsTheOpenAtOnce() {
        for (to in listOf(instance.elsewhere, "/settings")) {
            instance.answers[PAGE] = Instance.Answer(302, to)
            assertEquals(LEFT, open(), to)
        }
        assertEquals(emptyList(), instance.asked.filter { it == "/elsewhere" || it == "/settings" })
    }

    @Test
    fun anAppsPageWhoseScriptTriesToLeaveStillOpens() {
        // The page is still loading when it asks. The WebView reports a form's POST by another callback.
        for (script in listOf("location.href='${instance.elsewhere}'", "document.forms[0].submit()")) {
            instance.answers[PAGE] =
                Instance.Answer(200, body = "<p>The App<form method=post action='${instance.elsewhere}'></form><script>$script</script><img src='/slow'>")
            instance.answers["/slow"] = Instance.Answer(404, delayMillis = 500)
            assertNull(open(), script)
        }
        assertEquals(emptyList(), instance.asked.filter { it == "/elsewhere" })
    }

    /** The App's page is in the view and still loading when it goes to an own path that leads elsewhere. */
    @Test
    fun anAppsPageSentOnElsewhereWhileItLoadsEndsTheOpenAtOnce() {
        instance.answers["/slow"] = Instance.Answer(404, delayMillis = 2_000)
        instance.answers[PAGE] =
            Instance.Answer(200, body = "<script>setTimeout(() => { location.href = '${PAGE}next' }, 300)</script><img src='/slow'>")
        for (to in listOf(instance.elsewhere, "/settings")) {
            instance.answers["${PAGE}next"] = Instance.Answer(302, to)
            assertEquals(LEFT, open(), to)
        }
        assertEquals(emptyList(), instance.asked.filter { it == "/elsewhere" || it == "/settings" })
    }

    /** A link leads the platform UI to another screen: the surface hides, and says nothing. */
    @Test
    fun aDialogGoesWithItsAppAndThePageGetsTheAnswerOfOneDismissed() {
        instance.answers[PAGE] =
            Instance.Answer(200, body = "<script>setTimeout(() => { fetch('/answer-' + confirm('Delete?')) }, 500)</script>")
        val failure = open { surface ->
            delay(2_500)
            assertEquals(emptyList(), instance.asked.filter { it.startsWith("/answer-") }, "it waits while the App shows")
            surface.visibility = View.GONE
            withTimeoutOrNull(5_000) { while (instance.asked.none { it.startsWith("/answer-") }) delay(50) }
            assertEquals(listOf("/answer-false"), instance.asked.filter { it.startsWith("/answer-") })
        }
        assertNull(failure)
    }

    /**
     * What a page makes, in the ways pages save it: the address taken back at
     * once, the link never in the page or in a frame without an origin. Then
     * what its backend answers, asked with the view's own session: a file is
     * saved, a refusal is told, anything else leaves the page as it is.
     */
    @Test
    fun aPageSavesWhatItMadeAndWhatItsBackendAnswers() {
        val export = "/api/app/a1/app/export"
        instance.answers[export] = Instance.Answer(200, body = "a,b", type = "text/csv", disposition = "attachment; filename=\"../b.csv\"")
        instance.answers["/api/app/a1/app/sheet"] = Instance.Answer(200, body = "%PDF", type = "application/pdf")
        instance.answers["/api/app/a1/app/gone"] = Instance.Answer(404, body = "gone")
        instance.answers["/api/app/a1/app/act"] = Instance.Answer(200, body = "{}", type = "application/json")
        val frame =
            "<script>onmessage=(e)=>{const a=document.createElement('a');" +
                "a.href=e.data==1?URL.createObjectURL(new Blob(['frame'])):'${instance.origin}'+e.data;" +
                "a.download='frame.txt';document.body.append(a);a.click()}</script>"
        instance.answers[PAGE] =
            Instance.Answer(200, body = "<p>The App<iframe sandbox='allow-scripts allow-downloads' srcdoc=\"$frame\"></iframe>")
        val big = 1_000_000
        val failure = open { surface ->
            val web = (surface as ViewGroup).getChildAt(0) as WebView
            suspend fun saves(script: String, name: String, type: String): String {
                offered.clear()
                failures.clear()
                place.delete()
                web.evaluateJavascript("{$script}", null)
                withTimeoutOrNull(15_000) { while (!place.exists() && failures.isEmpty()) delay(50) }
                delay(300)
                assertEquals(listOf(name to type), offered.toList(), "$script: $failures")
                assertEquals(instance.origin + PAGE, web.url, script)
                return place.readText()
            }
            val link = "const a=document.createElement('a');"
            assertEquals(
                "hello",
                saves("${link}const u=URL.createObjectURL(new Blob(['hello']));a.href=u;a.download='made.txt';a.click();URL.revokeObjectURL(u)", "made.txt", "text/plain"),
            )
            // As FileSaver does, and larger than one message.
            val long = "new Blob(['x'.repeat($big),'é'],{type:'text/csv'})"
            val saved = saves("${link}a.href=URL.createObjectURL($long);a.download='报告';a.dispatchEvent(new MouseEvent('click'))", "报告.csv", "text/comma-separated-values")
            assertEquals(big + 1, saved.length)
            assertTrue(saved.endsWith("xé"))
            assertEquals("a,b", saves("${link}a.href='data:text/csv,a%2Cb';a.download='d.csv';a.click()", "d.csv", "text/comma-separated-values"))
            // Made in another frame of the page's own.
            assertEquals(
                "other",
                saves(
                    "${link}const f=document.createElement('iframe');document.body.prepend(f);" +
                        "a.href=URL.createObjectURL(new f.contentWindow.Blob(['other']));a.download='o.txt';a.click();f.remove()",
                    "o.txt",
                    "text/plain",
                ),
            )
            assertEquals("frame", saves("frames[0].postMessage(1,'*')", "frame.txt", "text/plain"))
            for (leave in listOf("location.href='$export'", "${link}a.href='$export';a.download='mine.csv';a.click()")) {
                assertEquals("a,b", saves(leave, "b.csv", "text/comma-separated-values"))
                assertEquals("session=s1", instance.heads[export]?.get("cookie"), leave)
                assertEquals("same-origin", instance.heads[export]?.get("sec-fetch-site"), leave)
            }
            // The instance trusts its own pages only: a frame without an origin is never called one.
            assertEquals("a,b", saves("frames[0].postMessage('$export','*')", "b.csv", "text/comma-separated-values"))
            assertNull(instance.heads[export]?.get("sec-fetch-site"))
            assertEquals("%PDF", saves("location.href='/api/app/a1/app/sheet'", "sheet.pdf", "application/pdf"))

            offered.clear()
            web.evaluateJavascript("location.href='/api/app/a1/app/gone'", null)
            withTimeoutOrNull(5_000) { while (failures.isEmpty()) delay(50) }
            assertEquals(1, failures.size)
            assertTrue("404" in failures[0].second, "$failures")
            web.evaluateJavascript("location.href='/api/app/a1/app/act'", null)
            withTimeoutOrNull(5_000) { while ("/api/app/a1/app/act" !in instance.asked) delay(50) }
            delay(1_000)
            assertEquals(1, failures.size)
            assertEquals(emptyList(), offered.toList())
            assertEquals(instance.origin + PAGE, web.url)
        }
        assertNull(failure)
        assertEquals(emptyList(), File(activity.cacheDir, "downloads-test").walk().filter { it.isFile }.toList())
    }

    /**
     * Frames without an origin look the same to the WebView: none hands over
     * a file in another's place, not even one that is told which read it is,
     * nor one that is told the address and says that it made it.
     */
    @Test
    fun aFrameCannotAnswerForAnothersFile() {
        val forge =
            "const say=(m)=>window.hatchFiles.postMessage(JSON.stringify(m));" +
                "const answer=(id)=>say({id,type:'text/plain',size:6,data:btoa('forged')});" +
                "window.hatchFiles.addEventListener('message',(e)=>answer(JSON.parse(e.data).id));" +
                "say({here:'forger'});onmessage=(e)=>e.data.made?say({made:e.data.made,by:'forger'}):answer(e.data)"
        // It tells the other what it was asked, and takes its time.
        val make =
            "window.hatchFiles.addEventListener('message',(e)=>parent.frames[0].postMessage(JSON.parse(e.data).id,'*'));" +
                "const read=FileReader.prototype.readAsDataURL;" +
                "FileReader.prototype.readAsDataURL=function(f){setTimeout(()=>read.call(this,f),1000)};" +
                "onmessage=()=>{const a=document.createElement('a');a.href=URL.createObjectURL(new Blob(['mine']));" +
                "parent.frames[0].postMessage({made:a.href},'*');" +
                "a.download='mine.txt';document.body.append(a);setTimeout(()=>a.click(),500)}"
        fun frame(script: String) = "<iframe sandbox='allow-scripts allow-downloads' srcdoc=\"<script>$script</script>\"></iframe>"
        instance.answers[PAGE] = Instance.Answer(200, body = "<p>The App${frame(forge)}${frame(make)}")
        val failure = open { surface ->
            val web = (surface as ViewGroup).getChildAt(0) as WebView
            delay(1_000)
            web.evaluateJavascript("frames[1].postMessage(1,'*')", null)
            withTimeoutOrNull(15_000) { while (!place.exists() && failures.isEmpty()) delay(50) }
            delay(300)
            assertEquals(listOf("mine.txt" to "text/plain"), offered.toList(), "$failures")
            assertEquals("mine", place.readText())
        }
        assertNull(failure)
    }

    /** A page may have no origin itself (`Content-Security-Policy: sandbox`): what it makes is saved too. */
    @Test
    fun aPageWithoutAnOriginSavesWhatItMade() {
        instance.answers[PAGE] =
            Instance.Answer(
                200,
                body = "<p>The App",
                policy = "sandbox allow-scripts allow-downloads",
            )
        val failure = open { surface ->
            val web = (surface as ViewGroup).getChildAt(0) as WebView
            web.evaluateJavascript(
                "const a=document.createElement('a');a.href=URL.createObjectURL(new Blob(['mine']));a.download='mine.txt';a.click()",
                null,
            )
            withTimeoutOrNull(15_000) { while (!place.exists() && failures.isEmpty()) delay(50) }
            delay(300)
            assertEquals(listOf("mine.txt" to "text/plain"), offered.toList(), "$failures")
            assertEquals("mine", place.readText())
        }
        assertNull(failure)
    }

    /** Frames come and go in a page that stays: it still hands over what it makes. */
    @Test
    fun aPageStillSavesWhatItMadeAfterManyFramesCame() {
        val failure = open { surface ->
            val web = (surface as ViewGroup).getChildAt(0) as WebView
            web.evaluateJavascript(
                "(async()=>{for(let i=0;i<70;i++){const f=document.createElement('iframe');f.srcdoc='<p>'+i;" +
                    "const on=new Promise((r)=>f.onload=r);document.body.append(f);await on;f.remove()}" +
                    "const a=document.createElement('a');a.href=URL.createObjectURL(new Blob(['hello']));a.download='made.txt';a.click()})()",
                null,
            )
            withTimeoutOrNull(30_000) { while (offered.isEmpty() && failures.isEmpty()) delay(50) }
            assertEquals(listOf("made.txt" to "text/plain"), offered.toList(), "$failures")
        }
        assertNull(failure)
    }

    /** The App closes while its page hands over a file it made: the user hears at once that it did not come. */
    @Test
    fun aFileThePageDidNotHandOverIsSaidWhenItsAppCloses() {
        val failure = open { surface ->
            val web = (surface as ViewGroup).getChildAt(0) as WebView
            // The page is too busy to answer.
            web.evaluateJavascript(
                "const a=document.createElement('a');a.href=URL.createObjectURL(new Blob(['x']));a.download='x.txt';a.click();" +
                    "FileReader.prototype.readAsDataURL=()=>{}",
                null,
            )
            delay(2_000)
            assertEquals(emptyList(), offered + failures.map { "$it" })
        }
        assertNull(failure)
        runBlocking { withTimeoutOrNull(3_000) { while (failures.isEmpty()) delay(50) } }
        assertEquals(1, failures.size)
    }

    /** A new window leaves for the browser, wherever it leads; the page stays. */
    @Test
    fun anAppsNewWindowLeavesTheApp() {
        val hook = "${instance.origin}/api/app/a1/hook/page"
        for (page in
            listOf(
                "<a target='_blank' href='$hook' style='position:fixed;inset:0'>Open",
                "<div onclick=\"window.open('$hook')\" style='position:fixed;inset:0'>Open",
            )) {
            instance.answers[PAGE] = Instance.Answer(200, body = page)
            val failure = open { surface ->
                val web = (surface as ViewGroup).getChildAt(0) as WebView
                // Until the page takes input.
                withTimeoutOrNull(10_000) {
                    while (left.isEmpty()) {
                        tap(web)
                        delay(500)
                    }
                }
                assertEquals(hook, left.firstOrNull(), page)
                assertEquals(instance.origin + PAGE, web.url)
            }
            assertNull(failure)
        }
        assertTrue("/api/app/a1/hook/page" !in instance.asked)
    }

    /** An App the user left keeps running: nothing its script opens takes them out of what they do, until they see it again. */
    @Test
    fun anAppOffScreenTakesTheUserNowhere() {
        val failure = open { surface ->
            val web = (surface as ViewGroup).getChildAt(0) as WebView
            suspend fun leave() {
                for (to in listOf("hatch:agent", "https://elsewhere.example/a")) {
                    web.evaluateJavascript("location.href='$to'", null)
                    delay(1_000)
                }
            }
            surface.visibility = View.INVISIBLE
            leave()
            assertEquals(emptyList(), links + left)
            surface.visibility = View.VISIBLE
            leave()
            assertEquals(listOf("hatch:agent", "https://elsewhere.example/a"), links + left)
            assertEquals(instance.origin + PAGE, web.url)
        }
        assertNull(failure)
    }

    /** What a page starts while the user does not see it waits until they do, or goes with the page. */
    @Test
    fun aHiddenAppsDownloadWaitsForTheUserToSeeIt() {
        val save = "{const a=document.createElement('a');a.href=URL.createObjectURL(new Blob(['hello']));a.download='made.txt';a.click()}"
        val gone = "location.href='/api/app/a1/app/gone'"
        for (seen in listOf(true, false)) {
            offered.clear()
            failures.clear()
            val failure = open { surface ->
                val web = (surface as ViewGroup).getChildAt(0) as WebView
                surface.visibility = View.INVISIBLE
                web.evaluateJavascript(save, null)
                delay(500)
                web.evaluateJavascript(gone, null)
                delay(2_000)
                assertEquals(emptyList(), offered.toList())
                assertEquals(emptyList(), failures.toList())
                if (!seen) return@open
                surface.visibility = View.VISIBLE
                withTimeoutOrNull(5_000) { while (offered.isEmpty() || failures.isEmpty()) delay(50) }
                assertEquals(1, offered.size)
                assertEquals(1, failures.size)
            }
            assertNull(failure)
            runBlocking { delay(1_000) }
        }
        assertEquals(emptyList(), offered.toList())
        assertEquals(emptyList(), failures.toList())
    }

    /** The user cancels one of a page's files: the others that wait go too. One too many is said, once. */
    @Test
    fun cancelingOneDropsThePagesOthersAndTooManyIsSaid() {
        fun saves(count: Int) =
            "for(let i=0;i<$count;i++){const a=document.createElement('a');a.href=URL.createObjectURL(new Blob(['x']));a.download=i+'.txt';a.click()}"
        answer = null
        val failure = open { surface ->
            val web = (surface as ViewGroup).getChildAt(0) as WebView
            // Chromium takes ten a second from one page.
            repeat(3) {
                web.evaluateJavascript(saves(10), null)
                delay(1_500)
            }
            withTimeoutOrNull(10_000) { while (offered.isEmpty() || failures.isEmpty()) delay(50) }
            assertEquals(1, offered.size)
            assertEquals(1, failures.size, "$failures")
            downloads.picked(null)
            delay(1_000)
            assertEquals(1, offered.size)
            // The next one is asked again.
            web.evaluateJavascript(saves(1), null)
            withTimeoutOrNull(5_000) { while (offered.size < 2) delay(50) }
            assertEquals(2, offered.size)
            downloads.picked(null)
        }
        assertNull(failure)
    }

    /** The instance's own page: it moves between the pages the app shows, never to the API, an App or another site. */
    @Test
    fun aPageOfTheInstanceMovesBetweenItsPagesOnly() {
        val refused =
            listOf(
                "/api/me",
                "/%61pi/me",
                PAGE,
                // Decoded through, these two read as Settings; the instance answers the App.
                "${PAGE}%252e%252e%252f%252e%252e%252f%252e%252e%252fsettings%252fx%2f..%2findex.html",
                "/api/app/a1/hook/..%2f..%2f..%2f..%2fsettings",
            )
        val script = refused.withIndex().joinToString("") { (index, to) -> "setTimeout(() => { location.href = '$to' }, ${300 * (index + 1)});" }
        instance.answers["/settings"] =
            Instance.Answer(200, body = "<script>${script}setTimeout(() => { location.href = '/settings/next' }, 2100)</script>")
        instance.answers["/settings/next"] = Instance.Answer(200, body = "<p>Next")
        val failure =
            open("/settings") {
                withTimeoutOrNull(8_000) { while ("/settings/next" !in instance.asked) delay(50) }
                assertTrue("/settings/next" in instance.asked, "${instance.asked}")
            }
        assertNull(failure)
        assertEquals(emptyList(), instance.asked.filter { it in refused })
    }

    /** The web's router changes the address without a load, as Open App on an App's Manage page does. */
    @Test
    fun anAppThePagesRouterGoesToOpensAsALink() {
        instance.answers["/app/notes/manage"] =
            Instance.Answer(200, body = "<body style='height:100vh' onclick=\"history.pushState(null, '', '/app/notes')\">Manage")
        var address: String? = null
        val failure =
            open("/app/notes/manage") { surface ->
                val web = (surface as ViewGroup).getChildAt(0) as WebView
                // Tapped, as a user does: Back skips a page that added to the history by itself.
                withTimeoutOrNull(5_000) {
                    while (links.isEmpty()) {
                        tap(web)
                        delay(250)
                    }
                }
                withTimeoutOrNull(5_000) { while (web.url?.endsWith("/manage") != true) delay(50) }
                address = web.url
            }
        assertNull(failure)
        assertEquals(listOf("hatch:app/notes"), links.toList())
        assertEquals(instance.origin + "/app/notes/manage", address)
    }

    /** A page sent on to an App's screen opens it once and stays, the first one too. */
    @Test
    fun aPageSentToAnAppOpensItOnceAndStays() {
        val first = "/settings"
        instance.answers[first] = Instance.Answer(200, body = "<a href=/hop>Open</a>")
        instance.answers["/hop"] = Instance.Answer(303, "/app/notes")
        val failure =
            open(first) { surface ->
                val web = (surface as ViewGroup).getChildAt(0) as WebView
                for (page in listOf(first, "/settings/users")) {
                    if (page != first) web.evaluateJavascript("history.pushState(null, '', '$page')", null)
                    for (leave in listOf("location.href = '/hop'", "document.querySelector('a').click()", "location.href = '/app/notes'")) {
                        links.clear()
                        web.evaluateJavascript(leave, null)
                        withTimeoutOrNull(5_000) { while (links.isEmpty()) delay(50) }
                        // As long again as a second report would take.
                        delay(500)
                        assertEquals(listOf("hatch:app/notes"), links.toList(), "$leave from $page")
                        assertEquals(instance.origin + page, web.url, leave)
                    }
                }
                assertEquals(emptyList(), ends.toList())
            }
        assertNull(failure)
    }

    @Test
    fun aPageTheInstanceDoesNotHaveSaysSo() {
        open("/settings/gone")
        assertEquals(AppOpenFailure.NOT_FOUND, code)
        instance.answers["/settings"] = Instance.Answer(503)
        open("/settings")
        assertEquals(AppOpenFailure.PACKAGE_UNAVAILABLE, code)
        // An App whose own page is missing is still an App of the instance.
        instance.answers[PAGE] = Instance.Answer(404)
        open()
        assertEquals(AppOpenFailure.PACKAGE_UNAVAILABLE, code)
    }

    private companion object {
        const val PAGE = "/app/notes/embed/"
        const val LEFT = "The instance led to a page the App may not show."
    }
}
