package dev.hatch.client

import android.app.Activity
import android.content.Context
import android.util.Log
import com.longbridge.nsh.NshCacheOptions
import com.longbridge.nsh.NshPackage
import com.longbridge.nsh.NshTrust
import com.longbridge.nsh.NshView
import dev.hatch.app.core.PackageRefusedException
import dev.hatch.app.core.PlatformUiPackageInfo
import dev.hatch.shell.EngineEvents
import dev.hatch.shell.HostContract
import dev.hatch.shell.InstanceKeys
import dev.hatch.shell.OpenedPackage
import dev.hatch.shell.PackageStore
import dev.hatch.shell.PlatformEngineHost
import dev.hatch.shell.PlatformGrant
import dev.hatch.shell.PlatformUiChoice
import dev.hatch.shell.Role
import dev.hatch.shell.StartWatch
import java.io.File
import java.security.MessageDigest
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

    /**
     * The instance's platform UI packages (`PlatformUiPackages`). Not in the
     * cache directory: the system may clear that while a package runs, which
     * a refresh would take for a revocation.
     */
    fun packages(context: Context, origin: String) = File(context.filesDir, "platform-ui-packages/${InstanceKeys.of(origin)}")

    /** The instance's own files beside the saved list: its trust store (`InstanceTrust`, in `trust/`), shared with its Apps. */
    fun instanceFiles(context: Context, origin: String) = File(context.filesDir, "instances/${InstanceKeys.of(origin)}")

    /** Every directory kept for an instance, which go with it. */
    fun directories(context: Context, origin: String) =
        listOf(
            storage(context, Role.SignedIn(origin)),
            cache(context, Role.SignedIn(origin)),
            packages(context, origin),
            instanceFiles(context, origin),
        )

    /**
     * SHA-256 of the built-in copy (its bytecode, grant and NSH release) and
     * of this install of the app: it changes with every build of either, so
     * an instance's package that one build refused is tried again by the next.
     */
    fun digest(context: Context): String {
        val hash = MessageDigest.getInstance("SHA-256")
        val info = context.packageManager.getPackageInfo(context.packageName, 0)
        val parts =
            listOf("bundle.nshc", "capabilities.json", "nsh-version").map { name ->
                runCatching { context.assets.open("$ASSETS/$name").use { it.readBytes() } }.getOrDefault(ByteArray(0))
            } + "${info.longVersionCode} ${info.lastUpdateTime}".toByteArray()
        for (part in parts) {
            hash.update(java.nio.ByteBuffer.allocate(8).putLong(part.size.toLong()).array())
            hash.update(part)
        }
        return hash.digest().joinToString("") { "%02x".format(it) }
    }

    private fun directory(root: File, role: Role) =
        when (role) {
            Role.Picker -> File(root, "picker")
            is Role.SignedIn -> File(root, "instance-${InstanceKeys.of(role.origin)}")
        }
}

/** NSH's trust store in [directory], as the host's checks use it. */
class NshStore(directory: File) : PackageStore {
    private val trust = NshTrust(directory)

    override fun addRoot(publicKey: String): Boolean = trust.addRoot(publicKey)

    override fun updateRevocations(json: String): Boolean = trust.updateRevocations(json)

    override fun openPackage(file: File): OpenedPackage {
        val opened =
            try {
                trust.openPackage(file)
            } catch (refused: NshPackage.RefusedException) {
                throw PackageRefusedException(refused.message ?: "The trust store refused the package.")
            }
        return OpenedPackage(opened.appId, opened.version, opened.build, opened)
    }

    override fun close() {
        trust.close()
    }
}

/** One engine running the platform UI, for one role for its whole life. */
class PlatformEngine(activity: Activity, role: Role, private val shell: Shell) : EngineEvents {
    val view = NshView(activity)
    val host =
        PlatformEngineHost(role, shell.instances, shell.client, this, shell, BuildConfig.VERSION_NAME, shell.scope)

    val role: Role
        get() = host.role

    /** The instance's package this engine runs, null for the built-in copy. */
    var running: PlatformUiPackageInfo? = null
        private set

    /** Whether the instance's package started; [failedStart] runs when it did not. */
    private var watch: StartWatch? = null

    /**
     * Starts [choice], the built-in copy or the instance's package, under the
     * built-in copy's grant narrowed for the role: the instance's package was
     * checked to ask for no more. Throws when the host's storage or grant
     * cannot be set up. [failedStart] runs, on a later turn, when the
     * instance's package did not start (`docs/platform-ui-host.md`, "Fallback").
     */
    fun load(choice: PlatformUiChoice, failedStart: () -> Unit) {
        val context = view.context
        val grant = BuiltInPlatformUi.grant(context) ?: throw IllegalStateException("The app has no built-in platform UI.")
        view.setErrorListener { message ->
            Log.e(TAG, "platform UI: $message")
            watch?.error()
        }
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
        when (choice) {
            PlatformUiChoice.BuiltIn ->
                check(view.loadAssetBundle(BuiltInPlatformUi.ASSETS)) { "NSH could not load the built-in platform UI." }
            is PlatformUiChoice.Instance -> {
                val pkg = choice.opened.handle as? NshPackage ?: throw IllegalStateException("The package was not opened by NSH.")
                running = choice.info
                Log.i(TAG, "running the instance's platform UI ${choice.info.version}")
                watch = StartWatch(shell.scope, HostContract.MAJOR) {
                    Log.e(TAG, "the instance's platform UI did not start; running the built-in copy")
                    failedStart()
                }
                view.runPackage(pkg)
            }
        }
    }

    override fun send(event: String, data: Any?) {
        view.send(event, data)
    }

    override fun helloReceived(contractMajor: Int?) {
        watch?.hello(contractMajor)
    }

    /** Stops the engine and releases its view. [keepSignIn]: the engine goes with its screen, not replaced. */
    fun stop(keepSignIn: Boolean = false) {
        watch?.cancel()
        host.stop(keepSignIn)
        (view.parent as? android.view.ViewGroup)?.removeView(view)
        view.destroy()
    }

    private companion object {
        const val TAG = "HatchPlatformUi"
    }
}
