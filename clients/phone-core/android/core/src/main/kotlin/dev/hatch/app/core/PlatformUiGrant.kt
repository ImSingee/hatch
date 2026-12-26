package dev.hatch.app.core

/**
 * What a capability declaration or grant allows, as NSH 0.11.0 reads it: check 5 of `docs/platform-ui-host.md`
 * ("How check 5 reads capabilities" lists every leaf). `scripts/grant.ts` and the Swift core read the same way;
 * `packages/hatch-platform-ui/grant-vectors.json` holds the vectors all three run, which `packages/hatch-nshpkg`
 * checks against NSH itself. A declaration NSH would not read whole (an unknown capability or key, a value of
 * another type or one NSH refuses) is refused, though NSH would drop some of what it cannot read: the check does
 * not depend on the runtime.
 */
class PlatformUiGrant private constructor(
    private val windows: Windows?,
    private val hosts: List<String>,
    /** Each `network.http` entry: its host, and its whole as written. */
    private val http: List<Pair<String, String>>,
    private val sockets: List<String>,
    private val webview: WebView?,
    private val flags: Set<String>,
    /** Null: none; [ALL]: every scheme. */
    private val openUrl: List<String>?,
    private val execute: List<String>,
    private val exit: Boolean,
    private val env: List<String>,
    private val read: List<String>,
    private val write: List<String>,
    private val host: List<String>,
) {
    /** Where a declaration cannot be read. */
    class Refused(val path: String) : Exception(path)

    private class Windows(val kinds: List<String>, val levels: List<String>, val max: Long?, val overlay: Boolean)

    private class WebView(
        val hosts: List<String>,
        val input: Boolean,
        val media: List<String>,
        val runtimeOrigin: Boolean,
    )

    /** The first path where this allows what [grant] does not, in NSH's order. */
    fun excessOver(grant: PlatformUiGrant): String? {
        windows?.let { d ->
            val g = grant.windows ?: return "windows"
            if (!some(d.kinds, g.kinds)) return "windows.kinds"
            if (!levels(d.levels, g.levels)) return "windows.levels"
            if (g.max != null && (d.max == null || d.max > g.max)) return "windows.max"
            if (d.overlay && !g.overlay) return "windows.overlay"
        }
        if (!hosts(hosts, grant.hosts)) return "network.hosts"
        val httpCovered =
            http.all { (entryHost, key) -> hosts(listOf(entryHost), grant.hosts) || grant.http.any { it.second == key } }
        if (!httpCovered) return "network.http"
        if (!listed(sockets, grant.sockets)) return "network.sockets"
        webview?.let { d ->
            val g = grant.webview ?: return "webview"
            if (!hosts(d.hosts, g.hosts)) return "webview.hosts"
            if (d.input && !g.input) return "webview.input"
            if (!listed(d.media, g.media)) return "webview.media"
            if (d.runtimeOrigin && !g.runtimeOrigin) return "webview.runtimeOrigin"
        }
        for (key in FLAGS) if (key in flags && key !in grant.flags) return key
        openUrl?.let { d ->
            val g = grant.openUrl ?: return "openUrl"
            if (!some(d, g)) return "openUrl.schemes"
        }
        if (!listed(execute, grant.execute)) return "process.execute"
        if (exit && !grant.exit) return "process.exit"
        if (!listed(env, grant.env)) return "process.env"
        if (!listed(read, grant.read)) return "fs.read"
        if (!listed(write, grant.write)) return "fs.write"
        if (!hostFunctions(host, grant.host)) return "host"
        return null
    }

    companion object {
        /** The keys NSH 0.11.0 reads in each object of `capabilities`, in its order. */
        val KEYS: Map<String, List<String>> =
            mapOf(
                "capabilities" to
                    listOf(
                        "windows", "network", "webview", "statusBar", "clipboard", "picker", "share", "speech",
                        "notifications", "audio", "mediaSession", "mediaLibrary", "application", "homeDir", "openUrl", "process", "fs",
                        "host",
                    ),
                "network" to listOf("hosts", "http", "sockets"),
                "network.http[]" to
                    listOf(
                        "host", "methods", "scheme", "schemes", "port", "paths", "pathPrefix", "pathPrefixes",
                        "path_prefixes",
                    ),
                "webview" to listOf("hosts", "input", "media", "runtimeOrigin"),
                "openUrl" to listOf("schemes"),
                "process" to listOf("execute", "exit", "env"),
                "fs" to listOf("read", "write"),
                "windows" to listOf("kinds", "levels", "max", "overlay"),
            )

        private val FLAGS =
            listOf(
                "statusBar", "clipboard", "picker", "share", "speech", "notifications", "audio", "mediaSession", "mediaLibrary",
                "application", "homeDir",
            )

        /** Every one of a list: none listed. */
        private val ALL = emptyList<String>()

        /**
         * The host's grant: the JSON of its built-in copy's `nsh.json` `capabilities`. Null when it is not plain
         * JSON or NSH 0.11.0 would not read it whole.
         */
        fun fromJson(bytes: ByteArray): PlatformUiGrant? =
            try {
                read(StrictJson.read(bytes))
            } catch (_: StrictJson.Failure) {
                null
            } catch (_: Refused) {
                null
            }

        /** Reads `capabilities`, or throws [Refused] at what it cannot read. */
        fun read(value: StrictJson): PlatformUiGrant {
            val caps = section(value, "", KEYS.getValue("capabilities"))

            val w = caps["windows"]
            val windows =
                when {
                    w == null || w == StrictJson.Bool(false) -> null
                    w == StrictJson.Bool(true) -> Windows(ALL, ALL, null, false)
                    else -> {
                        val s = section(w, "windows", KEYS.getValue("windows"))
                        val max =
                            s["max"]?.let { m ->
                                val text = (m as? StrictJson.Num)?.text
                                if (text == null || !Regex("0|[1-9][0-9]*").matches(text)) throw Refused("windows.max")
                                text.toLongOrNull()?.takeIf { it <= 0xFFFFFFFFL } ?: throw Refused("windows.max")
                            }
                        Windows(
                            names(s["kinds"], "windows.kinds", WINDOW_KINDS::contains),
                            names(s["levels"], "windows.levels", WINDOW_LEVELS::contains),
                            max,
                            flag(s["overlay"], "windows.overlay"),
                        )
                    }
                }

            val n = caps["network"]?.let { section(it, "network", KEYS.getValue("network")) } ?: StrictJson.Obj(emptyList())
            val http =
                when (val list = n["http"]) {
                    null -> emptyList()
                    is StrictJson.Arr ->
                        list.items.map { entry ->
                            // An entry is refused whole, at the list: NSH drops it whole.
                            val known = KEYS.getValue("network.http[]")
                            val e = entry as? StrictJson.Obj ?: throw Refused("network.http")
                            if (e.members.any { it.first !in known } || !httpEntry(e)) throw Refused("network.http")
                            val entryHost = (e["host"] as StrictJson.Str).value
                            entryHost to canonical(e)
                        }
                    else -> throw Refused("network.http")
                }

            val webview =
                caps["webview"]?.let {
                    val s = section(it, "webview", KEYS.getValue("webview"))
                    WebView(
                        names(s["hosts"], "webview.hosts", ::hostPattern),
                        flag(s["input"], "webview.input"),
                        names(s["media"], "webview.media", WEB_MEDIA::contains),
                        flag(s["runtimeOrigin"], "webview.runtimeOrigin"),
                    )
                }

            val flags = FLAGS.filter { flag(caps[it], it) }.toSet()

            val o = caps["openUrl"]
            val openUrl =
                when {
                    o == null || o == StrictJson.Bool(false) -> null
                    o == StrictJson.Bool(true) -> ALL
                    else -> {
                        val s = section(o, "openUrl", KEYS.getValue("openUrl"))
                        names(s["schemes"], "openUrl.schemes", URL_SCHEME::matches).map(::asciiLower)
                    }
                }

            val p = caps["process"]?.let { section(it, "process", KEYS.getValue("process")) } ?: StrictJson.Obj(emptyList())
            val f = caps["fs"]?.let { section(it, "fs", KEYS.getValue("fs")) } ?: StrictJson.Obj(emptyList())
            val host =
                when (val h = caps["host"]) {
                    StrictJson.Bool(true) -> listOf("*")
                    StrictJson.Bool(false) -> emptyList()
                    else -> names(h, "host", ::hostFunction)
                }

            return PlatformUiGrant(
                windows = windows,
                hosts = names(n["hosts"], "network.hosts", ::hostPattern),
                http = http,
                sockets = names(n["sockets"], "network.sockets", ::socket),
                webview = webview,
                flags = flags,
                openUrl = openUrl,
                execute = names(p["execute"], "process.execute", ::command),
                exit = flag(p["exit"], "process.exit"),
                env = names(p["env"], "process.env", ::envName),
                read = names(f["read"], "fs.read", ::pathPattern),
                write = names(f["write"], "fs.write", ::pathPattern),
                host = host,
            )
        }

        /** An object of [keys] at [path] (`""`: `capabilities` itself): no object is refused at [path], another key at its own. */
        private fun section(value: StrictJson, path: String, keys: List<String>): StrictJson.Obj {
            val obj = value as? StrictJson.Obj ?: throw Refused(path.ifEmpty { "capabilities" })
            val unknown = obj.members.map { it.first }.filter { it !in keys }.sorted()
            unknown.firstOrNull()?.let { throw Refused(if (path.isEmpty()) it else "$path.$it") }
            return obj
        }

        private fun flag(value: StrictJson?, path: String): Boolean =
            when (value) {
                null -> false
                is StrictJson.Bool -> value.value
                else -> throw Refused(path)
            }

        /**
         * A list of names, each one [valid] accepts; for `windows.kinds`, `windows.levels` and `openUrl.schemes` none
         * listed is every one.
         */
        private fun names(value: StrictJson?, path: String, valid: (String) -> Boolean): List<String> =
            when (value) {
                null -> emptyList()
                is StrictJson.Arr ->
                    value.items.map { item -> (item as? StrictJson.Str)?.value?.takeIf(valid) ?: throw Refused(path) }
                else -> throw Refused(path)
            }

        // What NSH 0.11.0's strict parse accepts in each leaf (`access.rs`), read as on a Unix-like host. The values
        // are compared as written, so a value NSH would rewrite (` Example.com `, `get`) is covered only by the same
        // spelling.

        private val WINDOW_KINDS = setOf("normal", "dialog", "panel", "popup", "overlay")
        private val WINDOW_LEVELS = setOf("normal", "floating", "aboveDock", "desktopIcon", "screenSaver")
        private val WEB_MEDIA = setOf("microphone", "camera")
        private val HTTP_SCHEMES = setOf("http", "https", "ws", "wss")
        private val HOME_PREFIXES = listOf("\$HOME", "\${HOME}", "\$USERPROFILE", "\${USERPROFILE}", "%USERPROFILE%", "~")
        private val PLACEHOLDERS = listOf("\${dataDir}", "\${pluginDir}", "\${homeDir}", "\${cacheDir}")
        private val HOST = Regex("[a-z0-9.:\\[\\]-]+")
        private val SOCKET_PORT = Regex("\\+?([0-9]+)")
        private val SOCKET_V6 = Regex("[0-9a-f:.]+")
        private val SOCKET_HOST = Regex("[a-z0-9.-]+")
        private val HOST_NAME = Regex("[A-Za-z0-9_.:-]{1,128}")
        private val URL_SCHEME = Regex("[A-Za-z][A-Za-z0-9+.-]*")
        private val METHOD = Regex("[A-Za-z-]+")
        private val PORT = Regex("[0-9]+")

        /** Rust's `char::is_whitespace` (Unicode `White_Space`), which `str::trim` drops at either end. */
        private fun rustSpace(c: Char) =
            c in '\u0009'..'\u000d' || c == ' ' || c == '\u0085' || c == '\u00a0' || c == '\u1680' ||
                c in '\u2000'..'\u200a' || c == '\u2028' || c == '\u2029' || c == '\u202f' || c == '\u205f' ||
                c == '\u3000'

        /** `HostPattern::new`: `*`, or a host of `[a-z0-9.:[]-]`, after `*.`. */
        private fun hostPattern(pattern: String): Boolean {
            val p = asciiLower(pattern.trim(::rustSpace))
            return p == "*" || HOST.matches(p.removePrefix("*."))
        }

        /** `SocketGrant::new`: an exact `host:port`, `[v6]:port` for IPv6. */
        private fun socket(grant: String): Boolean {
            val text = grant.trim(::rustSpace)
            val colon = text.lastIndexOf(':')
            if (colon < 0) return false
            val digits = SOCKET_PORT.matchEntire(text.substring(colon + 1))?.groupValues?.get(1)?.trimStart('0')
            if (digits.isNullOrEmpty() || digits.length > 5 || digits.toInt() > 65535) return false
            val host = asciiLower(text.substring(0, colon))
            if (host.length >= 2 && host.startsWith('[') && host.endsWith(']')) {
                return SOCKET_V6.matches(host.substring(1, host.length - 1))
            }
            return SOCKET_HOST.matches(host)
        }

        /** `valid_command`: an exact executable name, a rooted path or a bundled program (`asset:/…`). */
        private fun command(name: String): Boolean =
            name.isNotEmpty() && name.none { it == '\u0000' || it == '*' } &&
                (
                    name.startsWith('/') || (name.none { it in "/\\:" } && name != "." && name != "..") ||
                        name.startsWith("asset:/")
                )

        /** `process.env`: a nonempty name without `=`. */
        private fun envName(name: String): Boolean = name.isNotEmpty() && name.none { it == '=' || it == '\u0000' }

        /** `validate_path_pattern`: a root with a known placeholder, no `..`. */
        private fun pathPattern(path: String): Boolean {
            val home =
                HOME_PREFIXES.any { prefix ->
                    path.startsWith(prefix) &&
                        path.substring(prefix.length).let { it.isEmpty() || it.startsWith('/') || it.startsWith('\\') }
                }
            if (home || path.isEmpty() || path.any { it == '\u0000' || it == '*' }) return false
            val placeholder = PLACEHOLDERS.firstOrNull { path.startsWith(it) }
            if (placeholder == null) {
                if ("\${" in path) return false
            } else {
                val rest = path.substring(placeholder.length)
                if ((rest.isNotEmpty() && !rest.startsWith('/')) || "\${" in rest) return false
            }
            return path.split('/').none { it == ".." }
        }

        /** `valid_host_name`: 1 to 128 of `[A-Za-z0-9_.:-]`, without `..`. */
        private fun hostName(name: String) = HOST_NAME.matches(name) && ".." !in name

        /** `capabilities.host`: a name, or a prefix of one ending in `*`. */
        private fun hostFunction(name: String): Boolean {
            if (!name.endsWith('*')) return hostName(name)
            val prefix = name.dropLast(1)
            return prefix.isEmpty() || hostName(prefix)
        }

        /** `http_grant`: whether NSH reads a `network.http` entry. Each key but `host` and `port` takes a string or a list of them. */
        private fun httpEntry(entry: StrictJson.Obj): Boolean {
            fun list(key: String): List<String>? =
                when (val value = entry[key]) {
                    null -> emptyList()
                    is StrictJson.Str -> listOf(value.value)
                    is StrictJson.Arr -> value.items.map { (it as? StrictJson.Str)?.value ?: return null }
                    else -> null
                }
            val host = (entry["host"] as? StrictJson.Str)?.value ?: return false
            if (!hostPattern(host)) return false
            if (list("methods")?.all(METHOD::matches) != true) return false
            for (key in listOf("scheme", "schemes")) if (list(key)?.all { asciiLower(it) in HTTP_SCHEMES } != true) return false
            entry["port"]?.let { port ->
                val text = (port as? StrictJson.Num)?.text
                if (text == null || !PORT.matches(text) || (text.toIntOrNull() ?: 0) !in 1..65535) return false
            }
            for (key in listOf("paths", "pathPrefix", "pathPrefixes", "path_prefixes")) {
                if (list(key)?.all(::httpPath) != true) return false
            }
            return true
        }

        /** A `network.http` path or prefix: from `/`, without `*`, `?` or `#`, and no `.` or `..` segment as a URL parser splits it (`path_as_sent`). */
        private fun httpPath(path: String): Boolean {
            if (!path.startsWith('/') || path.any { it in "*?#" }) return false
            val sent = path.filter { it !in "\t\n\r" }.replace('\\', '/')
            return sent.split('/').none { segment ->
                val s = asciiLower(segment).replace("%2e", ".")
                s == "." || s == ".."
            }
        }

        private fun asciiLower(text: String) = text.map { if (it in 'A'..'Z') it + 32 else it }.joinToString("")

        /** One spelling of [value]: equal only for the same JSON written alike. */
        private fun canonical(value: StrictJson): String {
            fun quoted(s: String) = "\"" + s.replace("\\", "\\\\").replace("\"", "\\\"") + "\""
            return when (value) {
                StrictJson.Null -> "null"
                is StrictJson.Bool -> value.value.toString()
                is StrictJson.Num -> value.text
                is StrictJson.Str -> quoted(value.value)
                is StrictJson.Arr -> value.items.joinToString(",", "[", "]") { canonical(it) }
                is StrictJson.Obj ->
                    value.members.sortedBy { it.first }.joinToString(",", "{", "}") { quoted(it.first) + ":" + canonical(it.second) }
            }
        }

        private fun listed(declared: List<String>, grant: List<String>) = declared.all { it in grant }

        /** As [listed], but an empty list is every one. */
        private fun some(declared: List<String>, grant: List<String>) =
            grant.isEmpty() || (declared.isNotEmpty() && listed(declared, grant))

        /**
         * `windows.levels`: NSH reads every level in an empty list but `screenSaver`, which a grant allows only by
         * naming it.
         */
        private fun levels(declared: List<String>, grant: List<String>) =
            if (grant.isEmpty()) "screenSaver" !in declared else some(declared, grant)

        private fun hosts(declared: List<String>, grant: List<String>) = "*" in grant || listed(declared, grant)

        /** `nsh/host` functions: a name, or a prefix ending in `*`. */
        private fun hostFunctions(declared: List<String>, grant: List<String>) =
            declared.all { name ->
                val wanted = name.removeSuffix("*")
                grant.any { g -> if (g.endsWith("*")) wanted.startsWith(g.dropLast(1)) else g == name }
            }
    }
}
