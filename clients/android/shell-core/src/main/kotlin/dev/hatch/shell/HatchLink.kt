package dev.hatch.shell

import java.io.ByteArrayOutputStream
import java.net.URLEncoder
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction

/**
 * A `hatch:` link, or an address on an instance, read as the page it names
 * (`docs/platform-ui-host.md`, "Links"): the instance it names, if any, and
 * the path the host sends with `link.open`.
 */
data class HatchLink(
    /** The canonical origin the link names; null for the instance shown. */
    val instance: String?,
    /**
     * The page's path on the instance with its query and fragment
     * (`hatchLinkPath`): at most [HatchLinks.MAX_PATH_LENGTH] characters.
     */
    val path: String,
)

/**
 * The grammar the Web and the Mobile app share for `hatch:` links
 * (`parseHatchLink` and `hatchLinkPath` in
 * `packages/hatch-platform-api/deep-link.ts`):
 * `hatch://<path>[?instance=<origin>][#<fragment>]`. Both sides run
 * `packages/hatch-platform-api/deep-link-vectors.json`. An instance whose
 * host is not ASCII (an IDN the Web would write in punycode) is named by
 * nothing here, as the picker takes none.
 */
object HatchLinks {
    const val MAX_LENGTH = 4096
    const val MAX_FRAGMENT = 2048

    /**
     * The longest path a link gives (`LINK_PATH_MAX`): a link written
     * `hatch:x` gains only the leading `/`.
     */
    const val MAX_PATH_LENGTH = MAX_LENGTH - "hatch:".length + 1

    private val RESERVED = setOf("api", "cli", "login")
    private const val DEV_CLIENT = "expo-development-client"
    private val SCHEME = Regex("^[A-Za-z][A-Za-z0-9+.-]*://")
    private val WEB_ORIGIN = Regex("^[Hh][Tt][Tt][Pp][Ss]?://[^/]+/?$")

    /** The URL standard's forbidden domain code points, besides controls. */
    private const val FORBIDDEN_IN_DOMAIN = " #%/:<>?@[\\]^|"

    /** URL controls, whitespace and backslashes are never part of a link. */
    internal fun hasForbidden(value: String): Boolean = value.any { it.code <= 0x20 || it.code == 0x7f || it == '\\' }

    internal fun isReservedRoot(segment: String): Boolean = segment.lowercase() in RESERVED

    /** Whether [value] is a `hatch:` link at all (it may still be invalid). */
    fun isLink(value: String): Boolean = value.startsWith("hatch:", ignoreCase = true)

    /**
     * Reads a `hatch:` link; null for anything malformed or unsafe.
     * [allowLoopbackHttp] lets the link name an `http://` loopback instance
     * (development builds only).
     */
    fun parse(value: String, allowLoopbackHttp: Boolean = false): HatchLink? {
        if (value.length > MAX_LENGTH || hasForbidden(value) || !isLink(value)) return null
        var rest = value.substring("hatch:".length)
        val slashes = rest.startsWith("//")
        if (slashes) rest = rest.substring(2)
        // The Expo development client opens its own links.
        val lower = rest.lowercase()
        if (slashes && lower.startsWith(DEV_CLIENT)) {
            val after = lower.substring(DEV_CLIENT.length)
            if (after.isEmpty() || after[0] in "/?#") return null
        }
        var fragment: String? = null
        rest.indexOf('#').takeIf { it >= 0 }?.let { hash ->
            fragment = rest.substring(hash + 1)
            rest = rest.substring(0, hash)
        }
        var query = ""
        rest.indexOf('?').takeIf { it >= 0 }?.let { mark ->
            query = rest.substring(mark + 1)
            rest = rest.substring(0, mark)
        }
        var instance: String? = null
        val kept = mutableListOf<String>()
        for (pair in query.split('&').filter { it.isNotEmpty() }) {
            val key = pair.substringBefore('=')
            if (key != "instance") {
                kept += pair
                continue
            }
            // A link naming two instances names neither.
            if (instance != null) return null
            val text = percentDecoded(pair.substringAfter('=', "")) ?: return null
            instance = canonicalInstance(text, allowLoopbackHttp) ?: return null
        }
        val segments = pathSegments(rest) ?: return null
        val hash = fragment(fragment) ?: return null
        if (segments.isNotEmpty() && isReservedRoot(segments[0])) return null
        val search = if (kept.isEmpty()) "" else "?" + kept.joinToString("&")
        return HatchLink(instance, path(segments, search, hash))
    }

    /**
     * An instance origin, or a bare host that means HTTPS. Only an origin:
     * no credentials, path, query or fragment (`canonicalLinkInstance`).
     */
    internal fun canonicalInstance(value: String, allowLoopbackHttp: Boolean): String? {
        val written = if (SCHEME.containsMatchIn(value)) value else "https://$value"
        if (hasForbidden(written) || written.any { it in "?#@" } || !WEB_ORIGIN.matches(written)) return null
        val origin = decodingHost(written)?.let(InstanceOrigin::normalize) ?: return null
        if (origin.startsWith("https://")) return origin
        // `http://` only on loopback, where `normalize` takes it.
        return if (allowLoopbackHttp) origin else null
    }

    /**
     * `scheme://host[:port][/]` with the host's percent escapes decoded, as
     * the URL standard decodes a host before reading it
     * (`https://%68atch.example` is `https://hatch.example`). Null when one
     * does not decode to ASCII (an IDN, which nothing here names) or decodes
     * to a code point no domain may hold, such as `:` or `/`.
     */
    internal fun decodingHost(text: String): String? {
        val start = text.indexOf("://")
        if ('%' !in text || start < 0) return text
        val authority = text.substring(start + 3)
        // An IPv6 address takes no escapes; `normalize` refuses them.
        if (authority.startsWith("[")) return text
        val hostEnd = authority.indexOfFirst { it == ':' || it == '/' }.let { if (it < 0) authority.length else it }
        val decoded = percentDecoded(authority.substring(0, hostEnd)) ?: return null
        if (!decoded.all { it.code in 0x20 until 0x7f && it !in FORBIDDEN_IN_DOMAIN }) return null
        return text.substring(0, start + 3) + decoded + authority.substring(hostEnd)
    }

    /**
     * Splits a raw path into decoded segments (`linkPathSegments`): split
     * before decoding, so an encoded slash is never a separator, and dot
     * segments refused rather than resolved.
     */
    internal fun pathSegments(path: String): List<String>? {
        val trimmed = path.trimStart('/').removeSuffix("/")
        if (trimmed.isEmpty()) return emptyList()
        return trimmed.split('/').map { raw ->
            val segment = WebSurface.decodeAscii(raw)
            if (segment == null || segment == "." || segment == ".." || segment.length !in 1..256 ||
                !segment.all(::isSegmentChar)
            ) {
                return null
            }
            segment
        }
    }

    private fun isSegmentChar(char: Char): Boolean =
        char in 'A'..'Z' || char in 'a'..'z' || char in '0'..'9' || char in "._~-"

    /** The fragment without its `#` ("" when none); null when too long. */
    private fun fragment(value: String?): String? = (value ?: "").takeIf { it.length <= MAX_FRAGMENT }

    private fun path(segments: List<String>, search: String, hash: String): String =
        "/" + segments.joinToString("/") + search + (if (hash.isEmpty()) "" else "#$hash")

    /**
     * Whether the platform UI has a screen for the page a link's [path]
     * names (`linkTarget` in `packages/hatch-platform-ui/app/core/links.ts`,
     * other than a page it opens outside). Any other page of the instance
     * needs a browser session the system browser does not have.
     */
    fun hasScreen(path: String): Boolean {
        val end = path.indexOfFirst { it == '?' || it == '#' }.let { if (it < 0) path.length else it }
        val segments = pathSegments(path.substring(0, end)) ?: return false
        val count = segments.size
        val second = segments.getOrElse(1) { "" }
        val third = segments.getOrElse(2) { "" }
        fun name(value: String, longest: Int) =
            value.length in 1..longest &&
                value.all { it in 'A'..'Z' || it in 'a'..'z' || it in '0'..'9' || it == '_' || it == '-' }
        fun id(value: String) = name(value, 256)
        return when (val first = segments.firstOrNull() ?: return true) {
            "dashboard", "dashboards" -> count == 1 || (first == "dashboard" && count == 2 && id(second))
            "mobile" -> second == "dashboard" && count == 3 && id(third)
            "apps" -> count == 1
            "app" ->
                count == 1 ||
                    (name(second, 191) && (count == 2 || (count == 3 && third == "embed"))) ||
                    // A link names them in this case only.
                    managementPath(segments) == segments.joinToString("/")
            "executions", "settings" -> managementPath(segments) != null
            "agent" -> count == 1 || (count == 2 && id(second))
            "notifications" ->
                count == 1 || (count == 2 && second == "log") || (count == 3 && second == "log" && id(third))
            "more" -> count == 3 && second == "notification-history" && id(third)
            else -> false
        }
    }

    /** The pages of the settings the platform UI has (`SETTINGS_PAGES` in `packages/hatch-platform-ui/app/core/links.ts`). */
    private val SETTINGS =
        setOf(
            "about", "account", "agent-runner", "appearance", "backends", "builder", "notifications", "providers", "tailscale",
            "users",
        )
    private val SLUG = Regex("[A-Za-z0-9_-]{1,191}")
    private val ID = Regex("[A-Za-z0-9_-]{1,256}")

    /**
     * The path, as a link writes it, of the page of the settings, of an
     * App's management or of runs that [segments] name, their fixed words in
     * any case; null where the platform UI has no screen for it.
     */
    internal fun managementPath(segments: List<String>): String? {
        fun word(index: Int) = segments.getOrElse(index) { "" }.lowercase()
        val count = segments.size
        return when (word(0)) {
            "executions" -> "executions".takeIf { count == 1 }
            "settings" ->
                if (count == 1) "settings" else "settings/${word(1)}".takeIf { count == 2 && word(1) in SETTINGS }
            "app" -> {
                if (count < 3 || !SLUG.matches(segments[1])) return null
                val app = "app/${segments[1]}/${word(2)}"
                when {
                    word(2) == "manage" -> app.takeIf { count == 3 }
                    word(2) != "tasks" -> null
                    count == 3 -> app
                    word(3) == "runs" && count == 4 -> "$app/runs"
                    word(3) == "runs" -> "$app/runs/${segments[4]}".takeIf { count == 5 && ID.matches(segments[4]) }
                    else -> "$app/${segments[3]}".takeIf { count == 4 && ID.matches(segments[3]) }
                }
            }
            else -> null
        }
    }

    /**
     * The slug of the App whose page [path] is (`/app/<slug>`, with a route
     * perhaps); null for any other page, an App's own pages about it too.
     */
    internal fun appSlug(path: String): String? {
        val segments = pathSegments(path.substringBefore('#').substringBefore('?')) ?: return null
        val page = segments.size == 2 || (segments.size == 3 && segments[2] == "embed")
        return if (page && segments[0] == "app") segments[1] else null
    }

    /** The App id the query of [path] names. */
    internal fun appId(path: String): String? =
        path.substringBefore('#').substringAfter('?', "").split('&').firstOrNull { it.substringBefore('=') == "appId" }
            ?.let { percentDecoded(it.substringAfter('=', "")) }

    /** [link] as text, for the app with [scheme]. */
    fun write(link: HatchLink, scheme: String = "hatch"): String {
        val origin = link.instance ?: return "$scheme:/${link.path}"
        val page = link.path.substringBefore('#')
        // An origin is ASCII, and has none of the characters form encoding writes in another way.
        val instance = "${if ('?' in page) '&' else '?'}instance=${URLEncoder.encode(origin, "UTF-8")}"
        return "$scheme:/$page$instance${link.path.substring(page.length)}"
    }

    /**
     * An address on [origin] itself, read as a link to the same page there
     * (an instance's own link, in a notification): null for an address on
     * any other origin, with credentials, or with a path a link cannot name.
     */
    fun instanceAddress(value: String, origin: String): HatchLink? {
        if (value.length > MAX_LENGTH || hasForbidden(value)) return null
        val schemeEnd = value.indexOf("://")
        if (schemeEnd < 0) return null
        val authorityStart = schemeEnd + 3
        val authorityEnd =
            value.indexOfAny(charArrayOf('/', '?', '#'), authorityStart).let { if (it < 0) value.length else it }
        if ('@' in value.substring(authorityStart, authorityEnd)) return null
        if (InstanceOrigin.normalize(value.substring(0, authorityEnd)) != origin) return null
        var rest = value.substring(authorityEnd)
        var fragment: String? = null
        rest.indexOf('#').takeIf { it >= 0 }?.let { hash ->
            fragment = rest.substring(hash + 1)
            rest = rest.substring(0, hash)
        }
        var search = ""
        rest.indexOf('?').takeIf { it >= 0 }?.let { mark ->
            search = rest.substring(mark)
            rest = rest.substring(0, mark)
        }
        if (search == "?") search = ""
        val segments = pathSegments(rest) ?: return null
        val hash = fragment(fragment) ?: return null
        if (segments.isNotEmpty() && isReservedRoot(segments[0])) return null
        val path = path(segments, search, hash)
        if (path.length > MAX_PATH_LENGTH) return null
        return HatchLink(origin, path)
    }

    /**
     * [value] with its percent escapes decoded as UTF-8
     * (`decodeURIComponent`); null when an escape is malformed or the bytes
     * are not UTF-8.
     */
    internal fun percentDecoded(value: String): String? {
        if ('%' !in value) return value
        val out = StringBuilder()
        val bytes = ByteArrayOutputStream()
        var index = 0
        while (index < value.length) {
            if (value[index] != '%') {
                if (bytes.size() > 0) out.append(utf8(bytes) ?: return null)
                out.append(value[index])
                index += 1
                continue
            }
            if (index + 2 >= value.length) return null
            val high = hex(value[index + 1]) ?: return null
            val low = hex(value[index + 2]) ?: return null
            bytes.write(high * 16 + low)
            index += 3
        }
        if (bytes.size() > 0) out.append(utf8(bytes) ?: return null)
        return out.toString()
    }

    private fun hex(char: Char): Int? =
        when (char) {
            in '0'..'9' -> char - '0'
            in 'a'..'f' -> char - 'a' + 10
            in 'A'..'F' -> char - 'A' + 10
            else -> null
        }

    /** The bytes collected so far as strict UTF-8, emptying [bytes]. */
    private fun utf8(bytes: ByteArrayOutputStream): String? {
        val decoder =
            Charsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
        val buffer = ByteBuffer.wrap(bytes.toByteArray())
        bytes.reset()
        return try {
            decoder.decode(buffer).toString()
        } catch (_: CharacterCodingException) {
            null
        }
    }
}
