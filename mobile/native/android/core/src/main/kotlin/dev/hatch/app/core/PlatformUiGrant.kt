package dev.hatch.app.core

/**
 * What a capability declaration or grant allows, as NSH 0.7.0 reads it: check 5 of `docs/platform-ui-host.md`
 * ("How check 5 reads capabilities" lists every leaf). `scripts/grant.ts` and the Swift core read the same way;
 * `packages/hatch-platform-ui/grant-vectors.json` holds the vectors all three run, which `packages/hatch-nshpkg`
 * checks against NSH itself. A declaration NSH would not read whole (an unknown capability or key, a value of
 * another type) is refused, though NSH would drop what it cannot read: the check does not depend on the runtime.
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
            if (!some(d.levels, g.levels)) return "windows.levels"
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
        /** The keys NSH 0.7.0 reads in each object of `capabilities`, in its order. */
        val KEYS: Map<String, List<String>> =
            mapOf(
                "capabilities" to
                    listOf(
                        "windows", "network", "webview", "statusBar", "clipboard", "picker", "share", "speech",
                        "notifications", "audio", "application", "homeDir", "openUrl", "process", "fs", "host",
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
            listOf("statusBar", "clipboard", "picker", "share", "speech", "notifications", "audio", "application", "homeDir")

        /** Every one of a list: none listed. */
        private val ALL = emptyList<String>()

        /**
         * The host's grant: the JSON of its built-in copy's `nsh.json` `capabilities`. Null when it is not plain
         * JSON or NSH 0.7.0 would not read it whole.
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
                        Windows(names(s["kinds"], "windows.kinds"), names(s["levels"], "windows.levels"), max, flag(s["overlay"], "windows.overlay"))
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
                            if (e.members.any { it.first !in known }) throw Refused("network.http")
                            val entryHost = (e["host"] as? StrictJson.Str)?.value ?: throw Refused("network.http")
                            entryHost to canonical(e)
                        }
                    else -> throw Refused("network.http")
                }

            val webview =
                caps["webview"]?.let {
                    val s = section(it, "webview", KEYS.getValue("webview"))
                    WebView(
                        names(s["hosts"], "webview.hosts"),
                        flag(s["input"], "webview.input"),
                        names(s["media"], "webview.media"),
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
                        names(s["schemes"], "openUrl.schemes").map(::asciiLower)
                    }
                }

            val p = caps["process"]?.let { section(it, "process", KEYS.getValue("process")) } ?: StrictJson.Obj(emptyList())
            val f = caps["fs"]?.let { section(it, "fs", KEYS.getValue("fs")) } ?: StrictJson.Obj(emptyList())
            val host =
                when (val h = caps["host"]) {
                    StrictJson.Bool(true) -> listOf("*")
                    StrictJson.Bool(false) -> emptyList()
                    else -> names(h, "host")
                }

            return PlatformUiGrant(
                windows = windows,
                hosts = names(n["hosts"], "network.hosts"),
                http = http,
                sockets = names(n["sockets"], "network.sockets"),
                webview = webview,
                flags = flags,
                openUrl = openUrl,
                execute = names(p["execute"], "process.execute"),
                exit = flag(p["exit"], "process.exit"),
                env = names(p["env"], "process.env"),
                read = names(f["read"], "fs.read"),
                write = names(f["write"], "fs.write"),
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

        /** A list of names; for `windows.kinds`, `windows.levels` and `openUrl.schemes` none listed is every one. */
        private fun names(value: StrictJson?, path: String): List<String> =
            when (value) {
                null -> emptyList()
                is StrictJson.Arr -> value.items.map { (it as? StrictJson.Str)?.value ?: throw Refused(path) }
                else -> throw Refused(path)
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

        private fun hosts(declared: List<String>, grant: List<String>) = "*" in grant || listed(declared, grant)

        /** `nsh/host` functions: a name, or a prefix ending in `*`. */
        private fun hostFunctions(declared: List<String>, grant: List<String>) =
            declared.all { name ->
                val wanted = name.removeSuffix("*")
                grant.any { g -> if (g.endsWith("*")) wanted.startsWith(g.dropLast(1)) else g == name }
            }
    }
}
