package dev.hatch.shell

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest

/** When a failed check is tried again (`docs/platform-ui-host.md`, "Revocation"). */
class RefreshScheduleTest {
    @Test
    fun retriesFiveSecondsAfterAFailureThenAtMostAMinuteApartUntilOneReaches() = runTest {
        val results = ArrayDeque(listOf(false, false, false, false, false, false, true))
        val times = mutableListOf<Long>()
        val schedule =
            RefreshSchedule(backgroundScope) {
                times += currentTime
                results.removeFirst()
            }
        schedule.now()
        advanceTimeBy(195_001)
        assertEquals(listOf(0L, 5_000, 15_000, 35_000, 75_000, 135_000, 195_000), times)
        // Reached: no more checks until the next nudge.
        advanceTimeBy(600_000)
        assertEquals(7, times.size)
    }

    @Test
    fun aNudgeChecksAtOnceAndAStoppedScheduleChecksNoMore() = runTest {
        var checks = 0
        val schedule =
            RefreshSchedule(backgroundScope) {
                checks += 1
                false
            }
        schedule.now()
        runCurrent()
        assertEquals(1, checks)
        // Back in the foreground: no waiting out the retry.
        schedule.now()
        runCurrent()
        assertEquals(2, checks)
        schedule.stop()
        schedule.now()
        advanceTimeBy(600_000)
        assertEquals(2, checks)
    }

    @Test
    fun aNudgeWhileACheckRunsChangesNothing() = runTest {
        var checks = 0
        val gate = CompletableDeferred<Boolean>()
        val schedule =
            RefreshSchedule(backgroundScope) {
                checks += 1
                gate.await()
            }
        schedule.now()
        runCurrent()
        schedule.now()
        runCurrent()
        assertEquals(1, checks)
        gate.complete(true)
        runCurrent()
        assertEquals(1, checks)
        assertTrue(gate.isCompleted)
    }

    /** A recheck while a check runs checks once more after it: the trust may have changed after the check read it. */
    @Test
    fun aRecheckWhileACheckRunsChecksOnceMoreAfterIt() = runTest {
        var checks = 0
        val gate = CompletableDeferred<Boolean>()
        val schedule =
            RefreshSchedule(backgroundScope) {
                checks += 1
                if (checks == 1) gate.await() else true
            }
        schedule.now()
        runCurrent()
        schedule.recheck()
        schedule.recheck()
        runCurrent()
        assertEquals(1, checks)
        gate.complete(true)
        runCurrent()
        assertEquals(2, checks)
        advanceTimeBy(120_000)
        runCurrent()
        assertEquals(2, checks)
    }
}

/** Whether the instance's package started (`docs/platform-ui-host.md`, "Fallback"). */
class StartWatchTest {
    @Test
    fun aHelloForTheHostsMajorStartedIt() = runTest {
        var failures = 0
        val watch = StartWatch(backgroundScope, major = 1) { failures += 1 }
        watch.hello(1)
        watch.error()
        advanceTimeBy(60_000)
        assertEquals(0, failures)
    }

    @Test
    fun anErrorBeforeHelloAWrongMajorOrNoHelloInTimeDidNot() = runTest {
        var failures = 0
        val errored = StartWatch(backgroundScope, major = 1) { failures += 1 }
        errored.error()
        errored.error()
        // Never inside the engine's own callback: on a later turn.
        assertEquals(0, failures)
        runCurrent()
        assertEquals(1, failures)
        StartWatch(backgroundScope, major = 1) { failures += 1 }.hello(2)
        runCurrent()
        assertEquals(2, failures)
        val silent = StartWatch(backgroundScope, major = 1) { failures += 1 }
        advanceTimeBy(StartWatch.TIMEOUT - 1)
        assertEquals(2, failures)
        advanceTimeBy(2)
        runCurrent()
        assertEquals(3, failures)
        assertTrue(silent.settled)
    }

    @Test
    fun aStoppedEngineDecidesNothing() = runTest {
        var failures = 0
        val watch = StartWatch(backgroundScope, major = 1) { failures += 1 }
        watch.cancel()
        watch.error()
        advanceTimeBy(60_000)
        assertEquals(0, failures)
    }
}
