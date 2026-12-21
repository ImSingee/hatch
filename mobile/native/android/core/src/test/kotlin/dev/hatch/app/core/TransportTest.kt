package dev.hatch.app.core

import com.sun.net.httpserver.HttpServer
import java.io.File
import java.io.IOException
import java.net.InetSocketAddress
import java.util.concurrent.CancellationException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.test.fail

/** The real transport against a local server that streams like the Data API. */
class TransportTest {
    private lateinit var server: HttpServer
    private lateinit var base: String

    /** The paths whose requests reached the server, in order. */
    private val reached = LinkedBlockingQueue<String>()

    /** Holds the stalling handlers until the test ends, or lets them end: each attempt of [assertEndsAtOnce] has its own. */
    @Volatile private var hold = CountDownLatch(1)

    /** Holds the half-sent package until the test ends, or lets it end: each attempt of [assertEndsAtOnce] has its own. */
    @Volatile private var packageHold = CountDownLatch(1)

    @BeforeTest
    fun start() {
        server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        // Heartbeats forever, as the events stream does while nothing changes.
        server.createContext("/heartbeats") { exchange ->
            exchange.sendResponseHeaders(200, 0)
            runCatching {
                exchange.responseBody.use { body ->
                    while (true) {
                        body.write(": heartbeat\n\n".toByteArray())
                        body.flush()
                        Thread.sleep(50)
                    }
                }
            }
        }
        server.createContext("/long-line") { exchange ->
            exchange.sendResponseHeaders(200, 0)
            runCatching { exchange.responseBody.use { it.write(ByteArray(HttpTransport.MAX_LINE + 1) { 'x'.code.toByte() }) } }
        }
        // Never answers.
        server.createContext("/silent") { exchange ->
            val held = hold
            reached.add("/silent")
            held.await(30, TimeUnit.SECONDS)
            exchange.close()
        }
        // A package download that stops halfway through its body.
        server.createContext("/api/rpc/hatch.platform.v1.AppService/GetAppPackage") { exchange ->
            val held = packageHold
            reached.add("/package")
            runCatching {
                exchange.sendResponseHeaders(200, 1_000_000)
                exchange.responseBody.write(ByteArray(1_000))
                exchange.responseBody.flush()
                held.await(30, TimeUnit.SECONDS)
            }
            exchange.close()
        }
        // A package download that sends a byte now and then, and stops
        // halfway through its body after half a second, under `/trickle` (the
        // client's origin there).
        server.createContext("/trickle/api/rpc/hatch.platform.v1.AppService/GetAppPackage") { exchange ->
            reached.add("/trickle")
            runCatching {
                exchange.sendResponseHeaders(200, 1_000_000)
                exchange.responseBody.write(ByteArray(1_000))
                exchange.responseBody.flush()
                repeat(25) {
                    Thread.sleep(20)
                    exchange.responseBody.write(0)
                    exchange.responseBody.flush()
                }
            }
            exchange.close()
        }
        // 64 KiB, with its length declared up front or not.
        server.createContext("/sized") { exchange ->
            runCatching {
                exchange.sendResponseHeaders(200, 65_536)
                exchange.responseBody.use { it.write(ByteArray(65_536)) }
            }
        }
        // A failure whose body never ends.
        server.createContext("/failing-forever") { exchange ->
            runCatching {
                exchange.sendResponseHeaders(500, 0)
                exchange.responseBody.use { body -> while (true) body.write(ByteArray(1_024)) }
            }
        }
        server.createContext("/failing-sized") { exchange ->
            runCatching {
                exchange.sendResponseHeaders(500, 1_000_000)
                exchange.responseBody.use { it.write(ByteArray(1_000_000)) }
            }
        }
        server.createContext("/chunked") { exchange ->
            runCatching {
                exchange.sendResponseHeaders(200, 0)
                exchange.responseBody.use { body -> repeat(64) { body.write(ByteArray(1_024)) } }
            }
        }
        server.executor = java.util.concurrent.Executors.newCachedThreadPool()
        server.start()
        base = "http://127.0.0.1:${server.address.port}"
    }

    @AfterTest
    fun stop() {
        hold.countDown()
        packageHold.countDown()
        server.stop(0)
    }

    /** Runs `request` on a thread of its own; the thread ends with what it threw. */
    private fun inBackground(request: () -> Unit): Pair<Thread, AtomicReference<Throwable?>> {
        val failure = AtomicReference<Throwable?>()
        return thread { failure.set(runCatching(request).exceptionOrNull()) } to failure
    }

    /**
     * Makes a request with [cancelled] (it cancels the request and returns
     * its thread) until one ends within 5 s of the cancel, at most three
     * times; each fails as given up. On the JVM a close that finds a read
     * under way waits for that read (HttpURLConnection's stream holds a lock
     * while it reads), which a busy machine can make it find: then the
     * server lets that request go ([held] makes each attempt's latch), it
     * still has to fail as given up, and the next attempt tries again. A
     * request that no cancel cuts off ends late every time.
     */
    private fun assertEndsAtOnce(held: () -> CountDownLatch, cancelled: () -> Pair<Thread, AtomicReference<Throwable?>>) {
        repeat(3) {
            val release = held()
            val (thread, failure) = cancelled()
            thread.join(5_000)
            val atOnce = !thread.isAlive
            if (!atOnce) {
                release.countDown()
                thread.join(5_000)
            }
            assertFalse(thread.isAlive)
            assertIs<CancellationException>(failure.get())
            if (atOnce) return
        }
        fail("no cancel cut its request off within 5 s")
    }

    /**
     * A cancel cuts a request off wherever it waits, well before its timeout:
     * for the response, or halfway through a package download's body.
     */
    @Test
    fun aCancelledRequestEndsAtOnce() {
        assertEndsAtOnce({ CountDownLatch(1).also { hold = it } }) {
            val silent = HttpCancellation()
            val waiting =
                inBackground {
                    UrlConnectionTransport().send(HttpRequest("GET", "$base/silent", timeoutMillis = 120_000, cancellation = silent))
                }
            assertEquals("/silent", reached.poll(5, TimeUnit.SECONDS))
            silent.cancel()
            waiting
        }

        val files = mutableListOf<File>()
        assertEndsAtOnce({ CountDownLatch(1).also { packageHold = it } }) {
            val download = HttpCancellation()
            val client = PlatformClient(base, { "token" }, UrlConnectionTransport().cancelledBy(download))
            val file = File.createTempFile("package", ".nshpkg").apply { delete() }
            files += file
            val reading = inBackground { client.downloadPackage("app1", file, SumHasher()) }
            assertEquals("/package", reached.poll(5, TimeUnit.SECONDS))
            download.cancel()
            reading
        }
        assertTrue(files.none { it.exists() })
    }

    /**
     * Wherever a cancel finds the connection, the request fails as given up:
     * closed from another thread, HttpURLConnection can fail inside itself
     * (a NullPointerException) or end a cut-off body as if it were whole.
     * The first shows up within a hundred cancels here, the second within a
     * few hundred, so every run makes a thousand. (On the JVM, a close that
     * finds a read under way waits for it: the server ends the body after
     * half a second, so a busy machine slows a cancel down rather than
     * failing it.)
     */
    @Test
    fun everyCancelledDownloadFailsAsGivenUp() {
        // Each cancel ends in well under a millisecond's worth of this; one that trickles on fails, not hangs.
        val giveUp = System.nanoTime() + TimeUnit.SECONDS.toNanos(120)
        for (attempt in 0 until 1_000) {
            assertTrue(System.nanoTime() < giveUp, "1,000 cancelled downloads took over 120 s; $attempt ended")
            val download = HttpCancellation()
            val client = PlatformClient("$base/trickle", { "token" }, UrlConnectionTransport().cancelledBy(download))
            val file = File.createTempFile("package", ".nshpkg").apply { delete() }
            val (reading, readingFailed) = inBackground { client.downloadPackage("app1", file, SumHasher()) }
            assertEquals("/trickle", reached.poll(5, TimeUnit.SECONDS))
            download.cancel()
            reading.join(5_000)
            assertFalse(reading.isAlive, "download $attempt did not end")
            val failure = readingFailed.get()
            assertIs<CancellationException>(failure, "cancel $attempt ended with $failure")
            assertFalse(file.exists())
        }
    }

    /** A request that was given up before it went out fails at once and never reaches the instance. */
    @Test
    fun aRequestCancelledBeforeItStartsNeverGoesOut() {
        val cancellation = HttpCancellation().apply { cancel() }
        assertFailsWith<CancellationException> {
            UrlConnectionTransport().send(HttpRequest("GET", "$base/silent", cancellation = cancellation))
        }
        assertNull(reached.poll(200, TimeUnit.MILLISECONDS))
    }

    /**
     * A request waits to connect no longer than its cancellation's deadline
     * (a cancel cannot cut off a connection still being made), and one past
     * it never goes out: it timed out, it was not given up (a caller reading
     * a cancel as a sign-out must not read it so).
     */
    @Test
    fun aRequestWaitsToConnectNoLongerThanItsDeadline() {
        val now = System.nanoTime()
        val soon = HttpCancellation(deadlineNanos = now + 5_000_000_000L)
        assertEquals(5_000, soon.connectTimeoutMillis(120_000, now))
        assertEquals(1_000, soon.connectTimeoutMillis(1_000, now))
        assertEquals(120_000, HttpCancellation().connectTimeoutMillis(120_000, now))

        val past = HttpCancellation(deadlineNanos = System.nanoTime() - 1)
        assertFailsWith<java.net.SocketTimeoutException> {
            UrlConnectionTransport().send(HttpRequest("GET", "$base/silent", timeoutMillis = 120_000, cancellation = past))
        }
        assertNull(reached.poll(200, TimeUnit.MILLISECONDS))
    }

    @Test
    fun aStreamThatNeverEndsIsClosedAtItsDeadline() {
        val started = System.nanoTime()
        var lines = 0
        val response =
            UrlConnectionTransport().lines(HttpRequest("GET", "$base/heartbeats", timeoutMillis = 30_000), 300) {
                lines += 1
                true
            }
        val elapsed = (System.nanoTime() - started) / 1_000_000
        assertEquals(200, response.status)
        assertTrue(lines > 0)
        // Well before the socket's 30 s read timeout, which heartbeats keep from firing.
        assertTrue(elapsed < 5_000, "took $elapsed ms")
    }

    /** What the caller's own line handler throws is the caller's, deadline passed or not. */
    @Test
    fun aLineHandlerFailingPastTheDeadlineFailsTheRead() {
        assertFailsWith<IllegalStateException> {
            UrlConnectionTransport().lines(HttpRequest("GET", "$base/heartbeats", timeoutMillis = 30_000), 100) {
                Thread.sleep(300)
                throw IllegalStateException("the handler failed")
            }
        }
        assertFailsWith<CancellationException> {
            UrlConnectionTransport().lines(HttpRequest("GET", "$base/heartbeats", timeoutMillis = 30_000), 100) {
                Thread.sleep(300)
                throw CancellationException("the caller gave up")
            }
        }
    }

    @Test
    fun anOverlongLineFailsTheRead() {
        assertFailsWith<IOException> {
            UrlConnectionTransport().lines(HttpRequest("GET", "$base/long-line"), 5_000) { true }
        }
    }

    /**
     * A failure's body is read only up to the request's limit too: past it, the failure still answers with
     * its status, without a body (callers that read only the status keep working, and none parses half a body).
     */
    @Test
    fun aFailureLargerThanTheRequestTakesKeepsItsStatus() {
        for (path in listOf("/failing-forever", "/failing-sized")) {
            val request = HttpRequest("GET", "$base$path", maxBodyBytes = 65_536)
            val sent = UrlConnectionTransport().send(request)
            assertEquals(500, sent.status, path)
            assertEquals(0, sent.body.size, path)
            val streamed = UrlConnectionTransport().lines(request, 10_000) { true }
            assertEquals(500, streamed.status, path)
            assertEquals(0, streamed.body.size, path)
        }
    }

    /** A body longer than the request takes fails the read, whether or not its length was declared. */
    @Test
    fun aBodyLargerThanTheRequestTakesFailsTheRead() {
        for (path in listOf("/sized", "/chunked")) {
            assertEquals(65_536, UrlConnectionTransport().send(HttpRequest("GET", "$base$path", maxBodyBytes = 65_536)).body.size)
            // What it read is kept: a package stream's description comes first.
            val failure =
                assertFailsWith<ResponseTooLargeException>(path) {
                    UrlConnectionTransport().send(HttpRequest("GET", "$base$path", maxBodyBytes = 65_535))
                }
            assertTrue(failure.prefix.isNotEmpty() && failure.prefix.size <= 65_535, path)
        }
    }
}
