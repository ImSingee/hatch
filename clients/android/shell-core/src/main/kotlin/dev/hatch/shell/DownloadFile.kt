package dev.hatch.shell

import java.io.ByteArrayOutputStream
import java.util.Base64

/**
 * The files the user downloads (`docs/platform-ui-host.md`, "Downloads"):
 * which addresses of the instance get the session, which answers are files,
 * and what a file is called. The rules of the desktop host
 * (`clients/desktop/crates/core/src/downloads.rs`).
 */
object DownloadFile {
    /** The longest name, in bytes. */
    internal const val LONGEST = 240

    /** The name of a file that has none. */
    const val UNNAMED = "download"

    /**
     * Whether [value] is a file [origin] serves to a signed-in user
     * (`url.open` with `download`): a file of a chat, or an App's archive. No
     * other page of the instance gets the session in a download.
     */
    fun isInstanceFile(value: String, origin: String): Boolean {
        if (value.toByteArray().size > 8192 || !value.startsWith("$origin/")) return false
        val path = value.substring(origin.length + 1).takeWhile { it != '?' && it != '#' }.split('/')
        if (path.size != 4 || path[0] != "api") return false
        val id =
            when {
                path[1] == "agent" && path[2] == "attachments" -> path[3]
                path[1] == "app" && path[3] == "download" -> path[2]
                else -> return false
            }
        return id.length in 1..256 && id.all { it in '0'..'9' || it in 'A'..'Z' || it in 'a'..'z' || it == '_' || it == '-' }
    }

    /**
     * The name a file called [suggested] is saved under: its last component,
     * without what would hide the file or its real ending, or [UNNAMED].
     */
    fun name(suggested: String): String {
        val name = suggested.substringAfterLast('/').substringAfterLast('\\').filterNot(::unseen).trim()
        return if (name.isEmpty() || name.startsWith(".")) UNNAMED else shortened(name)
    }

    /**
     * Control characters, and those that change the order the others show in
     * (`photo<RLO>gpj.exe` would read as `photoexe.jpg`).
     */
    private fun unseen(char: Char): Boolean =
        char.isISOControl() || char == '\u200e' || char == '\u200f' || char in '\u202a'..'\u202e' || char in '\u2066'..'\u2069'

    /** [name] within [LONGEST], its ending kept. */
    private fun shortened(name: String): String {
        if (name.toByteArray().size <= LONGEST) return name
        val dot = name.lastIndexOf('.')
        val ending = if (dot < 0) "" else name.substring(dot).takeIf { it.toByteArray().size <= 32 }.orEmpty()
        // A character takes a byte at least: what is further on never stays.
        var stem = name.dropLast(ending.length).take(LONGEST + 1)
        while (stem.toByteArray().size > LONGEST - ending.toByteArray().size) {
            stem = stem.dropLast(if (stem.last().isLowSurrogate()) 2 else 1)
        }
        return stem + ending
    }

    /** Whether a `content-disposition` header says its answer is a file. */
    fun isAttachment(header: String): Boolean = header.substringBefore(';').trim().equals("attachment", ignoreCase = true)

    /**
     * Whether the answer of an App's backend is a file: it says so
     * ([disposition]), or is of a [type] that is neither a page nor what an
     * action answers.
     */
    fun isFile(disposition: String?, type: String?): Boolean {
        if (disposition != null && isAttachment(disposition)) return true
        val essence = type.orEmpty().substringBefore(';').trim().lowercase()
        return essence.isNotEmpty() && essence !in ANSWERS
    }

    private val ANSWERS = setOf("text/html", "application/xhtml+xml", "application/json", "text/plain")

    /** The file name a `content-disposition` header gives, if any. */
    fun suggested(header: String): String? {
        var plain: String? = null
        for (parameter in parameters(header)) {
            val equals = parameter.indexOf('=')
            if (equals < 0) continue
            val value = parameter.substring(equals + 1).trim()
            when (parameter.substring(0, equals).trim().lowercase()) {
                "filename*" -> {
                    // RFC 5987: it goes before the plain one.
                    val parts = value.split("'", limit = 3)
                    if (parts.size == 3 && parts[0].equals("utf-8", ignoreCase = true)) return String(percentDecoded(parts[2]))
                }
                "filename" -> {
                    val quoted = value.length >= 2 && value.startsWith('"') && value.endsWith('"')
                    plain = if (quoted) value.substring(1, value.length - 1).replace("\\\"", "\"").replace("\\\\", "\\") else value
                }
            }
        }
        return plain
    }

    /** The parameters of a header, split at the semicolons outside quotes. */
    private fun parameters(header: String): List<String> {
        val parts = mutableListOf(StringBuilder())
        var quoted = false
        var escaped = false
        for (char in header) {
            when {
                escaped -> escaped = false
                char == '\\' && quoted -> escaped = true
                char == '"' -> quoted = !quoted
                char == ';' && !quoted -> {
                    parts.add(StringBuilder())
                    continue
                }
            }
            parts.last().append(char)
        }
        return parts.map { it.toString() }
    }

    /** The last component of a web address' path, as a name; null without one. */
    fun nameIn(url: String): String? =
        String(percentDecoded(WebSurface.rawPath(url).substringAfterLast('/'))).ifEmpty { null }

    /** The type and the bytes of a `data:` address; null for one that is none. */
    fun data(url: String): Pair<String, ByteArray>? {
        if (!url.startsWith("data:", ignoreCase = true)) return null
        val comma = url.indexOf(',')
        if (comma < 0) return null
        val head = url.substring(5, comma)
        val body = percentDecoded(url.substring(comma + 1).substringBefore('#'))
        val base64 = head.substringAfterLast(';', "").trim().equals("base64", ignoreCase = true)
        val bytes = if (base64) runCatching { Base64.getMimeDecoder().decode(body) }.getOrNull() ?: return null else body
        return head.substringBefore(';').trim().lowercase().ifEmpty { "text/plain" } to bytes
    }

    private fun percentDecoded(value: String): ByteArray {
        val bytes = value.toByteArray()
        val out = ByteArrayOutputStream(bytes.size)
        var at = 0
        while (at < bytes.size) {
            val high = if (bytes[at] == '%'.code.toByte() && at + 2 < bytes.size) Character.digit(bytes[at + 1].toInt(), 16) else -1
            val low = if (high >= 0) Character.digit(bytes[at + 2].toInt(), 16) else -1
            if (low >= 0) {
                out.write(high * 16 + low)
                at += 3
            } else {
                out.write(bytes[at++].toInt())
            }
        }
        return out.toByteArray()
    }
}
