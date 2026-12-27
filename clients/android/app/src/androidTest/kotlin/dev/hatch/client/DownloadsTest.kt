package dev.hatch.client

import android.app.Activity
import android.content.Context
import android.net.Uri
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.hatch.shell.SavedFile
import java.io.File
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executor
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.asExecutor
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Test
import org.junit.runner.RunWith

/** Where the files the user downloads go: into the document they picked, or nowhere. */
@RunWith(AndroidJUnit4::class)
class DownloadsTest {
    private val context: Context = InstrumentationRegistry.getInstrumentation().targetContext
    private val directory = File(context.cacheDir, "downloads-test-${UUID.randomUUID()}").apply { mkdirs() }

    private val document = File(directory, "document")
    private val place = OneDocument(document)
    private val uri = place.uri
    private val offered = CopyOnWriteArrayList<String>()
    private val failures = CopyOnWriteArrayList<String?>()
    private var executor: Executor = Dispatchers.IO.asExecutor()

    /** What dialogs show over, and how many are about to. */
    private var shown: Activity? = null
    private var dialogs = 0
    private val downloads: Downloads by lazy {
        val screen =
            object : Downloads.Screen {
                override val activity: Activity
                    get() = shown ?: error("nothing shows over the screen here")

                override fun clear() {
                    dialogs += 1
                }

                override val canShow = true

                override fun saveFile(name: String, type: String): Boolean {
                    offered += name
                    return true
                }
            }
        Downloads(
            place.context(context),
            File(directory, "staging"),
            MainScope(),
            executor,
            { screen },
        ) { name, _ ->
            failures += name
        }
    }

    @After
    fun cleanUp() {
        directory.deleteRecursively()
    }

    private fun start(origin: String = ORIGIN, page: Downloads.Page? = null) {
        downloads.start(origin, page) { into -> File(into, "a.txt").apply { writeText("new") } }
    }

    private fun onMain(body: suspend () -> Unit) = runBlocking { withContext(Dispatchers.Main) { body() } }

    private suspend fun until(done: () -> Boolean) = withTimeout(10_000) { while (!done()) delay(20) }

    /** A native App says itself what went wrong, also when nothing could begin. */
    @Test
    fun anAppHearsOfASaveThatCouldNotBegin() = onMain {
        executor = Executor { throw RejectedExecutionException() }
        val page = object : Downloads.Page { override val isOnScreen = true }
        // Often enough, and on a busy device, that some end before `hand` returns.
        val busy = AtomicBoolean(true)
        repeat(2 * Runtime.getRuntime().availableProcessors()) { thread { while (busy.get()) Unit } }
        try {
            repeat(300) {
                val outcomes = CopyOnWriteArrayList<SavedFile>()
                downloads.hand(ORIGIN, page, {}, outcomes::add) { _, _ -> null }
                until { outcomes.isNotEmpty() }
                assertTrue(outcomes.single() is SavedFile.Failed, "$outcomes")
            }
        } finally {
            busy.set(false)
        }
        assertEquals(emptyList<String?>(), failures.toList())
    }

    /** The user left before it was said that a file is on its way; they are back before it is there. */
    @Test
    fun aFileStillOnItsWayIsShownOnceTheUserIsBack() {
        ActivityScenario.launch(EngineTestActivity::class.java).use { scenario ->
            scenario.onActivity { shown = it }
            onMain {
                val page = object : Downloads.Page { override var isOnScreen = true }
                val outcomes = CopyOnWriteArrayList<SavedFile>()
                val held = CountDownLatch(1)
                downloads.hand(ORIGIN, page, {}, outcomes::add) { _, _ -> null.also { held.await() } }
                page.isOnScreen = false
                delay(2000)
                assertEquals(0, dialogs)
                page.isOnScreen = true
                downloads.resumed()
                until { dialogs == 1 }
                held.countDown()
                until { outcomes.isNotEmpty() }
            }
        }
    }

    /** The user may pick a file of theirs to write over: it is never deleted, and what went wrong is said. */
    @Test
    fun aDocumentThatHeldSomethingIsNeverDeleted() = onMain {
        document.writeText("mine")
        // The app ended, or the user signed out, before they picked.
        downloads.picked(uri)
        until { failures.size == 1 }
        assertEquals("mine", document.readText())

        place.full = true
        start()
        until { offered.size == 1 }
        downloads.picked(uri)
        until { failures.size == 2 }
        assertEquals("mine", document.readText())

        // The system took the app's temporary files.
        place.full = false
        start()
        until { offered.size == 2 }
        File(directory, "staging").deleteRecursively()
        downloads.picked(uri)
        until { failures.size == 3 }
        assertEquals("mine", document.readText())

        start()
        until { offered.size == 3 }
        downloads.picked(uri)
        until { document.readText() == "new" }
        assertEquals(3, failures.size)
    }

    /** The empty document the picker made for a file that does not come goes again. */
    @Test
    fun anEmptyDocumentGoesWhenItsFileDoesNotCome() = onMain {
        document.createNewFile()
        downloads.picked(uri)
        until { !document.exists() }
        assertFalse(document.exists())
    }

    /** A picker may name one of the app's own files: that is no place the user picked. */
    @Test
    fun aPlaceAmongTheAppsOwnFilesIsNotWritten() = onMain {
        document.writeText("the app's")
        start()
        until { offered.size == 1 }
        downloads.picked(Uri.fromFile(document))
        until { failures.size == 1 }
        assertEquals("the app's", document.readText())
    }

    /** Android takes a user's id before the authority off, before it looks who serves an address. */
    @Test
    fun anAddressWithAUsersIdIsStillTheAppsOwn() {
        val own = "${context.packageName}.files"
        for (authority in listOf(own, "0@$own", "0%40$own", "1@0@$own")) {
            assertFalse(Uri.parse("content://$authority/a").isAnotherApps(context), authority)
        }
        assertTrue(Uri.parse("content://10@com.example.documents/a").isAnotherApps(context))
    }

    /** Each page's user hears that no more start, once. */
    @Test
    fun tooManyIsSaidOncePerPage() = onMain {
        val pages =
            List(2) {
                object : Downloads.Page {
                    override val isOnScreen = true
                }
            }
        for (page in pages) repeat(20) { start(page = page) }
        repeat(2) { for (page in pages) start(page = page) }
        assertEquals(2, failures.size)
    }

    /** One stopped at once is over: it does not count as under way for good. */
    @Test
    fun aDownloadStoppedAtOnceIsOver() = onMain {
        repeat(25) {
            start("https://left.example.test")
            downloads.stopAll("https://left.example.test")
            delay(10)
        }
        start()
        until { offered.isNotEmpty() }
        assertTrue(failures.isEmpty())
    }

    private companion object {
        const val ORIGIN = "https://hatch.example.test"
    }
}
