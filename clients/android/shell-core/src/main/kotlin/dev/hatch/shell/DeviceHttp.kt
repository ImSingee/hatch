package dev.hatch.shell

import dev.hatch.app.core.AppDescription
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64

/**
 * The HTTP server an App has on this device (`docs/device-http.md`).
 *
 * This file has what Hatch lets in, before an App sees anything of it, and
 * what it lets out of the App's answer: no network and no state, so that
 * every rule is a function of the request. The desktop core's `check.rs` and
 * the iOS app's `DeviceHttpChecks.swift` have the same rules, and
 * `clients/phone-core/fixtures/device-http` the cases that all follow.
 */
object DeviceHttp {
    const val CAPABILITY = "device-http"
    const val REQUEST_EVENT = "hatch.native.device-http.request"
    const val LEFT_EVENT = "hatch.native.device-http.left"
    const val CHANGED_EVENT = "hatch.native.device-http.changed"

    /** The largest body of a request, and of an App's answer. */
    internal const val MAX_BODY = 1024 * 1024
    internal const val MAX_ANSWER = 4 * 1024 * 1024

    /** The first line and the headers of a request, and how many headers. */
    internal const val MAX_HEAD = 32 * 1024
    internal const val MAX_HEADERS = 100

    /** Requests an App works on at the same time. */
    internal const val MAX_HANDED = 8

    /** Connections of all servers together, and of one sender. */
    internal const val MAX_CONNECTIONS = 96
    internal const val MAX_OF_ONE = 32

    /** The ports an App may wish for: those below are the system's. */
    private val PORTS = 1024..65535

    /** The query parameter with the key. It is Hatch's, whoever may ask. */
    internal const val KEY = "key"

    /** How long a browser that had the link gets in without it: a year. */
    private const val COOKIE_AGE = 365 * 24 * 60 * 60

    /** What the name of the cookie with a server's key starts with; its port follows: cookies go to every port of a host. */
    private const val COOKIES = "hatch-"

    /** Headers about one connection, which is Hatch's and not the App's. */
    private val HOP_BY_HOP =
        setOf("connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade")

    /** Who may reach a server; the later one allows more. */
    enum class Access(val id: String) {
        /** Who has the key. */
        LINK("link"),

        /** Everyone on the network. */
        OPEN("open");

        /** What the user consents to with it. Who opens a server to everyone may also give it a key. */
        val consent: Map<String, List<String>>
            get() = mapOf("access" to entries.filter { it <= this }.map { it.id })

        companion object {
            fun of(scope: Map<String, List<String>>): Access = if (OPEN.id in scope["access"].orEmpty()) OPEN else LINK
        }
    }

    /** What an App's grants let its server be; null without one, and for an App that runs no more: the instance goes on naming its grants. */
    fun access(app: AppDescription): Access? =
        if (app.archived || app.runtime != "native") null else app.nativeGrants.params(CAPABILITY)?.let(Access::of)

    /** An address of this device with a server's port. */
    internal data class Address(val ip: DeviceHttpIp, val port: Int) {
        val origin: String
            get() = "http://$this"

        override fun toString() = "$ip:$port"
    }

    /** The first line and the headers of a request. A header's name is in small letters; its value may be no text. */
    internal class Head(val method: String, val target: ByteArray, val headers: List<Pair<String, ByteArray>>) {
        fun all(name: String): List<ByteArray> = headers.filter { it.first == name }.map { it.second }

        /** The only value of header [name]; a refusal when it is there twice or is no text. */
        fun one(name: String): String? {
            val values = all(name)
            if (values.isEmpty()) return null
            return values.singleOrNull()?.let(::text) ?: throw Refused(400)
        }
    }

    /** Why a request goes no further. */
    internal class Refused(val status: Int) : Exception("refused with $status")

    internal sealed interface Judged {
        /** The request as the App hears of it, without its body, whose length is [body]. */
        data class LetIn(val method: String, val path: String, val query: String, val headers: Map<String, String>, val body: Int) : Judged

        /** A browser that had the key in the address: it keeps the key in a cookie, and goes on at the address without it. */
        data class Remember(val location: String, val cookie: String) : Judged
    }

    /** 128 random bits, as text that needs no escape in an address. */
    internal fun newKey(): String = Base64.getUrlEncoder().withoutPadding().encodeToString(ByteArray(16).also(SecureRandom()::nextBytes))

    /** Judges the request [head], which came to the server's address [at]; throws [Refused]. */
    internal fun judge(head: Head, at: Address, access: Access, key: String): Judged {
        // Only `GET /path`: neither a proxy's `GET http://…` nor a tunnel.
        if (head.method == "CONNECT" || head.method == "TRACE") throw Refused(400)
        val (path, query) = split(head.target) ?: throw Refused(400)
        // A name someone points at this device is not the device's: a page of
        // theirs would read the answers as its own (DNS rebinding).
        val host = head.one("host") ?: throw Refused(400)
        if (host != at.toString()) throw Refused(421)
        if (head.all("origin").any { latin(it) != at.origin }) throw Refused(403)

        val (keys, others) = query.split('&').filter { it.isNotEmpty() }.partition { it.substringBefore('=') == KEY }
        val inQuery = keys.any { '=' in it && isKey(it.substringAfter('='), key) }
        val cookie = "$COOKIES${at.port}="
        if (access == Access.LINK) {
            val inCookie = head.all("cookie").any { line -> latin(line).split(';').map(::trimmed).any { it.startsWith(cookie) && isKey(it.removePrefix(cookie), key) } }
            if (!inQuery && !inCookie && head.all("authorization").none { isBearer(it, key) }) throw Refused(401)
        }
        val rest = others.joinToString("&")
        if (access == Access.LINK && inQuery && head.method == "GET" && showsPages(head)) {
            // Whole: a path that begins with `//` would name another host.
            return Judged.Remember(
                location = at.origin + path + if (rest.isEmpty()) "" else "?$rest",
                cookie = "$cookie$key; Path=/; Max-Age=$COOKIE_AGE; HttpOnly; SameSite=Lax",
            )
        }
        // Two rules for the end of a body are one too many: only a length.
        if (head.all("transfer-encoding").isNotEmpty()) throw Refused(411)
        val length = head.one("content-length") ?: "0"
        if (length.isEmpty() || length.any { it !in '0'..'9' }) throw Refused(400)
        val body = length.toULongOrNull() ?: throw Refused(400)
        if (body > MAX_BODY.toULong()) throw Refused(413)
        return Judged.LetIn(head.method, path, rest, heard(head, key), body.toInt())
    }

    /** The path and the query of a request's target, which begins with `/`; null for one that names another host, or has what no address has. */
    private fun split(target: ByteArray): Pair<String, String>? {
        val whole = latin(target).substringBefore('#')
        val path = whole.substringBefore('?')
        val query = whole.substringAfter('?', "")
        fun isMade(part: String, without: String) = part.all { it.code in 0x21..0x7E && it !in without }
        return if (path.startsWith('/') && isMade(path, "<>`") && isMade(query, "<>\"")) path to query else null
    }

    /** Each byte as one letter: what is compared with ASCII needs no more. */
    private fun latin(bytes: ByteArray) = String(bytes, Charsets.ISO_8859_1)

    /** A header's value where it is plain ASCII. */
    private fun text(value: ByteArray): String? = latin(value).takeIf { it.all { letter -> letter == '\t' || letter.code in 0x20..0x7E } }

    /** Compared in a time that says nothing of where they differ. */
    private fun isKey(given: String, key: String) = MessageDigest.isEqual(given.toByteArray(Charsets.ISO_8859_1), key.toByteArray())

    private fun isBearer(value: ByteArray, key: String): Boolean {
        val said = latin(value)
        return ' ' in said && said.substringBefore(' ').equals("bearer", ignoreCase = true) && isKey(trimmed(said.substringAfter(' ')), key)
    }

    /** Without the spaces of HTTP: [String.trim] takes more. */
    internal fun trimmed(text: String) = text.trim(' ', '\t')

    /** A browser that opens an address asks for a page; one that loads a picture or runs a script does not, nor does a command line tool. */
    private fun showsPages(head: Head) = head.all("accept").firstOrNull()?.let(::text)?.contains("text/html") == true

    /**
     * The headers the App hears: by name in small letters, without those of
     * the connection and without what let the sender in. No cookies: a
     * browser sends those of every server on this device.
     */
    private fun heard(head: Head, key: String): Map<String, String> {
        val found = linkedMapOf<String, String>()
        for ((name, value) in head.headers) {
            if (name in HOP_BY_HOP || name == "cookie") continue
            if (name == "authorization" && isBearer(value, key)) continue
            if (name == "referer" && key in latin(value)) continue
            val text = String(value)
            found[name] = found[name]?.let { "$it, $text" } ?: text
        }
        return found
    }

    /** What is UTF-8, as text. */
    internal fun utf8(bytes: ByteArray): String? =
        try {
            Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes)).toString()
        } catch (_: CharacterCodingException) {
            null
        }

    // Answers

    /** The App's answer to a request, checked. Names in small letters. */
    internal class Answer(val status: Int, val headers: List<Pair<String, String>>, val body: ByteArray)

    /** What is wrong with a call's arguments, for the App's log. */
    internal class Invalid(override val message: String) : Exception(message)

    /** Reads `respond`'s arguments; throws [Invalid]. */
    internal fun answer(input: Map<*, *>): Answer {
        val status = integer(input["status"])?.takeIf { it in 200..599 } ?: throw Invalid("The status of an answer is a number from 200 to 599.")
        val headers = input["headers"] ?: emptyMap<String, Any?>()
        if (headers !is Map<*, *>) throw Invalid("The headers of an answer are an object.")
        val told = told(headers)
        val text = input["body"] ?: ""
        if (text !is String) throw Invalid("The body of an answer is a text.")
        val body =
            when (input["encoding"]) {
                null, "utf8" -> text.toByteArray()
                "base64" ->
                    try {
                        Base64.getDecoder().decode(text)
                    } catch (_: IllegalArgumentException) {
                        throw Invalid("The body of the answer is no base64.")
                    }
                else -> throw Invalid("A body is encoded as utf8 or base64.")
            }
        if (body.size > MAX_ANSWER) throw Invalid("An answer is at most ${MAX_ANSWER / 1024 / 1024} MiB.")
        return Answer(status, told, body)
    }

    /** The headers of the App's answer that Hatch passes on, and its own. */
    private fun told(given: Map<*, *>): List<Pair<String, String>> {
        val headers = mutableListOf<Pair<String, String>>()
        for ((name, value) in given) {
            val wrong = Invalid("\"$name\" is no header with text or a list of texts.")
            if (name !is String || !isName(name)) throw wrong
            val known = name.lowercase()
            for (text in value as? List<*> ?: listOf(value)) {
                if (text !is String || text.any { it != '\t' && (it < ' ' || it == '\u007F') }) throw wrong
                if (!isHatchs(known)) headers += known to text
            }
        }
        // Pages here have the server's address and no more: the App's pages
        // may need it, other sites do not. (`no-referrer` would send their
        // forms with `Origin: null`, which is refused.)
        headers.removeAll { it.first == "referrer-policy" }
        headers += "referrer-policy" to "same-origin"
        // Else a page elsewhere could lay itself over the App's, and have the
        // user press what they do not see. A browser goes by the policy alone
        // where that says who may.
        val framed = headers.any { (name, value) -> name == "x-frame-options" || name == "content-security-policy" && namesFrames(value) }
        if (!framed) headers += "x-frame-options" to "SAMEORIGIN"
        return headers
    }

    /** Whether a policy, or one of several, says who may show the page in a frame. */
    private fun namesFrames(policies: String) =
        policies.split(',', ';').any { trimmed(it).takeWhile { letter -> letter != ' ' && letter != '\t' }.equals("frame-ancestors", ignoreCase = true) }

    /** Whether the header is one that only Hatch sets, or nobody. A cookie would go to every server on this device. */
    private fun isHatchs(name: String) = name in HOP_BY_HOP || name == "content-length" || name.startsWith("access-control-") || name == "set-cookie"

    /** What a header's name consists of (RFC 9110, `tchar`). */
    internal fun isName(name: String) = name.isNotEmpty() && name.all { it in 'a'..'z' || it in 'A'..'Z' || it in '0'..'9' || it in "!#$%&'*+-.^_`|~" }

    // Calls

    /** What an App starts its server with. */
    data class Wish(val access: Access = Access.LINK, val background: Boolean = false, val port: Int? = null)

    /** Reads `start`'s arguments; throws [Invalid]. */
    internal fun wish(input: Map<*, *>): Wish {
        val access = input["access"]?.let { given -> Access.entries.find { it.id == given } ?: throw Invalid("The access of a server is link or open.") }
        val background = input["background"]?.let { it as? Boolean ?: throw Invalid("background is true or false.") }
        val port = input["port"]?.let { given -> integer(given)?.takeIf { it in PORTS } ?: throw Invalid("The port of a server is a number from 1024 to 65535.") }
        return Wish(access ?: Access.LINK, background == true, port)
    }

    private fun integer(value: Any?): Int? = (value as? Number)?.toDouble()?.let { number -> number.toInt().takeIf { it.toDouble() == number } }
}
