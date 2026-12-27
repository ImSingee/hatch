package dev.hatch.shell

import java.io.ByteArrayOutputStream

/**
 * Reads the head of one request as it comes in, in whatever pieces. It takes
 * the first request of a connection and nothing after it: a connection is
 * closed after its answer.
 *
 * Android has no reader of requests, and those for the JVM take what other
 * readers of a request take for something else. This one takes what RFC 9112
 * says a sender writes and none of what it lets a reader forgive, as `llhttp`
 * at its strictest on iOS: one space between the parts of the first line,
 * lines that end with `\r\n`, no header over several lines.
 */
internal class DeviceHttpHead {
    sealed interface Read {
        data object More : Read

        /** The whole head, and what of its body came with it. */
        class Whole(val head: DeviceHttp.Head, val body: ByteArray) : Read

        data class Refused(val status: Int) : Read
    }

    private val line = ByteArrayOutputStream()
    private var afterReturn = false
    private var first: Pair<String, ByteArray>? = null
    private val headers = mutableListOf<Pair<String, ByteArray>>()
    private var size = 0
    private var over: Read = Read.More

    /** Takes the next bytes of the connection. Nothing more is read after a head or a refusal. */
    fun read(data: ByteArray): Read {
        if (over is Read.Refused) return over
        var at = 0
        while (over == Read.More && at < data.size) {
            size++
            val status = take(data[at++])
            if (status == DONE) {
                val (method, target) = checkNotNull(first)
                return Read.Whole(DeviceHttp.Head(method, target, headers), data.copyOfRange(at, data.size)).also { over = it }
            }
            if (status != null) over = Read.Refused(status) else if (size == DeviceHttp.MAX_HEAD) over = Read.Refused(431)
        }
        return if (over is Read.Whole) Read.More else over
    }

    /** Takes one byte; the status of a refusal, or [DONE] after the last byte of the head. */
    private fun take(byte: Byte): Int? {
        val letter = byte.toInt() and 0xFF
        if (afterReturn) {
            afterReturn = false
            return if (letter == '\n'.code) ended() else 400
        }
        if (letter == '\r'.code) afterReturn = true
        // At once: what speaks something else ends no line.
        else if (letter < ' '.code && letter != '\t'.code || letter == 0x7F) return 400
        else line.write(letter)
        return null
    }

    /** A line is whole. */
    private fun ended(): Int? {
        val text = line.toString(Charsets.ISO_8859_1.name())
        line.reset()
        if (first == null) {
            // Some senders end the request before with an empty line.
            if (text.isEmpty()) return null
            val parts = text.split(' ')
            // Neither what comes before 1.0 nor what is not read this way.
            if (parts.size != 3 || parts[0] !in METHODS || parts[1].isEmpty() || parts[2] != "HTTP/1.1" && parts[2] != "HTTP/1.0") return 400
            first = parts[0] to parts[1].toByteArray(Charsets.ISO_8859_1)
            return null
        }
        if (text.isEmpty()) return DONE
        val name = text.substringBefore(':', "")
        // Also a line that goes on with the header before: it starts with a space.
        if (!DeviceHttp.isName(name)) return 400
        if (headers.size == DeviceHttp.MAX_HEADERS) return 431
        headers += name.lowercase() to DeviceHttp.trimmed(text.substringAfter(':')).toByteArray(Charsets.ISO_8859_1)
        return null
    }

    private companion object {
        const val DONE = 0

        /** Those registered for HTTP that `llhttp` reads: one that is none is a mistake, or another protocol. */
        val METHODS =
            ("DELETE GET HEAD POST PUT CONNECT OPTIONS TRACE COPY LOCK MKCOL MOVE PROPFIND PROPPATCH SEARCH UNLOCK BIND REBIND UNBIND ACL " +
                    "REPORT MKACTIVITY CHECKOUT MERGE M-SEARCH NOTIFY SUBSCRIBE UNSUBSCRIBE PATCH PURGE MKCALENDAR LINK UNLINK SOURCE QUERY")
                .split(' ')
                .toSet()
    }
}
