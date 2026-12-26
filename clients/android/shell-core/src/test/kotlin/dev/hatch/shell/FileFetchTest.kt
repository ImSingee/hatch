package dev.hatch.shell

import com.sun.net.httpserver.HttpServer
import dev.hatch.app.core.HttpCancellation
import java.io.File
import java.io.IOException
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.nio.file.Files
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlinx.coroutines.CancellationException

class FileFetchTest {
    private lateinit var server: HttpServer
    private val origin
        get() = "http://127.0.0.1:${server.address.port}"

    /** The paths it was asked for, with the authorization each came with. */
    private val asked = CopyOnWriteArrayList<Pair<String, String?>>()
    private val held = CountDownLatch(1)
    private val directory: File = Files.createTempDirectory("fetch").toFile()
    private val file = File(directory, "file")

    @BeforeTest
    fun start() {
        server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.executor = java.util.concurrent.Executors.newCachedThreadPool { Thread(it).apply { isDaemon = true } }
        server.createContext("/") { exchange ->
            val path = exchange.requestURI.path
            asked += path to exchange.requestHeaders.getFirst("Authorization")
            val to = mapOf("/hop" to "/file", "/away" to "http://localhost:${server.address.port}/file", "/loop" to "/loop")[path]
            to?.let { exchange.responseHeaders.add("Location", it) }
            exchange.responseHeaders.add("Content-Disposition", "attachment; filename=a.csv")
            exchange.sendResponseHeaders(if (to != null) 302 else if (path == "/gone") 404 else 200, 0)
            exchange.responseBody.use {
                it.write("a,b".toByteArray())
                it.flush()
                if (path == "/slow") held.await(30, TimeUnit.SECONDS)
            }
        }
        server.start()
    }

    @AfterTest
    fun stop() {
        held.countDown()
        server.stop(0)
        directory.deleteRecursively()
    }

    private fun get(path: String, headers: (String) -> Map<String, String>?, wanted: (FileFetch.Answer) -> Boolean = { true }) =
        FileFetch.get(origin + path, file, HttpCancellation(), headers, wanted)

    @Test
    fun writesTheFileAndNoOtherAnswer() {
        val answer = get("/file", { emptyMap() })
        assertEquals("a,b", answer.file?.readText())
        assertEquals("attachment; filename=a.csv", answer.disposition)
        file.delete()
        assertNull(get("/gone", { emptyMap() }).also { assertEquals(404, it.status) }.file)
        assertNull(get("/file", { emptyMap() }, { false }).file)
        assertEquals(false, file.exists())
        assertFailsWith<IOException> { get("/loop", { emptyMap() }) }
    }

    /** The session goes to the address it is for: what a redirect leads to is not asked, unless it is given headers of its own. */
    @Test
    fun aRedirectGetsOnlyTheHeadersOfItsOwnAddress() {
        val session = mapOf("Authorization" to "Bearer t")
        val refused = get("/away", { url -> session.takeIf { url == "$origin/away" } })
        assertEquals(302, refused.status)
        assertNull(refused.file)
        assertEquals(listOf<Pair<String, String?>>("/away" to "Bearer t"), asked.toList())
        asked.clear()
        assertEquals("a,b", get("/away", { url -> if (url.startsWith(origin)) session else emptyMap() }).file?.readText())
        assertEquals(listOf("/away" to "Bearer t", "/file" to null), asked.toList())
    }

    @Test
    fun aFileCutShortOrGivenUpIsNone() {
        ServerSocket(0).use { socket ->
            thread(isDaemon = true) {
                socket.accept().use {
                    it.getInputStream().read(ByteArray(4096))
                    it.getOutputStream().write("HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\na,b".toByteArray())
                }
            }
            assertFailsWith<IOException> {
                FileFetch.get("http://127.0.0.1:${socket.localPort}/", file, HttpCancellation(), { emptyMap() })
            }
        }
        val cancellation = HttpCancellation()
        thread(isDaemon = true) {
            while (asked.none { it.first == "/slow" }) Thread.sleep(20)
            cancellation.cancel()
        }
        assertFailsWith<CancellationException> { FileFetch.get("$origin/slow", file, cancellation, { emptyMap() }) }
    }
}
