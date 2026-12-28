package dev.hatch.app.core

import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executor
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class GlanceActionTest {
    private val widgetTap = GlanceActionRequest("app1", "water.add", GlanceActionSource.Widget("water"))
    private val activityTap = GlanceActionRequest("app1", "order.done", GlanceActionSource.Activity("01JDELIVERYACT0000000000CD"))

    /** Delivers a timeout on the timer's thread, so a test sees it as soon as it fires the timer. */
    private val here = Executor { it.run() }

    /** A timer that runs only when the test says so. */
    private class ManualTimer : TimeoutScheduler {
        val pending = mutableListOf<Pair<Long, Runnable>>()
        var cancelled = 0

        override fun schedule(delayMillis: Long, task: Runnable): () -> Unit {
            val entry = delayMillis to task
            pending.add(entry)
            return {
                if (pending.remove(entry)) cancelled += 1
            }
        }

        fun fire() = pending.toList().also { pending.clear() }.forEach { it.second.run() }
    }

    /** Engines that only record what they were started with and whether they stopped. */
    private class FakeLauncher(private val onStart: FakeLauncher.(HeadlessEngineSpec) -> Unit = {}) : HeadlessEngineLauncher {
        val specs = mutableListOf<HeadlessEngineSpec>()
        var failed: ((String, String) -> Unit)? = null
        var runApp: ((() -> Unit) -> Boolean)? = null
        var stops = 0

        override fun start(
            spec: HeadlessEngineSpec,
            runApp: (start: () -> Unit) -> Boolean,
            failed: (code: String, message: String) -> Unit,
        ): HeadlessEngine {
            specs.add(spec)
            this.runApp = runApp
            this.failed = failed
            onStart(spec)
            return HeadlessEngine { stops += 1 }
        }

        /** The App's `actionDone` call. */
        fun answer(args: Any?): Map<String, Any?> {
            val spec = specs.last()
            return spec.handlers.getValue(spec.doneName()).call(args)
        }

        fun requestId(): String {
            val action = specs.last().params["glanceAction"] as Map<*, *>
            return action["requestId"] as String
        }

        private fun HeadlessEngineSpec.doneName() = handlers.keys.single()
    }

    private fun run(
        launcher: HeadlessEngineLauncher,
        timer: TimeoutScheduler,
        request: GlanceActionRequest = widgetTap,
    ): MutableList<GlanceActionResult> {
        val results = mutableListOf<GlanceActionResult>()
        GlanceActionDispatcher(launcher, timer, timeoutMillis = 25_000, requestIds = { "req-1" }, timeoutDelivery = here).dispatch(request) { results.add(it) }
        return results
    }

    @Test
    fun theEngineLearnsAboutTheTapInItsParams() {
        val launcher = FakeLauncher()
        run(launcher, ManualTimer())
        val spec = launcher.specs.single()
        assertEquals("app1", spec.appId)
        assertEquals("widget", spec.capability)
        assertEquals(
            mapOf(
                "surface" to "glance-action",
                "glanceAction" to
                    mapOf(
                        "requestId" to "req-1",
                        "actionId" to "water.add",
                        "source" to mapOf("kind" to "widget", "widgetId" to "water"),
                    ),
            ),
            spec.params,
        )
        assertEquals(setOf("hatch.native.widget.actionDone"), spec.handlers.keys)

        val activity = FakeLauncher()
        run(activity, ManualTimer(), activityTap)
        val activitySpec = activity.specs.single()
        assertEquals("live-activity", activitySpec.capability)
        assertEquals(setOf("hatch.native.live-activity.actionDone"), activitySpec.handlers.keys)
        assertEquals(
            mapOf("kind" to "activity", "activityId" to "01JDELIVERYACT0000000000CD"),
            (activitySpec.params["glanceAction"] as Map<*, *>)["source"],
        )
    }

    /** The launcher learns when the tap ends at the latest, so its load waits on nothing past it. */
    @Test
    fun theEngineLearnsWhenTheTapEnds() {
        val launcher = FakeLauncher()
        val before = System.nanoTime()
        run(launcher, ManualTimer())
        val after = System.nanoTime()
        val deadline = assertNotNull(launcher.specs.single().deadlineNanos)
        assertTrue(deadline - before >= 25_000_000_000L, "the deadline is a whole timeout after the tap")
        assertTrue(deadline - after <= 25_000_000_000L, "the deadline is no later than a timeout after the tap")
    }

    /** The engine gets the base host calls and its one done call: no capability's calls. */
    @Test
    fun theEngineIsGrantedOnlyTheBaseCallsAndItsDoneCall() {
        val launcher = FakeLauncher()
        run(launcher, ManualTimer())
        val grant = Json.parse(launcher.specs.single().grant) as Map<*, *>
        assertEquals(setOf("host"), grant.keys)
        assertEquals(HostCalls.names + "hatch.native.widget.actionDone", grant["host"])
    }

    @Test
    fun theAppsAnswerEndsTheTapAndStopsTheEngine() {
        val timer = ManualTimer()
        val launcher = FakeLauncher()
        val results = run(launcher, timer)
        assertEquals(listOf(25_000L), timer.pending.map { it.first })
        assertEquals(mapOf("ok" to true), launcher.answer(mapOf("requestId" to launcher.requestId(), "ok" to true)))
        assertEquals(listOf<GlanceActionResult>(GlanceActionResult.Ok), results)
        assertEquals(1, launcher.stops)
        assertEquals(1, timer.cancelled)
        // A second answer changes nothing.
        launcher.answer(mapOf("requestId" to "req-1", "ok" to false))
        timer.fire()
        assertEquals(1, results.size)
        assertEquals(1, launcher.stops)
    }

    @Test
    fun theAppCanSayTheActionFailed() {
        val launcher = FakeLauncher()
        val results = run(launcher, ManualTimer(), activityTap)
        launcher.answer(mapOf("requestId" to "req-1", "ok" to false))
        val failed = assertIs<GlanceActionResult.Failed>(results.single())
        assertEquals(GlanceActionDispatcher.ACTION_FAILED, failed.code)
        assertEquals(1, launcher.stops)
    }

    @Test
    fun anAnswerForAnotherRequestIsRefusedAndIgnored() {
        val timer = ManualTimer()
        val launcher = FakeLauncher()
        val results = run(launcher, timer)
        assertEquals("not_found", launcher.answer(mapOf("requestId" to "req-2", "ok" to true))["code"])
        assertEquals("invalid_argument", launcher.answer(mapOf("ok" to true))["code"])
        assertEquals("invalid_argument", launcher.answer(null)["code"])
        assertEquals("invalid_argument", launcher.answer(mapOf("requestId" to "req-1", "ok" to "yes"))["code"])
        assertTrue(results.isEmpty())
        assertEquals(0, launcher.stops)
        timer.fire()
        assertEquals(listOf<GlanceActionResult>(GlanceActionResult.TimedOut), results)
        assertEquals(1, launcher.stops)
    }

    @Test
    fun anAppThatNeverAnswersTimesOut() {
        val timer = ManualTimer()
        val launcher = FakeLauncher()
        val results = run(launcher, timer)
        timer.fire()
        assertEquals(listOf<GlanceActionResult>(GlanceActionResult.TimedOut), results)
        assertEquals(1, launcher.stops)
        // An answer after the timeout is too late.
        launcher.answer(mapOf("requestId" to "req-1", "ok" to true))
        assertEquals(1, results.size)
        assertEquals(1, launcher.stops)
    }

    /** The launcher starts the App through the tap: a tap that timed out first never starts it. */
    @Test
    fun anAppWhoseTapTimedOutBeforeItRanNeverRuns() {
        val timer = ManualTimer()
        val launcher = FakeLauncher()
        val results = run(launcher, timer)
        timer.fire()
        assertEquals(listOf<GlanceActionResult>(GlanceActionResult.TimedOut), results)
        var ran = false
        assertEquals(false, launcher.runApp!! { ran = true })
        assertEquals(false, ran)
        assertEquals(1, launcher.stops)
    }

    /** A timeout while the App starts is reported only once its start returned, and the engine is stopped. */
    @Test
    fun aTimeoutWhileTheAppStartsWaitsForTheStart() {
        val timer = ManualTimer()
        val results = mutableListOf<GlanceActionResult>()
        var startReturned = false
        val launcher =
            FakeLauncher {
                val ran =
                    runApp!! {
                        timer.fire()
                        // Not heard yet, and the engine still runs.
                        assertTrue(results.isEmpty())
                        assertEquals(0, stops)
                        startReturned = true
                    }
                assertTrue(ran)
            }
        GlanceActionDispatcher(launcher, timer, timeoutMillis = 25_000, requestIds = { "req-1" }, timeoutDelivery = here).dispatch(widgetTap) {
            assertTrue(startReturned)
            results.add(it)
        }
        assertEquals(listOf<GlanceActionResult>(GlanceActionResult.TimedOut), results)
        assertEquals(1, launcher.stops)
    }

    /**
     * An engine handed over while its App starts, after the tap ended during
     * that start, is stopped only once the start returned.
     */
    @Test
    fun anEngineHandedOverWhileTheAppStartsIsStoppedAfterTheStart() {
        val timer = ManualTimer()
        val results = mutableListOf<GlanceActionResult>()
        val fired = CountDownLatch(1)
        val dispatched = CountDownLatch(1)
        var stopsDuringStart = -1
        lateinit var starter: Thread
        val launcher =
            FakeLauncher { _ ->
                val gate = runApp!!
                // The App starts on another thread, as on the main thread.
                starter =
                    thread {
                        gate {
                            timer.fire()
                            fired.countDown()
                            // The engine is handed over meanwhile.
                            assertTrue(dispatched.await(5, TimeUnit.SECONDS))
                            stopsDuringStart = stops
                        }
                    }
                // The handle is returned only once the tap timed out.
                assertTrue(fired.await(5, TimeUnit.SECONDS))
            }
        GlanceActionDispatcher(launcher, timer, timeoutMillis = 25_000, requestIds = { "req-1" }, timeoutDelivery = here).dispatch(widgetTap) {
            results.add(it)
        }
        dispatched.countDown()
        starter.join(5_000)
        assertEquals(0, stopsDuringStart)
        assertEquals(1, launcher.stops)
        assertEquals(listOf<GlanceActionResult>(GlanceActionResult.TimedOut), results)
    }

    /** The App can answer while its engine is still starting: the engine stops as soon as it is handed over. */
    @Test
    fun anAnswerBeforeTheEngineIsHandedOverStillStopsIt() {
        val timer = ManualTimer()
        val launcher = FakeLauncher { spec -> spec.handlers.values.single().call(mapOf("requestId" to "req-1", "ok" to true)) }
        val results = run(launcher, timer)
        assertEquals(listOf<GlanceActionResult>(GlanceActionResult.Ok), results)
        assertEquals(1, launcher.stops)
        assertTrue(timer.pending.isEmpty())
    }

    /**
     * The timer's thread only records a timeout; the caller hears it on
     * another thread. A caller that blocks on its timeout never keeps another
     * tap from timing out, so that tap's App, still loading, never starts.
     */
    @Test
    fun aCallerThatBlocksOnATimeoutDoesNotHoldUpAnotherTapsTimeout() {
        val timer = ManualTimer()
        val first = FakeLauncher()
        val second = FakeLauncher()
        val release = CountDownLatch(1)
        try {
            GlanceActionDispatcher(first, timer).dispatch(widgetTap) { release.await(5, TimeUnit.SECONDS) }
            GlanceActionDispatcher(second, timer).dispatch(activityTap) {}
            // One thread fires both timeouts, as the default scheduler's does.
            val timerThread = thread { timer.fire() }
            timerThread.join(2_000)
            assertFalse(timerThread.isAlive)
            var ran = false
            assertFalse(second.runApp!! { ran = true })
            assertFalse(ran)
        } finally {
            release.countDown()
        }
    }

    /**
     * The device is checked again as the App starts: a tap whose package
     * loaded while the device locked starts nothing and fails at once.
     */
    @Test
    fun anAppDoesNotStartOnceTheDeviceLocked() {
        var locked = false
        val unlocked = FakeLauncher()
        run(unlocked.whileUnlocked { locked }, ManualTimer())
        var ran = false
        assertTrue(unlocked.runApp!! { ran = true })
        assertTrue(ran)

        val launcher = FakeLauncher()
        val results = run(launcher.whileUnlocked { locked }, ManualTimer())
        locked = true
        ran = false
        assertFalse(launcher.runApp!! { ran = true })
        assertFalse(ran)
        assertEquals(GlanceActionDispatcher.DEVICE_LOCKED, assertIs<GlanceActionResult.Failed>(results.single()).code)
        assertEquals(1, launcher.stops)
    }

    @Test
    fun aLauncherThatCannotStartFailsTheTap() {
        val timer = ManualTimer()
        val results = run({ _, _, _ -> error("Offline.") }, timer)
        assertEquals(GlanceActionResult.Failed("unavailable", "Offline."), results.single())
        assertTrue(timer.pending.isEmpty())
        // The platform's reason is kept: no session, an archived App.
        for ((error, code) in
            listOf(
                PlatformException("unauthenticated", message = "Sign in to this instance again.") to "unauthenticated",
                PlatformException("failed_precondition", "APP_ARCHIVED", "This App is archived.") to "APP_ARCHIVED",
            )) {
            val refused = run({ _, _, _ -> throw error }, ManualTimer())
            assertEquals(GlanceActionResult.Failed(code, error.message!!), refused.single())
        }
    }

    @Test
    fun anEngineThatFailsLaterFailsTheTap() {
        val timer = ManualTimer()
        val launcher = FakeLauncher()
        val results = run(launcher, timer)
        launcher.failed!!("APP_NOT_NATIVE", "This App has a web frontend.")
        assertEquals(GlanceActionResult.Failed("APP_NOT_NATIVE", "This App has a web frontend."), results.single())
        assertEquals(1, launcher.stops)
        assertTrue(timer.pending.isEmpty())
        // Failing again, or the App answering after all, changes nothing.
        launcher.failed!!("app_error", "again")
        launcher.answer(mapOf("requestId" to "req-1", "ok" to true))
        assertEquals(1, results.size)
        assertEquals(1, launcher.stops)
    }

    @Test
    fun anEngineThatFailsWhileStartingIsStoppedOnce() {
        val launcher = FakeLauncher { failed!!("unavailable", "offline") }
        val results = run(launcher, ManualTimer())
        assertEquals(GlanceActionResult.Failed("unavailable", "offline"), results.single())
        assertEquals(1, launcher.stops)
    }

    @Test
    fun theDefaultTimeoutIs25Seconds() {
        assertEquals(25_000L, GlanceActionDispatcher.TIMEOUT_MILLIS)
    }

    @Test
    fun aRequestCarriesOnlyWhatAGlanceCan() {
        assertEquals(widgetTap, GlanceActionRequest.of("app1", "water.add", "widget", "water"))
        assertEquals(activityTap, GlanceActionRequest.of("app1", "order.done", "activity", "01JDELIVERYACT0000000000CD"))
        assertNull(GlanceActionRequest.of("app/1", "water.add", "widget", "water"))
        assertNull(GlanceActionRequest.of("app1", "Water", "widget", "water"))
        assertNull(GlanceActionRequest.of("app1", "water.add", "widget", "Water"))
        assertNull(GlanceActionRequest.of("app1", "water.add", "activity", ""))
        assertNull(GlanceActionRequest.of("app1", "water.add", "complication", "water"))
    }
}
