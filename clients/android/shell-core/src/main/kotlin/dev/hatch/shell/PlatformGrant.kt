package dev.hatch.shell

import dev.hatch.app.core.Json

/**
 * The grant an engine of the platform UI runs under: the built-in copy's
 * `nsh.json` `capabilities` (`capabilities.json` beside its bundle), never the
 * package's own declaration, narrowed for the engine's role
 * (`docs/platform-ui-host.md`, "The grant it runs under"). Narrowing only
 * removes: it never adds a capability the built-in grant lacks.
 */
object PlatformGrant {
    class Unreadable(val path: String) : Exception("The built-in grant's $path is unreadable.")

    /**
     * [builtIn] narrowed for [role] and what its host [implemented], as JSON for `NshView.setGrantedCapabilities`;
     * [standalone]: in the app made for one App.
     *
     * - Each engine's grant names only the host calls its role may make
     *   ([PlatformEngineHost.handled]), so NSH refuses any other before it
     *   reaches the host: a second wall behind the host's own refusal.
     * - The picker reaches no instance itself (the host runs its sign-in) and
     *   shows no web content: no network host and no web views.
     * - A signed-in engine reaches only its own instance (its scheme, host and
     *   port; not another port or plain http on the same host), and gets none
     *   of the picker's calls.
     */
    fun narrowed(
        builtIn: ByteArray,
        role: Role,
        implemented: Set<Capability> = PlatformEngineHost.IMPLEMENTED,
        standalone: Boolean = false,
    ): String {
        val caps = (runCatching { Json.parse(String(builtIn)) }.getOrNull() as? Map<*, *>)?.toMutableMap()
            ?: throw Unreadable("capabilities")
        val calls = caps["host"] as? List<*> ?: throw Unreadable("host")
        val handled = PlatformEngineHost.handled(role, implemented, standalone).map { it.wire }.toSet()
        caps["host"] = calls.filter { it in handled }
        val network = (caps["network"] as? Map<*, *>)?.toMutableMap() ?: mutableMapOf()
        // No host as a whole: NSH matches `hosts` without scheme or port.
        network["hosts"] = emptyList<String>()
        when (role) {
            Role.Picker -> {
                network["http"] = emptyList<Any?>()
                caps.remove("webview")
            }
            is Role.SignedIn -> {
                val parts = InstanceOrigin.parts(role.origin) ?: throw Unreadable("network.http")
                network["http"] = listOf(mapOf("host" to parts.host, "schemes" to listOf(parts.scheme), "port" to parts.port))
            }
        }
        caps["network"] = network
        return Json.stringify(sorted(caps))
    }

    /** Keys in order, so the same grant always reads the same. */
    private fun sorted(value: Any?): Any? =
        when (value) {
            is Map<*, *> -> value.entries.sortedBy { it.key.toString() }.associate { it.key.toString() to sorted(it.value) }
            is List<*> -> value.map(::sorted)
            else -> value
        }
}
