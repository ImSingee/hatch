package dev.hatch.client

import android.app.Activity
import android.content.ContentProvider
import android.content.ContentResolver
import android.content.ContentValues
import android.content.Context
import android.content.ContextWrapper
import android.content.pm.ProviderInfo
import android.net.Uri
import android.os.Bundle
import android.os.ParcelFileDescriptor
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.io.FileNotFoundException
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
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

    /** The device's one document, as the system's picker gives it. */
    private val document = File(directory, "document")
    private val uri: Uri = Uri.parse("content://$AUTHORITY/document/document")

    /** The document takes no writing. */
    private var full = false
    private val provider =
        object : ContentProvider() {
            override fun onCreate() = true

            override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
                if (full && 'w' in mode) throw FileNotFoundException("full")
                return ParcelFileDescriptor.open(document, ParcelFileDescriptor.parseMode(mode))
            }

            override fun call(authority: String, method: String, arg: String?, extras: Bundle?): Bundle {
                if (method == "android:deleteDocument") document.delete()
                return Bundle()
            }

            override fun getType(uri: Uri) = "text/plain"

            override fun query(uri: Uri, projection: Array<String>?, selection: String?, arguments: Array<String>?, order: String?) = null

            override fun insert(uri: Uri, values: ContentValues?) = null

            override fun update(uri: Uri, values: ContentValues?, selection: String?, arguments: Array<String>?) = 0

            override fun delete(uri: Uri, selection: String?, arguments: Array<String>?) = 0
        }

    private val offered = CopyOnWriteArrayList<String>()
    private val failures = CopyOnWriteArrayList<String?>()
    private val downloads: Downloads by lazy {
        provider.attachInfo(context, ProviderInfo().apply { authority = AUTHORITY })
        val resolver = ContentResolver.wrap(provider)
        val screen =
            object : Downloads.Screen {
                override val activity: Activity
                    get() = error("nothing shows over the screen here")

                override val canShow = true

                override fun saveFile(name: String, type: String): Boolean {
                    offered += name
                    return true
                }
            }
        Downloads(
            object : ContextWrapper(context) {
                override fun getContentResolver() = resolver
            },
            File(directory, "staging"),
            MainScope(),
            Dispatchers.IO.asExecutor(),
            { screen },
        ) { name, _ ->
            failures += name
        }
    }

    @After
    fun cleanUp() {
        directory.deleteRecursively()
    }

    private fun start(origin: String = ORIGIN) {
        downloads.start(origin) { into -> File(into, "a.txt").apply { writeText("new") } }
    }

    private fun onMain(body: suspend () -> Unit) = runBlocking { withContext(Dispatchers.Main) { body() } }

    private suspend fun until(done: () -> Boolean) = withTimeout(10_000) { while (!done()) delay(20) }

    /** The user may pick a file of theirs to write over: it is never deleted, and what went wrong is said. */
    @Test
    fun aDocumentThatHeldSomethingIsNeverDeleted() = onMain {
        document.writeText("mine")
        // The app ended, or the user signed out, before they picked.
        downloads.picked(uri)
        until { failures.size == 1 }
        assertEquals("mine", document.readText())

        full = true
        start()
        until { offered.size == 1 }
        downloads.picked(uri)
        until { failures.size == 2 }
        assertEquals("mine", document.readText())

        // The system took the app's temporary files.
        full = false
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
        const val AUTHORITY = "dev.hatch.test.documents"
        const val ORIGIN = "https://hatch.example.test"
    }
}
