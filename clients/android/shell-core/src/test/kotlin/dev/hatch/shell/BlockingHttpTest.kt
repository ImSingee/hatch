package dev.hatch.shell

import dev.hatch.app.core.HttpRequest
import dev.hatch.app.core.HttpResponse
import dev.hatch.app.core.HttpTransport
import java.net.SocketTimeoutException
import java.util.concurrent.CancellationException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout

/** The blocking transport behind the host: off the host's thread, and given up with the coroutine that waits for it. */
class BlockingHttpTest {
    /** A request that hangs until it is cancelled. */
    private class Hanging : HttpTransport {
        val started = CountDownLatch(1)
        val cancelled = CountDownLatch(1)

        override fun send(request: HttpRequest): HttpResponse {
            val gone = CountDownLatch(1)
            request.cancellation!!.onCancel {
                cancelled.countDown()
                gone.countDown()
            }
            started.countDown()
            gone.await()
            throw CancellationException("cancelled")
        }

        override fun lines(request: HttpRequest, deadlineMillis: Long, line: (String) -> Boolean) = send(request)
    }

    private val executor = Executors.newCachedThreadPool()

    @AfterTest
    fun stopThreads() {
        executor.shutdownNow()
    }

    @Test
    fun aCancelledCallerCutsOffItsRequest() = runBlocking {
        val transport = Hanging()
        val http = BlockingHttp(transport, executor)
        val call = async(Dispatchers.Default) { http.send(HttpRequest("GET", "https://hatch.example.test/")) }
        assertTrue(transport.started.await(5, TimeUnit.SECONDS))
        call.cancel()
        assertTrue(transport.cancelled.await(5, TimeUnit.SECONDS), "the request in flight was cut off")
        assertTrue(call.isCancelled)
    }

    @Test
    fun aRequestEndsAtItsTimeoutWhateverTheTransportDoes() = runBlocking {
        // A transport whose own timeouts never fire (an instance that trickles bytes).
        val transport = Hanging()
        val http = BlockingHttp(transport, executor)
        val failure =
            withTimeout(5_000) {
                runCatching { http.send(HttpRequest("GET", "https://hatch.example.test/", timeoutMillis = 200)) }.exceptionOrNull()
            }
        assertTrue(failure is SocketTimeoutException, "$failure")
        assertTrue(transport.cancelled.await(5, TimeUnit.SECONDS), "the request in flight was cut off")
    }

    /**
     * Work that writes files once its answer came (a package download): a
     * caller that gives up cuts its request off, and returns only once the
     * work ended, so nothing is written after it.
     */
    @Test
    fun aCallerThatGivesUpOnWorkThatWritesReturnsOnlyOnceItEnded() = runBlocking {
        val started = CountDownLatch(1)
        val cutOff = CountDownLatch(1)
        val release = CountDownLatch(1)
        val ended = AtomicBoolean(false)
        val call =
            async(Dispatchers.Default) {
                blockingToEnd(executor, 60_000) { cancellation ->
                    cancellation.onCancel { cutOff.countDown() }
                    started.countDown()
                    // The answer came: writing it takes no notice of the cancellation.
                    release.await()
                    ended.set(true)
                }
            }
        try {
            assertTrue(started.await(5, TimeUnit.SECONDS))
            call.cancel()
            assertTrue(cutOff.await(5, TimeUnit.SECONDS), "the request was not cut off")
            delay(200)
            assertFalse(call.isCompleted, "the caller returned while its work still ran")
        } finally {
            // A failed check above still lets the work, and with it the caller, end.
            release.countDown()
        }
        withTimeout(5_000) { call.join() }
        assertTrue(ended.get())
        assertTrue(call.isCancelled)
    }

    @Test
    fun workThatWritesEndsAtItsTimeoutOnceItStopped() = runBlocking {
        val transport = Hanging()
        val failure =
            withTimeout(5_000) {
                runCatching {
                    blockingToEnd(executor, 200) { cancellation ->
                        transport.send(HttpRequest("GET", "https://hatch.example.test/", cancellation = cancellation))
                    }
                }.exceptionOrNull()
            }
        assertTrue(failure is SocketTimeoutException, "$failure")
        assertEquals(0L, transport.cancelled.count, "the request in flight was cut off")
    }

    /**
     * A cancel cannot cut off a connection still being made, so a caller
     * that waits for its call to end (a removal) would wait out the whole
     * connect timeout: the call's requests connect within [connectMillis].
     */
    @Test
    fun aCallThatRunsToItsEndConnectsWithinItsOwnBound() = runBlocking {
        // Its own bound, not the call's: measured from before the hop to the executor, so with room for a slow hop.
        val connect = withTimeout(30_000) { blockingToEnd(executor, 120_000, connectMillis = 10_000) { it.connectTimeoutMillis(120_000) } }
        assertTrue(connect in 1..10_000, "$connect")
    }

    @Test
    fun answersAndFailuresReachTheCaller() = runBlocking {
        val answering =
            object : HttpTransport {
                override fun send(request: HttpRequest) =
                    if (request.url.endsWith("/down")) throw java.io.IOException("down") else HttpResponse(204)

                override fun lines(request: HttpRequest, deadlineMillis: Long, line: (String) -> Boolean) = send(request)
            }
        val http = BlockingHttp(answering, executor)
        withTimeout(5_000) {
            assertEquals(204, http.send(HttpRequest("GET", "https://hatch.example.test/")).status)
            assertEquals(
                "down",
                runCatching { http.send(HttpRequest("GET", "https://hatch.example.test/down")) }.exceptionOrNull()?.message,
            )
        }
    }
}

/** The instance's platform UI package and trust material, fetched as [BlockingHttp] fetches. */
class InstancePackageSourceTest {
    private val executor = Executors.newCachedThreadPool()

    @AfterTest
    fun stopThreads() {
        executor.shutdownNow()
    }

    /** A download the instance trickles out ends at its deadline, and its request is cut off: a check never hangs. */
    @Test
    fun aDownloadEndsAtItsDeadlineAndReadsNoMoreThanTheHostTakes() = runBlocking {
        val sent = mutableListOf<HttpRequest>()
        val cancelled = CountDownLatch(1)
        val trickling =
            object : HttpTransport {
                override fun send(request: HttpRequest): HttpResponse {
                    synchronized(sent) { sent += request }
                    val gone = CountDownLatch(1)
                    request.cancellation!!.onCancel {
                        cancelled.countDown()
                        gone.countDown()
                    }
                    gone.await()
                    throw CancellationException("cancelled")
                }

                override fun lines(request: HttpRequest, deadlineMillis: Long, line: (String) -> Boolean) = send(request)
            }
        val source = InstancePackageSource("https://hatch.example.test", "token", trickling, executor, downloadMillis = 200)
        val failure = withTimeout(5_000) { runCatching { source.download(maxSize = 1_000) }.exceptionOrNull() }
        assertTrue(failure is SocketTimeoutException, "$failure")
        assertTrue(cancelled.await(5, TimeUnit.SECONDS), "the download in flight was cut off")
        val request = synchronized(sent) { sent.single() }
        assertEquals("Bearer token", request.headers["Authorization"] ?: request.headers["authorization"])
        assertTrue((request.maxBodyBytes ?: Long.MAX_VALUE) < 2_000 + 64 * 1024)
    }
}
