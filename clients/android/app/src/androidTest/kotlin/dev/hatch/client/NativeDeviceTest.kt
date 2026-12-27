package dev.hatch.client

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ClipboardManager
import android.content.ContentProvider
import android.content.ContentResolver
import android.content.ContentValues
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ProviderInfo
import android.database.MatrixCursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.os.Process
import android.view.View
import androidx.core.content.IntentCompat
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.hatch.app.core.DeviceCall
import dev.hatch.app.core.DevicePick
import dev.hatch.app.core.DeviceRefusal
import dev.hatch.app.core.HttpCancellation
import dev.hatch.shell.AppDevice
import dev.hatch.shell.DeviceShare
import dev.hatch.shell.PickedFile
import dev.hatch.shell.SavedFile
import java.io.File
import java.io.FileNotFoundException
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.asExecutor
import org.junit.After
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/** The files the user picks in a native App, as other apps serve them, and those the App saves. */
@RunWith(AndroidJUnit4::class)
class NativeDeviceTest {
    /** Another app's files: `/a.csv` with its size, `/made` one made as it is read, and none else. */
    private inner class Files(private val directory: File) : ContentProvider() {
        fun context(base: Context): Context {
            attachInfo(base, ProviderInfo().apply { authority = "dev.hatch.test.files" })
            val resolver = ContentResolver.wrap(this)
            return object : ContextWrapper(base) {
                override fun getContentResolver() = resolver

                override fun getCacheDir() = directory

                override fun startActivity(intent: Intent) {
                    if (opensNothing) throw ActivityNotFoundException()
                    started += intent
                    if (intent.action == Intent.ACTION_CHOOSER) covered = covers
                }
            }
        }

        override fun onCreate() = true

        override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor =
            when (uri.path) {
                "/a.csv" -> ParcelFileDescriptor.open(File(directory, "a.csv").apply { writeText("a,b") }, ParcelFileDescriptor.MODE_READ_ONLY)
                "/large" -> ParcelFileDescriptor.open(document.file, ParcelFileDescriptor.MODE_READ_ONLY)
                "/made" -> openPipeHelper(uri, "text/plain", null, "made") { out, _, _, _, text ->
                    ParcelFileDescriptor.AutoCloseOutputStream(out).use { it.write(text!!.toByteArray()) }
                }
                "/stalled" -> ParcelFileDescriptor.createPipe().let { (from, to) -> from.also { stalled = to } }
                else -> throw FileNotFoundException()
            }

        override fun getType(uri: Uri) = if (uri.path == "/made") "text/plain" else null

        override fun query(uri: Uri, projection: Array<String>?, selection: String?, arguments: Array<String>?, order: String?) =
            MatrixCursor(arrayOf("_display_name")).apply { addRow(arrayOf(if (uri.path == "/a.csv") "../b c.csv" else null)) }

        override fun insert(uri: Uri, values: ContentValues?) = null

        override fun update(uri: Uri, values: ContentValues?, selection: String?, arguments: Array<String>?) = 0

        override fun delete(uri: Uri, selection: String?, arguments: Array<String>?) = 0
    }

    /** The end of `/stalled` that nobody writes to. */
    @Volatile private var stalled: ParcelFileDescriptor? = null

    /** The screens of other apps the App opened. */
    private val started = CopyOnWriteArrayList<Intent>()
    @Volatile private var opensNothing = false

    /** Whether something of the system lies over the App, as a share sheet does once it is up. */
    @Volatile private var covered = false
    @Volatile private var covers = true
    private val app = InstrumentationRegistry.getInstrumentation().targetContext
    private val directory = File(app.cacheDir, "device-test-${UUID.randomUUID()}").apply { mkdirs() }
    private val context = Files(directory).context(app)
    private val background = Executors.newCachedThreadPool()
    private lateinit var scenario: ActivityScenario<EngineTestActivity>
    private lateinit var view: View
    private lateinit var device: NativeDevice

    /** An App of another instance. */
    private lateinit var other: NativeDevice

    /** The picker is one this app may not start. */
    @Volatile private var refusing = false

    /** The system's pickers under way. */
    private val picks = CopyOnWriteArrayList<Pair<Intent, (List<Uri>?) -> Unit>>()
    private val offered = CopyOnWriteArrayList<String>()
    private val told = CopyOnWriteArrayList<String?>()
    private val document = OneDocument(File(directory, "document"))
    private val downloads by lazy {
        val screen =
            object : Downloads.Screen {
                override val activity: Activity
                    get() = error("nothing shows over the screen here")

                override val canShow
                    get() = !covered

                override fun saveFile(name: String, type: String) = offered.add(name)
            }
        Downloads(document.context(app), File(directory, "staging"), MainScope(), Dispatchers.IO.asExecutor(), { screen }) { name, _ -> told += name }
    }

    @Before
    fun open() {
        scenario = ActivityScenario.launch(EngineTestActivity::class.java)
        scenario.onActivity { activity ->
            view = View(activity)
            activity.setContentView(view)
            fun device(origin: String) =
                NativeDevice(
                    context, view, origin, downloads,
                    { intent, answer -> picks.isEmpty().also { if (refusing) throw SecurityException() else if (it) picks += intent to answer } }, { _, _ -> }, {},
                )
            device = device("https://hatch.example")
            other = device("https://other.example")
        }
        until { device.isOnScreen }
    }

    @After
    fun close() {
        scenario.close()
        background.shutdownNow()
        directory.deleteRecursively()
    }

    private fun until(done: () -> Boolean) {
        val end = System.nanoTime() + TimeUnit.SECONDS.toNanos(10)
        while (!done()) check(System.nanoTime() < end) { "it did not happen" }.also { Thread.sleep(20) }
    }

    private fun onMain(body: () -> Unit) = InstrumentationRegistry.getInstrumentation().runOnMainSync(body)

    private fun pick(pick: DevicePick, session: HttpCancellation = HttpCancellation()): Future<List<PickedFile>> =
        background.submit<List<PickedFile>> { device.pick(pick, session) }.also { until { picks.size == 1 } }

    private fun answer(vararg paths: String) = onMain { picks.removeAt(0).second(paths.map { Uri.parse("content://dev.hatch.test.files/$it") }.ifEmpty { null }) }

    @Test
    fun pickedFilesAreReadWhereTheyAre() {
        val any = DevicePick(false, listOf(".csv", "application/pdf"), true)
        val picking = pick(any)
        val intent = picks.single().first
        assertTrue(intent.getBooleanExtra(Intent.EXTRA_ALLOW_MULTIPLE, false))
        assertTrue("application/pdf" in intent.getStringArrayExtra(Intent.EXTRA_MIME_TYPES)!!)
        assertTrue(device.isPicking, "the session counts as shown")
        assertEquals("busy", assertFailsWith<DeviceRefusal> { device.pick(any, HttpCancellation()) }.code)
        assertTrue(device.isPicking)
        answer("a.csv", "made")
        val (file, made) = picking.get(10, TimeUnit.SECONDS)
        assertFalse(device.isPicking)
        assertEquals(listOf("b c.csv", 3L, "a,b"), listOf(file.name, file.size, file.open().use { String(it.readBytes()) }))
        assertTrue(file.type.startsWith("text/"), file.type)
        // One whose size nobody knows is copied, until the App lets it go.
        val copies = NativeDevice.copies(context)
        assertEquals(1, copies.list()?.size)
        assertEquals(listOf("made", 4L, "text/plain", "made"), listOf(made.name, made.size, made.type, made.open().use { String(it.readBytes()) }))
        made.release()
        assertEquals(0, copies.list()?.size)

        val none = pick(any)
        answer()
        assertEquals(0, none.get(10, TimeUnit.SECONDS).size)
        val lost = pick(any)
        answer("made", "gone")
        assertEquals("failed", (assertFailsWith<java.util.concurrent.ExecutionException> { lost.get(10, TimeUnit.SECONDS) }.cause as DeviceRefusal).code)
        assertEquals(0, copies.list()?.size)
        // The system's picker outlives an App that ends.
        val session = HttpCancellation()
        val late = pick(DevicePick(true, listOf("image/*"), false), session)
        session.cancel()
        assertEquals(0, late.get(10, TimeUnit.SECONDS).size)
        answer("a.csv")
    }

    @Test
    fun anAppHearsWhatCameOfItsFileInsteadOfTheUser() {
        val given = HttpCancellation()
        fun save(given: HttpCancellation = HttpCancellation(), fetch: (File, HttpCancellation) -> File? = { into, _ -> File(into, "a.txt").apply { writeText("new") } }) =
            background.submit<SavedFile> { device.save(given, fetch) }
        val place = File(directory, "document")
        var saves = save()
        until { offered.size == 1 }
        onMain { downloads.picked(document.uri) }
        assertEquals(SavedFile.Saved, saves.get(10, TimeUnit.SECONDS))
        assertEquals("new", place.readText())

        saves = save()
        until { offered.size == 2 }
        var picking = false
        onMain { picking = device.isPicking }
        assertTrue(picking)
        onMain { downloads.picked(null) }
        assertEquals(SavedFile.Cancelled, saves.get(10, TimeUnit.SECONDS))
        assertFalse(device.isPicking)

        document.full = true
        saves = save()
        until { offered.size == 3 }
        onMain { downloads.picked(document.uri) }
        assertTrue(saves.get(10, TimeUnit.SECONDS) is SavedFile.Failed)

        assertEquals(SavedFile.Nothing, save { _, _ -> null }.get(10, TimeUnit.SECONDS))
        // The App takes back what is still on its way.
        val asked = CountDownLatch(1)
        saves = save(given) { _, by ->
            val ended = CompletableFuture<File?>()
            by.onCancel { ended.complete(null) }
            asked.countDown()
            ended.get()
        }
        assertTrue(asked.await(10, TimeUnit.SECONDS))
        given.cancel()
        assertEquals(SavedFile.Cancelled, saves.get(10, TimeUnit.SECONDS))
        assertEquals(3, offered.size)
        assertEquals(emptyList(), told)
    }

    /** Between its check that the App shows and the picker lies a turn of the main thread. */
    @Test
    fun nothingOpensOverWhatTheUserTurnedTo() {
        val any = DevicePick(false, emptyList(), false)
        val session = HttpCancellation().apply { cancel() }
        assertEquals("unavailable", assertFailsWith<DeviceRefusal> { device.pick(any, session) }.code)
        onMain { view.visibility = View.GONE }
        assertEquals("not_in_front", assertFailsWith<DeviceRefusal> { device.pick(any, HttpCancellation()) }.code)
        assertEquals("not_in_front", assertFailsWith<DeviceRefusal> { device.open("https://example.com/") }.code)
        assertEquals(0, picks.size + started.size)
        assertFalse(device.isPicking)
    }

    /** An app that serves a file may stop halfway. */
    @Test
    fun anAppThatEndsWaitsForNoOtherApp() {
        val session = HttpCancellation()
        val picked = pick(DevicePick(false, emptyList(), false), session)
        answer("stalled")
        until { NativeDevice.copies(context).list().orEmpty().isNotEmpty() }
        Thread.sleep(300)
        session.cancel()
        assertFailsWith<java.util.concurrent.ExecutionException> { picked.get(10, TimeUnit.SECONDS) }
        assertEquals(0, NativeDevice.copies(context).list()!!.size)
        stalled!!.close()
    }

    /** Too late to stop: the file goes where the user wants it. */
    @Test
    fun aCancelWhileTheUserIsAskedChangesNothing() {
        val given = HttpCancellation()
        val saves = background.submit<SavedFile> { device.save(given) { into, _ -> File(into, "a.txt").apply { writeText("new") } } }
        until { offered.size == 1 }
        given.cancel()
        onMain {}
        assertFalse(saves.isDone)
        onMain { downloads.picked(document.uri) }
        assertEquals(SavedFile.Saved, saves.get(10, TimeUnit.SECONDS))
        assertEquals("new", File(directory, "document").readText())
    }

    /** One that counted as shown while its file comes would run in the background without end. */
    @Test
    fun anAppPicksOnceItsFileIsThereAndNotBefore() {
        val (asked, there) = CountDownLatch(1) to CountDownLatch(1)
        val saves =
            background.submit<SavedFile> {
                device.save(HttpCancellation()) { into, _ ->
                    asked.countDown()
                    there.await()
                    File(into, "a.txt").apply { writeText("new") }
                }
            }
        assertTrue(asked.await(10, TimeUnit.SECONDS))
        var picking = true
        onMain { picking = device.isPicking }
        there.countDown()
        until { offered.size == 1 }
        assertFalse(picking)
        onMain { picking = device.isPicking }
        assertTrue(picking)
        // The picker is gone, though the file still has to be written there.
        onMain {
            downloads.picked(document.uri)
            picking = device.isPicking
        }
        assertFalse(picking)
        assertEquals(SavedFile.Saved, saves.get(10, TimeUnit.SECONDS))
        assertFalse(device.isPicking)
    }

    /** The user may have turned to another App while the file came. */
    @Test
    fun nobodyIsAskedWhereAFileGoesOverAnotherApp() {
        val (asked, there) = CountDownLatch(1) to CountDownLatch(1)
        val saves =
            background.submit<SavedFile> {
                device.save(HttpCancellation()) { into, _ ->
                    asked.countDown()
                    there.await()
                    File(into, "a.txt").apply { writeText("new") }
                }
            }
        assertTrue(asked.await(10, TimeUnit.SECONDS))
        onMain { view.visibility = View.GONE }
        there.countDown()
        Thread.sleep(1500)
        assertEquals(0, offered.size)
        onMain { view.visibility = View.VISIBLE }
        until { offered.size == 1 }
        onMain { downloads.picked(document.uri) }
        assertEquals(SavedFile.Saved, saves.get(10, TimeUnit.SECONDS))
    }

    @Test
    fun aLaunchDeletesWhatEarlierOnesLeftOnly() {
        val earlier = listOf(NativeDevice.copies(context), NativeDevice.shared(context)).map { File(it.parentFile, "earlier/a.csv").apply { parentFile!!.mkdirs(); writeText("a,b") } }
        val copy = File(NativeDevice.copies(context), "a").apply { parentFile!!.mkdirs(); writeText("a") }
        val shared = device.beginShare()
        NativeDevice.dropEarlier(context)
        assertTrue(copy.exists() && shared.exists())
        assertTrue(earlier.none { it.exists() })
    }

    @Test
    fun aNameWithoutAnEndingGetsThatOfItsType() {
        val names = listOf("report" to "Application/PDF", "page" to "text/html; charset=utf-8", "a.toml" to "text/plain", "raw" to "application/octet-stream", "x" to "", "y" to "no/such")
        assertEquals(listOf("report.pdf", "page.html", "a.toml", "raw", "x", "y"), names.map { (name, type) -> device.named(name, type) })
    }

    @Test
    fun whatIsSharedGoesWithItsOwnInstanceOnly() {
        val (mine, theirs) = device.beginShare() to other.beginShare()
        val delete = NativeDevice.dropShared("https://hatch.example")
        // The user may sign in again and share before that is done.
        val again = device.beginShare()
        delete()
        assertFalse(mine.exists())
        assertTrue(theirs.exists() && again.exists())
        for (origin in listOf("https://hatch.example", "https://other.example")) NativeDevice.dropShared(origin)()
        assertFalse(theirs.exists())
    }

    @Test
    fun aCancelEndsAFileThatStoppedComing() {
        ServerSocket(0, 5, InetAddress.getByName("127.0.0.1")).use { server ->
            val began = LinkedBlockingQueue<Socket>()
            background.submit {
                while (true) {
                    val socket = server.accept()
                    val asked = socket.getInputStream().bufferedReader()
                    while (!asked.readLine().isNullOrEmpty()) Unit
                    socket.getOutputStream().write("HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\nthe first of it".toByteArray())
                    began += socket
                }
            }
            val files = AppDevice("http://127.0.0.1:${server.localPort}", "a1", "sample", device)
            for (call in listOf(DeviceCall.SaveFrom("t", "/slow.csv", null), DeviceCall.ShareFrom("t", "/slow.csv", null))) {
                val answer = background.submit<Map<String, Any?>> { files.call(call) }
                val socket = began.poll(10, TimeUnit.SECONDS)
                Thread.sleep(300)
                // From the main thread, as the App's own: no other is sure to be free.
                onMain { files.call(DeviceCall.Cancel("t")) }
                assertEquals("cancelled", answer.get(10, TimeUnit.SECONDS)["code"])
                socket?.close()
            }
        }
        assertEquals(0, offered.size + started.size)
    }

    /** The usual way of a file that is too large: the backend says so at once, and Node takes the rest for nothing. */
    @Test
    fun aBackendMayRefuseAnUploadBeforeItHasAllOfIt() {
        ServerSocket(0, 5, InetAddress.getByName("127.0.0.1")).use { server ->
            background.submit {
                server.accept().use {
                    val asked = it.getInputStream()
                    var last = ""
                    while (!last.endsWith("\r\n\r\n")) last = (last + asked.read().toChar()).takeLast(4)
                    it.getOutputStream().write("HTTP/1.1 413 x\r\nContent-Length: 3\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nwhy".toByteArray())
                    asked.copyTo(OutputStream.nullOutputStream())
                }
            }
            val files = AppDevice("http://127.0.0.1:${server.localPort}", "a1", "sample", device)
            // More than the sockets take.
            document.file.outputStream().use { out -> repeat(60) { out.write(ByteArray(1_000_000)) } }
            val picks = background.submit<Map<String, Any?>> { files.call(DeviceCall.Pick(DevicePick(false, emptyList(), false))) }
            until { this.picks.size == 1 }
            answer("large")
            val id = (picks.get(10, TimeUnit.SECONDS)["files"] as List<*>).map { (it as Map<*, *>)["id"] as String }.single()
            val answer = background.submit<Map<String, Any?>> { files.call(DeviceCall.Upload("t", id, "/a", "POST")) }.get(20, TimeUnit.SECONDS)
            assertEquals(listOf(413, "text/plain", "why"), listOf(answer["status"], answer["type"], answer["body"]), answer.toString())
        }
    }

    @Test
    fun aSharedFileIsForTheAppTheUserPicksOnly() {
        fun sent(share: DeviceShare): Intent {
            device.share(share) { true }
            covered = false
            val chooser = started.removeAt(0)
            assertEquals(Intent.ACTION_CHOOSER, chooser.action)
            return IntentCompat.getParcelableExtra(chooser, Intent.EXTRA_INTENT, Intent::class.java)!!
        }
        val words = sent(DeviceShare.Words("Beds", "https://example.com/"))
        assertEquals(listOf("text/plain", "Beds\nhttps://example.com/"), listOf(words.type, words.getStringExtra(Intent.EXTRA_TEXT)))

        val file = File(device.beginShare(), "a b.csv").apply { writeText("a,b") }
        val send = sent(DeviceShare.Content(file, ""))
        assertTrue(send.type!!.startsWith("text/"), send.type)
        assertEquals("image/png", sent(DeviceShare.Content(file, "image/png")).type)
        // An App writes what it likes; the apps to share with are found by the plain type.
        assertEquals("text/html", sent(DeviceShare.Content(file, "Text/HTML; charset=utf-8")).type)
        for (none in listOf("*/*", "pdf")) assertTrue(sent(DeviceShare.Content(file, none)).type!!.startsWith("text/"), none)
        assertTrue(send.flags and Intent.FLAG_GRANT_READ_URI_PERMISSION != 0)
        assertEquals(0, send.flags and Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
        val uri = IntentCompat.getParcelableExtra(send, Intent.EXTRA_STREAM, Uri::class.java)!!
        assertEquals("a,b", app.contentResolver.openInputStream(uri)!!.use { String(it.readBytes()) })
        assertFalse(directory.path in uri.toString() || app.cacheDir.path in uri.toString(), uri.toString())
        // Nobody else, such as `adb shell`, and nothing else of the app's.
        assertEquals(PackageManager.PERMISSION_DENIED, app.checkUriPermission(uri, -1, Process.SHELL_UID, Intent.FLAG_GRANT_READ_URI_PERMISSION))
        assertFalse(app.packageManager.resolveContentProvider(uri.authority!!, 0)!!.exported)
        val other = File(app.cacheDir, "other").apply { writeText("x") }
        assertFailsWith<IllegalArgumentException> { device.share(DeviceShare.Content(other, "")) { true } }
        other.delete()

        opensNothing = true
        assertEquals("failed", assertFailsWith<DeviceRefusal> { device.share(DeviceShare.Words("a", null)) { true } }.code)
        opensNothing = false
        pick(DevicePick(false, emptyList(), false))
        assertEquals("busy", assertFailsWith<DeviceRefusal> { device.share(DeviceShare.Words("a", null)) { true } }.code)
        answer()
        assertEquals(0, started.size)
        file.parentFile!!.deleteRecursively()
    }

    /** The sheet lies over an App that still shows, and takes a moment to get there. */
    @Test
    fun nothingComesUpOverAShareSheet() {
        val words = DeviceShare.Words("a", null)
        val any = DevicePick(false, emptyList(), false)
        fun refused(call: () -> Unit) = assertFailsWith<DeviceRefusal> { call() }.code
        covers = false
        val first = background.submit { device.share(words) { true } }
        until { started.size == 1 }
        assertEquals(listOf("busy", "busy"), listOf(refused { device.share(words) { true } }, refused { device.pick(any, HttpCancellation()) }))
        assertFalse(first.isDone)
        covered = true
        first.get(10, TimeUnit.SECONDS)
        assertEquals(listOf("busy", "busy"), listOf(refused { device.share(words) { true } }, refused { device.pick(any, HttpCancellation()) }))
        assertEquals(1, started.size)
        covered = false
        // One that never comes up is none, and holds up no other.
        device.sheetMillis = 300
        assertEquals("failed", refused { device.share(words) { true } })
        covers = true
        device.share(words) { true }
        assertEquals(3, started.size)
    }

    /** The next call of an App that was handed files may open something: the App has to be there again. */
    @Test
    fun aPickEndsOnceTheAppIsInUseAgain() {
        val picking = pick(DevicePick(false, emptyList(), false))
        covered = true
        answer("a.csv")
        Thread.sleep(500)
        assertFalse(picking.isDone)
        covered = false
        assertEquals(1, picking.get(10, TimeUnit.SECONDS).size)
    }

    @Test
    fun aPickerThatMayNotBeStartedBlocksNoOther() {
        refusing = true
        assertEquals("failed", assertFailsWith<DeviceRefusal> { device.pick(DevicePick(false, emptyList(), false), HttpCancellation()) }.code)
        assertFalse(device.isPicking)
        refusing = false
        val next = pick(DevicePick(false, emptyList(), false))
        answer("a.csv")
        assertEquals(1, next.get(10, TimeUnit.SECONDS).size)
    }

    @Test
    fun aTypeTheDeviceDoesNotKnowIsOneOfAnyFile() {
        for ((types, expected) in listOf(
            listOf("application/x-of-its-own") to listOf("*/*"), listOf("application/pdf", "application/x-of-its-own") to listOf("*/*"),
            listOf("application/pdf") to listOf("application/pdf"),
        )) {
            val picking = pick(DevicePick(false, types, false))
            assertEquals(expected, picks.single().first.let { it.getStringArrayExtra(Intent.EXTRA_MIME_TYPES)?.toList() ?: listOf(it.type) })
            answer()
            picking.get(10, TimeUnit.SECONDS)
        }
    }

    @Test
    fun aFileToShareStaysAWhileFromWhenTheSheetHasIt() {
        device.sharedMillis = 1000
        val file = File(device.beginShare(), "a.csv").apply { writeText("a,b") }
        // A large one takes its time to get here.
        Thread.sleep(2000)
        assertTrue(file.exists())
        assertFailsWith<DeviceRefusal> { device.share(DeviceShare.Content(file, "")) { false } }
        assertEquals(0, started.size)
        device.share(DeviceShare.Content(file, "")) { true }
        assertEquals(1, started.size)
        until { !file.parentFile!!.exists() }
    }

    @Test
    fun theLongestTextFitsOnTheClipboard() {
        val clipboard = app.getSystemService(ClipboardManager::class.java)
        val text = "é".repeat(262_144)
        device.copy(text)
        var read = ""
        until {
            onMain { read = clipboard.primaryClip?.getItemAt(0)?.text?.toString().orEmpty() }
            read == text
        }
        onMain { clipboard.clearPrimaryClip() }
    }
}
