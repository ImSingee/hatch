package dev.hatch.shell

/**
 * A push channel this device can receive the instances' pushes through
 * (`docs/platform-ui-host.md`, "Push", 1.3). Android has none yet: the
 * channel is undecided (FCM needs Google Play services), so the app plugs in
 * no provider, `hello` lists no `push`, and the UI says push is not
 * available in this app. A provider plugged in through
 * [ShellServices.push] serves `push.get`, `push.set` and
 * `push.openSettings`, hears of each sign-out, and reports changes with
 * [PlatformEngineHost.pushChanged]; an opened push goes to the UI as
 * [HostOpen.Push]. Calls run on the host's thread.
 */
interface PushProvider {
    /** Whether this device receives [origin]'s pushes, as the instance registered it. */
    suspend fun state(origin: String): PushState

    /** Turns [origin]'s pushes on or off; turning them on may ask the system's permission (the UI waits up to two minutes). */
    suspend fun set(origin: String, enabled: Boolean): PushAnswer

    /** Shows the system's notification settings for the app. */
    suspend fun openSettings(): Boolean

    /** Before [origin]'s session [token] is revoked: drop this device's registration there. */
    suspend fun signedOut(origin: String, token: String)
}

/** The system's notification permission, as the contract names it. */
enum class PushPermission(val wire: String) {
    Granted("granted"),
    Denied("denied"),
    Prompt("prompt"),
}

/** `push.get`'s answer and the `push.changed` event. */
data class PushState(val enabled: Boolean, val permission: PushPermission) {
    val json: Map<String, Any?>
        get() = mapOf("enabled" to enabled, "permission" to permission.wire)
}

/** What `push.set` answers. */
sealed class PushAnswer {
    abstract val json: Map<String, Any?>

    data class State(val state: PushState) : PushAnswer() {
        override val json
            get() = state.json
    }

    /** One of the contract's codes: `permission_denied`, `registration_failed` or `unavailable`. */
    data class Failed(val code: String, val message: String) : PushAnswer() {
        override val json: Map<String, Any?>
            get() = mapOf("error" to mapOf("code" to code, "message" to message))
    }
}
