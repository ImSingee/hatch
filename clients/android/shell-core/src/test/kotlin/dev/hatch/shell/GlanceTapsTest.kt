package dev.hatch.shell

import dev.hatch.app.core.AppAction
import dev.hatch.app.core.AppAnswer
import dev.hatch.app.core.AppDescription
import dev.hatch.app.core.AppRequest
import dev.hatch.app.core.AppRequestOutcome
import dev.hatch.app.core.AppScope
import dev.hatch.app.core.GlanceActionDispatcher
import dev.hatch.app.core.GlanceActionRequest
import dev.hatch.app.core.GlanceActionResult
import dev.hatch.app.core.GlanceActionSource
import dev.hatch.app.core.HeadlessEngineSpec
import dev.hatch.app.core.NativeGrants
import dev.hatch.app.core.PlatformException
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertTrue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest

/** The host: what runs each App, and engines with no window that take [millis]. */
internal open class PlayedTapApps(private val millis: Long = 1_000) : GlanceTapApps {
    var signedIn: Pair<String, HostUser>? = "token-1" to HostUser("u1", "Avery", null)
    val engines = mutableMapOf<String, AppEngine>()
    var described: suspend () -> AppDescription = { error("not asked") }
    var isLocked = false
    val refused = mutableListOf<String>()

    /** The taps that ran with no window, and those that run now. */
    val ran = mutableListOf<String>()
    val running = mutableSetOf<String>()
    var most = 0
    private var starts = CompletableDeferred<Unit>()

    override fun session(origin: String) = signedIn

    override fun engine(origin: String, appId: String) = engines[appId] ?: AppEngine.None

    override suspend fun started(origin: String, appId: String) = starts.await()

    /** The App that starts runs in [engine] now. */
    fun runs(engine: AppEngine) {
        engines["a"] = engine
        starts.complete(Unit)
    }

    override suspend fun describe(origin: String, token: String, appId: String) = described()

    override fun refused(origin: String, token: String) {
        refused += token
    }

    override fun locked() = isLocked

    override suspend fun windowless(origin: String, account: String, request: AppRequest): AppRequestOutcome {
        assertTrue(running.add(request.appId), "two engines of one App")
        ran += "${request.appId}.${request.payload("r1")["actionId"]}"
        most = maxOf(most, running.size)
        try {
            delay(millis)
        } finally {
            running -= request.appId
        }
        return AppRequestOutcome.Answered(AppAnswer(true), open = false)
    }
}

/** A tap that reaches the client at [at], and what came of it. */
internal suspend fun GlanceTaps.tapped(request: GlanceActionRequest, at: Long, origin: String = "o") =
    GlanceActionResult.of(request, run(origin, "u1", request.appRequest, at))

@OptIn(ExperimentalCoroutinesApi::class)
class GlanceTapsTest {
    private fun tap(app: String = "a", action: String = "add") = GlanceActionRequest(app, action, GlanceActionSource.Widget("water"))

    private fun app(vararg grants: String, archived: Boolean = false, runtime: String? = "native", id: String = "a", deployment: String = "d") =
        AppDescription(id, "s", "S", runtime, 1, deployment, emptyMap(), false, archived, NativeGrants.parse(grants.map { mapOf("capability" to it) }))

    /** An App that is open, and the taps it was sent. */
    private class Open : AppSessionRunner {
        val taps = OpenAppTaps()
        var capabilities = setOf("widget")
        val sent = mutableListOf<Map<String, Any>>()
        val ids get() = sent.map { it["requestId"] as String }
        val actions get() = sent.map { it["actionId"] }

        fun answers(index: Int, ok: Boolean = true) = taps.done(ids[index], "widget", AppAnswer(ok))

        override fun stop() = taps.end()

        override fun theme(theme: NativeTheme) {}

        override fun visibilityChanged(visible: Boolean) {}

        override val isOnScreen = false

        override fun takesRequests(capability: String) = capability in capabilities

        override suspend fun request(request: AppRequest) = taps.run(request) { sent += it }
    }

    private fun GlanceActionResult.code() = (this as? GlanceActionResult.Failed)?.code

    @Test
    fun `one engine per App and two in all`() = runTest {
        val host = PlayedTapApps()
        val taps = GlanceTaps(host, { currentTime })
        for ((app, action) in listOf("a" to "one", "a" to "two", "b" to "one", "c" to "one")) {
            launch { assertEquals(GlanceActionResult.Ok, taps.tapped(tap(app, action), 0)) }
        }
        testScheduler.advanceUntilIdle()
        assertEquals(2, host.most)
        assertEquals(4, host.ran.size)
        assertEquals(listOf("a.one", "a.two"), host.ran.filter { it.startsWith("a.") })
    }

    @Test
    fun `a tap's 25 seconds count from when it was made`() = runTest {
        val host = PlayedTapApps(millis = 20_000)
        val taps = GlanceTaps(host, { currentTime })
        val first = async { taps.tapped(tap(action = "first"), 0) }
        val second = async { taps.tapped(tap(action = "second"), 0) }
        assertEquals(GlanceActionResult.Ok, first.await())
        // It waited 20 s for the first and has 5 left.
        assertEquals(GlanceActionResult.TimedOut, second.await())
        assertEquals(25_000, currentTime)
        // Delivered late, or from before the clock was set back: its App does not start.
        assertEquals(GlanceActionResult.TimedOut, taps.tapped(tap(action = "late"), 0))
        assertEquals(GlanceActionResult.TimedOut, taps.tapped(tap(action = "future"), currentTime + 60_000))
        assertEquals(listOf("a.first", "a.second"), host.ran)
    }

    @Test
    fun `a tap that waited while the app became one for another App runs nothing`() = runTest {
        val apps = PlayedTapApps()
        val taps = GlanceTaps(apps, { currentTime }, own = { _, app -> app == "todo" })
        assertIs<GlanceActionResult.Failed>(taps.tapped(tap("notes"), 0))
        assertEquals(GlanceActionResult.Ok, taps.tapped(tap("todo"), 0))
        assertEquals(listOf("todo.add"), apps.ran)
    }

    @Test
    fun `a tap the lock screen asked to unlock for waits until the device is unlocked`() = runTest {
        val unlocksAt = currentTime + 100
        assertEquals(false, GlanceTaps.unlocked(asked = false) { currentTime < unlocksAt })
        assertEquals(true, GlanceTaps.unlocked(asked = true) { currentTime < unlocksAt })
        assertEquals(false, GlanceTaps.unlocked(asked = true) { true })
    }

    @Test
    fun `a tap that waited runs only with the session it was made under`() = runTest {
        // Another account's, or a new one of the same account.
        for (next in listOf("token-2" to HostUser("u2", "Blake", null), "token-2" to HostUser("u1", "Avery", null), null)) {
            val host = PlayedTapApps()
            val taps = GlanceTaps(host, { currentTime })
            val at = currentTime
            val first = async { taps.tapped(tap(action = "first"), at) }
            val waiting = async { taps.tapped(tap(action = "second"), at) }
            runCurrent()
            host.signedIn = next
            first.await()
            assertEquals("unauthenticated", waiting.await().code())
            assertEquals(listOf("a.first"), host.ran)
        }
        assertFailsWith<PlatformException> { GlanceTaps.session("token-2" to HostUser("u2", "Blake", null), "u1") }
    }

    private fun openHost(open: Open) = PlayedTapApps().apply {
        engines["a"] = AppEngine.Open(open)
        described = { app("widget") }
    }

    @Test
    fun `an open App runs its taps itself, one after the other`() = runTest {
        val open = Open()
        val host = openHost(open)
        val taps = GlanceTaps(host, { currentTime })
        val first = async { taps.tapped(tap(action = "add"), 0) }
        val second = async { taps.tapped(tap(action = "clear"), 0) }
        advanceTimeBy(5_000)
        assertEquals(listOf<Any?>("add"), open.actions)
        assertEquals(mapOf("kind" to "widget", "widgetId" to "water"), open.sent[0]["source"])

        // Only the answer to the request that waits, by its capability.
        assertFalse(open.taps.done("another", "widget", AppAnswer(true)))
        assertFalse(open.taps.done(open.ids[0], "live-activity", AppAnswer(true)))
        assertTrue(open.answers(0))
        assertFalse(open.answers(0))
        runCurrent()
        assertEquals(listOf<Any?>("add", "clear"), open.actions)
        assertTrue(open.answers(1, ok = false))
        assertEquals(GlanceActionResult.Ok, first.await())
        assertEquals(GlanceActionDispatcher.ACTION_FAILED, second.await().code())
        assertEquals(emptyList(), host.ran)
    }

    @Test
    fun `a tap an open App was sent ends with its time or its App, and never runs again`() = runTest {
        val open = Open()
        val host = openHost(open)
        val taps = GlanceTaps(host, { currentTime })
        // One that does not listen, or does not answer.
        assertEquals(GlanceActionResult.TimedOut, taps.tapped(tap(), 0))
        assertEquals(25_000, currentTime)
        assertFalse(open.answers(0), "nothing waits any more")

        val tap = async { taps.tapped(tap(), currentTime) }
        runCurrent()
        host.engines -= "a"
        open.stop()
        assertEquals("unavailable", tap.await().code())
        assertEquals(2, open.sent.size)
        assertEquals(emptyList(), host.ran)
    }

    @Test
    fun `an open App gets a tap only while it may run it`() = runTest {
        val open = Open()
        val host = openHost(open)
        val taps = GlanceTaps(host, { currentTime })
        for ((described, code) in listOf(app() to "ERR_ACCESS_DENIED", app("widget", archived = true) to "APP_ARCHIVED")) {
            host.described = { described }
            assertEquals(code, taps.tapped(tap(), currentTime).code())
        }
        host.described = { app("widget").also { host.isLocked = true } }
        assertEquals(GlanceActionDispatcher.DEVICE_LOCKED, taps.tapped(tap(), currentTime).code())
        host.isLocked = false
        // An answer that is not the instance's own ends no session.
        for (guessed in listOf(true, false)) {
            host.described = { throw PlatformException("unauthenticated", message = "", guessed = guessed) }
            assertEquals("unauthenticated", taps.tapped(tap(), currentTime).code())
        }
        assertEquals(listOf("token-1"), host.refused)
        assertEquals(0, open.sent.size)

        // It goes on with the deployment it was opened with.
        host.described = { app("widget", deployment = "d2") }
        val tap = async { taps.tapped(tap(), currentTime) }
        runCurrent()
        assertTrue(open.answers(0))
        assertEquals(GlanceActionResult.Ok, tap.await())
        assertEquals(emptyList(), host.ran)
    }

    @Test
    fun `an App that cannot answer, or closed meanwhile, runs a tap with no window`() = runTest {
        val open = Open()
        val host = openHost(open)
        val taps = GlanceTaps(host, { currentTime })
        open.capabilities = emptySet()
        assertEquals(GlanceActionResult.Ok, taps.tapped(tap(action = "web"), currentTime))
        open.capabilities = setOf("widget")
        host.described = { app("widget").also { host.engines -= "a" } }
        assertEquals(GlanceActionResult.Ok, taps.tapped(tap(action = "closed"), currentTime))
        assertEquals(listOf("a.web", "a.closed"), host.ran)
        assertEquals(0, open.sent.size)
    }

    @Test
    fun `a session that ends while the App is asked about ends the tap`() = runTest {
        val open = Open()
        val host = openHost(open)
        host.described = { app("widget").also { host.signedIn = "token-2" to HostUser("u1", "Avery", null) } }
        assertEquals("unauthenticated", GlanceTaps(host, { currentTime }).tapped(tap(), 0).code())
        assertEquals(0, open.sent.size)
        assertEquals(emptyList(), host.ran)
    }

    @Test
    fun `a tap waits for an App that starts`() = runTest {
        val open = Open()
        val host = openHost(open)
        host.engines["a"] = AppEngine.Starting
        val taps = GlanceTaps(host, { currentTime })
        assertEquals(GlanceActionResult.TimedOut, taps.tapped(tap(action = "late"), 0))
        val tap = async { taps.tapped(tap(), currentTime) }
        advanceTimeBy(5_000)
        assertEquals(0, open.sent.size)
        host.runs(AppEngine.Open(open))
        runCurrent()
        assertTrue(open.answers(0))
        assertEquals(GlanceActionResult.Ok, tap.await())
        assertEquals(emptyList(), host.ran)
    }

    @Test
    fun `an App the user opens gives its tap with no window a moment, and takes those behind it`() = runTest {
        val open = Open()
        val host = openHost(open).apply { engines -= "a" }
        val slow = PlayedTapApps(millis = 60_000).apply { engines["a"] = AppEngine.Starting }
        val quick = GlanceTaps(host, { currentTime })
        val ends = async { quick.tapped(tap(), 0) }
        runCurrent()
        quick.userOpens("o", "a")
        assertEquals(1_000, currentTime)
        assertEquals(GlanceActionResult.Ok, ends.await())

        slow.engines -= "a"
        slow.described = { app("widget") }
        val taps = GlanceTaps(slow, { currentTime })
        val at = currentTime
        val first = async { taps.tapped(tap(action = "first"), at) }
        val second = async { taps.tapped(tap(action = "second"), at) }
        runCurrent()
        slow.engines["a"] = AppEngine.Starting
        taps.userOpens("o", "a")
        assertEquals(at + GlanceTaps.OPEN_WAITS_MILLIS, currentTime)
        assertEquals(emptySet(), slow.running)
        assertEquals(GlanceActionDispatcher.CANCELLED, first.await().code())
        slow.runs(AppEngine.Open(open))
        runCurrent()
        assertEquals(listOf<Any?>("second"), open.actions)
        assertTrue(open.answers(0))
        assertEquals(GlanceActionResult.Ok, second.await())
        assertEquals(listOf("a.first"), slow.ran)
    }

    @Test
    fun `an App that opens while its tap waits for an engine takes it`() = runTest {
        val open = Open()
        val host = openHost(open).apply { engines -= "a" }
        val taps = GlanceTaps(host, { currentTime })
        for (other in listOf("b", "c")) launch { taps.tapped(tap(other), 0) }
        runCurrent()
        val tap = async { taps.tapped(tap(), 0) }
        runCurrent()
        host.engines["a"] = AppEngine.Open(open)
        advanceTimeBy(1_001)
        assertTrue(open.answers(0))
        assertEquals(GlanceActionResult.Ok, tap.await())
        assertEquals(listOf("b.add", "c.add"), host.ran)
    }

    @Test
    fun `the open App's answer needs a request and a flag`() = runTest {
        val open = OpenAppTaps()
        val calls = OpenAppCalls("widget", open)
        val scope = AppScope.of("a", "d", emptyMap(), false, NativeGrants.NONE, "S")!!
        for (args in listOf(mapOf("ok" to true), mapOf("requestId" to "r1"), mapOf("requestId" to "r1", "ok" to 1))) {
            assertEquals("invalid_argument", calls.call("actionDone", args, scope)["code"])
        }
        var id = ""
        val tap = async { open.run(tap().appRequest) { id = it["requestId"] as String } }
        runCurrent()
        assertEquals("not_found", calls.call("actionDone", mapOf("requestId" to "r1", "ok" to true), scope)["code"])
        assertEquals(true, calls.call("actionDone", mapOf("requestId" to id, "ok" to true), scope)["ok"])
        assertTrue(assertIs<AppRequestOutcome.Answered>(tap.await()).answer.ok)
        // An action's answer that says nothing ends its run as a failed one, at once.
        val action = async { open.run(AppAction("log", "Log").request("a", emptyMap())) { id = it["requestId"] as String } }
        runCurrent()
        assertEquals("not_found", calls.call("actionDone", mapOf("requestId" to id, "ok" to true), scope)["code"])
        assertEquals(true, OpenAppCalls("actions", open, strict = false).call("actionDone", mapOf("requestId" to id), scope)["ok"])
        assertFalse(assertIs<AppRequestOutcome.Answered>(action.await()).answer.ok)
    }

    @Test
    fun `an App runs for a tap only while it holds the capability`() {
        val spec = HeadlessEngineSpec("a", emptyMap(), "widget", emptyMap())
        GlanceTaps.check(app("widget"), spec)
        assertEquals("ERR_ACCESS_DENIED", assertFailsWith<PlatformException> { GlanceTaps.check(app("live-activity"), spec) }.publicCode)
        assertEquals("APP_ARCHIVED", assertFailsWith<PlatformException> { GlanceTaps.check(app("widget", archived = true), spec) }.publicCode)
        assertFailsWith<AppOpenFailure> { GlanceTaps.check(app("widget", runtime = "web"), spec) }
        assertFailsWith<AppOpenFailure> { GlanceTaps.check(app("widget", id = "b"), spec) }
    }
}
