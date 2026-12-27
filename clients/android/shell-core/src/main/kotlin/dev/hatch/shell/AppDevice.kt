package dev.hatch.shell

import dev.hatch.app.core.DeviceCall
import dev.hatch.app.core.DeviceCallHandler
import dev.hatch.app.core.DevicePick
import dev.hatch.app.core.DeviceRefusal
import dev.hatch.app.core.HostBridge
import dev.hatch.app.core.HostEvents
import dev.hatch.app.core.HttpCancellation
import dev.hatch.app.core.WebhookAddress
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.net.HttpRetryException
import java.net.HttpURLConnection
import java.net.URL
import java.util.Base64
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

/** A file the user picked: where it is only the device knows. */
interface PickedFile {
    val name: String

    /** Its media type, empty when nobody knows. */
    val type: String
    val size: Long

    /** Throws when it is gone. */
    fun open(): InputStream

    /** The App holds it no more. */
    fun release()
}

/** Where a file for the user got to. */
sealed interface SavedFile {
    data object Saved : SavedFile

    /** The user stopped it, or picked no place. */
    data object Cancelled : SavedFile

    /** Nothing was there to save: the fetch said why. */
    data object Nothing : SavedFile

    data class Failed(val why: String) : SavedFile
}

/** What the user is offered to share. */
sealed interface DeviceShare {
    /** A text, a link or both. */
    data class Words(val text: String?, val url: String?) : DeviceShare

    /** [type] is its media type as an App or another app wrote it, empty when nobody knows. */
    data class Content(val file: File, val type: String) : DeviceShare
}

/** What [AppDevice] has the app do on screen. Called off the main thread; the calls that wait for the user block. */
interface DeviceShell {
    /** Whether the user sees the App now. */
    val isOnScreen: Boolean

    /** Has the user pick; nothing when they changed their mind, or once [session] ended. */
    fun pick(pick: DevicePick, session: HttpCancellation): List<PickedFile>

    /** Whether something on the device opened it. */
    fun open(url: String): Boolean

    fun copy(text: String)

    /** [name] with the ending of the media type [type], when it has none and there is one. */
    fun named(name: String, type: String): String

    /** A new directory for a file to share. It is the caller's until the share sheet has the file. */
    fun beginShare(): File

    /**
     * Shows the share sheet, and does not wait for the user; throws a
     * [DeviceRefusal] when it cannot. None shows once it is not [wanted], which
     * is asked last of all, on the main thread. A file it has stays for a
     * while: who gets it may still read it.
     */
    fun share(share: DeviceShare, wanted: () -> Boolean)

    /**
     * Runs [fetch], showing that a file is on its way, and asks the user where
     * goes what it wrote into the directory it is given. The user, or [given]
     * up, ends it until they are asked.
     */
    fun save(given: HttpCancellation, fetch: (File, HttpCancellation) -> File?): SavedFile

    fun send(event: String, data: Map<String, Any?>)

    /** The instance answered 401. */
    fun unauthorized()
}

/**
 * The calls of `device` for one App session
 * (`docs/app-native-runtime.md`, "Files, links, the clipboard and sharing").
 *
 * The App sees no more than it needs: an id for a file the user picked, never
 * its address; no way to name an address outside its own webhook; and nothing
 * of what is on the clipboard or of what the user does with a share sheet.
 * What an App holds and moves is its session's, and goes with it.
 */
class AppDevice(
    private val origin: String,
    private val appId: String,
    private val token: String,
    private val shell: DeviceShell,
    /** How long the backend may be silent, or the app a picked file is read from; the platform gives up on a silent backend after five minutes. */
    private val silenceMillis: Long = 6 * 60 * 1000L,
    /**
     * How long the network may take nothing more of a file. The platform takes
     * all of it, also of one that is refused, and may need 20 seconds to start
     * the backend first. Whoever takes no more and stays may have answered:
     * HttpURLConnection does not read before all is sent.
     */
    private val standstillMillis: Long = 2 * 60 * 1000L,
) : DeviceCallHandler {
    /** An upload, a save or a file to share under way. */
    private class Transfer {
        val cancellation = HttpCancellation()

        /** Why it stops, once it does. */
        @Volatile var stopped: DeviceRefusal? = null

        fun stop(why: DeviceRefusal) {
            synchronized(this) { if (stopped == null) stopped = why }
            cancellation.cancel()
        }
    }

    /** A file the App holds, and how many of its calls use it now. */
    private class Held(val id: String, val file: PickedFile) {
        var uses = 0
        var isReleased = false
    }

    private val session = HttpCancellation()
    private val files = mutableMapOf<String, Held>()
    private val transfers = mutableMapOf<String, Transfer>()

    /** Transfers cancelled before their own call came here, which may take longer to read than the cancel; the oldest first. */
    private val early = LinkedHashSet<String>()

    override fun call(call: DeviceCall): Map<String, Any?> {
        if (session.isCancelled) return over().envelope
        return try {
            answer(call)
        } catch (refusal: DeviceRefusal) {
            refusal.envelope
        } catch (error: Exception) {
            // A provider of another app may throw anything.
            HostBridge.refuse("failed", error.toString())
        }
    }

    /**
     * To be told of each call's [input] as it comes, in that order: the calls
     * are answered apart, and one may let go of a file before another that
     * came first uses it. The answer is to run once the call is answered.
     */
    fun expects(input: Any?): () -> Unit {
        val id = (input as? Map<*, *>)?.get("id")
        val held = synchronized(files) { files[id]?.takeIf { !it.isReleased }?.also { it.uses += 1 } } ?: return {}
        return { used(held) }
    }

    /** The session ended: nothing goes on, and no copy stays. */
    fun end() {
        session.cancel()
        val (held, moving) =
            synchronized(files) { (files.values.toList() to transfers.values.toList()).also { files.clear() } }
        moving.forEach { it.stop(over()) }
        held.forEach { it.file.release() }
    }

    private fun cancelled() = DeviceRefusal("cancelled", "The App cancelled this.")

    private fun over() = DeviceRefusal("unavailable", "The App stopped.")

    private fun answer(call: DeviceCall): Map<String, Any?> {
        when (call) {
            is DeviceCall.Pick -> return mapOf("ok" to true, "files" to pick(call.pick))
            is DeviceCall.Read -> return mapOf("ok" to true, "content" to using(call.id, ::read))
            is DeviceCall.Upload -> {
                val url = webhook(call.path)
                return using(call.id) { file -> transferred(call.transfer) { upload(call.transfer, file, url, call.method, it) } }
            }
            is DeviceCall.SaveFrom -> {
                val url = webhook(call.path)
                shown()
                return transferred(call.transfer) { transfer -> save(transfer) { directory, by -> fetch(url, call.name, directory, by) } }
            }
            is DeviceCall.SaveContent -> {
                shown()
                return transferred(call.transfer) { transfer ->
                    save(transfer) { directory, _ -> made(call.content, call.name, call.type, directory) }
                }
            }
            is DeviceCall.Cancel ->
                synchronized(files) {
                    transfers[call.transfer].also {
                        if (it == null && early.add(call.transfer) && early.size > MAX_EARLY) early.remove(early.first())
                    }
                }?.stop(cancelled())
            is DeviceCall.Release ->
                synchronized(files) {
                    call.ids.mapNotNull(files::get).onEach { it.isReleased = true }.filter { it.uses == 0 && files.remove(it.id) != null }
                }.forEach { it.file.release() }
            is DeviceCall.Open -> {
                shown()
                if (!shell.open(call.url)) throw DeviceRefusal("no_handler", "Nothing on this device opens this link.")
            }
            is DeviceCall.Copy -> {
                shown()
                shell.copy(call.text)
            }
            is DeviceCall.Share -> {
                shown()
                if (listOfNotNull(call.text, call.url).sumOf { it.length } > MAX_SHARED) {
                    throw DeviceRefusal("too_large", "At most $MAX_SHARED characters are shared on Android. shareFile() takes more.")
                }
                shell.share(DeviceShare.Words(call.text, call.url)) { true }
            }
            is DeviceCall.SharePicked -> {
                return using(call.id) { file ->
                    shown()
                    transferred(call.transfer) { transfer ->
                        share(transfer, file.type) { directory ->
                            val copy = File(directory, DownloadFile.name(file.name))
                            try {
                                file.open().useUntil(transfer.cancellation) { it.copyInto(copy, transfer.cancellation) }
                            } catch (refusal: DeviceRefusal) {
                                throw refusal
                            } catch (_: Exception) {
                                throw gone(file)
                            }
                            Fetched(copy)
                        }
                    }
                }
            }
            is DeviceCall.ShareFrom -> {
                val url = webhook(call.path)
                shown()
                return transferred(call.transfer) { transfer ->
                    share(transfer) { directory -> fetch(url, call.name, directory, transfer.cancellation) }
                }
            }
            is DeviceCall.ShareContent -> {
                shown()
                return transferred(call.transfer) { transfer -> share(transfer, call.type) { directory -> made(call.content, call.name, call.type, directory) } }
            }
        }
        return mapOf("ok" to true)
    }

    private fun shown() {
        if (!shell.isOnScreen) throw DeviceRefusal("not_in_front", "The App is not on screen.")
    }

    /** The file [id], which stays until [work] is done with it though the App lets go of it meanwhile. */
    private fun <T> using(id: String, work: (PickedFile) -> T): T {
        val held =
            synchronized(files) { files[id]?.also { it.uses += 1 } }
                ?: throw DeviceRefusal("file_gone", "The App does not hold this file.")
        try {
            return work(held.file)
        } finally {
            used(held)
        }
    }

    private fun used(held: Held) {
        val isDone = synchronized(files) { --held.uses == 0 && held.isReleased && files.remove(held.id) != null }
        if (isDone) held.file.release()
    }

    private fun gone(file: PickedFile) = DeviceRefusal("file_gone", "${file.name} can no longer be read.")

    private fun webhook(path: String): String =
        WebhookAddress.of(origin, appId, path)
            ?: throw DeviceRefusal(
                "not_allowed",
                "A file goes to and comes from a path of the App's own webhook only, such as /photos. Refused: ${path.take(200)}",
            )

    // Files the user picks

    private fun pick(pick: DevicePick): List<Map<String, Any?>> {
        shown()
        val picked = shell.pick(pick, session)
        val ids =
            synchronized(files) {
                if (!session.isCancelled && picked.size <= MAX_PICKED && files.size + picked.size <= MAX_HELD) {
                    picked.map { file -> UUID.randomUUID().toString().also { files[it] = Held(it, file) } }
                } else null
            }
        if (ids != null) return picked.zip(ids) { file, id -> mapOf("id" to id, "name" to file.name, "size" to file.size, "type" to file.type) }
        picked.forEach(PickedFile::release)
        throw if (session.isCancelled) over() else tooMany()
    }

    private fun read(file: PickedFile): String {
        val tooLarge = DeviceRefusal("too_large", "An App reads at most 8 MiB of a file. Larger ones go to its backend with upload().")
        if (file.size > DeviceCall.MAX_CONTENT) throw tooLarge
        val content =
            try {
                file.open().useUntil(session) { it.upTo(DeviceCall.MAX_CONTENT) }
            } catch (_: Exception) {
                throw gone(file)
            }
        // It may have grown since.
        return Base64.getEncoder().encodeToString(content ?: throw tooLarge)
    }

    // Files the user shares

    /** Has the user share what [obtain] writes into the directory it gets. */
    private fun share(transfer: Transfer, type: String = "", obtain: (File) -> Fetched): Map<String, Any?> {
        val directory = shell.beginShare()
        var shows = false
        try {
            val fetched = obtain(directory)
            val file = fetched.file ?: return fetched.answer.orEmpty()
            transfer.stopped?.let { throw it }
            shown()
            shell.share(DeviceShare.Content(file, type)) { transfer.stopped == null }
            shows = true
            return mapOf("ok" to true)
        } catch (error: IOException) {
            throw DeviceRefusal("failed", "The file could not be shared: ${error.message}")
        } finally {
            if (!shows) directory.deleteRecursively()
        }
    }

    private fun InputStream.copyInto(file: File, cancellation: HttpCancellation) {
        val buffer = ByteArray(64 * 1024)
        kept { file.outputStream() }.use { to ->
            while (true) {
                if (cancellation.isCancelled) throw IOException("Given up.")
                val count = read(buffer)
                if (count < 0) return
                kept { to.write(buffer, 0, count) }
            }
        }
    }

    /** [write], whose failure is this device's, such as a full disk: neither the backend's nor the file's. */
    private fun <T> kept(write: () -> T): T =
        try {
            write()
        } catch (error: IOException) {
            throw DeviceRefusal("failed", "The file could not be written: ${error.message}")
        }

    // Transfers

    private fun transferred(id: String, work: (Transfer) -> Map<String, Any?>): Map<String, Any?> {
        val transfer = Transfer()
        synchronized(files) {
            if (session.isCancelled) throw over()
            if (early.remove(id)) throw cancelled()
            if (id in transfers) throw DeviceRefusal("invalid_argument", "A transfer needs an id of its own.")
            if (transfers.size >= MAX_TRANSFERS) throw DeviceRefusal("too_many", "At most $MAX_TRANSFERS files at a time.")
            transfers[id] = transfer
        }
        try {
            // Here, on the thread of the call: only that knows whether a background task made it.
            return work(transfer).also { if (it["status"] == 401) shell.unauthorized() }
        } catch (error: Exception) {
            throw transfer.stopped ?: error
        } finally {
            synchronized(files) { transfers.remove(id) }
        }
    }

    private fun upload(id: String, file: PickedFile, url: String, method: String, transfer: Transfer): Map<String, Any?> {
        val content =
            try {
                file.open()
            } catch (_: Exception) {
                throw gone(file)
            }
        val moves = Moves()
        return content.useUntil(transfer.cancellation) {
            moves.watched(transfer) {
                ask(url, method, transfer.cancellation) { connection ->
                    connection.doOutput = true
                    connection.setRequestProperty("x-hatch-body", "streamed")
                    connection.setRequestProperty("Content-Type", file.type.ifEmpty { "application/octet-stream" })
                    connection.setFixedLengthStreamingMode(file.size)
                    send(content, file, connection, transfer, moves) { sent ->
                        shell.send(HostEvents.FILES_PROGRESS, mapOf("transfer" to id, "sent" to sent, "total" to file.size))
                    }
                    judged(connection)
                }
            }
        }
    }

    /** Until when what an upload waits for has to come. A write has no time limit of its own, nor has the read of another app's file. */
    private inner class Moves {
        @Volatile private var until = 0L

        init {
            within(silenceMillis)
        }

        fun within(millis: Long) {
            until = System.nanoTime() + millis * 1_000_000
        }

        /** [work], and the end of [transfer] once nothing moved for too long. */
        fun <T> watched(transfer: Transfer, work: () -> T): T {
            val watch =
                thread(isDaemon = true) {
                    try {
                        while (true) {
                            val left = until - System.nanoTime()
                            if (left <= 0) break
                            // Another wait may have begun since, which is shorter.
                            TimeUnit.NANOSECONDS.sleep(minOf(left, standstillMillis * 1_000_000 / 4))
                        }
                        transfer.stop(DeviceRefusal("unavailable", "Nothing of the file moved for too long."))
                    } catch (_: InterruptedException) {
                        // It is done.
                    }
                }
            try {
                return work()
            } finally {
                watch.interrupt()
            }
        }
    }

    /** Writes [file] as the request's body. */
    private fun send(content: InputStream, file: PickedFile, connection: HttpURLConnection, transfer: Transfer, moves: Moves, progress: (Long) -> Unit) {
        val buffer = ByteArray(64 * 1024)
        var sent = 0L
        var told = System.nanoTime() - PROGRESS_NANOS
        connection.outputStream.use { out ->
            while (sent < file.size) {
                val count =
                    try {
                        content.read(buffer, 0, minOf(buffer.size.toLong(), file.size - sent).toInt())
                    } catch (_: IOException) {
                        -1
                    }
                // Shorter than it was when the user picked it.
                if (count <= 0) throw gone(file)
                moves.within(standstillMillis)
                out.write(buffer, 0, count)
                sent += count
                moves.within(silenceMillis)
                val now = System.nanoTime()
                if (transfer.stopped == null && (sent == file.size || now - told >= PROGRESS_NANOS)) {
                    told = now
                    progress(sent)
                }
            }
        }
    }

    /** What came of a file for the user: it is there, or what the backend answered instead. */
    private class Fetched(val file: File?, val answer: Map<String, Any?>? = null)

    private fun save(transfer: Transfer, fetch: (File, HttpCancellation) -> Fetched): Map<String, Any?> {
        var answer: Map<String, Any?>? = null
        var failure: Exception? = null
        val saved =
            shell.save(transfer.cancellation) { directory, by ->
                try {
                    fetch(directory, by).also { answer = it.answer }.file
                } catch (error: Exception) {
                    failure = error.takeIf { !by.isCancelled }
                    null
                }
            }
        if (saved == SavedFile.Saved) return mapOf("ok" to true, "result" to "saved")
        transfer.stopped?.let { throw it }
        failure?.let {
            throw it as? DeviceRefusal ?: DeviceRefusal("failed", "The file could not be saved: ${it.message}")
        }
        if (saved is SavedFile.Failed) throw DeviceRefusal("failed", saved.why)
        return answer ?: mapOf("ok" to true, "result" to "cancelled")
    }

    private fun made(content: ByteArray, name: String, type: String, directory: File) =
        Fetched(place(name, type, directory).apply { writeBytes(content) })

    /** Where a file goes that is called [name] and is of the media type [type], if either is known. */
    private fun place(name: String, type: String, directory: File) =
        File(directory, DownloadFile.name(shell.named(DownloadFile.name(name), type)))

    private fun fetch(url: String, named: String?, directory: File, by: HttpCancellation): Fetched =
        ask(url, "GET", by) { connection ->
            if (connection.responseCode !in 200..299) return@ask Fetched(null, judged(connection))
            val name = named ?: connection.getHeaderField("Content-Disposition")?.let(DownloadFile::suggested) ?: DownloadFile.nameIn(url)
            val file = place(name.orEmpty(), connection.contentType.orEmpty(), directory)
            val from = connection.inputStream
            val written =
                kept { file.outputStream() }.use { out ->
                    val buffer = ByteArray(64 * 1024)
                    var total = 0L
                    while (true) {
                        val count =
                            try {
                                from.read(buffer)
                            } catch (error: IOException) {
                                throw unanswered(error)
                            }
                        if (count < 0) break
                        kept { out.write(buffer, 0, count) }
                        total += count
                    }
                    total
                }
            val length = connection.contentLengthLong
            if (length >= 0 && written != length) throw unanswered(IOException("it ended early"))
            Fetched(file)
        }

    /** What the backend said, for the App to judge. */
    private fun judged(connection: HttpURLConnection): Map<String, Any?> {
        val status =
            try {
                connection.responseCode
            } catch (retry: HttpRetryException) {
                // Java's own connection keeps what a 401 says of a streamed body to itself.
                return mapOf("ok" to true, "status" to retry.responseCode(), "type" to "", "body" to "")
            }
        if (status in 300..399) throw DeviceRefusal("not_allowed", "The backend answered with a redirect.")
        val body = (if (status >= 400) connection.errorStream else connection.inputStream)?.use { it.upTo(MAX_ANSWER) ?: throw TOO_LONG }
        return mapOf("ok" to true, "status" to status, "type" to connection.contentType.orEmpty(), "body" to String(body ?: ByteArray(0)))
    }

    /** One request to the App's webhook. It follows no redirect, so the token stays with the address it is meant for. */
    private fun <T> ask(url: String, method: String, cancellation: HttpCancellation, use: (HttpURLConnection) -> T): T {
        val connection = URL(url).openConnection() as HttpURLConnection
        connection.requestMethod = method
        connection.instanceFollowRedirects = false
        connection.useCaches = false
        connection.connectTimeout = CONNECT_MILLIS
        connection.readTimeout = silenceMillis.toInt()
        // Its length says whether it came whole.
        connection.setRequestProperty("Accept-Encoding", "identity")
        connection.setRequestProperty("Authorization", "Bearer $token")
        // The cancel may come from the main thread, which must not do network I/O.
        val forget = cancellation.onCancel { thread { connection.disconnect() } }
        try {
            if (cancellation.isCancelled) throw IOException("Given up.")
            val result = use(connection)
            // A body the close cut short can end as if it were whole.
            if (cancellation.isCancelled) throw IOException("Given up.")
            return result
        } catch (error: IOException) {
            throw unanswered(error)
        } finally {
            forget()
            connection.disconnect()
        }
    }

    private fun unanswered(error: IOException) = DeviceRefusal("unavailable", "No answer from the instance: ${error.message}")

    /** All of the stream, or null when it holds more than [most] bytes. */
    private fun InputStream.upTo(most: Int): ByteArray? {
        val out = java.io.ByteArrayOutputStream()
        val buffer = ByteArray(64 * 1024)
        while (true) {
            val count = read(buffer)
            if (count < 0) return out.toByteArray()
            out.write(buffer, 0, count)
            if (out.size() > most) return null
        }
    }

    companion object {
        const val MAX_PICKED = 50
        const val MAX_HELD = 100
        const val MAX_TRANSFERS = 4

        /**
         * Of a text and a link to share. Android hands the share sheet, and
         * then the app the user picks, half a megabyte at most, and says
         * nothing when more does not arrive.
         */
        const val MAX_SHARED = 100_000

        fun tooMany() = DeviceRefusal("too_many", "At most $MAX_PICKED files at once and $MAX_HELD held: release() those that are done.")

        private const val MAX_EARLY = 100
        private const val MAX_ANSWER = 1024 * 1024
        private const val PROGRESS_NANOS = 250_000_000L
        private const val CONNECT_MILLIS = 30_000
        private val TOO_LONG
            get() = DeviceRefusal("failed", "The backend answered with more than 1 MiB.")
    }
}

/**
 * [use], which also closes this once [cancellation] is cancelled: that ends a
 * read of a file whose app stopped halfway and says nothing. On a thread of
 * its own, as closing may wait for that app too.
 */
fun <T> InputStream.useUntil(cancellation: HttpCancellation, work: (InputStream) -> T): T = use {
    val forget = cancellation.onCancel { thread { runCatching(::close) } }
    try {
        work(this)
    } finally {
        forget()
    }
}
