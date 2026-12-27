package dev.hatch.client

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.View
import com.longbridge.nsh.NshCacheOptions
import com.longbridge.nsh.NshComponent
import com.longbridge.nsh.NshPackage
import com.longbridge.nsh.NshView
import dev.hatch.app.core.AppDescription
import dev.hatch.app.core.AppScope
import dev.hatch.app.core.BackgroundTasks
import dev.hatch.app.core.BridgeShell
import dev.hatch.app.core.EngineSetup
import dev.hatch.app.core.FullscreenRule
import dev.hatch.app.core.AppAction
import dev.hatch.app.core.AppRequest
import dev.hatch.app.core.AppRequestOutcome
import dev.hatch.app.core.HandOff
import dev.hatch.app.core.Health
import dev.hatch.app.core.HealthType
import dev.hatch.app.core.HostBridge
import dev.hatch.app.core.HostCalls
import dev.hatch.app.core.HostEvents
import dev.hatch.app.core.HttpCancellation
import dev.hatch.app.core.HttpRequest
import dev.hatch.app.core.HttpTransport
import dev.hatch.app.core.Json
import dev.hatch.app.core.Media
import dev.hatch.app.core.NativeCapabilityHandler
import dev.hatch.app.core.NativeComponentGate
import dev.hatch.app.core.NativeConsentGate
import dev.hatch.app.core.NativeConsentPrompt
import dev.hatch.app.core.NativeConsentStore
import dev.hatch.app.core.OpenAppResult
import dev.hatch.app.core.WidgetSurface
import dev.hatch.app.core.cancelledBy
import dev.hatch.shell.AppDevice
import dev.hatch.shell.BackgroundTaskRequest
import dev.hatch.shell.BackgroundTaskResult
import dev.hatch.shell.DeviceHttp
import dev.hatch.shell.DeviceHttpRun
import dev.hatch.shell.OpenAppCalls
import dev.hatch.shell.HostContract
import dev.hatch.shell.MediaCalls
import dev.hatch.shell.NativeTheme
import dev.hatch.shell.OpenAppCall
import dev.hatch.shell.OpenAppTask
import dev.hatch.shell.OpenAppTaps
import dev.hatch.shell.RunningPackage
import dev.hatch.shell.ThemeGround
import dev.hatch.shell.WidgetReport
import dev.hatch.shell.WidgetUnits
import dev.hatch.shell.hostCallExecutor
import dev.hatch.shell.AppOpenFailure
import java.io.File
import java.util.concurrent.Executor
import java.util.concurrent.RejectedExecutionException

/** Sets an App's limits, grant, launch parameters and directories: what every engine gets before it runs a package. */
fun NshView.apply(setup: EngineSetup) {
    setLimits(setup.heapMegabytes, 0, 0, 0, 0)
    check(setGrantedCapabilities(setup.grant)) { "NSH refused the grant." }
    setParams(setup.params)
    check(setup.storageDirectory.isDirectory || setup.storageDirectory.mkdirs()) { "Cannot create the App's storage." }
    setStorageDirectory(setup.storageDirectory)
    setCacheOptions(NshCacheOptions.builder().location(setup.cacheDirectory).build())
}

/**
 * A native App session: one NSH engine running the App's verified package
 * with the App's grant, its storage and the host bridge (`HostBridge`), or
 * one of the App's Desk widgets ([widget]) in an engine of its own. The
 * App's host calls run on a bounded executor of the session's own
 * ([hostCallExecutor]), off the main thread; everything else here runs on
 * the main thread.
 */
class NativeAppRunner(
    activity: Activity,
    pkg: NshPackage,
    override val runningPackage: RunningPackage,
    app: AppDescription,
    route: String,
    /** Set for a Desk widget's engine. */
    private val widget: WidgetSurface?,
    origin: String,
    token: String,
    transport: HttpTransport,
    accountDirectory: File,
    cacheRoot: File,
    private val shell: Shell,
    /** Takes the files the App saves. */
    downloads: Downloads,
    /** Asks the user for files with the system's picker ([ShellActivity.pickFiles]). */
    pickFiles: (Intent, (List<Uri>?) -> Unit) -> Boolean,
    /** What shows until the App draws. */
    /** What it starts in; the built-in theme without one. */
    theme: NativeTheme? = null,
) : ShownRunner {
    /** What the App's calls change outside it; called off the main thread. */
    class Shell(
        /** The App's theme as NSH reads it (JSON text, `hatch.theme.get`); may wait for its first read. Off the main thread. */
        val themeJson: () -> String?,
        /** The instance refused the session's token; on the main thread. */
        val unauthorized: () -> Unit,
        /** The App's description now; blocks. */
        val describe: () -> AppDescription?,
        /** The App asked to open an App (`apps.navigate`); on the main thread. */
        val navigate: (slug: String, route: String) -> OpenAppResult,
        /** What a widget engine said; on the main thread. */
        val report: (WidgetReport) -> Unit,
        /** The App's backend answered a call of an App that may show glances: it may have changed one. Off the main thread. */
        val glancesChanged: () -> Unit,
        /** The capabilities the device answers itself, and its user's say over the sensitive ones. */
        val device: Device,
        /** The user sees the App, or just opened it: it may start to play. On the main thread. */
        val inFront: () -> Boolean = { false },
        /** Its HTTP server on the device; null where it may have none. On the main thread. */
        val server: (onScreen: () -> Boolean, send: (String, Map<String, Any?>) -> Unit) -> DeviceHttpRun? = { _, _ -> null },
    )

    /** What one run of an App may use of the device. */
    class Device(
        val offered: Set<String>,
        val questions: (onScreen: () -> Boolean) -> ConsentQuestions.Run,
        val consents: NativeConsentStore,
        val handlers: (onScreen: () -> Boolean) -> Map<String, NativeCapabilityHandler>,
        /** The App's background tasks, for an engine that runs them; not offered to a Desk widget's. */
        val tasks: (OpenAppTask) -> NativeCapabilityHandler,
        /** The player of its sound and video, for a Desk widget's engine too. */
        val media: AppMedia,
        /** The device's health data, for an engine in a window; null where there is none. */
        val health: DeviceHealth? = null,
    )

    class DeviceHealth(
        /** Whether the device's store has records of the type. */
        val supports: (HealthType) -> Boolean,
        val calls: (onScreen: () -> Boolean, running: () -> Boolean) -> NativeCapabilityHandler,
    )

    private val context = AppContext(activity)
    private val engine = NshView(context)
    override val view: View
        get() = engine

    /** Behind what the App draws; a widget's card is the platform UI's. */
    private fun draw(ground: ThemeGround) = engine.setBackgroundColor(ground.argb)

    private val main = Handler(Looper.getMainLooper())

    /** Where the App's short host calls block; a call beyond the queue is answered `resource_exhausted`. */
    private val calls = hostCallExecutor(threads = 4, queued = 64)

    /** `hatch.data.events` long polls, apart: they never hold up the App's other calls. */
    private val polls = hostCallExecutor(threads = 8, queued = 8)

    /** Capability calls, apart too: one may wait for the user's answer. */
    private val capabilities = hostCallExecutor(threads = 4, queued = 64)

    /** The calls of its server but `start`, which waits: an answer to the network never waits for the user, or for another of the App's calls. */
    private val serverCalls = hostCallExecutor(threads = 1, queued = 64)

    /** Calls of `device`, apart too: they wait for the user, or for a file on its way. */
    private val files = hostCallExecutor(threads = 8, queued = 64)
    private val build = pkg.build.toInt()

    /** The credential the bridge sends; emptied when the session ends, so a late call sends none. */
    @Volatile private var token: String? = token

    private val bridge: HostBridge

    /** Files, links, the clipboard and sharing; a Desk widget has none. */
    private val screen =
        if (widget != null) null
        else
            NativeDevice(
                activity,
                engine,
                origin,
                downloads,
                pickFiles,
                send = { event, data -> main.post { if (this.token != null) engine.send(event, data) } },
                unauthorized = ::unauthorized,
            )
    private val device = screen?.let { AppDevice(origin, app.appId, token, it) }
    private val fullscreen = FullscreenCalls(this, ::asksOnScreen, ::fullscreenChanged)

    /** Its HTTP server on the device. */
    private var server: DeviceHttpRun? = null

    /** What it asks the user; a Desk widget's engine asks nothing. */
    private val questions = if (widget == null) shell.device.questions { asksOnScreen() && server?.questionStands != false } else null

    /** The background task it runs. */
    private val task = OpenAppTask()

    /** What its sound and video are asked of. */
    private val media: MediaCalls

    /** The glance taps and actions it runs, and the capabilities it can answer them for. */
    private val taps = OpenAppTaps()
    private val requestCapabilities: Set<String>

    /** Whether the call this thread answers began while the App ran a task. */
    private val inTask = ThreadLocal<Boolean>()

    /** Ends the `hatch.data.events` waits under way. */
    private val waits = HttpCancellation()

    init {
        val deviceHealth = shell.device.health?.takeIf { widget == null }
        // Of health data only what this device has; an App that was granted nothing else gets none, as where there is no store.
        val usable = deviceHealth?.let { HealthType.onDevice(app.nativeGrants, it.supports) }
        val health = deviceHealth?.takeIf { usable != null }?.calls?.invoke(::asksOnScreen) { this.token != null }
        val scope =
            AppScope.of(app.appId, app.deploymentId ?: "", app.rpcMethods, app.hasData, usable ?: app.nativeGrants, app.name)
                ?: throw AppOpenFailure(AppOpenFailure.NOT_FOUND, "Not an App id.")
        val changes = transport.cancelledBy(waits)
        val http =
            object : HttpTransport by transport {
                // Only `hatch.data.events` reads lines: it waits, up to half a minute.
                override fun lines(request: HttpRequest, deadlineMillis: Long, line: (String) -> Boolean) =
                    changes.lines(request, deadlineMillis, line)
            }
        val player = shell.device.media
        val surface = if (widget == null) MediaCalls.Surface.App { this.token != null && shell.inFront() } else MediaCalls.Surface.Widget
        media = player.calls(origin, token, app.appId, surface, { if (this.token != null) engine.send(Media.EVENT, it) }) { engine.isOnScreen }
        val shown = Glances.offered(activity)
        // A Desk widget's engine is not the App's: it runs neither its tasks nor what the user has it do.
        val answers =
            if (widget != null) emptyMap()
            else shown.associateWith { OpenAppCalls(it, taps) } + (AppAction.CAPABILITY to OpenAppCalls(AppAction.CAPABILITY, taps, strict = false))
        requestCapabilities = answers.keys.filter(app.nativeGrants::holds).toSet()
        if (widget == null) server = shell.server(::asksOnScreen) { event, data -> if (this.token != null) engine.send(event, data) }
        bridge =
            HostBridge(
                origin,
                scope,
                { this.token },
                http,
                Bridge(),
                offered = shown + shell.device.offered + Media.CAPABILITY + if (widget == null) setOf(BackgroundTasks.CAPABILITY, AppAction.CAPABILITY) + setOfNotNull(DeviceHttp.CAPABILITY.takeIf { server != null }, Health.CAPABILITY.takeIf { health != null }) else emptySet(),
                capabilityHandlers =
                    shell.device.handlers(::asksOnScreen) + answers + (Media.CAPABILITY to media) + (FullscreenRule.CAPABILITY to fullscreen) +
                        (if (widget == null) mapOf(BackgroundTasks.CAPABILITY to shell.device.tasks(task)) else emptyMap()) +
                        (server?.let { mapOf(DeviceHttp.CAPABILITY to it) } ?: emptyMap()) +
                        (if (health != null) mapOf(Health.CAPABILITY to health) else emptyMap()),
                consent = (questions ?: NativeConsentPrompt.NEVER).let { server?.gate(it) ?: NativeConsentGate(shell.device.consents, it) },
                device = device,
            )
        val glances = shown.any(app.nativeGrants::holds)
        try {
            engine.apply(
                EngineSetup.of("android", route, build, app.appId, accountDirectory, cacheRoot, app.nativeGrants, widget, theme?.let { Json.stringify(it.nsh) }, device != null)
            )
            val appId = app.appId
            engine.registerComponent(Media.VIEW) { context ->
                NativeComponentGate.make(
                    Media.CAPABILITY,
                    app.nativeGrants,
                    setOf(Media.CAPABILITY),
                    make = { MediaPictureComponent(context.context, player.device, media) },
                    placeholder = { EmptyComponent(context.context) },
                )
            }
            // An error the App did not catch: the engine goes on.
            engine.setErrorListener { message -> Log.e(TAG, "App $appId: $message") }
            // `@hatch/ui` asks for the theme as it starts, on every surface,
            // also with the one it was started with: a widget's first read
            // says its module ran (NSH has no hook for that), and the UI
            // stops waiting for it.
            var started = widget == null
            for (name in bridge.hostCalls) {
                val pool =
                    when {
                        // At once: what it ends may hold every thread of the pool. It waits for nothing.
                        name == "hatch.files.cancel" -> Executor { it.run() }
                        name == "hatch.data.events" -> polls
                        name in HostCalls.deviceNames -> files
                        name.startsWith(SERVER_PREFIX) && name != "${SERVER_PREFIX}start" -> serverCalls
                        name.startsWith(HostBridge.NATIVE_PREFIX) && name != "hatch.native.supports" -> capabilities
                        else -> calls
                    }
                engine.handle(name) { data, reply ->
                    if (name == "hatch.theme.get" && !started) {
                        started = true
                        report(WidgetReport.Started)
                    }
                    // Its answer may come after the run ended.
                    val fromTask = task.running
                    val answered = if (name in HostCalls.deviceNames) device?.expects(data) ?: {} else ({})
                    try {
                        pool.execute {
                            inTask.set(fromTask)
                            // A call queued before the session ended is not made.
                            val answer =
                                try {
                                    if (this.token == null) HostBridge.refuse("unavailable", "The App stopped.") else bridge.call(name, data)
                                } finally {
                                    answered()
                                }
                            reply.resolve(answer)
                            if (glances && this.token != null && OpenAppCall.mayHaveActed(name, answer)) shell.glancesChanged()
                        }
                    } catch (_: RejectedExecutionException) {
                        answered()
                        reply.resolve(HostBridge.refuse("resource_exhausted", "Too many requests are waiting."))
                    }
                }
            }
            if (widget == null) draw(theme?.ground ?: ThemeGround.BUILT_IN) else handleWidgetPosts()
            engine.runPackage(pkg)
        } catch (error: Exception) {
            server?.end()
            engine.destroy()
            throw error
        }
    }

    /** Whether the user looks at the App itself, so that something it does may ask them. Main thread. */
    private fun asksOnScreen(): Boolean = widget == null && token != null && engine.isOnScreen

    private val windows = AppWindows(context, engine, ::touched)

    override fun touched() = fullscreen.touched()

    override fun focusLeft() = windows.look()

    private fun fullscreenChanged(active: Boolean) {
        if (token != null) engine.send(HostEvents.FULLSCREEN, mapOf("active" to active))
    }

    /** What a widget posts: whether it refreshes, and a refresh it finished. */
    private fun handleWidgetPosts() {
        engine.handle("hatch.widget.refreshable") { data, reply ->
            reply.resolve(null)
            val supported = (data as? Map<*, *>)?.get("supported") as? Boolean ?: return@handle
            report(WidgetReport.Refreshable(supported))
        }
        engine.handle("hatch.widget.refreshed") { data, reply ->
            reply.resolve(null)
            val input = data as? Map<*, *>
            val requestId = input?.get("requestId") as? String ?: return@handle
            val ok = input["ok"] as? Boolean ?: return@handle
            if (requestId.toByteArray().size in 1..200) report(WidgetReport.Refreshed(requestId, ok))
        }
    }

    /** Reports to the host on the main thread, while the session runs. */
    private fun report(report: WidgetReport) {
        main.post { if (token != null) shell.report(report) }
    }

    /** What the bridge changes outside the App. */
    private inner class Bridge : BridgeShell {
        override fun themeJson(): String? = shell.themeJson()

        // The platform UI draws the App's frame and keeps no route for it.
        override fun setTitle(title: String?) {}

        override fun setRoute(route: String) {}

        /** The platform UI opens the App (`apps.navigate`). */
        override fun openApp(slug: String, route: String): OpenAppResult {
            // A route the platform UI would drop opens nothing: the App hears so, not ok.
            if (token == null || !HostContract.navigable(route)) return OpenAppResult.Unavailable
            var result = OpenAppResult.Unavailable
            // One it gave up on never runs afterwards.
            HandOff.ask(main::post, OPEN_APP_WAIT_MILLIS) {
                if (token != null) result = shell.navigate(slug, route)
                true
            }
            return result
        }

        override fun unauthorized() = this@NativeAppRunner.unauthorized()

        /** The deployment is no longer live: the App hears of a newer build. */
        override fun deploymentStale() {
            val live = shell.describe()?.packageBuild ?: return
            main.post { if (token != null && live != build) engine.send(HostEvents.UPDATE, emptyMap<String, Any>()) }
        }
    }

    private fun unauthorized() {
        // Nobody may be there to sign in again; the next call outside a task says it too.
        if (inTask.get() == true) return
        main.post { if (token != null) shell.unauthorized() }
    }

    /**
     * A call under way finishes, though its answer reaches no one: the user
     * may have closed the App right after they saved in it. Waits for changes
     * end, and files on their way.
     */
    override fun stop() {
        if (token == null) return
        token = null
        questions?.end()
        server?.end()
        task.end()
        media.end()
        fullscreen.exit()
        waits.cancel()
        device?.end()
        taps.end()
        release(engine)
        // The engine closes the package it runs.
        engine.destroy()
        // Calls queued already are answered `unavailable`; the threads end with them.
        calls.shutdown()
        polls.shutdown()
        capabilities.shutdown()
        files.shutdown()
        serverCalls.shutdown()
    }

    /** Whatever else ends the App, its sound goes on. */
    override val userCloses: () -> Unit
        get() = media.userCloses

    override fun theme(theme: NativeTheme) {
        if (token == null) return
        engine.send(HostEvents.THEME, mapOf("theme" to theme.nsh))
        if (widget == null) draw(theme.ground)
    }

    override fun visibilityChanged(visible: Boolean) {
        if (!visible) questions?.left()
        server?.look()
        if (token != null) engine.send(HostEvents.VISIBILITY, mapOf("visible" to visible))
    }

    override val isOnScreen: Boolean
        get() = engine.isOnScreen

    override val isPicking: Boolean
        get() = screen?.isPicking ?: false

    override suspend fun backgroundTask(request: BackgroundTaskRequest): BackgroundTaskResult =
        if (token == null || widget != null) BackgroundTaskResult.SKIPPED else task.run(request) { engine.send(BackgroundTasks.EVENT, it) }

    override fun takesRequests(capability: String): Boolean = token != null && capability in requestCapabilities

    override suspend fun request(request: AppRequest): AppRequestOutcome =
        if (takesRequests(request.capability)) taps.run(request) { engine.send(request.event, it) } else super.request(request)

    override fun widgetUnits(units: WidgetUnits) {
        if (token != null && widget != null) engine.send(HostEvents.WIDGET_UNITS, units.json)
    }

    override fun widgetRefresh(requestId: String) {
        if (token != null && widget != null) engine.send(HostEvents.WIDGET_REFRESH, mapOf("requestId" to requestId))
    }

    private companion object {
        const val TAG = "HatchApps"
        const val SERVER_PREFIX = "${HostBridge.NATIVE_PREFIX}${DeviceHttp.CAPABILITY}."

        /** How long `hatch.nav.open` waits for the main thread. */
        const val OPEN_APP_WAIT_MILLIS = 5_000L
    }
}

/** What a native component shows without its capability: nothing. */
private class EmptyComponent(context: Context) : NshComponent {
    private val view = View(context)

    override fun view(): View = view

    override fun setProp(name: String, value: Any?) {}
}
