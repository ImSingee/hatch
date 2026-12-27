package dev.hatch.client

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import android.view.View
import android.webkit.MimeTypeMap
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts.PickMultipleVisualMedia
import androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia
import androidx.core.content.FileProvider
import dev.hatch.app.core.DevicePick
import dev.hatch.app.core.DeviceRefusal
import dev.hatch.app.core.HandOff
import dev.hatch.app.core.HttpCancellation
import dev.hatch.shell.AcceptedFiles
import dev.hatch.shell.AppDevice
import dev.hatch.shell.DeviceShare
import dev.hatch.shell.DeviceShell
import dev.hatch.shell.PickedFile
import dev.hatch.shell.SavedFile
import dev.hatch.shell.useUntil
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import kotlin.concurrent.thread

/**
 * What an App's calls of `device` do on screen: the system's pickers, the
 * browser, the clipboard, the share sheet, and the files it saves
 * ([Downloads]). Its calls come off the main thread, and block.
 */
class NativeDevice(
    private val context: Context,
    /** The App's own view. */
    private val view: View,
    private val origin: String,
    private val downloads: Downloads,
    /** Shows the system's picker ([ShellActivity.pickFiles]). */
    private val pickFiles: (Intent, (List<Uri>?) -> Unit) -> Boolean,
    private val send: (String, Map<String, Any?>) -> Unit,
    private val unauthorized: () -> Unit,
) : DeviceShell, Downloads.Page {
    private val main = Handler(Looper.getMainLooper())

    /** How long a file stays for those the user shares it with, who tell nobody when they have read it. */
    var sharedMillis = 60 * 60 * 1000L

    /** How long the share sheet has to come up. */
    var sheetMillis = 10_000L

    /** How many of the system's screens the App waits for, each an app of its own that sends this one to the background. Main thread. */
    private var waiting = 0
    val isPicking: Boolean
        get() = waiting > 0

    /** Set from when the share sheet is asked for until it is there. Main thread. */
    private var opening = false

    /** Whether something of the system's lies over the App, which may show beside or behind it. Main thread. */
    private val isCovered: Boolean
        get() = isPicking || opening || !downloads.isInUse

    /** Asked by [Downloads] on the main thread, and by the App's calls on others. */
    override val isOnScreen: Boolean
        get() = if (Looper.myLooper() == Looper.getMainLooper()) view.isOnScreen else onMain { view.isOnScreen }

    override fun send(event: String, data: Map<String, Any?>) = send.invoke(event, data)

    override fun unauthorized() = unauthorized.invoke()

    private fun onMain(block: () -> Boolean): Boolean = HandOff.ask(main::post, MAIN_MILLIS, block)

    /** Waits until [done], which the main thread answers; false when it did not come to that in time. */
    private fun until(millis: Long, done: () -> Boolean): Boolean {
        val end = System.nanoTime() + millis * 1_000_000
        while (!onMain(done)) if (System.nanoTime() < end) Thread.sleep(20) else return false
        return true
    }

    /** Back from another app's screen, the App shows and is used a moment later: what it does next needs that. */
    private fun returned() {
        until(RETURN_MILLIS) { view.isOnScreen && downloads.isInUse }
    }

    /**
     * Has [show] put a screen of the system or another app over the App, unless
     * the user left the App since its call was checked. It answers why not.
     */
    private fun over(show: () -> DeviceRefusal?) {
        var refusal: DeviceRefusal? = DeviceRefusal("failed", "Nothing came up.")
        onMain {
            refusal = if (view.isOnScreen) show() else DeviceRefusal("not_in_front", "The App is not on screen.")
            true
        }
        refusal?.let { throw it }
    }

    override fun open(url: String): Boolean {
        var opens = true
        over {
            try {
                // Android knows a scheme in small letters only.
                context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url).normalizeScheme()).addCategory(Intent.CATEGORY_BROWSABLE))
            } catch (_: ActivityNotFoundException) {
                opens = false
            }
            null
        }
        return opens
    }

    override fun copy(text: String) =
        context.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("", text))

    override fun named(name: String, type: String): String {
        val ending =
            if ('.' in name) null
            else plain(type)?.takeIf { it != ANY_TYPE }?.let(MimeTypeMap.getSingleton()::getExtensionFromMimeType)
        return if (ending == null) name else "$name.$ending"
    }

    override fun beginShare(): File {
        val directory = File(places.getOrPut(origin) { File(shared(context), UUID.randomUUID().toString()) }, UUID.randomUUID().toString())
        if (!directory.mkdirs()) throw IOException("There is no room for it.")
        return directory
    }

    override fun share(share: DeviceShare, wanted: () -> Boolean) {
        val send = Intent(Intent.ACTION_SEND)
        when (share) {
            is DeviceShare.Words ->
                send
                    .setType("text/plain")
                    .putExtra(Intent.EXTRA_TEXT, listOfNotNull(share.text, share.url).joinToString("\n"))
                    // Without one the system adds the text once more, and half as much of it fits.
                    .clipData = ClipData.newPlainText("", "")
            is DeviceShare.Content -> {
                // An address only the app the user picks may read, and the share sheet to show it.
                val uri = FileProvider.getUriForFile(context.applicationContext, "${context.packageName}.shared", share.file)
                val given = plain(share.type)
                send
                    .setType(given ?: context.applicationContext.contentResolver.getType(uri) ?: ANY_TYPE)
                    .putExtra(Intent.EXTRA_STREAM, uri)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    .clipData = ClipData.newRawUri("", uri)
            }
        }
        over {
            when {
                isCovered -> DeviceRefusal("busy", "A picker, a share sheet or another dialog is open.")
                !wanted() -> DeviceRefusal("cancelled", "The App cancelled this.")
                else -> {
                    context.startActivity(Intent.createChooser(send, null))
                    opening = true
                    null
                }
            }
        }
        val shows = until(sheetMillis) { !downloads.isInUse }
        main.post { opening = false }
        if (!shows) throw DeviceRefusal("failed", "The share sheet did not come up.")
        if (share is DeviceShare.Content) main.postDelayed({ thread { share.file.parentFile?.deleteRecursively() } }, sharedMillis)
    }

    override fun save(given: HttpCancellation, fetch: (File, HttpCancellation) -> File?): SavedFile {
        val outcome = CompletableFuture<SavedFile>()
        main.post {
            if (given.isCancelled) return@post Unit.also { outcome.complete(SavedFile.Cancelled) }
            val asked = { now: Boolean -> waiting += if (now) 1 else -1 }
            val drop = downloads.hand(origin, this, asked, { outcome.complete(it) }, fetch)
            if (drop == null) outcome.complete(SavedFile.Failed("Too many files are on their way.")) else given.onCancel { main.post(drop) }
        }
        return outcome.get().also { returned() }
    }

    override fun pick(pick: DevicePick, session: HttpCancellation): List<PickedFile> {
        val answer = CompletableFuture<List<Uri>?>()
        over {
            if (session.isCancelled) return@over DeviceRefusal("unavailable", "The App stopped.")
            if (isCovered) return@over DeviceRefusal("busy", "Another picker or dialog is open.")
            val shows =
                pickFiles(if (pick.photos) photos(pick) else documents(pick)) {
                    waiting -= 1
                    answer.complete(it)
                }
            // Its answer comes in a later turn of this thread.
            if (shows) null.also { waiting += 1 } else DeviceRefusal("busy", "Another picker is open, or this device has none.")
        }
        // The system's picker stays; what the user picks there goes nowhere.
        val forget = session.onCancel { answer.complete(null) }
        val picked = answer.get().orEmpty()
        forget()
        if (picked.isEmpty()) return emptyList<PickedFile>().also { returned() }
        if (picked.size > AppDevice.MAX_PICKED) throw AppDevice.tooMany()
        val files = mutableListOf<PickedFile>()
        try {
            for (uri in picked) files += picked(uri, session)
        } catch (error: Exception) {
            files.forEach(PickedFile::release)
            throw DeviceRefusal("failed", "A picked file cannot be read: ${error.message}")
        }
        returned()
        return files
    }

    private fun documents(pick: DevicePick): Intent {
        val types = AcceptedFiles.types(pick.types, MimeTypeMap.getSingleton()::getMimeTypeFromExtension, MimeTypeMap.getSingleton()::hasMimeType)
        return Intent(Intent.ACTION_OPEN_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType(types.singleOrNull() ?: "*/*")
            .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, pick.multiple)
            .apply { if (types.size > 1) putExtra(Intent.EXTRA_MIME_TYPES, types.toTypedArray()) }
    }

    /** The photo picker, or the files where a device has none: the app needs no permission for either. */
    private fun photos(pick: DevicePick): Intent {
        val request = PickVisualMediaRequest(if ("video/*" in pick.types) PickVisualMedia.ImageAndVideo else PickVisualMedia.ImageOnly)
        return if (pick.multiple) PickMultipleVisualMedia(AppDevice.MAX_PICKED).createIntent(context, request)
        else PickVisualMedia().createIntent(context, request)
    }

    private fun picked(uri: Uri, session: HttpCancellation): PickedFile {
        val resolver = context.contentResolver
        val named =
            resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
                if (it.moveToFirst() && !it.isNull(0)) it.getString(0) else null
            } ?: uri.lastPathSegment
        val name = named.orEmpty().substringAfterLast('/').take(MAX_NAME).ifEmpty { "file" }
        val type =
            resolver.getType(uri)
                ?: MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase()).orEmpty()
        val opened = resolver.openAssetFileDescriptor(uri, "r") ?: throw IOException("no file")
        opened.use {
            if (it.length >= 0) return Document(context, uri, name, type, it.length, null)
            // One that is made as it is read tells its size to no one before.
            val copy = File(copies(context), UUID.randomUUID().toString()).apply { parentFile?.mkdirs() }
            try {
                it.createInputStream().useUntil(session) { from -> copy.outputStream().use { to -> copy(from, to, session) } }
            } catch (error: Exception) {
                copy.delete()
                throw error
            }
            return Document(context, uri, name, type, copy.length(), copy)
        }
    }

    private fun copy(from: InputStream, to: OutputStream, session: HttpCancellation) {
        val buffer = ByteArray(64 * 1024)
        while (true) {
            if (session.isCancelled) throw IOException("The App stopped.")
            val count = from.read(buffer)
            if (count < 0) return
            to.write(buffer, 0, count)
        }
    }

    private class Document(
        private val context: Context,
        private val uri: Uri,
        override val name: String,
        override val type: String,
        override val size: Long,
        private val copy: File?,
    ) : PickedFile {
        override fun open(): InputStream =
            copy?.inputStream() ?: context.contentResolver.openInputStream(uri) ?: throw IOException("no file")

        override fun release() {
            copy?.delete()
        }
    }

    companion object {
        /** How long a call waits for the main thread. */
        private const val MAIN_MILLIS = 5_000L
        private const val RETURN_MILLIS = 3_000L
        private const val MAX_NAME = 1024

        private const val ANY_TYPE = "application/octet-stream"
        private val TYPE = Regex("[\\w.+-]+/[\\w.+-]+")

        /** The type an App or another app wrote, in small letters and without what follows a `;`; null when it is none. */
        private fun plain(type: String): String? = Intent.normalizeMimeType(type)?.takeIf(TYPE::matches)

        /** This run's own directory in [shared] and in [copies]: what else is there goes ([dropEarlier]). */
        private val RUN = UUID.randomUUID().toString()

        /**
         * The directory of each instance in [shared], whose name tells the
         * apps that get a file nothing. A launch starts with none.
         */
        private val places = ConcurrentHashMap<String, File>()

        /** Files users share from Apps, a directory for each in that of its instance; `res/xml/shared_files.xml` names it too. */
        fun shared(context: Context) = File(context.applicationContext.cacheDir, "shared/$RUN")

        /** What users picked in Apps and shared from them in a run that stopped goes. Off the main thread. */
        fun dropEarlier(context: Context) {
            for (own in listOf(copies(context), shared(context))) own.parentFile?.listFiles { it != own }.orEmpty().forEach { it.deleteRecursively() }
        }

        /**
         * Its session ended: what users shared from the Apps of [origin] goes,
         * as the answer deletes it, off the main thread. What they share from
         * now on is kept apart.
         */
        fun dropShared(origin: String): () -> Unit {
            val place = places.remove(origin)
            return { place?.deleteRecursively() }
        }

        /** Copies of what users picked in Apps. */
        fun copies(context: Context) = File(context.cacheDir, "picked/$RUN")
    }
}
