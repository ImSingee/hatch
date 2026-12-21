package dev.hatch.client

import android.app.Activity
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.View
import com.longbridge.nsh.NshCacheOptions
import com.longbridge.nsh.NshPackage
import com.longbridge.nsh.NshView
import dev.hatch.app.core.AppDescription
import dev.hatch.app.core.AppScope
import dev.hatch.app.core.BridgeShell
import dev.hatch.app.core.EngineSetup
import dev.hatch.app.core.HostBridge
import dev.hatch.app.core.HostEvents
import dev.hatch.app.core.HttpTransport
import dev.hatch.shell.hostCallExecutor
import dev.hatch.shell.AppOpenFailure
import java.io.File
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
 * with the App's grant, its storage and the host bridge (`HostBridge`). The
 * App's host calls run on a bounded executor of the session's own
 * ([hostCallExecutor]), off the main thread; everything else here runs on
 * the main thread.
 */
class NativeAppRunner(
    activity: Activity,
    pkg: NshPackage,
    app: AppDescription,
    route: String,
    origin: String,
    token: String,
    transport: HttpTransport,
    accountDirectory: File,
    cacheRoot: File,
    private val shell: Shell,
) : ShownRunner {
    /** What the App's calls change outside it; called off the main thread. */
    class Shell(
        /** The NSH theme (JSON text) native Apps read (`hatch.theme.get`). */
        val themeJson: () -> String?,
        /** The instance refused the session's token; on the main thread. */
        val unauthorized: () -> Unit,
        /** The App's description now; blocks. */
        val describe: () -> AppDescription?,
    )

    private val engine = NshView(activity)
    override val view: View
        get() = engine

    private val main = Handler(Looper.getMainLooper())

    /** Where the App's short host calls block; a call beyond the queue is answered `resource_exhausted`. */
    private val calls = hostCallExecutor(threads = 4, queued = 64)

    /** `hatch.data.events` long polls, apart: they never hold up the App's other calls. */
    private val polls = hostCallExecutor(threads = 8, queued = 8)
    private val build = pkg.build.toInt()

    /** The credential the bridge sends; emptied when the session ends, so a late call sends none. */
    @Volatile private var token: String? = token

    private val bridge: HostBridge

    init {
        val scope =
            AppScope.of(app.appId, app.deploymentId ?: "", app.rpcMethods, app.hasData, app.nativeGrants)
                ?: throw AppOpenFailure(AppOpenFailure.NOT_FOUND, "Not an App id.")
        bridge = HostBridge(origin, scope, { this.token }, transport, Bridge())
        try {
            engine.apply(EngineSetup.of("android", route, build, app.appId, accountDirectory, cacheRoot, app.nativeGrants))
            val appId = app.appId
            // An error the App did not catch: the engine goes on.
            engine.setErrorListener { message -> Log.e(TAG, "App $appId: $message") }
            for (name in bridge.hostCalls) {
                val pool = if (name == "hatch.data.events") polls else calls
                engine.handle(name) { data, reply ->
                    try {
                        pool.execute {
                            // A call queued before the session ended is not made.
                            reply.resolve(
                                if (this.token == null) HostBridge.refuse("unavailable", "The App stopped.")
                                else bridge.call(name, data)
                            )
                        }
                    } catch (_: RejectedExecutionException) {
                        reply.resolve(HostBridge.refuse("resource_exhausted", "Too many requests are waiting."))
                    }
                }
            }
            engine.runPackage(pkg)
        } catch (error: Exception) {
            engine.destroy()
            throw error
        }
    }

    /** What the bridge changes outside the App. */
    private inner class Bridge : BridgeShell {
        override fun themeJson(): String? = shell.themeJson()

        // The platform UI draws the App's frame and keeps no route for it.
        override fun setTitle(title: String?) {}

        override fun setRoute(route: String) {}

        // Opening another App (`apps.navigate`) comes with contract 1.2.
        override fun openApp(slug: String, route: String): Boolean = false

        override fun unauthorized() {
            main.post { if (token != null) shell.unauthorized() }
        }

        /** The deployment is no longer live: the App hears of a newer build. */
        override fun deploymentStale() {
            val live = shell.describe()?.packageBuild ?: return
            main.post { if (token != null && live != build) engine.send(HostEvents.UPDATE, emptyMap<String, Any>()) }
        }
    }

    override fun stop() {
        if (token == null) return
        token = null
        release(engine)
        // The engine closes the package it runs.
        engine.destroy()
        // Calls queued already are answered `unavailable`; the threads end with them.
        calls.shutdown()
        polls.shutdown()
    }

    override fun theme(theme: Any) {
        if (token != null) engine.send(HostEvents.THEME, mapOf("theme" to theme))
    }

    override fun visibilityChanged(visible: Boolean) {
        if (token != null) engine.send(HostEvents.VISIBILITY, mapOf("visible" to visible))
    }

    override val isOnScreen: Boolean
        get() = engine.isOnScreen

    private companion object {
        const val TAG = "HatchApps"
    }
}
