package dev.hatch.shell

import dev.hatch.app.core.HttpRequest
import dev.hatch.app.core.HttpResponse
import dev.hatch.app.core.HttpTransport
import java.net.SocketTimeoutException
import java.util.concurrent.CancellationException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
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
