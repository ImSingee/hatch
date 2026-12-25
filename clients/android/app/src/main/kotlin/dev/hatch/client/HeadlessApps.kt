package dev.hatch.client

import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.View
import androidx.work.CoroutineWorker
import androidx.work.Data
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.longbridge.nsh.NshPackage
import com.longbridge.nsh.NshView
import dev.hatch.app.core.AppDescription
import dev.hatch.app.core.AppScope
import dev.hatch.app.core.AppStorage
import dev.hatch.app.core.BridgeShell
import dev.hatch.app.core.EngineSetup
import dev.hatch.app.core.GlanceActionDispatcher
import dev.hatch.app.core.GlanceActionRequest
import dev.hatch.app.core.GlanceActionResult
import dev.hatch.app.core.HeadlessEngine
import dev.hatch.app.core.HeadlessEngineLauncher
import dev.hatch.app.core.HeadlessEngineSpec
import dev.hatch.app.core.HostBridge
import dev.hatch.app.core.NativeGrants
import dev.hatch.app.core.OpenAppResult
import dev.hatch.app.core.PlatformException
import dev.hatch.app.core.whileUnlocked
import dev.hatch.app.glance.await
import dev.hatch.shell.AppOpenFailure
import dev.hatch.shell.GlanceTaps
import dev.hatch.shell.HeadlessPackages
import dev.hatch.shell.InstanceAppSource
import dev.hatch.shell.RunningPackage
import dev.hatch.shell.hostCallExecutor
import java.util.concurrent.RejectedExecutionException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Runs a tap on a glance's button (`docs/glance.md`, "Taps"). As work, not
 * in the receiver that heard the tap: the work keeps the process running
 * until the App has answered, which a receiver may not on every device.
 */
class GlanceTapWorker(context: Context, parameters: WorkerParameters) : CoroutineWorker(context, parameters) {
    override suspend fun doWork(): Result {
        // Stopped half way and started again: the App may have done it.
        if (runAttemptCount > 0) return Result.failure()
        val origin = inputData.getString(ORIGIN) ?: return Result.failure()
        val account = inputData.getString(ACCOUNT) ?: return Result.failure()
        val request =
            GlanceActionRequest.of(
                inputData.getString(APP) ?: "",
                inputData.getString(ACTION) ?: "",
                inputData.getString(KIND) ?: "",
                inputData.getString(ID) ?: "",
            ) ?: return Result.failure()
        val glances = (applicationContext as HatchApplication).shell.glances
        val result = withContext(Dispatchers.Main) { glances.tapped(origin, account, request, inputData.getLong(AT, 0)) }
        when (result) {
            GlanceActionResult.Ok -> Unit
            is GlanceActionResult.Failed -> Log.w(TAG, "the action ${request.actionId} of App ${request.appId} failed: ${result.code}: ${result.message}")
            GlanceActionResult.TimedOut -> Log.w(TAG, "the action ${request.actionId} of App ${request.appId} did not end in time")
        }
        return Result.success()
    }

    companion object {
        private const val TAG = "HatchGlances"
        private const val ORIGIN = "origin"
        private const val ACCOUNT = "account"
        private const val APP = "app"
        private const val ACTION = "action"
        private const val KIND = "kind"
        private const val ID = "id"
        private const val AT = "at"

        /** [account]: whose glance was tapped ([dev.hatch.shell.GlanceHost.account]). */
        fun enqueue(context: Context, origin: String, account: String, request: GlanceActionRequest) {
            val data =
                Data.Builder()
                    .putString(ORIGIN, origin)
                    .putString(ACCOUNT, account)
                    .putString(APP, request.appId)
                    .putString(ACTION, request.actionId)
                    .putString(KIND, request.source.kind)
                    .putString(ID, request.source.id)
                    .putLong(AT, System.currentTimeMillis())
                    .build()
            val work = OneTimeWorkRequestBuilder<GlanceTapWorker>().setInputData(data)
            // Expedited work before Android 12 would show a notification of its own.
            if (Build.VERSION.SDK_INT >= 31) work.setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
            WorkManager.getInstance(context).enqueue(work.build())
        }
    }
}

/**
 * Apps run with no window, for a tap: an engine of their own on the
 * instance's session, with the App's storage and its verified package, and
 * of the native calls only the one that answers the tap. The App must hold
 * the capability when it starts, not only when the glance was drawn.
 */
class HeadlessApps(private val app: HatchApplication, private val shell: Shell) {
    private inner class Engine(
        val origin: String,
        @Volatile var token: String?,
        private val packages: HeadlessPackages,
        /** Tells the tap its engine was stopped from here, and why. */
        val failed: (String, String) -> Unit,
    ) {
        var loading: Job? = null
        var view: NshView? = null
        val calls = hostCallExecutor(threads = 4, queued = 64)

        private var release: () -> Unit = {}

        /** Ends with [running], once its key is revoked. */
        fun runs(running: RunningPackage) {
            // Ended already: nothing would release it.
            if (token == null) return
            release =
                packages.add(running) {
                    end()
                    failed(AppOpenFailure.UNTRUSTED_PACKAGE, "The App's package was revoked.")
                }
        }

        /** At once, from any thread: no call goes out any more. */
        fun end() {
            token = null
            main.post(::destroy)
        }

        private fun destroy() {
            running.remove(this)
            release()
            loading?.cancel()
            view?.destroy()
            view = null
            calls.shutdown()
        }
    }

    private val main = Handler(Looper.getMainLooper())
    private val running = mutableSetOf<Engine>()
    private val packages = mutableMapOf<String, HeadlessPackages>()

    /** Runs the App of [request] for [account]'s tap, until it answered. */
    suspend fun act(origin: String, account: String, request: GlanceActionRequest): GlanceActionResult =
        GlanceActionDispatcher(launcher(origin, account)).await(request)

    /** Starts Apps of [origin] as [account], while the device is unlocked. */
    private fun launcher(origin: String, account: String): HeadlessEngineLauncher =
        HeadlessEngineLauncher { spec, runApp, failed -> start(origin, account, spec, runApp, failed) }.whileUnlocked { Glances.locked(app) }

    /** Ends every App running for a tap on [origin]: its session ended. */
    fun stop(origin: String) {
        for (engine in running.filter { it.origin == origin }) {
            engine.end()
            engine.failed("unauthenticated", "The session ended.")
        }
    }

    /** [origin] revoked a key: the engines whose package [revoked] refuses end. */
    suspend fun endRevoked(origin: String, revoked: suspend (RunningPackage) -> Boolean) {
        packages[origin]?.endRevoked(revoked)
    }

    private fun start(
        origin: String,
        account: String,
        spec: HeadlessEngineSpec,
        runApp: (() -> Unit) -> Boolean,
        failed: (String, String) -> Unit,
    ): HeadlessEngine {
        val (token, user) = GlanceTaps.session(shell.instances.session(origin), account)
        val packages = packages.getOrPut(origin) { HeadlessPackages() }
        val engine = Engine(origin, token, packages, failed)
        val revocations = packages.revocations
        running += engine
        engine.loading =
            shell.scope.launch {
                var unclaimed: NshPackage? = null
                try {
                    val source = InstanceAppSource(origin, token, shell.transport, shell.network)
                    val described = source.describe(spec.appId).also { GlanceTaps.check(it, spec) }
                    val opened = shell.appPackages(origin).open(spec.appId, described, source)
                    unclaimed =
                        opened.pkg.handle as? NshPackage
                            ?: run {
                                opened.pkg.close()
                                throw AppOpenFailure(AppOpenFailure.UNTRUSTED_PACKAGE, "The package was not opened by NSH.")
                            }
                    engine.runs(opened.running)
                    // The download can take a while: the grant is decided on the App as it is now.
                    val current = source.describe(spec.appId).also { GlanceTaps.check(it, spec) }
                    if (current.deploymentId != opened.app.deploymentId) {
                        throw PlatformException("unavailable", message = "The App changed while it opened. Try again.")
                    }
                    if (packages.isRevoked(opened.running, revocations)) {
                        throw AppOpenFailure(AppOpenFailure.UNTRUSTED_PACKAGE, "The App's package was revoked as it started.")
                    }
                    val pkg = unclaimed!!
                    unclaimed = null
                    run(engine, spec, current, pkg, AppStorage.accountKey(user.id), runApp, failed)
                } catch (cancelled: CancellationException) {
                    unclaimed?.close()
                    throw cancelled
                } catch (error: Exception) {
                    unclaimed?.close()
                    if ((error as? PlatformException)?.says("unauthenticated") == true) shell.sessionRefused(origin, token)
                    val code =
                        when (error) {
                            is PlatformException -> error.publicCode ?: error.code
                            is AppOpenFailure -> error.code
                            else -> "unavailable"
                        }
                    failed(code, error.message ?: error.toString())
                }
            }
        return HeadlessEngine(engine::end)
    }

    private fun run(
        engine: Engine,
        spec: HeadlessEngineSpec,
        app: AppDescription,
        pkg: NshPackage,
        account: String,
        runApp: (() -> Unit) -> Boolean,
        failed: (String, String) -> Unit,
    ) {
        // The tap ended while its App loaded.
        if (engine.token == null) return pkg.close()
        val context = this.app
        var ran = false
        try {
            val view = NshView(context)
            engine.view = view
            val scope = AppScope.of(app.appId, app.deploymentId ?: "", app.rpcMethods, app.hasData, app.nativeGrants)!!
            val bridge = HostBridge(engine.origin, scope, { engine.token }, shell.transport, Bridge(engine), offered = Glances.offered(context))
            val apps = BuiltInPlatformUi.apps(context, engine.origin)
            val base =
                EngineSetup.of(
                    "android",
                    "",
                    pkg.build.toInt(),
                    app.appId,
                    AppStorage.accountDirectory(apps, account),
                    BuiltInPlatformUi.appsCache(context, engine.origin),
                    NativeGrants.NONE,
                )
            // NSH lets it make the base calls and the tap's answer, no other native call.
            view.apply(base.copy(grant = spec.grant, params = base.params + spec.params))
            view.setErrorListener { message -> failed("app_error", message) }
            for (name in bridge.hostCalls) handle(view, engine, name) { bridge.call(name, it) }
            for ((name, handler) in spec.handlers) handle(view, engine, name, handler::call)
            // Runs only if the tap has not ended.
            if (engine.token == null || !view.runWindowless(pkg) { start -> runApp { ran = true; start() } }) {
                pkg.close()
                engine.end()
            }
        } catch (error: Exception) {
            // The engine closes a package it was given.
            if (!ran) pkg.close()
            engine.end()
            failed("unavailable", error.message ?: error.toString())
        }
    }

    private fun handle(view: NshView, engine: Engine, name: String, answer: (Any?) -> Map<String, Any?>) {
        view.handle(name) { data, reply ->
            try {
                engine.calls.execute {
                    reply.resolve(if (engine.token == null) HostBridge.refuse("unavailable", "The App stopped.") else answer(data))
                }
            } catch (_: RejectedExecutionException) {
                reply.resolve(HostBridge.refuse("resource_exhausted", "Too many requests are waiting."))
            }
        }
    }

    /** There is no window: no title, route or other App to show. */
    private inner class Bridge(private val engine: Engine) : BridgeShell {
        override fun themeJson(): String? = null

        override fun setTitle(title: String?) {}

        override fun setRoute(route: String) {}

        override fun openApp(slug: String, route: String) = OpenAppResult.Unavailable

        override fun unauthorized() {
            val token = engine.token ?: return
            main.post { shell.appsUnauthorized(engine.origin, token) }
        }

        override fun deploymentStale() {}
    }
}

/**
 * Runs [pkg] in this engine, whose view is never in a window: NSH starts an
 * engine once its view has a size, which a layout pass gives it. Through
 * [runApp], which may not start it; returns whether it did, and with it who
 * closes the package (the engine closes one it was given).
 */
internal fun NshView.runWindowless(pkg: NshPackage, runApp: (() -> Unit) -> Boolean): Boolean {
    val metrics = resources.displayMetrics
    val width = maxOf(1, metrics.widthPixels)
    val height = maxOf(1, metrics.heightPixels)
    measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY))
    layout(0, 0, width, height)
    return runApp { runPackage(pkg) }
}
