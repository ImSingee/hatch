package dev.hatch.shell

import dev.hatch.app.core.AppDescription
import dev.hatch.app.core.GlanceActionRequest
import dev.hatch.app.core.GlanceActionResult
import dev.hatch.app.core.GlanceActionSource
import dev.hatch.app.core.HeadlessEngineSpec
import dev.hatch.app.core.NativeGrants
import dev.hatch.app.core.PlatformException
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertIs
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest

@OptIn(ExperimentalCoroutinesApi::class)
class GlanceTapsTest {
    private fun tap(app: String, action: String = "add") = GlanceActionRequest(app, action, GlanceActionSource.Widget("water"))

    @Test
    fun `one engine per App and two in all`() = runTest {
        val running = mutableListOf<String>()
        val order = mutableListOf<String>()
        var most = 0
        val taps =
            GlanceTaps({ origin, _, request ->
                assertEquals(false, "$origin ${request.appId}" in running, "two engines of one App")
                running += "$origin ${request.appId}"
                order += "${request.appId}.${request.actionId}"
                most = maxOf(most, running.size)
                delay(1_000)
                running -= "$origin ${request.appId}"
                GlanceActionResult.Ok
            }, { currentTime })
        for ((app, action) in listOf("a" to "one", "a" to "two", "b" to "one", "c" to "one")) {
            launch { assertEquals(GlanceActionResult.Ok, taps.run("https://x.test", "u1", tap(app, action), 0)) }
        }
        testScheduler.advanceUntilIdle()
        assertEquals(2, most)
        assertEquals(4, order.size)
        assertEquals(listOf("a.one", "a.two"), order.filter { it.startsWith("a.") })
    }

    @Test
    fun `a tap's 25 seconds count from when it was made`() = runTest {
        val started = mutableListOf<String>()
        val taps =
            GlanceTaps({ _, _, request ->
                started += request.actionId
                delay(20_000)
                GlanceActionResult.Ok
            }, { currentTime })
        val first = async { taps.run("o", "u1", tap("a", "first"), 0) }
        val second = async { taps.run("o", "u1", tap("a", "second"), 0) }
        assertEquals(GlanceActionResult.Ok, first.await())
        // It waited 20 s for the first and has 5 left.
        assertEquals(GlanceActionResult.TimedOut, second.await())
        assertEquals(25_000, currentTime)
        // Delivered late, or from before the clock was set back: its App does not start.
        assertEquals(GlanceActionResult.TimedOut, taps.run("o", "u1", tap("a", "late"), 0))
        assertEquals(GlanceActionResult.TimedOut, taps.run("o", "u1", tap("a", "future"), currentTime + 60_000))
        assertEquals(listOf("first", "second"), started)
    }

    @Test
    fun `a tap that waited while the app became one for another App runs nothing`() = runTest {
        val started = mutableListOf<String>()
        val taps =
            GlanceTaps({ _, _, request ->
                started += request.appId
                GlanceActionResult.Ok
            }, { currentTime }, own = { _, app -> app == "todo" })
        assertIs<GlanceActionResult.Failed>(taps.run("o", "u1", tap("notes"), 0))
        assertEquals(GlanceActionResult.Ok, taps.run("o", "u1", tap("todo"), 0))
        assertEquals(listOf("todo"), started)
    }

    @Test
    fun `a tap the lock screen asked to unlock for waits until the device is unlocked`() = runTest {
        val unlocksAt = currentTime + 100
        assertEquals(false, GlanceTaps.unlocked(asked = false) { currentTime < unlocksAt })
        assertEquals(true, GlanceTaps.unlocked(asked = true) { currentTime < unlocksAt })
        assertEquals(false, GlanceTaps.unlocked(asked = true) { true })
    }

    @Test
    fun `a tap that waited runs only for the account that made it`() = runTest {
        var signedIn: Pair<String, HostUser>? = "token-1" to HostUser("u1", "Avery", null)
        val ran = mutableListOf<String>()
        val taps =
            GlanceTaps({ _, account, request ->
                val (token, _) = GlanceTaps.session(signedIn, account)
                ran += "${request.actionId} $token"
                delay(5_000)
                GlanceActionResult.Ok
            }, { currentTime })
        val first = async { taps.run("o", "u1", tap("a", "first"), 0) }
        val waiting = async { runCatching { taps.run("o", "u1", tap("a", "second"), 0) } }
        delay(1_000)
        // Meanwhile that account signs out, and another in.
        signedIn = "token-2" to HostUser("u2", "Blake", null)
        first.await()
        assertEquals("unauthenticated", (waiting.await().exceptionOrNull() as PlatformException).code)
        assertEquals(listOf("first token-1"), ran)
        signedIn = null
        assertFailsWith<PlatformException> { GlanceTaps.session(signedIn, "u1") }
    }

    @Test
    fun `an App runs for a tap only while it holds the capability`() {
        val spec = HeadlessEngineSpec("a", emptyMap(), "widget", emptyMap())
        fun app(vararg grants: String, archived: Boolean = false, runtime: String? = "native", id: String = "a") =
            AppDescription(id, "s", "S", runtime, 1, "d", emptyMap(), false, archived, NativeGrants.parse(grants.map { mapOf("capability" to it) }))
        GlanceTaps.check(app("widget"), spec)
        assertEquals("ERR_ACCESS_DENIED", assertFailsWith<PlatformException> { GlanceTaps.check(app("live-activity"), spec) }.publicCode)
        assertEquals("APP_ARCHIVED", assertFailsWith<PlatformException> { GlanceTaps.check(app("widget", archived = true), spec) }.publicCode)
        assertFailsWith<AppOpenFailure> { GlanceTaps.check(app("widget", runtime = "web"), spec) }
        assertFailsWith<AppOpenFailure> { GlanceTaps.check(app("widget", id = "b"), spec) }
    }
}
