package dev.hatch.shell

/**
 * The instance's own web pages that show inside the app
 * (`docs/platform-ui-host.md`, "Pages of the instance"): what an address is
 * to such a page. The platform UI decides the same way
 * (`packages/hatch-platform-ui/app/core/pages.ts`), and
 * `packages/hatch-platform-ui/page-vectors.json` holds the cases both must
 * agree on.
 */
object InstancePages {
    /**
     * Added to the user agent of a page's view, and of no App's: the web
     * draws the page alone, without the Desk around it. It says how to draw,
     * never who asks.
     */
    const val USER_AGENT_TOKEN = "HatchPage/1"

    /** The longest path `apps.open` takes for a page. */
    const val MAX_PATH_LENGTH = 4096

    sealed class Place {
        /** A page only the web has: it shows inside the app. */
        data object Page : Place()

        /** The platform UI has a screen for it, which this `hatch:` [link] opens. An App never runs in a page's view. */
        data class Screen(val link: String) : Place()

        /** The sign-in page: the page's browser session ended. */
        data object SignIn : Place()

        /** A file the instance answers. */
        data object Download : Place()

        /** An endpoint, a page of another client, or an address that hides where it leads. */
        data object Refused : Place()

        /** Not on this instance. */
        data object Elsewhere : Place()
    }

    /** Whether `apps.open` may name [path] as a page's first address. */
    fun opens(path: String, origin: String): Boolean =
        path.length <= MAX_PATH_LENGTH &&
            path.startsWith("/") &&
            !path.startsWith("//") &&
            path.none { it == '\\' || it == '\uFEFF' || it.isWhitespace() || Character.isISOControl(it) } &&
            place(origin + path, origin) == Place.Page

    /** What [value] is to a page of the instance at [origin]. */
    fun place(value: String, origin: String): Place {
        val address = Address.of(value, origin) ?: return Place.Elsewhere
        val segments = address.segments ?: return Place.Refused
        // The routes match the fixed words in any case.
        fun word(index: Int) = segments.getOrElse(index) { "" }.lowercase()
        val count = segments.size
        if (count == 0) return Place.Screen("hatch:dashboard")
        val first = word(0)
        if (first.startsWith(".") || first.startsWith("_")) return Place.Refused
        return when (first) {
            "api" -> {
                val file = (word(1) == "app" && word(3) == "download") || (word(1) == "agent" && word(2) == "attachments")
                if (count == 4 && file) Place.Download else Place.Refused
            }
            "cli", "mobile" -> Place.Refused
            "login" -> if (count == 1) Place.SignIn else Place.Refused
            "dashboard", "dashboards" ->
                when {
                    count == 1 -> Place.Screen("hatch:$first")
                    first == "dashboard" && count == 2 && isName(segments[1], 256) -> Place.Screen("hatch:dashboard/${segments[1]}")
                    else -> Place.Refused
                }
            "apps" -> if (count == 1) Place.Screen("hatch:apps") else Place.Refused
            "app" ->
                when {
                    count == 1 -> Place.Screen("hatch:apps")
                    !isName(segments[1], 191) -> Place.Refused
                    count == 2 || (count == 3 && word(2) == "embed") ->
                        Place.Screen("hatch:app/${segments[1]}" + (if (address.fragment.isEmpty()) "" else "#${address.fragment}"))
                    word(2) == "manage" || word(2) == "tasks" -> management(address, segments)
                    else -> Place.Refused
                }
            "agent" ->
                when {
                    count == 1 -> {
                        val link = "hatch:agent${address.newChat}"
                        // Words no link can carry, as too many: the web's page takes them whole.
                        if (HatchLinks.parse(link) == null) Place.Page else Place.Screen(link)
                    }
                    count == 2 && isName(segments[1], 256) -> Place.Screen("hatch:agent/${segments[1]}")
                    else -> Place.Refused
                }
            "notifications" ->
                when {
                    count == 1 -> Place.Screen("hatch:notifications")
                    count == 2 && word(1) == "log" -> Place.Screen("hatch:notifications/log")
                    count == 3 && word(1) == "log" && isName(segments[2], 256) -> Place.Screen("hatch:notifications/log/${segments[2]}")
                    else -> Place.Refused
                }
            else -> management(address, segments)
        }
    }

    /**
     * A page of the settings, of an App's management or of runs: the screen
     * the platform UI has for it, else the web's page. The link keeps the
     * part of the App's page and the task whose runs show, and nothing else:
     * one that is too long for a link shows on the web's page.
     */
    private fun management(address: Address, segments: List<String>): Place {
        val path = HatchLinks.managementPath(segments) ?: return Place.Page
        val rest =
            when {
                // By count: a task or a run may be called `manage`.
                segments.size == 3 && path.endsWith("/manage") && address.fragment.isNotEmpty() -> "#${address.fragment}"
                segments.size == 4 && path.endsWith("/tasks/runs") -> address.kept("task")
                else -> ""
            }
        val link = "hatch:$path$rest"
        return if (HatchLinks.parse(link) == null) Place.Page else Place.Screen(link)
    }

    /**
     * Whether [value] is an App's own document: what its web player loads
     * (`/app/<slug>/embed/…`) or a file of its web build
     * (`/api/app/<id>/app/…`). A frame of a page never shows it: the page's
     * view holds the user's session on the platform. An address that hides
     * its path is one when it reads so at any depth of its escapes.
     */
    fun isAppContent(value: String, origin: String): Boolean {
        var path = Address.of(value, origin)?.path ?: return false
        repeat(5) {
            val words = segments(path).take(4).map { it.lowercase() }
            if (words.size >= 3 && words[0] == "app" && words[2] == "embed") return true
            if (words.size == 4 && words[0] == "api" && words[1] == "app" && words[3] == "app") return true
            val decoded = WebSurface.decodeOnce(path)
            if (decoded == path) return false
            path = decoded
        }
        return true
    }

    /**
     * What decoding would change the structure of a path by: an escaped
     * slash, backslash or percent sign, or a `.` or `..` written with an
     * escape. The browser and the instance's routes read such a path each in
     * their own way, and none of the pages has one.
     */
    private val HIDDEN = Regex("""%(?:2f|5c|25)|(?:^|[/\\])(?=[^/\\]*%)(?:\.|%2e){1,2}(?=[/\\]|$)""", RegexOption.IGNORE_CASE)

    /**
     * The segments of [path] as the instance's routes match them: backslashes
     * as slashes, dot segments resolved, empty ones dropped, then each
     * decoded once.
     */
    private fun segments(path: String): List<String> =
        WebSurface.normalizePath(path).split('/').filter { it.isNotEmpty() }.map(WebSurface::decodeOnce)

    private fun isName(value: String, longest: Int): Boolean =
        value.length in 1..longest && value.all { it in 'A'..'Z' || it in 'a'..'z' || it in '0'..'9' || it == '_' || it == '-' }

    /** An address on the instance, as written. */
    private class Address(
        val path: String,
        private val query: String,
        val fragment: String,
    ) {
        /** What the address asks a new chat to start with, as the link's query: words and an App. */
        val newChat: String get() = kept("prompt", "appId")

        /**
         * The pairs of the query with one of [names], as a link's query. A
         * link names another instance there (`instance`): nothing else goes
         * along.
         */
        fun kept(vararg names: String): String {
            val pairs =
                query.split('&').filter {
                    val name = it.substringBefore('=')
                    (HatchLinks.percentDecoded(name) ?: name) in names
                }
            return if (pairs.isEmpty()) "" else "?" + pairs.joinToString("&")
        }

        /** The path's segments; null when it hides its structure. */
        val segments: List<String>? = if (HIDDEN.containsMatchIn(path)) null else segments(path)

        companion object {
            fun of(value: String, origin: String): Address? {
                val schemeEnd = value.indexOf("://")
                if (schemeEnd < 0) return null
                val scheme = value.substring(0, schemeEnd).lowercase()
                if (scheme != "https" && scheme != "http") return null
                val authority = WebSurface.authority(value) ?: return null
                if (authority.credentials || InstanceOrigin.normalize("$scheme://${authority.hostAndPort}") != origin) return null
                val after = value.substring(schemeEnd + 3)
                val fragment = after.substringAfter('#', "")
                val query = after.substringBefore('#').substringAfter('?', "")
                return Address(WebSurface.rawPath(value), query, fragment)
            }
        }
    }
}
