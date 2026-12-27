package dev.hatch.client

import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.net.Uri
import android.provider.DocumentsContract
import android.util.Log
import android.webkit.MimeTypeMap
import dev.hatch.app.core.HttpCancellation
import dev.hatch.shell.DownloadFile
import dev.hatch.shell.FileFetch
import dev.hatch.shell.SavedFile
import dev.hatch.shell.blockingToEnd
import java.io.File
import java.io.IOException
import java.util.UUID
import java.util.concurrent.Executor
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * The files the user downloads (`docs/platform-ui-host.md`, "Downloads"):
 * the instance's, those a web App or a page starts, and those a native App
 * saves. Each is written to a directory of the app's own first; once it is
 * whole, the system asks the user where it goes, one file after another. A
 * download that takes longer shows that it runs, and one that failed says
 * why. Runs on the main thread; it outlives the screen.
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

        /** A dialog is about to show: nothing may fill the screen under it. */
        fun clear() {}

        /** Asks the user, with the system's picker, where a file goes; the answer comes to [picked]. False when the device has none. */
        fun saveFile(name: String, type: String): Boolean
    }

    /**
     * The page that starts a download. One it starts while the user does not
     * see it runs, but waits to be shown until they do, or goes with the page.
     */
    interface Page {
        val isOnScreen: Boolean
    }

    /** Why a file did not come; [status] is what the instance answered, if it did. */
    class Failure(val name: String?, val status: Int?) : IOException("status $status")

    /**
     * [page] started it, if one did; [hidden] while that page has not been on
     * screen since, or for one of [hand] while it is not on screen now.
     */
    private class Item(
        val origin: String,
        val page: Page?,
        val directory: File,
        var hidden: Boolean,
        /** Hears once what came of it, instead of the user ([hand]). */
        var outcome: ((SavedFile) -> Unit)?,
        /** Hears when the user is asked where it goes, and when no more. */
        val asked: (Boolean) -> Unit,
    ) {
        val isHanded = outcome != null
        lateinit var file: File
        var job: Job? = null

        /** It took long enough to show. */
        var slow = false

        fun ended(with: SavedFile) {
            val hears = outcome
            outcome = null
            hears?.invoke(with)
        }
    }

    private val running = mutableListOf<Item>()
    private val ready = mutableListOf<Item>()

    /** What to tell of the downloads a page started while hidden: one failure each, once it shows. */
    private val untold = mutableMapOf<Page, Pair<String?, String>>()

    /** The pages whose user was told that no more downloads start, and that began none since. */
    private val saidFull = mutableSetOf<Page>()

    /** Whether the user uses the app, and nothing of the system lies over it. Main thread. */
    val isInUse: Boolean
        get() = screen()?.canShow == true

    /** Another look at whether the hidden pages show is on its way. */
    private var looking = false

    /** The file the user picks a place for now. */
    private var saving: Item? = null
    private var progress: AlertDialog? = null

    /** This launch's own. */
    private val directory = File(staging, UUID.randomUUID().toString())

    init {
        scope.launch(Dispatchers.IO) { staging.listFiles { it != directory }.orEmpty().forEach { it.deleteRecursively() } }
    }

    /**
     * Runs [fetch], which writes a file of [origin] into the directory it is
     * given and answers it, or null when there is nothing to save. [page]
     * started it, if one did. False when too many are under way already,
     * which a page's user is told here.
     */
    fun start(origin: String, page: Page? = null, refused: () -> Unit = {}, fetch: suspend (File) -> File?): Boolean =
        begin(origin, page, null, {}, refused, fetch) != null

    /** The download it began, which may have ended already; null when too many are under way. */
    private fun begin(
        origin: String,
        page: Page?,
        outcome: ((SavedFile) -> Unit)?,
        asked: (Boolean) -> Unit,
        refused: () -> Unit = {},
        fetch: suspend (File) -> File?,
    ): Item? {
        val hidden = page?.isOnScreen == false
        if ((running + ready + listOfNotNull(saving)).count { it.page === page } >= MOST) {
            Log.w(TAG, "a download did not start: too many are under way")
            if (page != null && saidFull.add(page)) tell(page, hidden, null, text(R.string.download_too_many))
            return null
        }
        saidFull -= listOfNotNull(page)
        val item = Item(origin, page, File(directory, UUID.randomUUID().toString()), hidden, outcome, asked)
        running += item
        item.job =
            // Under way at once: one cancelled before it began would never end.
            scope.launch(start = CoroutineStart.UNDISPATCHED) {
                var file: File? = null
                try {
                    withContext(Dispatchers.IO) { item.directory.mkdirs() }
                    file = fetch(item.directory)
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (error: Exception) {
                    Log.w(TAG, "a download failed: $error")
                    val failure = error as? Failure
                    val why = failure?.status?.let { text(R.string.download_refused, it) } ?: text(R.string.download_lost)
                    if (item.outcome == null) tell(page, item.hidden, failure?.name, why) else item.ended(SavedFile.Failed(why))
                    if (failure?.status == 401) refused()
                } finally {
                    running -= item
                    if (file == null) {
                        if (item.job?.isCancelled != true) item.ended(SavedFile.Nothing)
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
                item.slow = true
                look()
                showProgress()
                lookLater()
            }
        }
        lookLater()
        return item
    }

    /**
     * Like [start], for a native App ([page]), which tells its user itself:
     * [asked] hears when the system's picker shows for the file, which not
     * every one gets to, and when it is gone, before the file is written;
     * [outcome] hears once what came of it. [fetch] blocks off the main
     * thread until its file is there, null when there is none to save.
     * Answers what ends it, until the user is asked where the file goes; null
     * when too many are under way already.
     */
    fun hand(
        origin: String,
        page: Page,
        asked: (Boolean) -> Unit,
        outcome: (SavedFile) -> Unit,
        fetch: (File, HttpCancellation) -> File?,
    ): (() -> Unit)? {
        val item =
            begin(origin, page, outcome, asked) { directory -> blockingToEnd(executor, LIMIT_MILLIS) { fetch(directory, it) } }
                ?: return null
        return {
            item.job?.cancel()
            if (item in ready) drop(listOf(item))
        }
    }

    private fun tell(page: Page?, hidden: Boolean, name: String?, why: String) {
        if (page == null || !hidden) return failed(name, why)
        untold.putIfAbsent(page, name to why)
        lookLater()
    }

    /** What [page] started while hidden is not shown any more: it is gone. */
    fun left(page: Page) {
        untold -= page
        saidFull -= page
        for (item in running.filter { it.page === page && it.hidden }) item.job?.cancel()
        drop(ready.filter { it.page === page && it.hidden })
    }

    private fun drop(items: List<Item>) {
        ready -= items.toSet()
        items.forEach(::discard)
    }

    /** The user wants no file of [page] now: those that wait to be saved go. */
    private fun dropWaiting(page: Page?) {
        if (page != null) drop(ready.filter { it.page === page })
    }

    /** Looks which pages show now: nothing tells when one does. */
    private fun look() {
        for (item in running + ready) if (item.hidden || item.isHanded) item.hidden = item.page?.isOnScreen == false
        for (page in untold.keys.filter { it.isOnScreen }) untold.remove(page)?.let { (name, why) -> failed(name, why) }
    }

    private fun lookLater() {
        if (looking || (untold.isEmpty() && (running + ready).none { it.hidden })) return
        looking = true
        scope.launch {
            delay(LOOK_MILLIS)
            looking = false
            settle()
            showProgress()
            lookLater()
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
        drop(ready.filter { it.origin == origin })
        saving?.takeIf { it.origin == origin }?.let {
            // The system's picker stays; the user hears that the file is gone ([picked]).
            saving = null
            it.asked(false)
            discard(it)
        }
    }

    private fun discard(item: Item) {
        item.ended(SavedFile.Cancelled)
        scope.launch(Dispatchers.IO) { item.directory.deleteRecursively() }
    }

    // On screen

    /** The screen came back, or a new one is there. */
    fun resumed() {
        settle()
        showProgress()
    }

    /** The screen goes away, and what shows over it. */
    fun detached() {
        progress?.dismiss()
        progress = null
    }

    /** Shows what comes next. */
    private fun settle() {
        look()
        lookLater()
        if (running.none { !it.hidden }) detached()
        val screen = screen()?.takeIf { it.canShow } ?: return
        if (saving != null) return
        val item = ready.firstOrNull { !it.hidden } ?: return
        ready -= item
        saving = item
        // An ending the system does not know keeps the name as it is.
        val type = MimeTypeMap.getSingleton().getMimeTypeFromExtension(item.file.extension.lowercase()) ?: "application/octet-stream"
        if (screen.saveFile(item.file.name, type)) return item.asked(true)
        saving = null
        failed(item, text(R.string.download_no_picker))
        discard(item)
    }

    /** The user picked [uri] for the file, or null for none. */
    fun picked(uri: Uri?) {
        val item = saving
        saving = null
        item?.asked(false)
        if (uri == null) {
            item?.let {
                discard(it)
                dropWaiting(it.page)
            }
            return settle()
        }
        scope.launch {
            val why = withContext(Dispatchers.IO) { save(item?.file, uri) }
            if (why != null) failed(item, text(why)) else item?.ended(SavedFile.Saved)
            item?.let(::discard)
            settle()
        }
    }

    private fun failed(item: Item?, why: String) {
        if (item?.outcome == null) failed(item?.file?.name, why) else item.ended(SavedFile.Failed(why))
    }

    /**
     * Writes [file] into the document [uri] the user picked, and answers why
     * not. It is gone when the app ended, or the user signed out, before they
     * picked. The document may be a file of theirs to write over: only one
     * that held nothing is taken away again. An address into this app's own
     * files, which a picker could name too, is none they picked.
     */
    private fun save(file: File?, uri: Uri): Int? {
        if (!uri.isAnotherApps(context)) return R.string.download_not_saved
        val empty = isEmpty(uri)
        val why =
            if (file?.isFile != true) {
                R.string.download_gone
            } else {
                try {
                    file.inputStream().use { input ->
                        val out = context.contentResolver.openOutputStream(uri, "wt") ?: throw IOException("no stream")
                        out.use { input.copyTo(it) }
                    }
                    return null
                } catch (error: Exception) {
                    // A provider may throw anything.
                    Log.w(TAG, "a download could not be saved: $error")
                    R.string.download_not_saved
                }
            }
        if (empty) {
            runCatching { DocumentsContract.deleteDocument(context.contentResolver, uri) }
                .onFailure { Log.w(TAG, "an empty file stays: $it") }
        }
        return why
    }

    /** Whether the document is known to hold nothing, as one the picker just made. */
    private fun isEmpty(uri: Uri): Boolean =
        runCatching { context.contentResolver.openInputStream(uri)?.use { it.read() < 0 } }.getOrNull() ?: false

    private fun showProgress() {
        if (running.none { it.slow && !it.hidden } || progress != null) return
        val screen = screen()?.takeIf { it.canShow } ?: return
        val activity = screen.activity
        screen.clear()
        progress =
            AlertDialog.Builder(activity)
                .setTitle(HostText.get(activity, R.string.downloading))
                .setCancelable(false)
                .setNegativeButton(HostText.get(activity, R.string.cancel)) { _, _ ->
                    progress = null
                    for (item in running.filter { !it.hidden }) {
                        item.job?.cancel()
                        dropWaiting(item.page)
                    }
                }
                .show()
    }

    private fun text(id: Int, vararg arguments: Any): String = HostText.get(context, id, *arguments)

    companion object {
        /** What a file is called until it is whole. */
        const val PARTIAL = "partial"

        /** How many files of one page, or of the UI, may be on their way at once: none can fill the device. */
        private const val MOST = 20

        /** How long a download runs before it shows. */
        private const val QUIET_MILLIS = 700L

        /** How often the hidden pages are looked at. */
        private const val LOOK_MILLIS = 500L

        /** No download runs longer; the user stops one before. */
        private const val LIMIT_MILLIS = 24 * 60 * 60 * 1000L
        private const val TAG = "HatchDownloads"
    }
}

/** Whether another app serves what this address of a picker names. Android drops a user's id before the last `@`. */
internal fun Uri.isAnotherApps(context: Context): Boolean =
    scheme == "content" && authority?.substringAfterLast('@')?.startsWith(context.packageName) != true
