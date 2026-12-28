package dev.hatch.shell

import java.net.URI
import java.time.Instant
import java.time.OffsetDateTime

/**
 * A sign-in handoff for one web view (`AuthService.CreateHandoff`): the view
 * POSTs [ticket] to [consumeUrl] and is signed in once the exact
 * [completionUrl] loads. Both are fixed endpoints of the instance.
 */
class WebHandoff private constructor(val consumeUrl: String, val completionUrl: String, val ticket: String) {
    /** The body of the POST: the ticket in a form, never in an address (it holds only `[A-Za-z0-9_-]`). */
    val body: ByteArray
        get() = "ticket=$ticket".toByteArray()

    companion object {
        const val CONSUME_PATH = "/api/auth/handoffs/consume"
        const val COMPLETION_PATH = "/api/auth/handoffs/complete"

        /**
         * Null unless both addresses are exactly the instance's endpoints,
         * the ticket is plain and the handoff has not expired.
         */
        fun of(
            origin: String,
            url: String,
            ticket: String,
            expiresAt: String,
            completionUrl: String,
            now: Instant = Instant.now(),
        ): WebHandoff? {
            if (url != origin + CONSUME_PATH || completionUrl != origin + COMPLETION_PATH) return null
            if (ticket.length !in 20..512 || !ticket.all { it.isAsciiLetterOrDigit() || it == '-' || it == '_' }) return null
            val expires = runCatching { OffsetDateTime.parse(expiresAt).toInstant() }.getOrNull() ?: return null
            if (!expires.isAfter(now)) return null
            return WebHandoff(url, completionUrl, ticket)
        }
    }
}

/**
 * What the view of a web App, or of a page of the instance, does with a
 * navigation, as the iOS client has it (`clients/ios/HatchShellCore`,
 * `WebSurface`). For an App: a port of the Mobile app's rules
 * (`mobile/src/core/surface-navigation.ts`), which keep it on its own page.
 * For a page: it may move between the instance's pages ([InstancePages]),
 * and what the platform UI has a screen for opens there. A `hatch:` link
 * either follows opens in the app, never through the system and back.
 * Addresses are read by hand, as the instance resolves them, and anything
 * unreadable is refused.
 */
class WebSurface(
    val origin: String,
    val scope: Scope,
    val ticket: String,
    val completionUrl: String,
) {
    constructor(origin: String, target: String, ticket: String, completionUrl: String) :
        this(origin, Scope.App(target), ticket, completionUrl)

    /** What the view is for. */
    sealed class Scope {
        /** A web App: the path it shows; a trailing slash covers everything below. */
        data class App(val target: String) : Scope()

        /** The instance's own pages. */
        data object Pages : Scope()
    }

    sealed class Decision {
        data object Load : Decision()

        data object Block : Decision()

        /** The view's browser session ended. */
        data object Expired : Decision()

        /** Only this address goes to the system, which opens the browser or the app that owns its scheme. */
        data class External(val url: String) : Decision()

        /** A `hatch:` link to a page the platform UI shows, which the app opens itself. */
        data class Link(val url: String) : Decision()

        /** A file the page saves, or an address that may be one: the host fetches it, never the view ([DownloadFile.isFile]). */
        data object Download : Decision()
    }

    enum class NavigationType {
        Click,
        FormSubmit,
        BackForward,
        Reload,
        FormResubmit,
        Other,
    }

    /** The exact completion page loaded: the session cookie is stored. Read off the main thread too. */
    @Volatile var signedIn = false

    /** The view's page finished loading. */
    @Volatile var ready = false

    /** The view's page is in the view, loaded or still loading. Read off the main thread too. */
    @Volatile var shown = false
        private set

    // Decisions

    /** A load inside the view. [isTopFrame] false for a subframe; [type] what started it. */
    fun decideLoad(value: String, isTopFrame: Boolean, type: NavigationType): Decision {
        if (value == "about:blank") return if (!isTopFrame || !signedIn) Decision.Load else Decision.Block
        // Widgets mount in sandboxed srcdoc frames; an opaque document never replaces the signed-in page.
        if (value == "about:srcdoc") return if (!isTopFrame) Decision.Load else Decision.Block
        val own = ownPath(value)
        if (!isTopFrame) {
            // The view of a page holds the user's session: no App runs in it.
            if (own != null) return if (runsApp(value)) Decision.Block else Decision.Load
            // A link followed inside an embedded frame leaves the app; frames that load on their own stay blocked.
            return if (type == NavigationType.Click) leave(value) else Decision.Block
        }
        if (!signedIn) {
            return if (own == WebHandoff.CONSUME_PATH || (own != null && value == completionUrl)) Decision.Load else Decision.Block
        }
        if (type == NavigationType.Click) instanceLink(value)?.let { return it }
        // Followed links leave the view. Script navigation counts only once
        // the page is showing, so a page cannot send the person away while it loads.
        val followed = type == NavigationType.Click || (type == NavigationType.Other && ready)
        return when (val decision = decide(value)) {
            Decision.Load, Decision.Block, Decision.Expired -> decision
            is Decision.External, is Decision.Link, Decision.Download -> if (followed) decision else Decision.Block
        }
    }

    /** Whether [value] would run an App in a frame of a page's view. */
    fun runsApp(value: String): Boolean = scope == Scope.Pages && InstancePages.isAppContent(value, origin)

    /**
     * The link that opens another page of the instance, for one the user
     * follows in an App: its own view shows only the App. A page that sends
     * itself there stays.
     */
    private fun instanceLink(value: String): Decision? {
        if (scope !is Scope.App || isOwnPage(value)) return null
        return when (val place = InstancePages.place(value, origin)) {
            is InstancePages.Place.Screen -> leave(place.link)
            InstancePages.Place.Page -> {
                val path = value.indexOfAny(charArrayOf('/', '?', '#'), value.indexOf("://") + 3)
                if (path < 0) return null
                val link = "hatch:" + value.substring(path)
                // Longer than a link may be, say: the browser has it.
                leave(if (HatchLinks.parse(link, allowLoopbackHttp = origin.startsWith("http://")) == null) value else link)
            }
            else -> null
        }
    }

    /** Where an address in the view's own window leads, once signed in. */
    private fun decide(value: String): Decision {
        if (scope is Scope.App) {
            val own = ownPath(value) ?: return leave(value)
            if (inTarget(own)) return Decision.Load
            // Not before the page showed: nothing takes its place then.
            if (ready && own.startsWith(FILES_PREFIX)) return Decision.Download
            return if (own == "/login") Decision.Expired else Decision.Block
        }
        return when (val place = InstancePages.place(value, origin)) {
            InstancePages.Place.Page -> Decision.Load
            is InstancePages.Place.Screen -> Decision.Link(place.link)
            InstancePages.Place.SignIn -> Decision.Expired
            InstancePages.Place.Download -> Decision.Download
            InstancePages.Place.Refused -> Decision.Block
            InstancePages.Place.Elsewhere -> leave(value)
        }
    }

    /**
     * A download the page starts (`<a download>`, or an answer that is a
     * file): one the page made (`blob:`, `data:`), or one of the instance's,
     * whichever frame asks. A link elsewhere leaves the app as any other: the
     * browser downloads it. Nothing downloads before the view's page showed.
     */
    fun decideDownload(value: String): Decision {
        if (!ready) return Decision.Block
        val made = value.startsWith("blob:")
        val own =
            ownPath(if (made) value.substring(5) else value)
                // A sandboxed frame's own files have no origin.
                ?: return if (value.startsWith("data:") || value.startsWith("blob:null/")) Decision.Download else leave(value)
        // A hidden escape names no page.
        if (own.isEmpty() || own.startsWith(HANDOFF_PREFIX)) return Decision.Block
        if (made || scope is Scope.App) return Decision.Download
        val place = InstancePages.place(value, origin)
        return if (place == InstancePages.Place.Page || place == InstancePages.Place.Download) Decision.Download else Decision.Block
    }

    /** The view shows the document of [value] now (its load committed). */
    fun committed(value: String) {
        if (signedIn && isOwnPage(value)) shown = true
    }

    /**
     * Whether refusing this load ends the App's open. Before the App's page
     * is in the view, nothing else is on its way there (a proxy's sign-in
     * page on another site stands where it should come). While that page
     * still loads, a load the instance sent on elsewhere ([isRedirect]) ends
     * it too, as in WebKit, where the page then never finishes; a page that
     * only asks to go straight to a refused place stays, and the App opens.
     */
    fun refusalEndsOpen(decision: Decision, isTopFrame: Boolean, isRedirect: Boolean): Boolean =
        decision == Decision.Block && isTopFrame && !ready && (isRedirect || !shown)

    /**
     * Whether the page may send the user elsewhere ([Decision.Link],
     * [Decision.External]): not from a view they do not see, where only a
     * script can have asked. A page of the instance that still opens may:
     * they asked for it, and its view is not in the UI yet.
     */
    fun leadsAway(isOnScreen: Boolean): Boolean = isOnScreen || (scope == Scope.Pages && !ready)

    /**
     * A new window (`target="_blank"`, `window.open` on a tap): an App's
     * always opens outside the app, even its own pages and its backend's.
     * The view of the instance's pages has no other window, and the system
     * browser no session: another page takes the place of this one
     * ([Decision.Load]).
     */
    fun decideNewWindow(value: String): Decision =
        when {
            scope is Scope.App -> leave(value)
            signedIn -> decide(value)
            else -> Decision.Block
        }

    /**
     * The view landed on [value] without a load request (the page's own
     * routing): whether it is still one of the view's pages, a `hatch:` link
     * when the platform UI has the screen for it, and the sign-in page when
     * its session ended.
     */
    fun decideLanded(value: String): Decision {
        if (!signedIn || value == completionUrl) return Decision.Load
        if (ownPath(value) == null) return Decision.Load
        val decision = decide(value)
        return if (decision == Decision.Download) Decision.Block else decision
    }

    /** Whether [value] is a page the view is for: the App's, or one of the instance's. */
    fun isOwnPage(value: String): Boolean =
        if (scope is Scope.App) ownPath(value)?.let(::inTarget) == true else InstancePages.place(value, origin) == InstancePages.Place.Page

    private fun inTarget(path: String): Boolean {
        val target = (scope as? Scope.App)?.target ?: return false
        return path == target || (target.endsWith("/") && path.startsWith(target))
    }

    /**
     * The path of [value] when it is on this instance and carries no
     * credentials, as the instance resolves it (ASCII escapes decoded, dot
     * segments resolved; a trailing slash kept). A path that still hides an
     * escape is "", which is no page.
     */
    fun ownPath(value: String): String? {
        val parsed = parse(value) ?: return null
        if (parsed.origin != origin || parsed.credentials) return null
        return parsed.path
    }

    private fun leave(value: String): Decision {
        if (!signedIn) return Decision.Block
        if (!HatchLinks.isLink(value)) return externalUrl(value)?.let { Decision.External(it) } ?: Decision.Block
        // The link grammar decides what a link is (java.net.URI refuses `hatch:` and `hatch://app/x##y`);
        // like any address leaving the view, it never carries the handoff ticket.
        if (carriesTicket(value)) return Decision.Block
        // A link that leads to no page is not followed: the UI could open nothing.
        val link = HatchLinks.parse(value, allowLoopbackHttp = origin.startsWith("http://")) ?: return Decision.Block
        val opens = HatchLinks.hasScreen(link.path) || InstancePages.opens(link.path, origin)
        return if (opens) Decision.Link(value) else Decision.Block
    }

    /** Whether [value] carries the handoff ticket, however its ASCII is escaped (one it cannot read does). */
    private fun carriesTicket(value: String): Boolean {
        val text = decodeAscii(value) ?: return true
        return ticket.isNotEmpty() && text.contains(ticket)
    }

    /**
     * The only thing that leaves the app is an address for the system to
     * open. It never carries the handoff ticket, however encoded; a web
     * address also carries no credentials and is never a handoff page of the
     * instance's machine, on either web scheme and any port.
     */
    fun externalUrl(value: String): String? {
        val uri = runCatching { URI(value) }.getOrNull() ?: return null
        val scheme = uri.scheme?.lowercase() ?: return null
        if (scheme in DOCUMENT_SCHEMES) return null
        val web = scheme == "https" || scheme == "http"
        if (web && (uri.rawUserInfo != null || authority(value)?.credentials != false)) return null
        if (carriesTicket(value)) return null
        if (web) {
            val host = hostIdentity(value)
            if (host != null && host == hostIdentity(origin)) {
                val path = decodeAscii(rawPath(value)) ?: return null
                val normalized = normalizePath(path).lowercase()
                if (normalized == HANDOFF_PREFIX.dropLast(1) || normalized.startsWith(HANDOFF_PREFIX)) return null
            }
        }
        return value
    }

    // Addresses

    private class Parsed(val origin: String?, val path: String, val credentials: Boolean)

    internal class Authority(val hostAndPort: String, val credentials: Boolean)

    companion object {
        private const val HANDOFF_PREFIX = "/api/auth/handoffs/"

        /** Where an App serves files: its backend's routes, and its archive. */
        private const val FILES_PREFIX = "/api/app/"
        private val DOCUMENT_SCHEMES = setOf("about", "blob", "data", "file", "javascript")

        /**
         * The address of the web App [slug]'s page at [route] (its fragment
         * without the `#` that starts it; the route may itself start with
         * `#`), with the platform the App's web player passes on. Written as
         * the web Desk writes it (`#${route}`) and parsed by the page's own
         * browser (`location.replace`). Null for a slug that is not a plain one.
         */
        fun appPage(origin: String, slug: String, route: String): Pair<String, String>? {
            if (slug.length !in 1..191 || !slug.all { it.isAsciiLetterOrDigit() || it == '-' || it == '_' }) return null
            val target = "/app/$slug/embed/"
            return target to "$origin$target?platform=android" + (if (route.isEmpty()) "" else "#$route")
        }

        private fun parse(value: String): Parsed? {
            val schemeEnd = value.indexOf("://")
            if (schemeEnd < 0) return null
            val scheme = value.substring(0, schemeEnd).lowercase()
            if (scheme != "https" && scheme != "http") return null
            // A character no address holds as written: the view would read it otherwise.
            if (value.any { it <= ' ' || it.code == 0x7f }) return null
            val authority = authority(value) ?: return null
            val origin = InstanceOrigin.normalize("$scheme://${authority.hostAndPort}")
            val raw = rawPath(value)
            var path = ""
            decodeAscii(raw.ifEmpty { "/" })?.let { decoded ->
                path = normalizePath(decoded)
                if (path != "/" && (decoded.endsWith("/") || decoded.endsWith("\\"))) path += "/"
            }
            return Parsed(origin, path, authority.credentials)
        }

        /** `host[:port]` of a web address as written, and whether it names a user. */
        internal fun authority(value: String): Authority? {
            val start = value.indexOf("://")
            if (start < 0) return null
            val rest = value.substring(start + 3)
            val end = rest.indexOfFirst { it in "/?#\\" }.let { if (it < 0) rest.length else it }
            var authority = rest.substring(0, end)
            var credentials = false
            val at = authority.lastIndexOf('@')
            if (at >= 0) {
                credentials = true
                authority = authority.substring(at + 1)
            }
            return if (authority.isEmpty()) null else Authority(authority, credentials)
        }

        /** The path of a web address as written: after its authority, before its query or fragment. */
        internal fun rawPath(value: String): String {
            val start = value.indexOf("://")
            if (start < 0) return ""
            val rest = value.substring(start + 3)
            val authorityEnd = rest.indexOfFirst { it in "/?#\\" }
            if (authorityEnd < 0) return ""
            val after = rest.substring(authorityEnd)
            val end = after.indexOfFirst { it == '?' || it == '#' }.let { if (it < 0) after.length else it }
            return after.substring(0, end)
        }

        /**
         * The machine a web address names, whatever the scheme and port: as
         * the URL standard writes its host, without trailing dots, and an
         * IPv4-mapped IPv6 address as its IPv4 one.
         */
        internal fun hostIdentity(value: String): String? {
            var host = authority(value)?.hostAndPort ?: return null
            if (host.startsWith("[")) {
                val close = host.indexOf(']')
                if (close >= 0) host = host.substring(0, close + 1)
            } else {
                val colon = host.lastIndexOf(':')
                if (colon >= 0) host = host.substring(0, colon)
            }
            host = host.trimEnd('.')
            val written = InstanceOrigin.normalize("https://$host")?.let { InstanceOrigin.parts(it)?.host } ?: host.lowercase()
            val mapped = "[::ffff:"
            if (written.startsWith(mapped) && written.endsWith("]")) {
                val parts = written.substring(mapped.length, written.length - 1).split(":")
                if (parts.size == 2) {
                    val high = parts[0].toIntOrNull(16)
                    val low = parts[1].toIntOrNull(16)
                    if (high != null && low != null && high in 0..0xffff && low in 0..0xffff) {
                        return listOf(high shr 8, high and 255, low shr 8, low and 255).joinToString(".")
                    }
                }
            }
            return written
        }

        /** [value] with ASCII escapes decoded, four levels deep; null when one is still left (it hides something). */
        internal fun decodeAscii(value: String): String? {
            var text = value
            repeat(4) {
                val decoded = decodeOnce(text)
                if (decoded == text) return text
                text = decoded
            }
            return if (hasAsciiEscape(text)) null else text
        }

        internal fun decodeOnce(text: String): String {
            val out = StringBuilder()
            var index = 0
            while (index < text.length) {
                val char = text[index]
                if (char == '%' && index + 2 < text.length) {
                    val high = hex(text[index + 1])
                    val low = hex(text[index + 2])
                    if (high != null && high < 8 && low != null) {
                        out.append((high * 16 + low).toChar())
                        index += 3
                        continue
                    }
                }
                out.append(char)
                index += 1
            }
            return out.toString()
        }

        private fun hasAsciiEscape(text: String): Boolean {
            for (index in 0 until text.length - 2) {
                if (text[index] != '%') continue
                val high = hex(text[index + 1])
                if (high != null && high < 8 && hex(text[index + 2]) != null) return true
            }
            return false
        }

        private fun hex(char: Char): Int? =
            when (char) {
                in '0'..'9' -> char - '0'
                in 'a'..'f' -> char - 'a' + 10
                in 'A'..'F' -> char - 'A' + 10
                else -> null
            }

        /**
         * A decoded path as a web address resolves it: backslashes as
         * slashes, dot segments resolved, and empty segments dropped (the
         * instance's routes match them).
         */
        internal fun normalizePath(path: String): String {
            val segments = ArrayDeque<String>()
            for (segment in path.replace('\\', '/').split('/')) {
                when (segment) {
                    "", "." -> Unit
                    ".." -> segments.removeLastOrNull()
                    else -> segments.addLast(segment)
                }
            }
            return "/" + segments.joinToString("/")
        }
    }
}

private fun Char.isAsciiLetterOrDigit() = this in 'a'..'z' || this in 'A'..'Z' || this in '0'..'9'
