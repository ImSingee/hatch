package dev.hatch.shell

import dev.hatch.app.core.HttpCancellation
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread
import kotlinx.coroutines.CancellationException

/** Fetches a file to the disk: it may be larger than the memory holds. */
object FileFetch {
    /** What the last address answered; [file] is there once its body was wanted and is whole. */
    class Answer(val status: Int, val url: String, val disposition: String?, val type: String?, val file: File? = null)

    /**
     * Asks for [url] and writes the answer to [file] when it is a 2xx that
     * [wanted] takes. [headers] gives what each address is asked with, the
     * ones a redirect leads to as well; without any, the redirect is the
     * answer. Blocks; [cancellation] closes the connection.
     */
    fun get(
        url: String,
        file: File,
        cancellation: HttpCancellation,
        headers: (String) -> Map<String, String>?,
        wanted: (Answer) -> Boolean = { true },
    ): Answer {
        var at = url
        var asked = headers(url) ?: emptyMap()
        repeat(MAX_REDIRECTS) {
            var next: Pair<String, Map<String, String>>? = null
            val answer =
                ask(at, asked, cancellation) { connection ->
                    val answer =
                        Answer(connection.responseCode, at, connection.getHeaderField("Content-Disposition"), connection.contentType)
                    val to = if (answer.status in REDIRECTS) connection.getHeaderField("Location")?.let { follow(at, it) } else null
                    next = to?.let { address -> headers(address)?.let { address to it } }
                    if (answer.status !in 200..299 || !wanted(answer)) return@ask answer
                    val written = file.outputStream().use { out -> connection.inputStream.use { it.copyTo(out, 64 * 1024) } }
                    val length = connection.contentLengthLong
                    if (length >= 0 && written != length) throw IOException("The answer ended early.")
                    Answer(answer.status, at, answer.disposition, answer.type, file)
                }
            val (address, with) = next ?: return answer
            at = address
            asked = with
        }
        throw IOException("Too many redirects.")
    }

    /** The web address a redirect at [url] leads [to]; null for none, or one that gives up TLS. */
    private fun follow(url: String, to: String): String? {
        val next = runCatching { URL(URL(url), to) }.getOrNull() ?: return null
        val kept = next.protocol == "https" || (next.protocol == "http" && url.startsWith("http:"))
        return if (kept) next.toString() else null
    }

    private fun <T> ask(url: String, headers: Map<String, String>, cancellation: HttpCancellation, use: (HttpURLConnection) -> T): T {
        val connection = URL(url).openConnection() as HttpURLConnection
        connection.instanceFollowRedirects = false
        connection.useCaches = false
        connection.connectTimeout = CONNECT_MILLIS
        // The instance packs an App's archive before it answers.
        connection.readTimeout = READ_MILLIS
        // Its length says whether it came whole.
        connection.setRequestProperty("Accept-Encoding", "identity")
        for ((name, value) in headers) connection.setRequestProperty(name, value)
        // The cancel may come from the main thread, which must not do network I/O.
        val forget = cancellation.onCancel { thread { connection.disconnect() } }
        try {
            if (cancellation.isCancelled) throw CancellationException("The download was given up.")
            val result = use(connection)
            // A body the close cut short can end as if it were whole.
            if (cancellation.isCancelled) throw IOException("Closed.")
            return result
        } catch (error: Exception) {
            throw if (cancellation.isCancelled) CancellationException("The download was given up.") else error
        } finally {
            forget()
            connection.disconnect()
        }
    }

    private val REDIRECTS = setOf(301, 302, 303, 307, 308)
    private const val MAX_REDIRECTS = 10
    private const val CONNECT_MILLIS = 30_000
    private const val READ_MILLIS = 150_000
}
