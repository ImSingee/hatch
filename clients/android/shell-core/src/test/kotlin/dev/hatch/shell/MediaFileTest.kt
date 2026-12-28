package dev.hatch.shell

import dev.hatch.app.core.Json
import dev.hatch.app.core.Media
import dev.hatch.app.core.MediaAddresses
import dev.hatch.app.core.MediaRequest
import java.io.IOException
import java.io.InterruptedIOException
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.Collections
import java.util.concurrent.Callable
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertIs
import kotlin.test.assertTrue

/** An item's bytes against a server that answers as a test says (`docs/media.md`, "Files"). */
class MediaFileTest {
    private class Request(val path: String, val headers: Map<String, String>) {
        val start = headers["range"]!!.removePrefix("bytes=").substringBefore('-').toInt()
    }

    private class Answer(
        val status: Int = 200,
        val headers: Map<String, String> = emptyMap(),
        val body: ByteArray = ByteArray(0),
        /** Ends the connection once this many bytes of the body are sent. */
        val dropsAfter: Int? = null,
        /** Sends the rest too, this much later, in place of the connection's end. */
        val restAfterMillis: Long? = null,
        /** Says how long the body is. */
        val saysLength: Boolean = true,
        /** Keeps the connection open after the body, silent. */
        val hangs: Boolean = false,
    )

    private val socket = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
    private val connections = Collections.synchronizedList(mutableListOf<Socket>())
    private val requests = Collections.synchronizedList(mutableListOf<Request>())
    private val origin = "http://127.0.0.1:${socket.localPort}"
    private val network = Executors.newCachedThreadPool()

    @Volatile private var answer: (Request) -> Answer = { Answer(404) }

    init {
        thread(isDaemon = true) {
            while (true) {
                val connection = runCatching { socket.accept() }.getOrNull() ?: break
                connections += connection
                thread(isDaemon = true) { runCatching { serve(connection) } }
            }
        }
    }

    private fun serve(connection: Socket) {
        val lines = connection.getInputStream().bufferedReader().let { reader -> generateSequence { reader.readLine() }.takeWhile { it.isNotEmpty() }.toList() }
        val request = Request(lines[0].split(' ')[1], lines.drop(1).associate { it.substringBefore(':').lowercase() to it.substringAfter(':').trim() })
        requests += request
        val answer = answer(request)
        val headers = answer.headers + mapOf("connection" to "close") + if (answer.saysLength) mapOf("content-length" to "${answer.body.size}") else emptyMap()
        val out = connection.getOutputStream()
        out.write(("HTTP/1.1 ${answer.status} x\r\n" + headers.entries.joinToString("") { "${it.key}: ${it.value}\r\n" } + "\r\n").toByteArray())
        out.write(answer.body, 0, answer.dropsAfter ?: answer.body.size)
        out.flush()
        answer.restAfterMillis?.let {
            Thread.sleep(it)
            out.write(answer.body, answer.dropsAfter!!, answer.body.size - answer.dropsAfter)
        }
        if (!answer.hangs) connection.close()
    }

    @AfterTest
    fun stop() {
        socket.close()
        synchronized(connections) { connections.forEach(Socket::close) }
        network.shutdownNow()
    }

    private fun bytes(size: Int, seed: Int = 0) = ByteArray(size) { (it * 31 / 7 + seed).toByte() }

    /** The rest of [file] from where it was asked for. */
    private fun ranged(file: ByteArray, request: Request, more: Map<String, String> = emptyMap(), dropsAfter: Int? = null, restAfterMillis: Long? = null) =
        Answer(206, more + ("content-range" to "bytes ${request.start}-${file.lastIndex}/${file.size}"), file.copyOfRange(request.start, file.size), dropsAfter, restAfterMillis)

    private fun file(path: String = "/a.wav", retryAfterMillis: Long = 10, stillnessMillis: Long = 10_000): MediaFile {
        val addresses = MediaAddresses.of(origin, "podcasts")!!
        return MediaFile(MediaLoad(addresses.request(path, MediaAddresses.Use.PATH)!!, addresses, "secret", false, 0.0, 1.0, true), network, retryAfterMillis, stillnessMillis)
    }

    /** Reads to the end the way a player does, a little at a time. */
    private fun MediaFile.Reader.all(): ByteArray {
        val read = java.io.ByteArrayOutputStream()
        val part = ByteArray(8000)
        while (true) {
            val count = read(part, 0, part.size)
            if (count < 0) return read.toByteArray()
            read.write(part, 0, count)
        }
    }

    private fun ranges() = synchronized(requests) { requests.map { it.headers["range"] } }

    private fun failure(read: () -> Unit) = assertFailsWith<MediaFileException> { read() }

    @Test
    fun aFileIsReadFromAnyPlaceWithTheToken() {
        val whole = bytes(100_000)
        answer = { ranged(whole, it) }
        val file = file()
        assertContentEquals(whole, file.open(0).all())
        assertContentEquals(whole.copyOfRange(70_000, 100_000), file.open(70_000).all())
        assertContentEquals(whole.copyOfRange(10, 30), file.open(10, 20).apply { assertEquals(20, remaining) }.all())
        assertEquals(listOf<String?>("bytes=0-", "bytes=70000-", "bytes=10-29"), ranges())
        // At its end there is nothing to ask for.
        assertEquals(-1, file.open(100_000).read(ByteArray(1), 0, 1))
        assertEquals(3, requests.size)
        assertTrue(requests.all { it.headers["authorization"] == "Bearer secret" && it.headers["accept-encoding"] == "identity" })
        assertTrue(requests.all { it.path == "/api/app/podcasts/hook/a.wav" })
    }

    @Test
    fun aServerWithoutRanges() {
        val whole = bytes(100_000)
        answer = { Answer(body = whole) }
        assertContentEquals(whole.copyOfRange(70_000, 100_000), file().open(70_000).all())
    }

    @Test
    fun aLostConnectionGoesOnFromTheLastByte() {
        val whole = bytes(100_000)
        answer = { ranged(whole, it, dropsAfter = if (it.start < 60_000) 30_000 else null) }
        assertContentEquals(whole, file().open(0).all())
        assertEquals(listOf<String?>("bytes=0-", "bytes=30000-", "bytes=60000-"), ranges())
    }

    /** No client hears of every lost connection: the answer only stands still. */
    @Test
    fun anAnswerThatStandsStillIsAskedForAnewFromTheLastByte() {
        val whole = bytes(100_000)
        answer = { request -> if (request.start < 60_000) ranged(whole, request, dropsAfter = 30_000, restAfterMillis = 3000) else ranged(whole, request) }
        // At once: a wait before it would last longer than the test.
        assertContentEquals(whole, file(retryAfterMillis = 600_000, stillnessMillis = 200).open(0).all())
        assertEquals(listOf<String?>("bytes=0-", "bytes=30000-", "bytes=60000-"), ranges())
    }

    /** It would send all of it again. */
    @Test
    fun aServerWithoutRangesMayStandStillForLonger() {
        val whole = bytes(100_000)
        answer = { Answer(body = whole, dropsAfter = 30_000, restAfterMillis = 1000) }
        assertContentEquals(whole, file(stillnessMillis = 200).open(0).all())
        assertEquals(1, requests.size)
    }

    /** A server may answer less than the range it was asked for, and say how long the file is only once. */
    @Test
    fun aServerThatSendsRangesInPartsIsAskedForTheRest() {
        val whole = bytes(100_000)
        answer = { request ->
            val end = minOf(request.start + 40_000, whole.size)
            Answer(206, mapOf("content-range" to "bytes ${request.start}-${end - 1}/${if (request.start == 0) "${whole.size}" else "*"}"), whole.copyOfRange(request.start, end))
        }
        assertContentEquals(whole, file().open(0).all())
        assertEquals(listOf<String?>("bytes=0-", "bytes=40000-", "bytes=80000-"), ranges())
    }

    /** Bytes of two files make no sound: the rest is asked for with the first one's version, and another file fails. */
    @Test
    fun aFileThatChangesWhileItLoadsFails() {
        class Case(val name: String, val checks: Boolean, val first: Map<String, String>, val second: Map<String, String>, val length: Int = 100_000)
        val etag = "etag" to "\"a\""
        val cases =
            listOf(
                Case("a server that checks", true, mapOf(etag), mapOf("etag" to "\"b\"")),
                Case("another ETag", false, mapOf(etag), mapOf("etag" to "\"b\"")),
                Case("another date", false, mapOf("etag" to "W/\"a\"", "last-modified" to "yesterday"), mapOf("etag" to "W/\"a\"", "last-modified" to "today")),
                Case("another length", false, emptyMap(), emptyMap(), length = 120_000),
            )
        for (case in cases) {
            requests.clear()
            answer = { request ->
                val next = bytes(case.length, seed = 1)
                if (request.start == 0) ranged(bytes(100_000), request, case.first, dropsAfter = 30_000)
                else if (case.checks && request.headers["if-range"] != null) Answer(200, case.second, next)
                else ranged(next, request, case.second)
            }
            val file = file()
            assertEquals(Media.Failure.FAILED, failure { file.open(0).all() }.failure, case.name)
            assertEquals(listOf(null, case.first["last-modified"] ?: case.first["etag"]), requests.map { it.headers["if-range"] }, case.name)
            failure { file.open(0) }
        }
    }

    /** Without ranges a retry gets the same beginning again, which is no reason to try once more. */
    @Test
    fun aServerThatKeepsBreakingOffIsGivenUp() {
        val whole = bytes(100_000)
        answer = { Answer(body = whole, dropsAfter = 30_000) }
        assertEquals(Media.Failure.NETWORK, failure { file().open(0).all() }.failure)
        assertEquals(2, requests.size)
    }

    @Test
    fun aFileOfUnknownLengthDoesNotPlay() {
        answer = { Answer(body = bytes(1000), saysLength = false) }
        assertEquals(Media.Failure.UNSUPPORTED_SOURCE, failure { file().open(0) }.failure)
        answer = { Answer(206, mapOf("content-range" to "bytes 0-999/*"), bytes(1000)) }
        assertEquals(Media.Failure.UNSUPPORTED_SOURCE, failure { file().open(0) }.failure)
    }

    /** `ends` of the shared cases: what a file is answered with. */
    @Test
    fun whatAFileIsAnsweredWith() {
        val cases = (Json.parse(Repo.file("clients/phone-core/fixtures/media/player.json").readText()) as Map<*, *>)["ends"] as List<*>
        var ran = 0
        for (case in cases) {
            case as Map<*, *>
            val event = case["event"] as Map<*, *>
            val expected = case["expected"] as Map<*, *>
            answer =
                when (event["kind"]) {
                    "answered" -> { _ -> Answer(event["status"] as Int) }
                    "redirectRefused" -> { _ -> Answer(302, mapOf("location" to "http://elsewhere.example/a.wav")) }
                    "noAnswer" -> { _ -> Answer(body = bytes(10), dropsAfter = 0) }
                    // What the device cannot play is the player's to say.
                    else -> continue
                }
            ran += 1
            val failure = failure { file().open(0).all() }
            assertEquals(expected["error"], failure.failure.wire, "${case["name"]}")
            assertEquals(expected["checksSession"] == true, failure.tokenRefused, "${case["name"]}")
        }
        assertEquals(8, ran)
    }

    /** A public address gets no token, and its 401 says nothing of the session. */
    @Test
    fun aRequestWithoutTheTokenIsSentWithoutIt() {
        val whole = bytes(1000)
        val load = MediaLoad(MediaRequest("$origin/a.wav", token = false), MediaAddresses.of(origin, "podcasts")!!, "secret", false, 0.0, 1.0, true)
        answer = { ranged(whole, it) }
        assertContentEquals(whole, MediaFile(load, network).open(0).all())
        answer = { Answer(401) }
        assertEquals(false, failure { MediaFile(load, network).open(0).all() }.tokenRefused)
        assertEquals(listOf<String?>(null, null), requests.map { it.headers["authorization"] })
    }

    /** The token stays with this App's webhook, also for a hop on the same server; elsewhere only `https:` is followed. */
    @Test
    fun aRedirectOutOfTheWebhookIsNotFollowedOverHttp() {
        val whole = bytes(1000)
        answer = { request ->
            when (request.path.substringAfterLast('/')) {
                "a.wav" -> Answer(307, mapOf("location" to "b.wav"))
                "b.wav" -> ranged(whole, request)
                else -> Answer(302, mapOf("location" to "/api/rpc/hatch.platform.v1.AppService/GetApp"))
            }
        }
        assertContentEquals(whole, file().open(0).all())
        assertEquals(listOf<String?>("Bearer secret", "Bearer secret"), requests.map { it.headers["authorization"] })
        assertEquals(Media.Failure.NOT_ALLOWED, failure { file("/c.wav").open(0) }.failure)
        assertEquals(3, requests.size)
    }

    /** A player that seeks interrupts its read, and one that stops closes the file: neither waits for a silent server. */
    @Test
    fun aReadThatWaitsEndsAtOnce() {
        for (ends in listOf<(MediaFile, java.util.concurrent.Future<*>) -> Unit>({ file, _ -> file.close() }, { _, read -> read.cancel(true) })) {
            answer = { Answer(206, mapOf("content-range" to "bytes 0-99/100", "content-length" to "100"), bytes(10), saysLength = false, hangs = true) }
            val file = file(retryAfterMillis = 60_000)
            val (waits, ended) = CountDownLatch(1) to CountDownLatch(1)
            var error: IOException? = null
            val read =
                network.submit(
                    Callable {
                        try {
                            val reader = file.open(0)
                            reader.read(ByteArray(10), 0, 10)
                            waits.countDown()
                            reader.read(ByteArray(10), 0, 10)
                        } catch (failed: IOException) {
                            error = failed
                        } finally {
                            ended.countDown()
                        }
                    }
                )
            assertTrue(waits.await(10, TimeUnit.SECONDS))
            ends(file, read)
            assertTrue(ended.await(5, TimeUnit.SECONDS))
            assertIs<InterruptedIOException>(error)
        }
    }
}
