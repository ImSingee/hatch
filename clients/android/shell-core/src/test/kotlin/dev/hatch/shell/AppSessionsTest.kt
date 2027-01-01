package dev.hatch.shell

import dev.hatch.app.core.AppDescription
import dev.hatch.app.core.OpenAppResult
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
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Runnable
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest

/** `apps.open`, `apps.attach`, `apps.close` and `apps.closed` against played runners (`docs/platform-ui-host.md`, "App sessions"). */
class AppSessionsTest {
    class Runner(val appId: String) : AppSessionRunner {
        var stopped = false
        val themes = mutableListOf<NativeTheme>()
        val visibility = mutableListOf<Boolean>()
        override var isOnScreen = false
        override var isPicking = false
        var shownIn: Slot? = null
        override var runningPackage: RunningPackage? = null

        override fun stop() {
            stopped = true
        }

        var userClosed = false
        override val userCloses = { userClosed = true }

        override fun theme(theme: NativeTheme) {
            themes += theme
        }

        override fun visibilityChanged(visible: Boolean) {
            visibility += visible
        }

        val units = mutableListOf<WidgetUnits>()
        val refreshes = mutableListOf<String>()

        override fun widgetUnits(units: WidgetUnits) {
            this.units += units
        }

        override fun widgetRefresh(requestId: String) {
            refreshes += requestId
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
        val pages = mutableListOf<String>()
        val runners = mutableListOf<Runner>()
        val events = mutableListOf<AppSessionEvents>()
        val ends: List<(String) -> Unit>
            get() = events.map { it.end }
        var failure: AppOpenFailure? = null

        /** The runner ends with this reason before its launch returns (its page crashed as it loaded). */
        var endWhileStarting: String? = null

        /** The App opens another before its launch returns; what it heard. */
        var movesOnAsItStarts = false
        val movedOn = mutableListOf<OpenAppResult>()

        /** The package a native App's runner runs. */
        var runningPackage: RunningPackage? = null

        /** Holds every launch until it completes. */
        var gate: CompletableDeferred<Unit>? = null

        override suspend fun launch(request: AppOpenRequest, events: AppSessionEvents): AppSessionRunner {
            launched += request
            return run(request.appId, events)
        }

        override suspend fun launchPage(path: String, events: AppSessionEvents): AppSessionRunner {
            pages += path
            return run(path, events)
        }

        private suspend fun run(name: String, events: AppSessionEvents): AppSessionRunner {
            // Read before it waits, as a package that opened before a revocation came.
            val running = runningPackage
            gate?.await()
            failure?.let { throw it }
            return Runner(name).also {
                it.runningPackage = running
                runners += it
                this.events += events
                endWhileStarting?.let(events.end)
                if (movesOnAsItStarts) movedOn += events.navigate("notes", "")
            }
        }
    }

    private val launcher = Launcher()
    private val closed = mutableListOf<Pair<String, String>>()
    private val sent = mutableListOf<Pair<String, Map<String, Any?>>>()
    private var clock = 1_000_000L

    private fun TestScope.sessions(limit: Int = 3, stays: Boolean = false, leaves: (String, String) -> Boolean = { _, _ -> false }) =
        AppSessions(launcher, limit, backgroundScope, { id, reason -> closed += id to reason }, { event, data -> sent += event to data }, now = { clock }, stays = stays, leaves = leaves)

    private fun id(answer: Map<String, Any?>) = answer["sessionId"] as? String

    private fun code(answer: Map<String, Any?>) = (answer["error"] as? Map<*, *>)?.get("code") as? String

    /**
     * An App that others reach is held: it neither gives its place to another
     * App nor ends after the background minutes, which begin as it is let go.
     */
    @Test
    fun aHeldAppStaysOffScreenUntilItIsLetGo() = runTest {
        val sessions = sessions(limit = 1)
        val served = id(sessions.open(AppOpenRequest("served")))!!
        val hold = launcher.events.single().hold
        assertEquals(served, launcher.events.single().session)
        assertTrue(hold.may() && hold.hold(true))
        clock += 24 * 60 * 60_000L
        advanceTimeBy(24 * 60 * 60_000L)
        sessions.open(AppOpenRequest("other"))
        assertFalse(launcher.runners[0].stopped, "it gave its place away, or its minutes ran out")
        assertTrue(hold.hold(false))
        sessions.open(AppOpenRequest("third"))
        assertEquals(served to "evicted", closed.first())
        assertFalse(hold.hold(true), "it ended")
        val widget = sessions.open(widget("served", "p1"))
        assertNotNull(id(widget))
        assertFalse(launcher.events.last().hold.may(), "a Desk widget has no server")
    }

    /**
     * A release key revoked while its App runs ends that App, and only it:
     * not the one whose package still passes, nor a web App, which has none.
     */
    @Test
    fun aRevokedPackageEndsTheSessionsThatRunIt() = runTest {
        val sessions = sessions()
        val revoked = id(sessions.open(AppOpenRequest("a1")))
        sessions.open(AppOpenRequest("a2"))
        sessions.open(AppOpenRequest("web"))
        launcher.runners[0].runningPackage = RunningPackage("a1", 1, "s1")
        launcher.runners[1].runningPackage = RunningPackage("a2", 4, "s2")
        val asked = mutableListOf<String>()
        sessions.endRevoked {
            asked += it.appId
            it.appId == "a1"
        }
        assertEquals(listOf("a1", "a2"), asked)
        assertEquals(listOf(revoked to "closed"), closed.map { it.first to it.second })
        assertEquals(listOf(true, false, false), launcher.runners.map { it.stopped })
    }

    /** A revocation that comes while an App opens finds no session to end: the open itself fails. */
    @Test
    fun aPackageRevokedWhileItOpensNeverBecomesASession() = runTest {
        val sessions = sessions()
        for ((appId, refused) in listOf("a1" to true, "a2" to false)) {
            launcher.gate = CompletableDeferred()
            launcher.runningPackage = RunningPackage(appId, 1, "s1")
            val opening = async { sessions.open(AppOpenRequest(appId)) }
            runCurrent()
            sessions.endRevoked { refused }
            launcher.gate!!.complete(Unit)
            assertEquals(if (refused) AppOpenFailure.PACKAGE_UNAVAILABLE else null, code(opening.await()))
            assertEquals(refused, launcher.runners.last().stopped)
        }
    }

    /** What an App may start only while the user sees it, by the same rule as to open another. */
    @Test
    fun anAppIsInFrontWhileTheUserSeesIt() = runTest {
        val sessions = sessions()
        sessions.open(AppOpenRequest("a1"))
        sessions.open(widget("a1", "p1"))
        val (app, placed) = launcher.events
        assertTrue(app.inFront(), "they just opened it")
        assertFalse(placed.inFront())
        launcher.runners[0].isOnScreen = true
        assertTrue(app.inFront())
        sessions.setAppActive(false)
        assertFalse(app.inFront())
        // Past its background minutes it ends as it asks.
        sessions.setBackgroundMinutes(1)
        clock += 120_000
        assertEquals(OpenAppResult.Unavailable, app.navigate("notes", ""))
        assertTrue(launcher.runners[0].stopped)
        assertFalse(app.inFront())
    }

    /** Only that ends what the App plays. */
    @Test
    fun onlyACloseByTheUserIsTheirs() = runTest {
        val sessions = sessions(limit = 1)
        sessions.open(AppOpenRequest("a1"))
        sessions.close(id(sessions.open(AppOpenRequest("a2")))!!)
        sessions.close(id(sessions.open(AppOpenRequest("a2")))!!, byUser = true)
        assertEquals(listOf(true, true, true), launcher.runners.map { it.stopped })
        assertEquals(listOf(false, false, true), launcher.runners.map { it.userClosed })
    }

    /** Closed to start again, an App plays on: until it runs again, the user may still close it. */
    @Test
    fun theUserClosesAnAppThatIsAboutToStartAgain() = runTest {
        val sessions = sessions()
        val first = id(sessions.open(AppOpenRequest("a1")))!!
        sessions.close(first)
        sessions.close(first, byUser = true)
        assertEquals(listOf(true), launcher.runners.map { it.userClosed })

        val second = id(sessions.open(AppOpenRequest("a1")))!!
        sessions.close(second)
        sessions.open(AppOpenRequest("a1"))
        sessions.close(second, byUser = true)
        assertEquals(listOf(true, false, false), launcher.runners.map { it.userClosed }, "it runs again")
    }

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

    /** Only one engine of an App runs: a background task goes to the open one. */
    @Test
    fun whatRunsAnApp() = runTest {
        val sessions = sessions()
        assertEquals(AppEngine.None, sessions.engine("a1"))
        launcher.gate = CompletableDeferred()
        // Its caller hears of its end after whoever else waits for it.
        val late =
            object : CoroutineDispatcher() {
                override fun dispatch(context: CoroutineContext, block: Runnable) {
                    backgroundScope.launch { delay(100).also { block.run() } }
                }
            }
        val open = backgroundScope.async(late) { sessions.open(AppOpenRequest("a1")) }
        advanceTimeBy(101)
        assertEquals(AppEngine.Starting, sessions.engine("a1"))
        // Whoever waits for the App may give up before it runs, and the App goes on.
        val impatient = backgroundScope.async { sessions.started("a1") }
        val patient = backgroundScope.async { sessions.started("a1").let { sessions.engine("a1") } }
        runCurrent()
        impatient.cancel()
        runCurrent()
        assertEquals(AppEngine.Starting, sessions.engine("a1"))
        launcher.gate!!.complete(Unit)
        val found = patient.await()
        assertEquals(AppEngine.Open(launcher.runners[0]), found)
        open.await()
        assertEquals(AppEngine.Open(launcher.runners[0]), sessions.engine("a1"))
        // A Desk widget's engine is not the App's.
        assertNotNull(id(sessions.open(widget("a2", "p1"))))
        assertEquals(AppEngine.None, sessions.engine("a2"))
        // Its background minutes passed while nothing looked: it is not open any more.
        clock += 24 * 3_600_000
        assertEquals(AppEngine.None, sessions.engine("a1"))
        assertTrue(launcher.runners[0].stopped)
    }

    @Test
    fun anOpenThatFailedAnswersItsCodeAndStartsNothing() = runTest {
        val sessions = sessions()
        launcher.failure = AppOpenFailure(AppOpenFailure.UNTRUSTED_PACKAGE, "revoked: k1")
        assertEquals("untrusted_package", code(sessions.open(AppOpenRequest("a1"))))
        assertTrue(sessions.sessionIds.isEmpty())
        // A surface the contract does not name.
        assertEquals("unsupported_runtime", code(sessions.open(AppOpenRequest("a1", surface = "glance"))))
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

                override suspend fun launch(request: AppOpenRequest, events: AppSessionEvents): AppSessionRunner {
                    kotlinx.coroutines.withContext(kotlinx.coroutines.NonCancellable) { gate.await() }
                    return runner
                }

                override suspend fun launchPage(path: String, events: AppSessionEvents): AppSessionRunner = runner
            }
        val sessions = AppSessions(stubborn, 3, backgroundScope, { id, reason -> closed += id to reason }, { _, _ -> }, now = { clock })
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

    /** A foldable opened into a tablet runs the tablet's Apps at once; folding it back ends none of them. */
    @Test
    fun aRaisedLimitTakesMoreAppsAtOnce() = runTest {
        val sessions = sessions(limit = 2)
        sessions.open(AppOpenRequest("a1"))
        sessions.open(AppOpenRequest("a2"))
        sessions.raiseLimit(3)
        assertNotNull(id(sessions.open(AppOpenRequest("a3"))))
        sessions.raiseLimit(2)
        assertEquals(3, sessions.sessionIds.size)
        assertTrue(closed.isEmpty(), "$closed")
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

    /** The app made for one App: it is the App, whatever the user's background minutes, and what it opens leaves for Hatch. */
    @Test
    fun theOneAppOfItsAppStaysAndOpensNoOtherHere() = runTest {
        val asked = mutableListOf<String>()
        val sessions = sessions(stays = true) { slug, route -> (slug == "notes").also { asked += "$slug $route" } }
        sessions.setBackgroundMinutes(1)
        val a = id(sessions.open(AppOpenRequest("a1")))!!
        sessions.register(Slot(), "v1")
        sessions.attach(a, "v1")
        assertEquals(OpenAppResult.Opened, launcher.events[0].navigate("notes", "/n/1"))
        assertTrue(sent.isEmpty())
        assertEquals(OpenAppResult.Opened, launcher.events[0].navigate("todo", "/x"))
        assertEquals(1, sent.size)
        sessions.setAppActive(false)
        // Nothing leaves this app for one the user does not see.
        assertEquals(OpenAppResult.NotInFront, launcher.events[0].navigate("notes", ""))
        assertEquals(listOf("notes /n/1", "todo /x"), asked)
        clock += 60 * 60_000
        sessions.refreshVisibility()
        sessions.setAppActive(true)
        assertTrue(closed.isEmpty())
        assertFalse(launcher.runners[0].stopped)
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

    /** Going back to an App inside the UI tells the host nothing. */
    @Test
    fun aPageEndsNotTheAppTheUserCameFrom() = runTest {
        val sessions = sessions(limit = 2)
        val seen = id(sessions.open(AppOpenRequest("a1")))!!
        val other = id(sessions.open(AppOpenRequest("a2")))!!
        launcher.runners[0].isOnScreen = true
        val page = id(sessions.openPage("/settings"))!!
        assertEquals(listOf(other to "evicted"), closed)
        assertEquals(setOf(seen, page), sessions.sessionIds)
    }

    /** The system's picker is an app of its own: the page that waits for its files is not left in the background. */
    @Test
    fun aPageWhosePickerIsOpenCountsAsShown() = runTest {
        val sessions = sessions()
        sessions.setBackgroundMinutes(1)
        val page = id(sessions.openPage("/settings"))!!
        val app = id(sessions.open(AppOpenRequest("a1")))!!
        val (picking, other) = launcher.runners
        picking.isOnScreen = true
        sessions.refreshVisibility()
        picking.isPicking = true
        sessions.setAppActive(false)
        clock += 120_000
        sessions.refreshVisibility()
        assertEquals(listOf(app to "closed"), closed)
        assertTrue(other.stopped)
        picking.isPicking = false
        sessions.setAppActive(true)
        assertEquals(setOf(page), sessions.sessionIds)
        assertEquals(true, picking.visibility.last())
        // Left for good, it waits its minutes as any other.
        sessions.setAppActive(false)
        clock += 61_000
        sessions.refreshVisibility()
        assertTrue(picking.stopped)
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

    private fun widget(appId: String, placement: String, w: Int = 4, h: Int = 3) =
        AppOpenRequest(appId, appId, appId, "native", "widget:counter", widget = WidgetOpen("counter", placement, WidgetUnits.of(w, h)!!))

    /**
     * Desk widgets: one session per placement, counted apart from the
     * App sessions, so they never evict an App or end in the background; at
     * [AppSessions.WIDGET_LIMIT] a further widget answers `too_many`.
     */
    @Test
    fun widgetsRunPerPlacementApartFromTheAppLimit() = runTest {
        val sessions = sessions(limit = 1)
        val app = id(sessions.open(AppOpenRequest("a1")))!!
        val p1 = id(sessions.open(widget("a1", "p1")))!!
        val p2 = id(sessions.open(widget("a1", "p2")))!!
        assertEquals(p1, id(sessions.open(widget("a1", "p1"))))
        assertEquals(3, setOf(app, p1, p2).size)
        assertTrue(closed.isEmpty())
        sessions.setBackgroundMinutes(1)
        sessions.setAppActive(false)
        clock += 120_000
        sessions.refreshVisibility()
        assertEquals(listOf(app), closed.map { it.first })
        assertFalse(launcher.runners[1].stopped)
        for (index in 3..AppSessions.WIDGET_LIMIT) assertNotNull(id(sessions.open(widget("a1", "p$index"))))
        assertEquals("too_many", code(sessions.open(widget("a1", "p99"))))
        sessions.close(p2)
        assertNotNull(id(sessions.open(widget("a1", "p99"))))
        // A sign-out ends widgets too.
        sessions.endAll(AppSessions.Reason.SIGNED_OUT)
        assertTrue(launcher.runners.all { it.stopped })
    }

    /** A Desk that opens more widgets at once than run gets `too_many` for the extra ones only, while the others still start. */
    @Test
    fun widgetsOpenedTogetherPastTheLimitRefuseOnlyTheExtraOnes() = runTest {
        val sessions = sessions()
        launcher.gate = CompletableDeferred()
        val opens = (0..AppSessions.WIDGET_LIMIT).map { index -> backgroundScope.async { sessions.open(widget("a1", "p$index")) } }
        runCurrent()
        launcher.gate!!.complete(Unit)
        val answers = opens.map { it.await() }
        assertEquals(1, answers.count { code(it) == "too_many" })
        assertEquals(AppSessions.WIDGET_LIMIT, answers.mapNotNull(::id).size)
    }

    /** The UI's posts reach only the widget session they name, and the widget's reports go back as `widgets.*` events with its session id. */
    @Test
    fun widgetPostsAndReportsGoToTheirSession() = runTest {
        val sessions = sessions()
        val app = id(sessions.open(AppOpenRequest("a1")))!!
        val w = id(sessions.open(widget("a1", "p1")))!!
        sessions.widgetUnits(w, WidgetUnits.of(8, 2)!!)
        sessions.widgetUnits(app, WidgetUnits.of(8, 2)!!)
        sessions.widgetRefresh(w, "r1")
        sessions.widgetRefresh("gone", "r2")
        assertEquals(listOf(WidgetUnits.of(8, 2)), launcher.runners[1].units)
        assertEquals(listOf("r1"), launcher.runners[1].refreshes)
        assertTrue(launcher.runners[0].units.isEmpty())
        val events = launcher.events[1]
        events.widget(WidgetReport.Started)
        events.widget(WidgetReport.Refreshable(true))
        events.widget(WidgetReport.Refreshed("r1", false))
        assertEquals(OpenAppResult.Opened, launcher.events[0].navigate("notes", "/n/1"))
        assertEquals(
            listOf("hatch.host.widgets.started", "hatch.host.widgets.refreshable", "hatch.host.widgets.refreshed", "hatch.host.apps.navigate"),
            sent.map { it.first },
        )
        assertEquals(true, sent[1].second["supported"])
        assertEquals(mapOf("sessionId" to w, "requestId" to "r1", "ok" to false), sent[2].second)
        assertEquals(mapOf("sessionId" to app, "slug" to "notes", "route" to "/n/1"), sent[3].second)
        // An ended session reports nothing more.
        sessions.close(app)
        assertEquals(OpenAppResult.Unavailable, launcher.events[0].navigate("notes", ""))
        sessions.close(w)
        events.widget(WidgetReport.Started)
        assertEquals(4, sent.size)
    }

    /** An App may move on as it opens, before it shows. Once the user saw it, only while they see it: the UI hides a surface without a word. */
    @Test
    fun anAppOffScreenOpensNoOther() = runTest {
        val sessions = sessions()
        launcher.movesOnAsItStarts = true
        val app = id(sessions.open(AppOpenRequest("a1")))!!
        assertEquals(listOf(OpenAppResult.Opened), launcher.movedOn)
        val navigate = { launcher.events[0].navigate("notes", "") }
        assertEquals(OpenAppResult.Opened, navigate())
        assertEquals(listOf<Any?>(app, app), sent.map { it.second["sessionId"] })
        for ((onScreen, result) in listOf(true to OpenAppResult.Opened, false to OpenAppResult.NotInFront, true to OpenAppResult.Opened)) {
            launcher.runners[0].isOnScreen = onScreen
            assertEquals(result, navigate())
        }
        sessions.setAppActive(false)
        assertEquals(OpenAppResult.NotInFront, navigate())
        assertEquals(4, sent.size)
    }

    /** A widget is on the Desk or nowhere: it never moves on as it starts. */
    @Test
    fun aWidgetOpensAnAppOnlyOnScreen() = runTest {
        val sessions = sessions()
        launcher.movesOnAsItStarts = true
        sessions.open(widget("a1", "p1"))
        assertEquals(listOf(OpenAppResult.NotInFront), launcher.movedOn)
        assertEquals(OpenAppResult.NotInFront, launcher.events[0].navigate("notes", ""))
        launcher.runners[0].isOnScreen = true
        assertEquals(OpenAppResult.Opened, launcher.events[0].navigate("notes", ""))
        assertEquals(1, sent.size)
    }

    @Test
    fun readsWhatTheUiSendsAndRefusesWhatItCouldNot() {
        assertEquals(
            WidgetOpen("counter", "01maa9", WidgetUnits.of(4, 3)!!),
            AppOpenRequest.read(
                mapOf("appId" to "a1", "surface" to "widget:counter", "route" to "", "widget" to mapOf("instanceId" to "01maa9", "units" to mapOf("w" to 4.0, "h" to 3L)))
            )?.widget,
        )
        assertEquals(AppOpenRequest("a1", route = "/x"), AppOpenRequest.read(mapOf("appId" to "a1", "surface" to "app", "route" to "/x")))
        assertEquals(
            AppOpenRequest("a1", slug = "notes", name = "Notes", runtime = "web"),
            AppOpenRequest.read(
                mapOf("appId" to "a1", "slug" to "notes", "name" to "Notes", "runtime" to "web", "surface" to "app", "route" to "")
            ),
        )
        for (input in
            listOf(
                emptyMap(),
                mapOf("appId" to "../a", "surface" to "app"),
                mapOf("appId" to "a1", "route" to "/x"),
                mapOf("appId" to "a1", "surface" to 1),
                mapOf("appId" to "a1", "surface" to "app", "route" to 3),
                mapOf("appId" to "a1", "surface" to "app", "slug" to "s".repeat(192)),
                mapOf("appId" to "a1", "surface" to "app", "route" to "é".repeat(2049)),
                mapOf("appId" to "a1", "surface" to "widget:counter"),
                mapOf("appId" to "a1", "surface" to "widget:../x", "widget" to mapOf("instanceId" to "p", "units" to mapOf("w" to 4, "h" to 3))),
                mapOf("appId" to "a1", "surface" to "widget:c", "widget" to mapOf("instanceId" to "../p", "units" to mapOf("w" to 4, "h" to 3))),
                mapOf("appId" to "a1", "surface" to "widget:c", "widget" to mapOf("instanceId" to "p", "units" to mapOf("w" to 13, "h" to 3))),
                mapOf("appId" to "a1", "surface" to "widget:c", "widget" to mapOf("instanceId" to "p", "units" to mapOf("w" to 4.5, "h" to 3))),
                mapOf("appId" to "a1", "surface" to "widget:c", "widget" to mapOf("instanceId" to "p", "units" to mapOf("w" to true, "h" to 3))),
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
        // NSH's words (0.12.0).
        for (message in
            listOf(
                "package `dev.hatch.app.x` build 2 is older than build 3",
                "needs NSH 0.13.0 or newer; the host runs 0.12.0",
                "bytecode version 9, which this runtime does not support (a newer runtime does)",
                "not a valid nsh package: format 3, this runtime reads 1 and 2",
                "not a valid nsh package: flags 0x2, this runtime knows 0x1",
            )) {
            assertEquals("incompatible_package", AppOpenFailure.refused(message).code, message)
        }
        for (message in listOf("Invalid signature: x", "revoked: k1", "signed by `k2`, which is not trusted", "bad magic")) {
            assertEquals("untrusted_package", AppOpenFailure.refused(message).code, message)
        }
    }
}
