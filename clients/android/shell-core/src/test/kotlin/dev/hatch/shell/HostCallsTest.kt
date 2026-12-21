package dev.hatch.shell

import java.util.concurrent.CountDownLatch
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit
import kotlin.test.Test
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

/** An App's host calls: a call beyond the threads and the queue is refused, not queued without end. */
class HostCallsTest {
    @Test
    fun aCallBeyondTheThreadsAndTheQueueIsRefused() {
        val executor = hostCallExecutor(threads = 2, queued = 3)
        val release = CountDownLatch(1)
        val running = CountDownLatch(2)
        try {
            repeat(2) {
                executor.execute {
                    running.countDown()
                    release.await()
                }
            }
            assertTrue(running.await(5, TimeUnit.SECONDS))
            repeat(3) { executor.execute {} }
            assertFailsWith<RejectedExecutionException> { executor.execute {} }
        } finally {
            release.countDown()
            executor.shutdown()
        }
    }
}
