package dev.hatch.shell

import dev.hatch.app.core.Media
import dev.hatch.app.core.MediaRequest
import java.io.IOException
import java.io.InputStream
import java.io.InterruptedIOException
import java.net.HttpURLConnection
import java.net.SocketTimeoutException
import java.net.URL
import java.util.concurrent.CancellationException
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executor
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

/** Why the bytes of an item do not come. */
class MediaFileException(
    val failure: Media.Failure,
    /** A 401 to a request that had the session's token. */
    val tokenRefused: Boolean = false,
) : IOException("The file does not load: ${failure.wire}.")

/**
 * The bytes of one item, for a player that reads them from any place, each
 * requested under the rules of [dev.hatch.app.core.MediaAddresses], every
 * redirect included (`docs/media.md`). They are of one file: an answer that
 * names another fails.
 *
 * A [Reader] blocks, in one thread at a time; interrupting that ends it at
 * once. [close] may come from any thread.
 */
class MediaFile(
    private val load: MediaLoad,
    /** Where the connections block. */
    private val network: Executor,
    private val retryAfterMillis: Long = 1000,
    /**
     * How long an answer may stand still once it brought bytes, where the
     * rest can be asked for alone: not every lost connection is noticed.
     */
    private val stillnessMillis: Long = 10_000,
) {
    /** What the answers say of the file they are bytes of. */
    private class Version {
        /** A strong `ETag`. */
        var tag: String? = null
        var modified: String? = null

        /** It came in ranges. */
        var ranges = false
    }

    private val version = Version()

    /** How long the file is; null before the first answer. */
    @Volatile
    var length: Long? = null
        private set

    @Volatile private var closed = false
    @Volatile private var connection: HttpURLConnection? = null

    /** The file is another one now: no byte of it follows those of the first. */
    @Volatile private var changed = false

    /** What a [Reader] waits for on [network]. */
    @Volatile private var waited: FutureTask<*>? = null

    /** Ends every request, now and later. */
    fun close() {
        closed = true
        // A disconnect may itself wait for the read under way.
        waited?.cancel(false)
        disconnect()
    }

    /** Off the caller's thread, which may be the main one: that must do no network I/O. */
    private fun disconnect() {
        val connection = connection ?: return
        this.connection = null
        network.execute(connection::disconnect)
    }

    /** The bytes from [position] on, [count] of them or all. */
    fun open(position: Long, count: Long? = null): Reader {
        if (changed) throw MediaFileException(Media.Failure.FAILED)
        // At the end there is nothing to ask for: servers answer that with 416.
        return Reader(position, count).apply { if (length.let { it == null || position < it }) connect() }
    }

    inner class Reader internal constructor(private var offset: Long, private val count: Long?) {
        private val first = offset
        private var stream: InputStream? = null

        /** Bytes to drop: a server without ranges begins at the start. */
        private var skip = 0L

        /** No answer once already since the last byte. */
        private var retried = false

        /** The answer under way brought a byte. */
        private var came = false

        /** What the answer under way still owes of the length it named, if it did: not every client says that it broke off. */
        private var owed = 0L

        /** Its own: a read that was given up may still write there. */
        private var buffer = ByteArray(BUFFER)

        /** The byte after the last one to hand on. */
        private val end: Long
            get() = length!!.let { if (count == null) it else minOf(it, first + count) }

        val remaining: Long
            get() = maxOf(0, end - offset)

        /** Up to [size] bytes, at least one; -1 at the end. */
        fun read(into: ByteArray, at: Int, size: Int): Int {
            if (size == 0) return 0
            while (remaining > 0) {
                var lost = false
                val read =
                    try {
                        val stream = stream ?: throw IOException("No answer.")
                        val most = minOf(buffer.size.toLong(), if (skip > 0) skip else minOf(size.toLong(), remaining)).toInt()
                        val buffer = buffer
                        interruptibly(stillnessMillis.takeIf { came && version.ranges }) { stream.read(buffer, 0, most) }
                    } catch (_: TimeoutException) {
                        // The read given up may still write to the old one.
                        buffer = ByteArray(BUFFER)
                        disconnect()
                        connect()
                        continue
                    } catch (error: InterruptedIOException) {
                        // A timeout is one too, and is no answer.
                        if (error !is SocketTimeoutException) throw error
                        lost = true
                        -1
                    } catch (_: IOException) {
                        lost = true
                        -1
                    }
                if (read > 0) owed -= read
                if (read <= 0) {
                    // A server may send a part of a range: the rest is asked for at once.
                    if (!lost && came && owed <= 0) connect() else again()
                } else if (skip > 0) {
                    // What the player had: a server without ranges sends it
                    // again, and would be asked for ever.
                    skip -= read
                } else {
                    buffer.copyInto(into, at, 0, read)
                    offset += read
                    retried = false
                    came = true
                    return read
                }
            }
            return -1
        }

        fun close() {
            stream = null
            disconnect()
        }

        /** Once more, from the first byte it has not. */
        private fun again() {
            if (retried) throw failed(Media.Failure.NETWORK)
            retried = true
            try {
                Thread.sleep(retryAfterMillis)
            } catch (_: InterruptedException) {
                throw InterruptedIOException("The read was given up.")
            }
            connect()
        }

        internal fun connect() {
            stream = null
            came = false
            var request = load.request
            while (true) {
                if (closed) throw InterruptedIOException("The item was unloaded.")
                val answer =
                    try {
                        ask(request)
                    } catch (error: InterruptedIOException) {
                        if (error !is SocketTimeoutException) throw error
                        return again()
                    } catch (_: IOException) {
                        return again()
                    }
                val status = answer.responseCode
                when {
                    status == 200 || status == 206 -> return begin(answer)
                    status in 300..399 -> {
                        disconnect()
                        request = answer.getHeaderField("location")?.let { load.addresses.redirect(request, it) } ?: throw failed(Media.Failure.NOT_ALLOWED)
                    }
                    else -> throw failed(Media.Failure.of(status), tokenRefused = status == 401 && request.token)
                }
            }
        }

        private fun ask(request: MediaRequest): HttpURLConnection {
            val answer = URL(request.url).openConnection() as HttpURLConnection
            // No library follows a redirect for us: it would copy the token.
            answer.instanceFollowRedirects = false
            answer.useCaches = false
            answer.connectTimeout = TIMEOUT
            answer.readTimeout = TIMEOUT
            answer.setRequestProperty("range", "bytes=$offset-" + if (count == null) "" else "${first + count - 1}")
            (version.tag ?: version.modified)?.let { answer.setRequestProperty("if-range", it) }
            // A compressed answer has other bytes than the ranges count.
            answer.setRequestProperty("accept-encoding", "identity")
            if (request.token) answer.setRequestProperty("authorization", "Bearer ${load.token}")
            connection = answer
            // Closed before it was there to disconnect.
            if (closed) disconnect()
            interruptibly { if (answer.responseCode < 0) throw IOException("Not an HTTP answer.") }
            return answer
        }

        private fun begin(answer: HttpURLConnection) {
            val partial = answer.responseCode == 206
            var whole = answer.contentLengthLong.takeIf { it >= 0 }
            if (partial) {
                val (start, length) = range(answer.getHeaderField("content-range")) ?: throw failed(Media.Failure.FAILED)
                if (start != offset) throw failed(Media.Failure.FAILED)
                whole = length
            }
            if (!isSameFile(answer, whole, partial)) {
                changed = true
                throw failed(Media.Failure.FAILED)
            }
            // The first answer has to say how long it is.
            if (length == null) throw failed(Media.Failure.UNSUPPORTED_SOURCE)
            skip = if (partial) 0 else offset
            owed = answer.contentLengthLong
            stream = answer.inputStream
        }

        private fun failed(why: Media.Failure, tokenRefused: Boolean = false): MediaFileException {
            close()
            return MediaFileException(why, tokenRefused)
        }
    }

    /**
     * Runs [block], which waits for the network, on [network]: a player that
     * seeks or stops interrupts this thread, and a connection hears nothing
     * of that. A [TimeoutException] after [millis]; the block goes on then.
     */
    private fun <T> interruptibly(millis: Long? = null, block: () -> T): T {
        val task = FutureTask(block)
        waited = task
        // Closed before this was there to cancel.
        if (closed) task.cancel(false)
        network.execute(task)
        try {
            return if (millis == null) task.get() else task.get(millis, TimeUnit.MILLISECONDS)
        } catch (_: CancellationException) {
            throw InterruptedIOException("The item was unloaded.")
        } catch (failed: ExecutionException) {
            throw failed.cause as? IOException ?: IOException(failed.cause)
        } catch (_: InterruptedException) {
            disconnect()
            throw InterruptedIOException("The read was given up.")
        }
    }

    /** Whether an answer is of the file the first one was of. It adds what it says of it. */
    private fun isSameFile(answer: HttpURLConnection, whole: Long?, partial: Boolean): Boolean {
        val tag = answer.getHeaderField("etag")?.takeIf { it.startsWith("\"") }
        // A date of this very second names no version: the file may change
        // within it, or the server says "now" each time.
        val modified = answer.getHeaderField("last-modified")?.takeIf { it != answer.getHeaderField("date") }
        val (knownTag, knownModified) = version.tag to version.modified
        when {
            knownTag != null && tag != null -> if (knownTag != tag) return false
            knownModified != null && modified != null -> if (knownModified != modified) return false
            // The whole file, asked for a part of the one it had.
            !partial && (knownTag ?: knownModified) != null && version.ranges -> return false
        }
        if (whole != null && length != null && whole != length) return false
        version.tag = knownTag ?: tag
        version.modified = knownModified ?: modified
        version.ranges = version.ranges || partial
        length = length ?: whole
        return true
    }

    private companion object {
        /** How long an answer may stand still, [stillnessMillis] aside. */
        const val TIMEOUT = 30_000
        const val BUFFER = 64 * 1024

        /** `bytes 0-1/2048`: where it begins and how long the file is. */
        fun range(text: String?): Pair<Long, Long?>? {
            if (text == null || !text.startsWith("bytes ", ignoreCase = true)) return null
            val parts = text.drop(6).split('/')
            if (parts.size != 2) return null
            return (parts[0].substringBefore('-').toLongOrNull() ?: return null) to parts[1].toLongOrNull()
        }
    }
}
