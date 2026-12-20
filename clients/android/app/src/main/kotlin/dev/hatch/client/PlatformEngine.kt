package dev.hatch.client

import android.app.Activity
import android.content.Context
import android.util.Log
import com.longbridge.nsh.NshCacheOptions
import com.longbridge.nsh.NshView
import dev.hatch.shell.EngineEvents
import dev.hatch.shell.InstanceKeys
import dev.hatch.shell.PlatformEngineHost
import dev.hatch.shell.PlatformGrant
import dev.hatch.shell.Role
import java.io.File
import kotlinx.coroutines.launch

/**
 * The built-in copy of the platform UI in the app's assets (`platform-ui/`):
 * its bytecode, built with the SDK's own NSH release, and the grant it runs
 * under.
 */
object BuiltInPlatformUi {
    const val ASSETS = "platform-ui"

    fun grant(context: Context): ByteArray? =
        runCatching { context.assets.open("$ASSETS/capabilities.json").use { it.readBytes() } }.getOrNull()

    /**
     * The platform UI's storage (files) and NSH's caches for it (cache): one
     * directory per instance origin, and one of each for the picker, so no
     * engine sees another instance's.
     */
    fun storage(context: Context, role: Role) = directory(File(context.filesDir, "platform-ui"), role)

    fun cache(context: Context, role: Role) = directory(File(context.cacheDir, "platform-ui-engine"), role)

    /** Both of an instance's directories, which go with it. */
    fun directories(context: Context, origin: String) =
        listOf(storage(context, Role.SignedIn(origin)), cache(context, Role.SignedIn(origin)))

    private fun directory(root: File, role: Role) =
        when (role) {
            Role.Picker -> File(root, "picker")
            is Role.SignedIn -> File(root, "instance-${InstanceKeys.of(role.origin)}")
        }
}

/** One engine running the platform UI, for one role for its whole life. */
class PlatformEngine(activity: Activity, role: Role, private val shell: Shell) : EngineEvents {
    val view = NshView(activity)
    val host =
        PlatformEngineHost(role, shell.instances, shell.client, this, shell, BuildConfig.VERSION_NAME, shell.scope)

    val role: Role
        get() = host.role

    /**
     * Starts the built-in copy under its own grant, narrowed for the role.
     * Throws when the host's storage or grant cannot be set up.
     */
    fun load() {
        val context = view.context
        val grant = BuiltInPlatformUi.grant(context) ?: throw IllegalStateException("The app has no built-in platform UI.")
        view.setErrorListener { message -> Log.e(TAG, "platform UI: $message") }
        val storage = BuiltInPlatformUi.storage(context, role)
        check(storage.isDirectory || storage.mkdirs()) { "Cannot create the platform UI's storage." }
        view.setStorageDirectory(storage)
        view.setCacheOptions(NshCacheOptions.builder().location(BuiltInPlatformUi.cache(context, role)).build())
        // Set before the bundle loads: its own capabilities.json never widens it.
        check(view.setGrantedCapabilities(PlatformGrant.narrowed(grant, role))) { "NSH refused the grant." }
        for (call in host.handled) {
            view.handle(call.wire) { data, reply ->
                shell.scope.launch {
                    // Reaching a local network instance needs the user's permission first.
                    shell.beforeCall(call, data)
                    host.reply(call, data, reply::resolve, reply::reject)
                }
            }
        }
        host.start()
        check(view.loadAssetBundle(BuiltInPlatformUi.ASSETS)) { "NSH could not load the built-in platform UI." }
    }

    override fun send(event: String, data: Any?) {
        view.send(event, data)
    }

    override fun helloReceived(contractMajor: Int?) {
        // The built-in copy has nothing to fall back to; instance packages (10.5b) watch this.
    }

    /** Stops the engine and releases its view. [keepSignIn]: the engine goes with its screen, not replaced. */
    fun stop(keepSignIn: Boolean = false) {
        host.stop(keepSignIn)
        (view.parent as? android.view.ViewGroup)?.removeView(view)
        view.destroy()
    }

    private companion object {
        const val TAG = "HatchPlatformUi"
    }
}
