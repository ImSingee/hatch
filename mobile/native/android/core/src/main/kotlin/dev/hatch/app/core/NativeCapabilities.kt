package dev.hatch.app.core

/**
 * The platform's catalog of native capabilities
 * (`packages/hatch-manifest/src/native-capabilities.ts`): its version and
 * ids, which a repository test keeps equal, and which are sensitive.
 *
 * An App declares the capabilities it uses; the platform grants them; the
 * shell grants NSH the host calls of a granted capability by its prefix,
 * `hatch.native.<id>.*`, so the shell needs no list of each capability's
 * calls.
 */
object NativeCapabilities {
    const val catalogVersion = 1

    val ids: List<String> = listOf(
        "background-task",
        "menu-bar",
        "live-activity",
        "media",
        "fullscreen",
        "widget",
        "device-http",
        "actions",
        "alarm",
        "health",
    )

    /**
     * The capabilities this shell implements. None yet: each capability adds
     * its id when its implementation lands.
     */
    val offered: Set<String> = emptySet()

    /** Sensitive whatever their params. */
    private val alwaysSensitive = setOf("device-http", "alarm", "health")

    /** Sensitive only when the App uses a value of this param. */
    internal val sensitiveParam = mapOf("media" to "capture")

    fun isCatalogId(id: String): Boolean = id in ids

    /** Whether `id` with `params` needs the device user's consent. */
    fun isSensitive(id: String, params: Map<String, List<String>>): Boolean {
        if (id in alwaysSensitive) return true
        val param = sensitiveParam[id] ?: return false
        return params[param].orEmpty().isNotEmpty()
    }

    /** The host-call pattern that grants every call of `id`. */
    fun hostPattern(id: String): String = "hatch.native.$id.*"

    /** The catalog ids in `set`, in catalog order. */
    fun ordered(set: Collection<String>): List<String> {
        val members = set.toSet()
        return ids.filter { it in members }
    }
}

/** A native capability granted to an App, with the params in effect. */
data class NativeGrant(val capability: String, val params: Map<String, List<String>> = emptyMap())

/**
 * The native capabilities an App holds, as `GetApp` reports them
 * (`frontend.nativeGrants`): what the shell grants NSH when it opens the
 * App. Read again whenever an engine starts (an open while the App is not
 * running, or a reload), so a grant change applies from the next start.
 * Only catalog ids, each once (the first entry wins), in grant order.
 */
class NativeGrants(grants: List<NativeGrant>) {
    val grants: List<NativeGrant> = grants.filter { NativeCapabilities.isCatalogId(it.capability) }.distinctBy { it.capability }

    val ids: List<String>
        get() = grants.map { it.capability }

    fun holds(id: String): Boolean = grants.any { it.capability == id }

    /** The params `id` is granted with; null when the App does not hold it. */
    fun params(id: String): Map<String, List<String>>? = grants.firstOrNull { it.capability == id }?.params

    /** The host-call patterns of the granted capabilities, in grant order. */
    val hostPatterns: List<String>
        get() = ids.map(NativeCapabilities::hostPattern)

    override fun equals(other: Any?): Boolean = other is NativeGrants && other.grants == grants

    override fun hashCode(): Int = grants.hashCode()

    override fun toString(): String = "NativeGrants($grants)"

    companion object {
        val NONE = NativeGrants(emptyList())

        /**
         * Parses `nativeGrants` as [Json.parse] decodes it: only catalog ids,
         * the first entry of an id, well-formed params. Anything else (a
         * missing or malformed field) is no grant.
         */
        fun parse(value: Any?): NativeGrants {
            val entries = value as? List<*> ?: return NONE
            val grants = mutableListOf<NativeGrant>()
            for (entry in entries) {
                val map = entry as? Map<*, *> ?: continue
                val id = map["capability"] as? String ?: continue
                if (!NativeCapabilities.isCatalogId(id) || grants.any { it.capability == id }) continue
                val params = params(map["params"]) ?: continue
                grants.add(NativeGrant(id, params))
            }
            return NativeGrants(grants)
        }

        /** Params: names to lists of strings; null (or absent) is none, anything else is malformed. */
        private fun params(value: Any?): Map<String, List<String>>? {
            if (value == null) return emptyMap()
            val map = value as? Map<*, *> ?: return null
            val out = linkedMapOf<String, List<String>>()
            for ((name, values) in map) {
                val list = values as? List<*> ?: return null
                if (name !is String || list.any { it !is String }) return null
                out[name] = list.map { it as String }
            }
            return out
        }
    }
}

/**
 * A capability's calls (`hatch.native.<id>.<method>`) in a shell that
 * offers it. NSH routes host calls by exact name, so a handler names its
 * methods and the runtime registers each.
 */
interface NativeCapabilityHandler {
    val methods: Set<String>

    /** Those of a sensitive capability that need no consent: they use nothing sensitive, or end it. */
    val withoutConsent: Set<String>
        get() = emptySet()

    /** Answers `method` with `args` for the App in `scope`: `ok` with what the SDK reads, or [HostBridge.refuse]. Blocks like every bridge call. */
    fun call(method: String, args: Map<*, *>, scope: AppScope): Map<String, Any?>
}

/**
 * Native components of a capability render only for an App that holds it,
 * in a shell that offers it; anything else gets an empty placeholder.
 */
object NativeComponentGate {
    fun <Component> make(
        capability: String,
        grants: NativeGrants,
        offered: Set<String>,
        make: () -> Component,
        placeholder: () -> Component,
    ): Component = if (grants.holds(capability) && capability in offered) make() else placeholder()
}
