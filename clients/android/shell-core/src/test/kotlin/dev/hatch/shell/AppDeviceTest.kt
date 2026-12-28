package dev.hatch.shell

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import dev.hatch.app.core.DeviceCall
import dev.hatch.app.core.DevicePick
import dev.hatch.app.core.DeviceRefusal
import dev.hatch.app.core.HostEvents
import dev.hatch.app.core.HttpCancellation
import java.io.File
import java.io.IOException
import java.net.InetSocketAddress
import java.nio.file.Files
import java.util.Base64
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** What an App session holds and moves, against a server on this machine. */
class AppDeviceTest {
    private class Picked(override val name: String, val content: ByteArray, override val size: Long = content.size.toLong()) : PickedFile {
        override val type = if (name.endsWith(".csv")) "text/csv" else ""
        @Volatile var released = false

        /** What happens before it opens. */
        var opening: () -> Unit = {}

        override fun open() = content.inputStream().also {
            opening()
            if (released) throw IOException("gone")
        }

        override fun release() {
            released = true
        }
    }

    /** Another app's, which never gives any of it. */
    private class Stalled : PickedFile {
        override val name = "a"
        override val type = ""
        override val size = 10L
        val reads = java.util.concurrent.CountDownLatch(1)
        val closed = java.util.concurrent.CountDownLatch(1)

        override fun open() =
            object : java.io.InputStream() {
                override fun read(): Int {
                    reads.countDown()
                    closed.await()
                    throw IOException("closed")
                }

                override fun close() = closed.countDown()
            }

        override fun release() = Unit
    }

    private inner class Shell : DeviceShell {
        @Volatile override var isOnScreen = true
        val picks = ArrayDeque<List<PickedFile>>()
        val asked = mutableListOf<String>()
        var outcome: SavedFile = SavedFile.Saved
        val saved = mutableMapOf<String, String>()
        val progress = CopyOnWriteArrayList<Long>()

        /** Where it was told that the session is refused. */
        val refusedOn = CopyOnWriteArrayList<Thread>()

        /** What happens while the user is asked where a file goes. */
        var choosing: () -> Unit = {}

        /** The user's own cancel of the save under way. */
        @Volatile var user = HttpCancellation()

        override fun pick(pick: DevicePick, session: HttpCancellation) = picks.removeFirst()

        override fun open(url: String): Boolean {
            asked += url
            return !url.startsWith("tel:")
        }

        override fun copy(text: String) {
            asked += text
        }

        override fun named(name: String, type: String) = if (type.isEmpty()) name else "$name.of-${type.substringAfter('/')}"

        /** What was shared: words, or a file's name and content. */
        val shared = mutableListOf<String>()
        val toShare = mutableListOf<File>()
        var unshared: DeviceRefusal? = null

        override fun beginShare() = File(directory, "share-${toShare.size}").apply { mkdirs() }.also { toShare += it }

        /** What happens before the sheet can show. */
        var preparing: () -> Unit = {}

        override fun share(share: DeviceShare, wanted: () -> Boolean) {
            unshared?.let { throw it }
            preparing()
            if (!wanted()) throw DeviceRefusal("failed", "Nobody wants it.")
            shared +=
                when (share) {
                    is DeviceShare.Words -> "${share.text} ${share.url}"
                    is DeviceShare.Content -> "${share.file.name} ${share.type}: ${share.file.readText()}"
                }
        }

        override fun save(given: HttpCancellation, fetch: (File, HttpCancellation) -> File?): SavedFile {
            user = HttpCancellation()
            given.onCancel(user::cancel)
            // As the phone does: on a thread of its own.
            val file = background.submit<File?> { fetch(directory, user) }.get() ?: return if (user.isCancelled) SavedFile.Cancelled else SavedFile.Nothing
            choosing()
            if (outcome == SavedFile.Saved) saved[file.name] = file.readText()
            return outcome
        }

        override fun send(event: String, data: Map<String, Any?>) {
            assertEquals(HostEvents.FILES_PROGRESS, event)
            progress += data["sent"] as Long
        }

        override fun unauthorized() {
            refusedOn += Thread.currentThread()
        }
    }

    private class Asked(val method: String, val path: String, val headers: Map<String, String>, val body: ByteArray)

    private val requests = CopyOnWriteArrayList<Asked>()
    private var answer: (HttpExchange) -> Unit = { it.sendResponseHeaders(200, -1) }
    private lateinit var server: HttpServer
    private val origin
        get() = "http://127.0.0.1:${server.address.port}"

    private val directory: File = Files.createTempDirectory("device").toFile()
    private val shell = Shell()
    private lateinit var device: AppDevice
    private val background = Executors.newCachedThreadPool { Thread(it).apply { isDaemon = true } }

    @BeforeTest
    fun start() {
        server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.executor = background
        server.createContext("/") { exchange ->
            // One cut off is none.
            val body = exchange.requestBody.readBytes()
            val headers = exchange.requestHeaders.entries.associate { (name, values) -> name.lowercase() to values.first() }
            requests += Asked(exchange.requestMethod, exchange.requestURI.toString(), headers, body)
            exchange.use(answer)
        }
        server.start()
        device = AppDevice(origin, "a1", "sample", shell)
    }

    @AfterTest
    fun stop() {
        device.end()
        server.stop(0)
        background.shutdownNow()
        directory.deleteRecursively()
    }

    private fun answers(status: Int, body: String = "", vararg headers: Pair<String, String>) {
        answer = { exchange ->
            for ((name, value) in headers) exchange.responseHeaders.add(name, value)
            val bytes = body.toByteArray()
            exchange.sendResponseHeaders(status, if (bytes.isEmpty()) -1 else bytes.size.toLong())
            if (bytes.isNotEmpty()) exchange.responseBody.write(bytes)
        }
    }

    private fun pick(vararg files: PickedFile): Map<String, Any?> {
        shell.picks += files.toList()
        return device.call(DeviceCall.Pick(DevicePick(false, emptyList(), true)))
    }

    @Suppress("UNCHECKED_CAST")
    private fun Map<String, Any?>.files() = this["files"] as List<Map<String, Any?>>

    private fun hold(name: String, content: ByteArray) = pick(Picked(name, content)).files().single()["id"] as String

    private fun upload(transfer: String, id: String, path: String = "/files") = device.call(DeviceCall.Upload(transfer, id, path, "PUT"))

    private fun save(path: String, name: String? = null) = device.call(DeviceCall.SaveFrom("s", path, name))

    @Test
    fun aPickedFileIsTheSessionsUntilItIsReleased() {
        val picked = listOf(Picked("a b.csv", "é".toByteArray()), Picked("a b.csv", ByteArray(0)), Picked("large", ByteArray(DeviceCall.MAX_CONTENT + 1)))
        val files = pick(*picked.toTypedArray()).files()
        assertEquals(mapOf("name" to "a b.csv", "size" to 2L, "type" to "text/csv"), files[0] - "id")
        val ids = files.map { it["id"] as String }
        assertEquals("w6k=", device.call(DeviceCall.Read(ids[0]))["content"])
        assertEquals("too_large", device.call(DeviceCall.Read(ids[2]))["code"])
        assertEquals("file_gone", AppDevice(origin, "a1", "sample", shell).call(DeviceCall.Read(ids[0]))["code"])

        device.call(DeviceCall.Release(listOf(ids[0], "unknown")))
        assertEquals("file_gone", device.call(DeviceCall.Read(ids[0]))["code"])
        assertEquals(listOf(true, false, false), picked.map { it.released })
        device.end()
        assertTrue(picked.all { it.released })
        assertEquals("unavailable", device.call(DeviceCall.Read(ids[1]))["code"])
    }

    /** Calls are answered apart, so one may let go of a file before another that uses it opened it. */
    @Test
    fun aFileInUseIsReleasedOnceItsUseEnds() {
        val file = Picked("a.csv", "a".toByteArray())
        val id = pick(file).files().single()["id"] as String
        file.opening = {
            device.call(DeviceCall.Release(listOf(id)))
            assertFalse(file.released)
        }
        assertEquals(200, upload("t", id)["status"])
        assertContentEquals("a".toByteArray(), requests.single().body)
        assertTrue(file.released)
        assertEquals("file_gone", upload("t", id)["code"])
    }

    /** They are answered on a pool of threads: only the order they came in says what the App means. */
    @Test
    fun aReleaseThatOvertakesAnUploadLeavesItItsFile() {
        val file = Picked("a.csv", "a".toByteArray())
        val id = pick(file).files().single()["id"] as String
        val answered = device.expects(mapOf("transfer" to "t", "id" to id, "path" to "/files"))
        device.call(DeviceCall.Release(listOf(id)))
        val late = device.expects(mapOf("id" to id))
        assertFalse(file.released)
        assertEquals(200, upload("t", id)["status"])
        assertFalse(file.released)
        answered()
        assertTrue(file.released)
        late()
        assertEquals("file_gone", upload("t", id)["code"])
        device.expects(null)()
        device.expects(mapOf("id" to 1))()
    }

    /** The app a file comes from may stop halfway; each upload waiting for it would hold one of the few places. */
    @Test
    fun aCancelEndsTheReadingOfAFileThatStalls() {
        for (use in listOf<(String) -> DeviceCall>({ DeviceCall.Upload("t", it, "/files", "PUT") }, { DeviceCall.SharePicked("t", it) })) {
            val file = Stalled()
            val id = pick(file).files().single()["id"] as String
            val answer = background.submit<Map<String, Any?>> { device.call(use(id)) }
            assertTrue(file.reads.await(10, TimeUnit.SECONDS))
            device.call(DeviceCall.Cancel("t"))
            assertEquals("cancelled", answer.get(5, TimeUnit.SECONDS)["code"])
        }
        val file = Stalled()
        val id = pick(file).files().single()["id"] as String
        val answer = background.submit<Map<String, Any?>> { device.call(DeviceCall.Read(id)) }
        assertTrue(file.reads.await(10, TimeUnit.SECONDS))
        device.end()
        assertEquals(false, answer.get(5, TimeUnit.SECONDS)["ok"])
    }

    @Test
    fun aPickOfTooManyHoldsNone() {
        val many = List(AppDevice.MAX_PICKED + 1) { Picked("a", ByteArray(0)) }
        assertEquals("too_many", pick(*many.toTypedArray())["code"])
        assertTrue(many.all { it.released })
        assertEquals(0, pick().files().size)
    }

    @Test
    fun anUploadStreamsTheFileWithTheToken() {
        answers(201, "{}", "content-type" to "application/json")
        val content = ByteArray(3_000_000) { it.toByte() }
        val id = hold("a.csv", content)
        assertEquals(mapOf("ok" to true, "status" to 201, "type" to "application/json", "body" to "{}"), upload("t", id, "/files?name=%C3%A9"))
        val request = requests.single()
        assertEquals("PUT /api/app/a1/hook/files?name=%C3%A9", "${request.method} ${request.path}")
        assertEquals("Bearer sample", request.headers["authorization"])
        assertEquals("streamed", request.headers["x-hatch-body"])
        assertEquals("text/csv", request.headers["content-type"])
        assertEquals("3000000", request.headers["content-length"])
        assertContentEquals(content, request.body)
        assertEquals(3_000_000, shell.progress.last())

        assertEquals(201, upload("t", hold("empty", ByteArray(0)))["status"])
        assertEquals("0", requests.last().headers["content-length"])
        // One that shrank since is not sent as if it were whole.
        val shrunk = pick(Picked("shrunk", ByteArray(10), size = 20)).files().single()["id"] as String
        assertEquals("file_gone", upload("t", shrunk)["code"])
    }

    @Test
    fun whatTheBackendRefusesReachesTheApp() {
        val id = hold("a", "a".toByteArray())
        for (status in listOf(413, 401)) {
            answers(status, "why")
            val (sent, saved) = listOf(upload("t", id), save("/a"))
            assertEquals(listOf(status, status), listOf(sent["status"], saved["status"]))
            assertEquals("why", saved["body"])
            // Java's own client says no more of a refused session.
            if (status != 401) assertEquals("why", sent["body"])
        }
        // Only the thread of the call knows whether a background task made it.
        assertEquals(List(2) { Thread.currentThread() }, shell.refusedOn.toList())
        answers(500, "a".repeat(1024 * 1024 + 1))
        for (answer in listOf(upload("t", id), save("/a"))) assertEquals("failed", answer["code"])
        assertEquals(emptyMap(), shell.saved)
    }

    /** A full disk is no backend that does not answer, and no file that is gone: another try helps with neither. */
    @Test
    fun aFileTheDeviceCannotKeepFails() {
        answers(200, "a,b")
        val id = hold("a.csv", "1".toByteArray())
        // A directory is where the file should go.
        File(directory, "a.csv").mkdirs()
        assertEquals("failed", save("/a.csv")["code"])
        for (call in listOf(DeviceCall.SharePicked("t", id), DeviceCall.ShareFrom("t", "/a.csv", null))) {
            File(directory, "share-${shell.toShare.size}/a.csv").mkdirs()
            assertEquals("failed", device.call(call)["code"], call.toString())
        }
    }

    /** More than Android's share sheet takes comes up nowhere, and the user lands elsewhere. */
    @Test
    fun aTextThatIsTooLongForTheShareSheetIsRefused() {
        val link = "https://example.com/"
        assertEquals("too_large", device.call(DeviceCall.Share("菜".repeat(AppDevice.MAX_SHARED), link))["code"])
        assertEquals(true, device.call(DeviceCall.Share("菜".repeat(AppDevice.MAX_SHARED), null))["ok"])
        assertEquals(1, shell.shared.size)
    }

    @Test
    fun theTokenGoesNowhereElse() {
        val id = hold("a", "a".toByteArray())
        for (path in listOf("/../../a2/hook/a", "https://evil.example/a", "a", "//evil.example/a")) {
            for (answer in listOf(upload("t", id, path), save(path))) assertEquals("not_allowed", answer["code"], path)
        }
        assertEquals(0, requests.size)
        answers(302, "", "location" to "/api/app/a1/hook/b")
        for (answer in listOf(upload("t", id), save("/a"))) assertEquals("not_allowed", answer["code"])
        assertEquals(2, requests.size)
    }

    /** The App or the end of the session stops it, and the backend never has the whole file. */
    @Test
    fun anUploadThatIsStopped() {
        val slow = java.net.ServerSocket(0, 1, java.net.InetAddress.getByName("127.0.0.1"))
        thread(isDaemon = true) {
            // Takes the start of each and no more.
            val taken = mutableListOf<java.net.Socket>()
            runCatching { while (true) taken += slow.accept().also { it.getInputStream().read(ByteArray(1024)) } }
        }
        slow.use {
            val device = AppDevice("http://127.0.0.1:${slow.localPort}", "a1", "sample", shell)
            shell.picks += listOf(Picked("large", ByteArray(60_000_000)))
            val id = device.call(DeviceCall.Pick(DevicePick(false, emptyList(), false))).files().single()["id"] as String
            for ((stop, expected) in listOf({ device.call(DeviceCall.Cancel("t")) } to "cancelled", device::end to "unavailable")) {
                shell.progress.clear()
                val sends = background.submit<Map<String, Any?>> { device.call(DeviceCall.Upload("t", id, "/a", "POST")) }
                while (shell.progress.isEmpty() && !sends.isDone) Thread.sleep(5)
                stop()
                assertEquals(expected, sends.get(20, TimeUnit.SECONDS)["code"])
            }
        }
    }

    /** Whoever takes no more of it and stays, such as a proxy in between; also when it answered. */
    @Test
    fun anUploadTheNetworkTakesNoMoreOfEnds() {
        val over = java.util.concurrent.CountDownLatch(1)
        java.net.ServerSocket(0, 5, java.net.InetAddress.getByName("127.0.0.1")).use { full ->
            background.submit {
                full.accept().use {
                    it.getInputStream().read()
                    Thread.sleep(300)
                    it.getOutputStream().write("HTTP/1.1 413 x\r\nContent-Length: 3\r\n\r\nwhy".toByteArray())
                    over.await(20, TimeUnit.SECONDS)
                }
            }
            val device = AppDevice("http://127.0.0.1:${full.localPort}", "a1", "sample", shell, standstillMillis = 500)
            shell.picks += listOf(Picked("large", ByteArray(60_000_000)))
            val id = device.call(DeviceCall.Pick(DevicePick(false, emptyList(), false))).files().single()["id"] as String
            val answer = background.submit<Map<String, Any?>> { device.call(DeviceCall.Upload("t", id, "/a", "POST")) }
            try {
                assertEquals("unavailable", answer.get(10, TimeUnit.SECONDS)["code"])
            } finally {
                over.countDown()
                device.end()
            }
        }
        // One that is sent waits for its answer.
        answer = {
            Thread.sleep(1_500)
            it.sendResponseHeaders(200, -1)
        }
        val patient = AppDevice(origin, "a1", "sample", shell, standstillMillis = 500)
        shell.picks += listOf(Picked("small", ByteArray(3)))
        val id = patient.call(DeviceCall.Pick(DevicePick(false, emptyList(), false))).files().single()["id"] as String
        assertEquals(200, patient.call(DeviceCall.Upload("t", id, "/a", "POST"))["status"])
        patient.end()
    }

    /** Neither the network nor another app says that no more comes. */
    @Test
    fun anUploadOfWhichNothingMovesEnds() {
        val slow = java.net.ServerSocket(0, 5, java.net.InetAddress.getByName("127.0.0.1"))
        slow.use {
            val device = AppDevice("http://127.0.0.1:${slow.localPort}", "a1", "sample", shell, silenceMillis = 500, standstillMillis = 500)
            val stalled = Stalled()
            for (file in listOf(Picked("large", ByteArray(60_000_000)), stalled)) {
                shell.picks += listOf(file)
                val id = device.call(DeviceCall.Pick(DevicePick(false, emptyList(), false))).files().single()["id"] as String
                val answer = background.submit<Map<String, Any?>> { device.call(DeviceCall.Upload("t", id, "/a", "POST")) }
                assertEquals("unavailable", answer.get(10, TimeUnit.SECONDS)["code"])
            }
            device.end()
        }
    }

    @Test
    fun onlySoManyAtOnceAndEachUnderItsOwnName() {
        val held = java.util.concurrent.CountDownLatch(1)
        answer = {
            held.await(20, TimeUnit.SECONDS)
            it.sendResponseHeaders(200, -1)
        }
        val id = hold("a", "a".toByteArray())
        val first = List(AppDevice.MAX_TRANSFERS) { background.submit<Map<String, Any?>> { upload("t$it", id) } }
        while (requests.size < AppDevice.MAX_TRANSFERS) Thread.sleep(5)
        assertEquals("too_many", upload("t9", id)["code"])
        assertEquals("invalid_argument", upload("t0", id)["code"])
        held.countDown()
        for (one in first) assertEquals(200, one.get(20, TimeUnit.SECONDS)["status"])
    }

    @Test
    fun aSavedFileAndItsName() {
        answers(200, "a,b", "content-disposition" to "attachment; filename=\"../b.csv\"")
        val saves = mutableListOf(save("/named"), save("/named", "mine.csv"))
        answers(200, "a,b")
        saves += save("/x/%E8%8F%9C.csv?a=/c")
        saves += device.call(DeviceCall.SaveContent("s", "own".toByteArray(), "own", "a/b"))
        assertTrue(saves.all { it == mapOf("ok" to true, "result" to "saved") }, saves.toString())
        assertEquals(mapOf("b.csv" to "a,b", "mine.csv" to "a,b", "菜.csv" to "a,b", "own.of-b" to "own"), shell.saved.toMap())
        assertEquals(List(3) { "Bearer sample" }, requests.map { it.headers["authorization"] })
        shell.outcome = SavedFile.Cancelled
        assertEquals("cancelled", save("/named")["result"])
        shell.outcome = SavedFile.Failed("no room")
        assertEquals("failed", save("/named")["code"])
    }

    @Test
    fun anAppSharesWordsAndFiles() {
        val link = "https://example.com/"
        answers(200, "a,b")
        val gone = Picked("gone", "1".toByteArray())
        val calls =
            listOf(
                DeviceCall.Share("Beds", link),
                DeviceCall.SharePicked("t", hold("a b.csv", "1".toByteArray())),
                DeviceCall.ShareContent("t", "own".toByteArray(), "../own", "text/x-own"),
                DeviceCall.ShareFrom("t", "/x/%E8%8F%9C.csv?a=/c", null),
            )
        for (call in calls) assertEquals(mapOf<String, Any?>("ok" to true), device.call(call))
        assertEquals(listOf("Beds $link", "a b.csv text/csv: 1", "own.of-x-own text/x-own: own", "菜.csv : a,b"), shell.shared)
        assertEquals(listOf("Bearer sample"), requests.map { it.headers["authorization"] })
        // Who gets a file may read it after the App ended.
        assertTrue(shell.toShare.size == 3 && shell.toShare.all { it.exists() })

        val id = pick(gone).files().single()["id"] as String
        gone.release()
        assertEquals("file_gone", device.call(DeviceCall.SharePicked("t", id))["code"])
        answers(404, "No")
        val refused = device.call(DeviceCall.ShareFrom("t", "/none", null))
        assertEquals(listOf(404, "No"), listOf(refused["status"], refused["body"]))
        answers(200, "a")
        shell.unshared = DeviceRefusal("busy", "")
        for (call in calls) assertEquals("busy", device.call(call)["code"])
        shell.unshared = null
        // The user went away while the file came.
        answer = {
            shell.isOnScreen = false
            it.sendResponseHeaders(200, -1)
        }
        assertEquals("not_in_front", device.call(calls.last())["code"])
        assertEquals(4, shell.shared.size)
        assertTrue(shell.toShare.drop(3).none { it.exists() })
    }

    /** Calls are answered apart, so a cancel may come before what it ends. */
    @Test
    fun aCancelThatComesFirstStillEndsWhatItIsFor() {
        val id = hold("a", byteArrayOf(1))
        for (call in listOf(
            DeviceCall.Upload("t", id, "/files", "PUT"), DeviceCall.SaveFrom("t", "/a", null), DeviceCall.SaveContent("t", byteArrayOf(1), "a"),
            DeviceCall.SharePicked("t", id), DeviceCall.ShareFrom("t", "/a", null), DeviceCall.ShareContent("t", byteArrayOf(1), "a"),
        )) {
            device.call(DeviceCall.Cancel("t"))
            assertEquals("cancelled", device.call(call)["code"], "$call")
        }
        assertEquals(0, requests.size)
        assertEquals(emptyMap(), shell.saved)
        assertEquals(emptyList(), shell.shared)
        assertEquals("saved", device.call(DeviceCall.SaveContent("t", byteArrayOf(1), "a"))["result"])
    }

    @Test
    fun noSheetShowsForWhatTheAppCancelledMeanwhile() {
        shell.preparing = { device.call(DeviceCall.Cancel("t")) }
        assertEquals("cancelled", device.call(DeviceCall.ShareContent("t", byteArrayOf(1), "a"))["code"])
        assertEquals(emptyList(), shell.shared)
        assertEquals(false, shell.toShare.single().exists())
    }

    @Test
    fun aSaveTheUserOrTheAppStops() {
        val held = java.util.concurrent.CountDownLatch(1)
        // Before it answers: Java's own connection does not close under a body
        // it reads. Android's does (`NativeDeviceTest`).
        answer = { held.await(20, TimeUnit.SECONDS) }
        for ((stop, expected) in listOf<Pair<() -> Unit, Map<String, Any?>>>(
            { shell.user.cancel() } to mapOf("result" to "cancelled"),
            { device.call(DeviceCall.Cancel("s")).let {} } to mapOf("code" to "cancelled"),
        )) {
            requests.clear()
            val saves = background.submit<Map<String, Any?>> { save("/slow") }
            while (requests.isEmpty()) Thread.sleep(5)
            stop()
            val answer = saves.get(10, TimeUnit.SECONDS)
            for ((key, value) in expected) assertEquals(value, answer[key], answer.toString())
        }
        held.countDown()
    }

    @Test
    fun aFetchedFileIsNamedByWhatTheBackendCallsIt() {
        answers(200, "1", "content-type" to "application/pdf")
        assertEquals("saved", save("/report")["result"])
        assertEquals(setOf("report.of-pdf"), shell.saved.keys.toSet())
        device.call(DeviceCall.ShareFrom("t", "/report", null))
        assertEquals(listOf("report.of-pdf : 1"), shell.shared)
    }

    /** Too late to stop: the file may be where the user wanted it. */
    @Test
    fun aCancelWhileTheUserIsAskedChangesNothing() {
        shell.choosing = { device.call(DeviceCall.Cancel("s")) }
        val call = DeviceCall.SaveContent("s", "a".toByteArray(), "a.txt")
        assertEquals("saved", device.call(call)["result"])
        assertEquals(setOf("a.txt"), shell.saved.keys.toSet())
        shell.outcome = SavedFile.Cancelled
        assertEquals("cancelled", device.call(call)["code"])
    }

    @Test
    fun whatNeedsTheScreen() {
        val id = hold("a", "a".toByteArray())
        val calls =
            listOf(
                DeviceCall.Pick(DevicePick(true, emptyList(), false)),
                DeviceCall.Open("https://example.com/"),
                DeviceCall.Copy("a"),
                DeviceCall.SaveContent("s", ByteArray(0), "a"),
                DeviceCall.Share("a", null),
                DeviceCall.SharePicked("s", id),
                DeviceCall.ShareContent("s", ByteArray(0), "a"),
            )
        shell.isOnScreen = false
        for (call in calls) assertEquals("not_in_front", device.call(call)["code"])
        assertEquals(emptyList(), shell.asked)
        assertEquals(200, upload("t", id)["status"])
        shell.isOnScreen = true
        for (call in calls.drop(1)) assertEquals(true, device.call(call)["ok"])
        assertEquals("no_handler", device.call(DeviceCall.Open("tel:1"))["code"])
        assertEquals(listOf("https://example.com/", "a", "tel:1"), shell.asked)
        assertNull(shell.picks.firstOrNull())
    }
}
