package dev.hatch.app.core

import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException

/**
 * A request the player may make: the URL that was checked, which is the one
 * to request, and whether the session's token goes with it.
 */
data class MediaRequest(
    val url: String,
    val token: Boolean,
    /** How many redirects led here. */
    internal val hops: Int = 0,
    /** An upload follows no redirect. */
    internal val follows: Boolean = true,
) {
    /** The URL's path, decoded once. */
    internal val path: String
        get() = MediaAddresses.decode(MediaAddresses.Address.parse(url)?.path.orEmpty().toByteArray()).toString(Charsets.UTF_8)
}

/**
 * Where one App's player may go (`docs/media.md`, "Where the token goes"):
 * the App's own webhook with the session's token, and public `https:`
 * addresses without it. It decides on the finished URL, and again on that of
 * every redirect. The cases it is tested with are
 * `clients/phone-core/fixtures/media/addresses.json`.
 */
class MediaAddresses private constructor(private val origin: Address, private val webhook: String) {
    enum class Use {
        PATH,
        URL,
        ARTWORK,
        UPLOAD,
    }

    /** The first request for an address the App gave; null when it is refused. */
    fun request(address: String, use: Use): MediaRequest? {
        val own = use != Use.URL && (use != Use.ARTWORK || address.startsWith("/"))
        if (!own) {
            val url = Address.parse(address)?.takeIf { it.scheme == "https" } ?: return null
            return MediaRequest(url.text, token = false)
        }
        if (!isStrict(address) || !isClean(address.substringBefore('?'))) return null
        val url = Address.parse(origin.copy(path = "", query = null).text + webhook + address)?.takeIf(::isOwn) ?: return null
        return MediaRequest(url.text, token = true, follows = use != Use.UPLOAD)
    }

    /**
     * The request a redirect of [request] leads to; null when it is refused.
     * A chain that left the App's webhook has no token again.
     */
    fun redirect(request: MediaRequest, location: String): MediaRequest? {
        val target = location.substringBefore('#')
        if (!request.follows || request.hops >= LIMIT || target.isEmpty()) return null
        val url = Address.parse(target, Address.parse(request.url)) ?: return null
        val token = request.token && isOwn(url)
        if (!token && url.scheme != "https") return null
        return MediaRequest(url.text, token, request.hops + 1)
    }

    /** Whether a finished URL is under the App's own webhook. */
    private fun isOwn(url: Address): Boolean =
        url.scheme == origin.scheme && url.host == origin.host && url.port == origin.port && url.path.startsWith("$webhook/") && isClean(url.path)

    /**
     * A whole URL with a host and without a user, split here: what is
     * requested is this text, so no other parser has a say in what it means.
     * Scheme and host are lower case.
     */
    internal data class Address(val scheme: String, val host: String, val port: Int, val path: String, val query: String?) {
        val text: String
            get() {
                val named = if (port == standardPort(scheme)) "" else ":$port"
                return "$scheme://$host$named$path" + if (query == null) "" else "?$query"
            }

        companion object {
            private val SCHEME = Regex("([A-Za-z][A-Za-z0-9+.-]*):(.*)")
            private val HOST = Regex("[A-Za-z0-9._-]+|\\[[0-9A-Fa-f:.]+]")

            private fun standardPort(scheme: String) = if (scheme == "https") 443 else 80

            /** [text], resolved against [base] (RFC 3986, 5.2) if it is no whole URL. */
            fun parse(text: String, base: Address? = null): Address? {
                if (!isStrict(text)) return null
                val named = SCHEME.matchEntire(text)
                val scheme = named?.groupValues?.get(1)?.lowercase() ?: base?.scheme ?: return null
                if (scheme != "https" && scheme != "http") return null
                val rest = named?.groupValues?.get(2) ?: text
                val query = if ('?' in rest) rest.substringAfter('?') else null
                val before = rest.substringBefore('?')
                if (before.startsWith("//")) {
                    val authority = before.drop(2).substringBefore('/')
                    return parseHost(scheme, authority)?.copy(path = resolved(before.drop(2 + authority.length)), query = query)
                }
                // `https:41.m4a` names no host.
                if (named != null || base == null) return null
                return when {
                    before.isEmpty() -> base.copy(query = query ?: base.query)
                    before.startsWith("/") -> base.copy(path = resolved(before), query = query)
                    else -> base.copy(path = resolved(base.path.substringBeforeLast('/') + "/" + before), query = query)
                }
            }

            /** Null with an `@`, also one with nothing before it. */
            private fun parseHost(scheme: String, authority: String): Address? {
                val end = if (authority.startsWith("[")) authority.indexOf(']') + 1 else authority.indexOf(':').let { if (it < 0) authority.length else it }
                val host = authority.take(end).takeIf(HOST::matches)?.lowercase() ?: return null
                val after = authority.drop(end)
                val port =
                    when {
                        after.isEmpty() || after == ":" -> standardPort(scheme)
                        !after.startsWith(":") || !after.drop(1).all { it in '0'..'9' } -> return null
                        else -> after.drop(1).toIntOrNull()?.takeIf { it in 1..65535 } ?: return null
                    }
                return Address(scheme, host, port, "", null)
            }

            /** A path from `/` on, without its `.` and `..` segments. */
            private fun resolved(path: String): String {
                val segments = path.removePrefix("/").split('/')
                val kept = mutableListOf<String>()
                for ((index, segment) in segments.withIndex()) {
                    val dots = segment == "." || segment == ".."
                    if (segment == "..") kept.removeLastOrNull()
                    if (!dots) kept += segment else if (index == segments.lastIndex) kept += ""
                }
                return "/" + kept.joinToString("/")
            }
        }
    }

    companion object {
        /** The most redirects one request follows. */
        private const val LIMIT = 5

        /** The most times a path is decoded: each looks at all of it, and an App may nest as many as it likes. */
        private const val DECODES = 16

        /**
         * [origin] is the instance's, as the host writes it. Null for an id
         * that is not a plain App id (it becomes a URL segment).
         */
        fun of(origin: String, appId: String): MediaAddresses? {
            if (!AppScope.isAppId(appId)) return null
            return MediaAddresses(Address.parse(origin) ?: return null, "/api/app/$appId/hook")
        }

        /**
         * Printable ASCII without the signs an address may not hold as they
         * are, every `%` an escape and none of a control character: what no
         * URL parser reads its own way.
         */
        internal fun isStrict(text: String): Boolean {
            var index = 0
            while (index < text.length) {
                val char = text[index]
                if (char !in '!'..'~' || char in "\"<>\\^`{|}#") return false
                index += 1
                if (char != '%') continue
                val value = escaped(text.getOrNull(index)?.code, text.getOrNull(index + 1)?.code) ?: return false
                if (value < 0x20 || value == 0x7f) return false
                index += 2
            }
            return true
        }

        private fun escaped(high: Int?, low: Int?): Int? {
            val first = hex(high ?: return null) ?: return null
            return first shl 4 or (hex(low ?: return null) ?: return null)
        }

        private fun hex(code: Int): Int? =
            when (val char = code.toChar()) {
                in '0'..'9' -> char - '0'
                in 'a'..'f' -> char - 'a' + 10
                in 'A'..'F' -> char - 'A' + 10
                else -> null
            }

        /**
         * A path that begins with `/` and whose segments stay what they are
         * however often they are decoded: none is `.` or `..`, holds a
         * slash, is not UTF-8 or is empty, but for the last. One that takes
         * more than [DECODES] times is not looked at to its end, and refused.
         */
        internal fun isClean(path: String): Boolean {
            if (!path.startsWith("/")) return false
            val segments = path.drop(1).split('/')
            return segments.withIndex().all { (index, segment) ->
                if (segment.isEmpty()) index == segments.lastIndex else staysClean(segment.toByteArray())
            }
        }

        private fun staysClean(segment: ByteArray): Boolean {
            var bytes = segment
            repeat(DECODES) {
                // Bytes that are no text are read in more than one way.
                val text =
                    try {
                        Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes)).toString()
                    } catch (_: CharacterCodingException) {
                        return false
                    }
                if (text == "." || text == ".." || '/' in text || '\\' in text) return false
                val decoded = decode(bytes)
                if (decoded.size == bytes.size) return true
                bytes = decoded
            }
            return false
        }

        /** Decodes every escape once. A `%` that begins none stays. */
        internal fun decode(bytes: ByteArray): ByteArray {
            val decoded = ArrayList<Byte>(bytes.size)
            var index = 0
            while (index < bytes.size) {
                val value =
                    if (bytes[index] == '%'.code.toByte()) escaped(bytes.getOrNull(index + 1)?.toInt(), bytes.getOrNull(index + 2)?.toInt()) else null
                decoded += value?.toByte() ?: bytes[index]
                index += if (value == null) 1 else 3
            }
            return decoded.toByteArray()
        }
    }
}
