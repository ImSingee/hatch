package dev.hatch.client

import android.content.Context
import android.util.Log
import com.longbridge.nsh.NshCacheOptions
import com.longbridge.nsh.NshPackage
import com.longbridge.nsh.NshTrust
import com.longbridge.nsh.NshView
import dev.hatch.app.core.FullscreenRule
import dev.hatch.app.core.PackageRefusedException
import dev.hatch.app.core.PlatformUiPackageInfo
import dev.hatch.app.core.AppStorage
import dev.hatch.app.core.RunLedger
import dev.hatch.shell.AlarmHost
import dev.hatch.shell.DeviceAccount
import dev.hatch.shell.AppEngine
import dev.hatch.shell.AppSessions
import dev.hatch.shell.EngineEvents
import dev.hatch.shell.HealthCalls
import dev.hatch.shell.HostEvent
import dev.hatch.shell.HostContract
import dev.hatch.shell.HostUser
import dev.hatch.shell.InstanceKeys
import dev.hatch.shell.OpenedPackage
import dev.hatch.shell.PackageStore
import dev.hatch.shell.PlatformEngineHost
import dev.hatch.shell.PlatformGrant
import dev.hatch.shell.PlatformUiChoice
import dev.hatch.shell.Role
import dev.hatch.shell.StartWatch
import dev.hatch.shell.WindowFolds
import dev.hatch.shell.allowsHealth
import androidx.window.layout.FoldingFeature
import androidx.window.layout.WindowInfoTracker
import androidx.window.layout.WindowMetricsCalculator
import java.io.File
import java.security.MessageDigest
import android.os.SystemClock
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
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

    /**
     * What the instance's Apps keep: their verified packages (`packages/`)
     * and, per account, their storage (`AppStorage`, in `accounts/`).
     */
    fun apps(context: Context, origin: String) = File(context.filesDir, "apps/${InstanceKeys.of(origin)}")

    /** NSH's caches for the instance's Apps. */
    fun appsCache(context: Context, origin: String) = File(context.cacheDir, "apps-engine/${InstanceKeys.of(origin)}")

    /** The instance's own files beside the saved list: its trust store (`InstanceTrust`, in `trust/`), shared with its Apps. */
    fun instanceFiles(context: Context, origin: String) = File(context.filesDir, "instances/${InstanceKeys.of(origin)}")

    /** What the home-screen widgets and Live Activities of every instance show (`GlanceFiles`), one directory per instance. */
    fun glances(context: Context) = File(context.filesDir, "glances")

    /** Every directory kept for an instance, which go with it. */
    fun directories(context: Context, origin: String) =
        listOf(
            storage(context, Role.SignedIn(origin)),
            cache(context, Role.SignedIn(origin)),
            packages(context, origin),
            apps(context, origin),
            appsCache(context, origin),
            instanceFiles(context, origin),
            File(glances(context), InstanceKeys.of(origin)),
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
class PlatformEngine(private val activity: ShellActivity, role: Role, private val shell: Shell) : EngineEvents {
    val view = NshView(activity)
    val host =
        PlatformEngineHost(
            role,
            shell.instances,
            shell.client,
            this,
            shell,
            BuildConfig.VERSION_NAME,
            shell.scope,
            shell.announcements,
            shell.standalone?.links,
            (role as? Role.SignedIn)?.let { (origin) -> shell.instances.session(origin)?.let { (_, user) -> accountDirectory(origin, user) } },
        )

    val role: Role
        get() = host.role

    /** The instance's package this engine runs, null for the built-in copy. */
    var running: PlatformUiPackageInfo? = null
        private set

    /** Whether the instance's package started; [failedStart] runs when it did not. */
    private var watch: StartWatch? = null

    /** What the engine's App sessions run in: everything under way ends with the engine. */
    private val appScope = CoroutineScope(shell.scope.coroutineContext + SupervisorJob(shell.scope.coroutineContext[Job]))

    /** Where [user]'s Apps on an instance keep what they save. */
    private fun accountDirectory(origin: String, user: HostUser) =
        AppStorage.accountDirectory(BuiltInPlatformUi.apps(activity, origin), AppStorage.accountKey(user.id))

    /** The App sessions of a signed-in engine (`apps.open`), and what starts them. */
    var apps: AppSessions? = null
        private set
    private var launcher: AppLauncher? = null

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
        check(view.setGrantedCapabilities(PlatformGrant.narrowed(grant, role, host.implemented, shell.standalone != null))) { "NSH refused the grant." }
        for (call in host.handled) {
            view.handle(call.wire) { data, reply ->
                shell.scope.launch {
                    // Reaching a local network instance needs the user's permission first.
                    shell.beforeCall(call, data)
                    host.reply(call, data, reply::resolve, reply::reject)
                }
            }
        }
        setUpApps()
        host.start()
        watchFolds()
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

    /**
     * The App sessions of a signed-in engine, with the session it started
     * with: they end with it (`docs/platform-ui-host.md`, "App sessions").
     * Before the platform UI loads, so its `HatchAppSurface` is known.
     */
    private fun setUpApps() {
        val origin = (role as? Role.SignedIn)?.origin ?: return
        val (token, user) = shell.instances.session(origin) ?: return
        val account = DeviceAccount(origin, user.id)
        val launcher =
            AppLauncher(
                activity,
                origin,
                token,
                shell.transport,
                shell.network,
                shell.appPackages(origin),
                accountDirectory(origin, user),
                BuiltInPlatformUi.appsCache(activity, origin),
                unauthorized = { shell.appsUnauthorized(origin, token) },
                openLink = { shell.openUrl(it) },
                pickFiles = activity::pickFiles,
                downloads = shell.downloads,
                glancesChanged = { shell.glances.appCalled(origin) },
                endsSound = { shell.media.center.closes(origin, token, it) },
                device = { slug ->
                    NativeAppRunner.Device(
                        Alarms.offered(activity) + setOf(FullscreenRule.CAPABILITY).filter { host.mayBeCovered },
                        { onScreen -> shell.questions.Run(origin, onScreen) },
                        shell.alarms.consents(account),
                        { onScreen -> mapOf(AlarmHost.CAPABILITY to shell.alarms.calls(account, slug, onScreen)) },
                        { task -> shell.tasks.calls(account, token, task) },
                        shell.media,
                        shell.health?.let { store ->
                            NativeAppRunner.DeviceHealth(store::supports) { onScreen, running ->
                                HealthCalls(
                                    store, shell.scope, shell.alarms.consents(account)::allowsHealth, { shell.instances.session(origin)?.first == token }, onScreen, running, shell::stay,
                                )
                            }
                        },
                    )
                },
                serves = { app, events, onScreen, send ->
                    if (host.offersServers) shell.servers.run(account, app, events, onScreen, send) else null
                },
                opens = {
                    shell.tasks.host.userOpens(origin, it)
                    shell.glances.taps.userOpens(origin, it)
                    shell.actions.center.opened(origin, it)
                },
                described = {
                    shell.alarms.standing.learned(account, it)
                    shell.tasks.host.described(account, it)
                },
            )
        val sessions =
            AppSessions(
                launcher,
                appLimit(),
                appScope,
                closed = { id, reason -> send(HostEvent.AppsClosed.wire, mapOf("sessionId" to id, "reason" to reason)) },
                send = ::send,
                now = SystemClock::elapsedRealtime,
                stays = shell.standalone != null,
                leaves = { slug, route -> shell.standalone?.links?.leaves(slug, route) == true },
            )
        launcher.themes = host.themes
        sessions.setAppActive(shell.inForeground)
        view.registerComponent(AppSurfaceComponent.NAME) { context -> AppSurfaceComponent(context.context, sessions, activity::attaching) }
        host.apps = sessions
        this.apps = sessions
        this.launcher = launcher
        readBackgroundMinutes()
    }

    /** What runs the App now, while this engine has the Apps. */
    fun appEngine(appId: String): AppEngine? = apps?.engine(appId)

    /** Returns once the App that starts now runs or failed to. */
    suspend fun appStarted(appId: String) {
        apps?.started(appId)
    }

    /** The Apps' limit for the window now: a tablet's from 600 dp on its shorter side. */
    private fun appLimit() =
        if (activity.resources.configuration.smallestScreenWidthDp >= 600) RunLedger.TABLET_LIMIT else RunLedger.PHONE_LIMIT

    /** The screen's configuration changed (a foldable opened or closed, a window resized): it keeps its engine. */
    fun configurationChanged() {
        apps?.raiseLimit(appLimit())
        readFolds()
    }

    /** The display's folds as WindowManager reported them last, in window pixels, with the display they were for. */
    private val foldingFeatures = WindowFolds.Features<FoldingFeature>()

    /** The display the window is on now: its size, which folding, unfolding and a quarter turn change. */
    private fun display(): WindowFolds.Display =
        WindowMetricsCalculator.getOrCreate().computeMaximumWindowMetrics(activity).bounds.let {
            WindowFolds.Display(it.width(), it.height())
        }

    private fun watchFolds() {
        appScope.launch {
            WindowInfoTracker.getOrCreate(activity).windowLayoutInfo(activity).collect { info ->
                foldingFeatures.reported(info.displayFeatures.filterIsInstance<FoldingFeature>(), display())
                readFolds()
            }
        }
        view.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ -> readFolds() }
    }

    /** The folds in the view's dp: a feature's window pixels less the view's place in the window. */
    private fun readFolds() {
        val at = IntArray(2)
        view.getLocationInWindow(at)
        val density = view.resources.displayMetrics.density.toDouble()
        host.foldsRead(
            // The device folded, unfolded or turned before WindowManager reported its folds: none until it does.
            foldingFeatures.current(display()).map { feature ->
                val bounds = feature.bounds
                WindowFolds.inView(
                    bounds.left,
                    bounds.top,
                    bounds.right,
                    bounds.bottom,
                    viewX = at[0],
                    viewY = at[1],
                    density = density,
                    vertical = feature.orientation == FoldingFeature.Orientation.VERTICAL,
                    halfOpened = feature.state == FoldingFeature.State.HALF_OPENED,
                    occludes = feature.occlusionType == FoldingFeature.OcclusionType.FULL,
                )
            },
        )
    }

    /** The app went to the background ([active] false) or came back: a hidden App's time runs from here. */
    fun appActive(active: Boolean) {
        apps?.setAppActive(active)
        if (active) readBackgroundMinutes()
    }

    /** The user's background minutes, read when the engine starts and each time the app comes back. */
    private fun readBackgroundMinutes() {
        val launcher = launcher ?: return
        val sessions = apps ?: return
        appScope.launch { launcher.backgroundMinutes()?.let(sessions::setBackgroundMinutes) }
    }

    override fun send(event: String, data: Any?) {
        view.send(event, data)
    }

    override fun helloReceived(contractMajor: Int?) {
        watch?.hello(contractMajor)
        listening = true
        shell.listening(this)
    }

    /** The UI said `hello`: it listens for the host's events (NSH keeps one sent earlier until then). */
    var listening = false
        private set

    /** Stops the engine and releases its view. [keepSignIn]: the engine goes with its screen, not replaced. */
    fun stop(keepSignIn: Boolean = false) {
        watch?.cancel()
        // Its App sessions end with it (`apps.closed` `signed_out`), then whatever was starting one.
        host.stop(keepSignIn)
        appScope.cancel()
        (view.parent as? android.view.ViewGroup)?.removeView(view)
        view.destroy()
    }

    private companion object {
        const val TAG = "HatchPlatformUi"
    }
}
