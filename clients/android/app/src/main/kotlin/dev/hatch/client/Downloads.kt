package dev.hatch.client

import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.net.Uri
import android.provider.DocumentsContract
import android.util.Log
import android.webkit.MimeTypeMap
import dev.hatch.shell.DownloadFile
import dev.hatch.shell.FileFetch
import dev.hatch.shell.blockingToEnd
import java.io.File
import java.io.IOException
import java.util.UUID
import java.util.concurrent.Executor
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * The files the user downloads (`docs/platform-ui-host.md`, "Downloads"):
 * the instance's, and those a web App or a page starts. Each is written to a
 * directory of the app's own first; once it is whole, the system asks the
 * user where it goes, one file after another. A download that takes longer
 * shows that it runs, and one that failed says why. Runs on the main thread;
 * it outlives the screen.
 */
class Downloads(
    private val context: Context,
    /** Holds the files on their way; what an earlier launch left in it goes. */
    staging: File,
    private val scope: CoroutineScope,
    private val executor: Executor,
    private val screen: () -> Screen?,
    /** Tells the user that the file (its name, if it is known) did not come, and why. */
    private val failed: (String?, String) -> Unit,
) {
    /** What is on screen: the app's one activity. */
    interface Screen {
        val activity: Activity

        /** Whether the user sees and uses it: only then something shows over it. */
        val canShow: Boolean

        /** Asks the user, with the system's picker, where a file goes; the answer comes to [picked]. False when the device has none. */
        fun saveFile(name: String, type: String): Boolean
    }

    /** Why a file did not come; [status] is what the instance answered, if it did. */
    class Failure(val name: String?, val status: Int?) : IOException("status $status")

    private class Item(val origin: String, val directory: File) {
        lateinit var file: File
        var job: Job? = null
    }

    private val running = mutableListOf<Item>()
    private val ready = mutableListOf<Item>()

    /** The file the user picks a place for now. */
    private var saving: Item? = null
    private var progress: AlertDialog? = null

    /** Some download under way took long enough to show. */
    private var slow = false

    /** This launch's own. */
    private val directory = File(staging, UUID.randomUUID().toString())

    init {
        scope.launch(Dispatchers.IO) { staging.listFiles { it != directory }.orEmpty().forEach { it.deleteRecursively() } }
    }

    /**
     * Runs [fetch], which writes a file of [origin] into the directory it is
     * given and answers it, or null when there is nothing to save.
     */
    fun start(origin: String, refused: () -> Unit = {}, fetch: suspend (File) -> File?) {
        if (running.size + ready.size + (if (saving == null) 0 else 1) >= MOST) {
            Log.w(TAG, "a download did not start: too many are under way")
            return
        }
        val item = Item(origin, File(directory, UUID.randomUUID().toString()))
        running += item
        item.job =
            scope.launch {
                var file: File? = null
                try {
                    withContext(Dispatchers.IO) { item.directory.mkdirs() }
                    file = fetch(item.directory)
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (error: Exception) {
                    Log.w(TAG, "a download failed: $error")
                    val failure = error as? Failure
                    failed(
                        failure?.name,
                        failure?.status?.let { text(R.string.download_refused, it) } ?: text(R.string.download_lost),
                    )
                    if (failure?.status == 401) refused()
                } finally {
                    running -= item
                    if (file == null) {
                        discard(item)
                    } else {
                        item.file = file
                        ready += item
                    }
                    settle()
                }
            }
        scope.launch {
            delay(QUIET_MILLIS)
            if (item in running) {
                slow = true
                showProgress()
            }
        }
    }

    /**
     * Fetches [url] into [directory], asking each address on the way with
     * what [headers] gives for it, and names the file as the answer does,
     * else [named], else by its address. Null for an answer [wanted] does
     * not take.
     */
    suspend fun get(
        url: String,
        directory: File,
        headers: (String) -> Map<String, String>?,
        named: () -> String? = { null },
        wanted: (FileFetch.Answer) -> Boolean = { true },
    ): File? {
        val answer = blockingToEnd(executor, LIMIT_MILLIS) { FileFetch.get(url, File(directory, PARTIAL), it, headers, wanted) }
        val name = answer.disposition?.let(DownloadFile::suggested) ?: named()
        if (answer.status !in 200..299) throw Failure(name?.let(DownloadFile::name), answer.status)
        val file = answer.file ?: return null
        return finish(file, name ?: DownloadFile.nameIn(answer.url), answer.type)
    }

    /** Gives [file], which is whole, the name it is saved under: [name], with the ending of its [type] when it has none. */
    suspend fun finish(file: File, name: String?, type: String?): File =
        withContext(Dispatchers.IO) {
            val plain = DownloadFile.name(name.orEmpty())
            val ending =
                if ('.' in plain) null
                else type?.substringBefore(';')?.trim()?.lowercase()?.let(MimeTypeMap.getSingleton()::getExtensionFromMimeType)
            val named = File(File(file.parentFile, "file").apply { mkdirs() }, if (ending == null) plain else "$plain.$ending")
            if (!file.renameTo(named)) throw IOException("The file could not be named.")
            named
        }

    /** Stops what is on its way from [origin]: the user left it. */
    fun stopAll(origin: String) {
        for (item in running.filter { it.origin == origin }) item.job?.cancel()
        for (item in ready.filter { it.origin == origin }) {
            ready -= item
            discard(item)
        }
        saving?.takeIf { it.origin == origin }?.let {
            // The system's picker stays; what it makes is deleted ([picked]).
            saving = null
            discard(it)
        }
    }

    private fun discard(item: Item) {
        scope.launch(Dispatchers.IO) { item.directory.deleteRecursively() }
    }

    // On screen

    /** The screen came back, or a new one is there. */
    fun resumed() {
        showProgress()
        settle()
    }

    /** The screen goes away, and what shows over it. */
    fun detached() {
        progress?.dismiss()
        progress = null
    }

    /** Shows what comes next. */
    private fun settle() {
        if (running.isEmpty()) {
            slow = false
            detached()
        }
        val screen = screen()?.takeIf { it.canShow } ?: return
        if (saving != null) return
        val item = ready.removeFirstOrNull() ?: return
        saving = item
        // An ending the system does not know keeps the name as it is.
        val type = MimeTypeMap.getSingleton().getMimeTypeFromExtension(item.file.extension.lowercase()) ?: "application/octet-stream"
        if (screen.saveFile(item.file.name, type)) return
        saving = null
        discard(item)
        failed(item.file.name, text(R.string.download_no_picker))
    }

    /** The user picked [uri] for the file, or null for none. */
    fun picked(uri: Uri?) {
        val item = saving
        saving = null
        if (uri == null) {
            item?.let(::discard)
            return settle()
        }
        scope.launch {
            val copied = item != null && withContext(Dispatchers.IO) { copy(item.file, uri) }
            if (!copied) withContext(Dispatchers.IO) { delete(uri) }
            if (item != null) {
                if (!copied) failed(item.file.name, text(R.string.download_not_saved))
                discard(item)
            }
            settle()
        }
    }

    private fun copy(file: File, uri: Uri): Boolean =
        try {
            val out = context.contentResolver.openOutputStream(uri, "wt") ?: throw IOException("no stream")
            out.use { file.inputStream().use { input -> input.copyTo(it) } }
            true
        } catch (error: Exception) {
            // A provider may throw anything.
            Log.w(TAG, "a download could not be saved: $error")
            false
        }

    /** The empty file the picker made goes. */
    private fun delete(uri: Uri) {
        runCatching { DocumentsContract.deleteDocument(context.contentResolver, uri) }.onFailure { Log.w(TAG, "an empty file stays: $it") }
    }

    private fun showProgress() {
        if (!slow || running.isEmpty() || progress != null) return
        val activity = screen()?.takeIf { it.canShow }?.activity ?: return
        progress =
            AlertDialog.Builder(activity)
                .setTitle(HostText.get(activity, R.string.downloading))
                .setCancelable(false)
                .setNegativeButton(HostText.get(activity, R.string.cancel)) { _, _ ->
                    progress = null
                    for (item in running.toList()) item.job?.cancel()
                }
                .show()
    }

    private fun text(id: Int, vararg arguments: Any): String = HostText.get(context, id, *arguments)

    companion object {
        /** What a file is called until it is whole. */
        const val PARTIAL = "partial"

        /** How many files may be on their way at once: a page cannot fill the device. */
        private const val MOST = 20

        /** How long a download runs before it shows. */
        private const val QUIET_MILLIS = 700L

        /** No download runs longer; the user stops one before. */
        private const val LIMIT_MILLIS = 24 * 60 * 60 * 1000L
        private const val TAG = "HatchDownloads"
    }
}
