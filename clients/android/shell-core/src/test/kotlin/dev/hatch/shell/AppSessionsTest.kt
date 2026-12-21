package dev.hatch.shell

import dev.hatch.app.core.AppDescription
import dev.hatch.app.core.PlatformException
import java.io.IOException
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertSame
import kotlin.test.assertTrue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest

/** `apps.open`, `apps.attach`, `apps.close` and `apps.closed` against played runners (`docs/platform-ui-host.md`, "App sessions"). */
class AppSessionsTest {
    class Runner(val appId: String) : AppSessionRunner {
        var stopped = false
        val themes = mutableListOf<Any>()
        val visibility = mutableListOf<Boolean>()
        override var isOnScreen = false
        var shownIn: Slot? = null

        override fun stop() {
            stopped = true
        }

        override fun theme(theme: Any) {
            themes += theme
        }

        override fun visibilityChanged(visible: Boolean) {
            visibility += visible
        }
    }

    class Slot : AppSurfaceSlot {
        override fun show(runner: AppSessionRunner) {
            (runner as Runner).shownIn = this
            runner.isOnScreen = true
        }
    }

    class Launcher : AppSessionLauncher {
        val launched = mutableListOf<AppOpenRequest>()
        val runners = mutableListOf<Runner>()
        val ends = mutableListOf<(String) -> Unit>()
        var failure: AppOpenFailure? = null

        /** The runner ends with this reason before its launch returns (its page crashed as it loaded). */
        var endWhileStarting: String? = null

        /** Holds every launch until it completes. */
        var gate: CompletableDeferred<Unit>? = null

        override suspend fun launch(request: AppOpenRequest, end: (String) -> Unit): AppSessionRunner {
            launched += request
            gate?.await()
            failure?.let { throw it }
            return Runner(request.appId).also {
                runners += it
                ends += end
                endWhileStarting?.let(end)
            }
        }
    }

    private val launcher = Launcher()
    private val closed = mutableListOf<Pair<String, String>>()
    private var clock = 1_000_000L

    private fun TestScope.sessions(limit: Int = 3) =
        AppSessions(launcher, limit, backgroundScope, { id, reason -> closed += id to reason }, now = { clock })

    private fun id(answer: Map<String, Any?>) = answer["sessionId"] as? String

    private fun code(answer: Map<String, Any?>) = (answer["error"] as? Map<*, *>)?.get("code") as? String

    /** An attach that is still waiting once everything else ran. */
    private fun TestScope.waitingAttach(sessions: AppSessions, sessionId: String, viewId: String): Deferred<Boolean> {
        val attach = backgroundScope.async { sessions.attach(sessionId, viewId) }
        runCurrent()
        assertFalse(attach.isCompleted, "answered before its surface had the view id")
        return attach
    }

    @Test
    fun openingARunningAppAnswersItsSessionAndANewSessionGetsANewId() = runTest {
        val sessions = sessions()
        val first = sessions.open(AppOpenRequest("a1"))
        val again = sessions.open(AppOpenRequest("a1", route = "/other"))
        assertNotNull(id(first))
        assertEquals(id(first), id(again))
        assertEquals("embedded", first["presentation"])
        assertEquals(1, launcher.launched.size)
        sessions.close(id(first)!!)
        assertTrue(launcher.runners[0].stopped)
        // The UI closed it: nothing goes back.
        assertTrue(closed.isEmpty())
        val reopened = sessions.open(AppOpenRequest("a1"))
        assertNotEquals(id(first), id(reopened))
        // Closing an ended session changes nothing.
        sessions.close(id(first)!!)
        assertFalse(launcher.runners[1].stopped)
    }

    @Test
    fun opensOfOneAppWhileItStartsShareTheStart() = runTest {
        val sessions = sessions()
        launcher.gate = CompletableDeferred()
        val first = backgroundScope.async { sessions.open(AppOpenRequest("a1")) }
        runCurrent()
        val second = backgroundScope.async { sessions.open(AppOpenRequest("a1")) }
        runCurrent()
        assertFalse(second.isCompleted)
        launcher.gate!!.complete(Unit)
        val (a, b) = first.await() to second.await()
        assertNotNull(id(a))
        assertEquals(id(a), id(b))
        assertEquals(1, launcher.launched.size)
    }

    @Test
    fun anOpenThatFailedAnswersItsCodeAndStartsNothing() = runTest {
        val sessions = sessions()
        launcher.failure = AppOpenFailure(AppOpenFailure.UNTRUSTED_PACKAGE, "revoked: k1")
        assertEquals("untrusted_package", code(sessions.open(AppOpenRequest("a1"))))
        assertTrue(sessions.sessionIds.isEmpty())
        // Desk widgets run from a later version.
        assertEquals("unsupported_runtime", code(sessions.open(AppOpenRequest("a1", surface = "widget:w1"))))
        assertEquals(1, launcher.launched.size)
    }

    @Test
    fun anAttachBeforeItsSurfaceHasItsViewIdWaitsForIt() = runTest {
        val sessions = sessions()
        val sessionId = id(sessions.open(AppOpenRequest("a1")))!!
        val attached = waitingAttach(sessions, sessionId, "v1")
        val slot = Slot()
        sessions.register(slot, "v1")
        assertTrue(attached.await())
        assertSame(slot, launcher.runners[0].shownIn)
        // Another surface takes it over at once.
        val other = Slot()
        sessions.register(other, "v2")
        assertTrue(sessions.attach(sessionId, "v2"))
        assertSame(other, launcher.runners[0].shownIn)
        assertFalse(sessions.attach("gone", "v2"))
    }

    @Test
    fun anAttachWaitingForASessionThatEndsAnswersFalse() = runTest {
        val sessions = sessions()
        val sessionId = id(sessions.open(AppOpenRequest("a1")))!!
        val attached = waitingAttach(sessions, sessionId, "v1")
        launcher.ends[0](AppSessions.Reason.CRASHED)
        assertFalse(attached.await())
        assertEquals(listOf(sessionId to "crashed"), closed)
    }

    @Test
    fun stoppingEndsEverySessionAndAnOpenFinishedAfterwardsRunsNothing() = runTest {
        val sessions = sessions()
        val running = id(sessions.open(AppOpenRequest("a1")))!!
        launcher.gate = CompletableDeferred()
        val late = backgroundScope.async { sessions.open(AppOpenRequest("a2")) }
        runCurrent()
        val waiting = waitingAttach(sessions, running, "v1")
        sessions.endAll(AppSessions.Reason.SIGNED_OUT)
        assertEquals(listOf("signed_out"), closed.map { it.second })
        assertFalse(waiting.await())
        // The start under way is cancelled: it goes no further, and its caller hears why.
        assertEquals("package_unavailable", code(late.await()))
        assertEquals(1, launcher.runners.size)
        assertTrue(launcher.runners.all { it.stopped })
        assertNull(id(sessions.open(AppOpenRequest("a3"))))
        assertEquals(2, launcher.launched.size)
    }

    /** The engine stops while a launch that ignores cancellation finishes: its runner is stopped, not kept. */
    @Test
    fun aRunnerThatStartsAfterTheEngineStoppedIsStopped() = runTest {
        val stubborn =
            object : AppSessionLauncher {
                val gate = CompletableDeferred<Unit>()
                val runner = Runner("a1")

                override suspend fun launch(request: AppOpenRequest, end: (String) -> Unit): AppSessionRunner {
                    kotlinx.coroutines.withContext(kotlinx.coroutines.NonCancellable) { gate.await() }
                    return runner
                }
            }
        val sessions = AppSessions(stubborn, 3, backgroundScope, { id, reason -> closed += id to reason }, now = { clock })
        val opened = backgroundScope.async { sessions.open(AppOpenRequest("a1")) }
        runCurrent()
        sessions.endAll(AppSessions.Reason.SIGNED_OUT)
        stubborn.gate.complete(Unit)
        assertEquals("package_unavailable", code(opened.await()))
        runCurrent()
        assertTrue(stubborn.runner.stopped)
        assertTrue(sessions.sessionIds.isEmpty())
    }

    @Test
    fun atTheLimitTheSessionShownLeastRecentlyEnds() = runTest {
        val sessions = sessions(limit = 2)
        val a = id(sessions.open(AppOpenRequest("a1")))!!
        val b = id(sessions.open(AppOpenRequest("a2")))!!
        // a1 is on screen, so a2 goes first.
        sessions.register(Slot(), "v1")
        sessions.attach(a, "v1")
        assertNotNull(id(sessions.open(AppOpenRequest("a3"))))
        assertEquals(listOf(b to "evicted"), closed)
        assertFalse(launcher.runners[0].stopped)
        assertTrue(launcher.runners[1].stopped)
    }

    @Test
    fun aSessionOffScreenForTheBackgroundMinutesEnds() = runTest {
        val sessions = sessions()
        sessions.setBackgroundMinutes(1)
        val a = id(sessions.open(AppOpenRequest("a1")))!!
        sessions.register(Slot(), "v1")
        sessions.attach(a, "v1")
        assertEquals(true, launcher.runners[0].visibility.last())
        sessions.setAppActive(false)
        assertEquals(false, launcher.runners[0].visibility.last())
        clock += 59_000
        sessions.refreshVisibility()
        assertTrue(closed.isEmpty())
        clock += 2_000
        sessions.refreshVisibility()
        assertEquals(listOf("closed"), closed.map { it.second })
        assertTrue(launcher.runners[0].stopped)
    }

    /** Back from the background past the deadline, a session ends before it is shown again: the process may not have run meanwhile. */
    @Test
    fun aSessionBackFromTheBackgroundAfterTheBackgroundMinutesEndsFirst() = runTest {
        val sessions = sessions()
        sessions.setBackgroundMinutes(1)
        val a = id(sessions.open(AppOpenRequest("a1")))!!
        sessions.register(Slot(), "v1")
        sessions.attach(a, "v1")
        val runner = launcher.runners[0]
        sessions.setAppActive(false)
        clock += 50_000
        sessions.setAppActive(true)
        assertTrue(closed.isEmpty())
        assertEquals(true, runner.visibility.last())
        sessions.setAppActive(false)
        clock += 120_000
        sessions.setAppActive(true)
        assertEquals(listOf("closed"), closed.map { it.second })
        assertTrue(runner.stopped)
        // It was never told it is visible again.
        assertEquals(false, runner.visibility.last())
    }

    /** Sessions that waited past the background minutes together all end before any is told it is visible again. */
    @Test
    fun sessionsOverdueTogetherAllEndBeforeAnyIsShownAgain() = runTest {
        val sessions = sessions()
        sessions.setBackgroundMinutes(1)
        val a = id(sessions.open(AppOpenRequest("a1")))!!
        val b = id(sessions.open(AppOpenRequest("b1")))!!
        sessions.register(Slot(), "v1")
        sessions.attach(a, "v1")
        sessions.attach(b, "v1")
        // Both on screen when the app left the foreground: whichever ends first, the other was shown.
        for (runner in launcher.runners) runner.isOnScreen = true
        sessions.refreshVisibility()
        sessions.setAppActive(false)
        clock += 120_000
        val before = launcher.runners.map { it.visibility.size }
        sessions.setAppActive(true)
        assertEquals(listOf("closed", "closed"), closed.map { it.second })
        for ((runner, seen) in launcher.runners.zip(before)) {
            assertTrue(runner.stopped)
            assertFalse(true in runner.visibility.drop(seen), "${runner.appId} was told it is visible before it ended")
        }
    }

    /** A poll reads what is on screen before it ends overdue sessions: one the user went back to inside the UI survives. */
    @Test
    fun aSessionBackOnScreenInsideTheUiBeforeItsDeadlineSurvivesThePoll() = runTest {
        val sessions = sessions()
        sessions.setBackgroundMinutes(5)
        val a = id(sessions.open(AppOpenRequest("a1")))!!
        sessions.register(Slot(), "v1")
        sessions.attach(a, "v1")
        val runner = launcher.runners[0]
        // The user leaves the Apps section: the next poll sees it hidden.
        runner.isOnScreen = false
        sessions.refreshVisibility()
        // Back at 4:45, which the UI does not report; the poll comes at the deadline.
        clock += 285_000
        runner.isOnScreen = true
        clock += 15_000
        sessions.refreshVisibility()
        assertTrue(closed.isEmpty())
        assertEquals(true, runner.visibility.last())
        // Hidden again past the deadline, it ends at the next poll.
        runner.isOnScreen = false
        sessions.refreshVisibility()
        clock += 301_000
        sessions.refreshVisibility()
        assertEquals(listOf("closed"), closed.map { it.second })
        assertTrue(runner.stopped)
    }

    /** A runner that ended before its start finished (its page crashed) never becomes a session: the open fails and it stops. */
    @Test
    fun aRunnerThatEndedWhileItStartedIsStoppedAndItsOpenFails() = runTest {
        val sessions = sessions()
        launcher.endWhileStarting = AppSessions.Reason.CRASHED
        assertEquals("package_unavailable", code(sessions.open(AppOpenRequest("a1"))))
        assertTrue(launcher.runners[0].stopped)
        assertTrue(sessions.sessionIds.isEmpty())
        // The UI never had its id: nothing goes back.
        assertTrue(closed.isEmpty())
        launcher.endWhileStarting = null
        assertNotNull(id(sessions.open(AppOpenRequest("a1"))))
        assertFalse(launcher.runners[1].stopped)
    }

    @Test
    fun aSurfaceWhoseViewIdChangedNoLongerAnswersToTheOldOne() = runTest {
        val sessions = sessions()
        val a = id(sessions.open(AppOpenRequest("a1")))!!
        val slot = Slot()
        sessions.register(slot, "v1")
        sessions.register(slot, "v2")
        val old = waitingAttach(sessions, a, "v1")
        assertTrue(sessions.attach(a, "v2"))
        sessions.end(a, null)
        assertFalse(old.await())
    }

    @Test
    fun everySessionGetsTheHostsTheme() = runTest {
        val sessions = sessions()
        sessions.setTheme("dark")
        sessions.open(AppOpenRequest("a1"))
        sessions.setTheme("light")
        assertEquals(listOf<Any>("dark", "light"), launcher.runners[0].themes)
    }

    @Test
    fun readsWhatTheUiSendsAndRefusesWhatItCouldNot() {
        assertEquals(AppOpenRequest("a1", route = "/x"), AppOpenRequest.read(mapOf("appId" to "a1", "route" to "/x")))
        assertEquals(
            AppOpenRequest("a1", slug = "notes", name = "Notes", runtime = "web"),
            AppOpenRequest.read(
                mapOf("appId" to "a1", "slug" to "notes", "name" to "Notes", "runtime" to "web", "surface" to "app", "route" to "")
            ),
        )
        for (input in
            listOf(
                emptyMap(),
                mapOf("appId" to "../a"),
                mapOf("appId" to "a1", "route" to 3),
                mapOf("appId" to "a1", "slug" to "s".repeat(192)),
                mapOf("appId" to "a1", "route" to "é".repeat(2049)),
            )) {
            assertNull(AppOpenRequest.read(input), "$input")
        }
    }

    /** Every failure answers with a code of the contract's table, never another one. */
    @Test
    fun namesWhyAnAppDidNotOpenWithTheContractsCodesOnly() {
        fun app(runtime: String?, deployment: String? = "d1", archived: Boolean = false) =
            AppDescription("a1", "a", "A", runtime, 1, deployment, emptyMap(), false, archived)

        fun code(app: AppDescription) =
            try {
                AppOpenFailure.runtime(app)
                null
            } catch (failure: AppOpenFailure) {
                failure.code
            }

        assertNull(code(app("native")))
        assertNull(code(app("web")))
        assertEquals("not_deployed", code(app(null)))
        assertEquals("not_deployed", code(app("native", deployment = null)))
        assertEquals("not_deployed", code(app("native", archived = true)))
        assertEquals("unsupported_runtime", code(app("flutter")))
        val contract =
            setOf(
                "not_found",
                "not_deployed",
                "unsupported_runtime",
                "package_unavailable",
                "untrusted_package",
                "incompatible_package",
                "too_many",
            )
        for ((error, expected) in
            listOf(
                PlatformException("not_found", message = "no") to "not_found",
                PlatformException("permission_denied", message = "no") to "not_found",
                PlatformException("unauthenticated", message = "no") to "package_unavailable",
                PlatformException("internal", "APP_PACKAGE_UNAVAILABLE", "no") to "package_unavailable",
                PlatformException("resource_exhausted", message = "no") to "package_unavailable",
                IOException("offline") to "package_unavailable",
            )) {
            val code = AppOpenFailure.describing(error).code
            assertEquals(expected, code, "$error")
            assertTrue(code in contract)
        }
        // NSH's words (0.10.1).
        for (message in
            listOf(
                "package `dev.hatch.app.x` build 2 is older than build 3",
                "needs NSH 0.11.0 or newer; the host runs 0.10.1",
                "bytecode version 9, which this runtime does not support (a newer runtime does)",
            )) {
            assertEquals("incompatible_package", AppOpenFailure.refused(message).code, message)
        }
        for (message in listOf("Invalid signature: x", "revoked: k1", "signed by `k2`, which is not trusted", "bad magic")) {
            assertEquals("untrusted_package", AppOpenFailure.refused(message).code, message)
        }
    }
}
