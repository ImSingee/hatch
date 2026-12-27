package dev.hatch.client

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.util.Log
import com.longbridge.nsh.NshPackage
import dev.hatch.app.core.AppDescription
import dev.hatch.app.core.HttpTransport
import dev.hatch.app.core.Json
import dev.hatch.app.core.PlatformException
import dev.hatch.app.core.WidgetSurface
import dev.hatch.shell.AppOpenFailure
import dev.hatch.shell.AppOpenRequest
import dev.hatch.shell.AppPackages
import dev.hatch.shell.AppSessionEvents
import dev.hatch.shell.AppSessionLauncher
import dev.hatch.shell.AppSessionRunner
import dev.hatch.shell.DeviceHttpRun
import dev.hatch.shell.EngineThemes
import dev.hatch.shell.InstanceAppSource
import dev.hatch.shell.WebHandoff
import dev.hatch.shell.WebSurface
import java.io.File
import java.util.concurrent.Executor
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.runBlocking

/**
 * Starts the App sessions of one signed-in platform UI engine, with the
 * session it started with: the App's description (`GetApp`), then a native
 * App's verified package ([AppPackages], in the instance's one trust store)
 * or a web App's signed-in view. Runs on the main thread.
 */
class AppLauncher(
    private val activity: Activity,
    private val origin: String,
    private val token: String,
    private val transport: HttpTransport,
    /** Where the instance's requests block. */
    private val network: Executor,
    private val packages: AppPackages,
    private val accountDirectory: File,
    private val cacheRoot: File,
    /** The instance refused the session's token. */
    private val unauthorized: () -> Unit,
    /** Opens a `hatch:` link in the app. */
    private val openLink: (String) -> Unit,
    /** Asks the user for files with the system's picker ([ShellActivity.pickFiles]). */
    private val pickFiles: (Intent, (List<Uri>?) -> Unit) -> Boolean,
    private val downloads: Downloads,
    /** An App may have changed what its widgets or Live Activities show; off the main thread. */
    private val glancesChanged: () -> Unit,
    /** Ends what an App plays: a web App may be one that ran natively until now, and its sound goes on. */
    private val endsSound: (appId: String) -> () -> Unit,
    /** What the App at a slug may use of the device. */
    private val device: (slug: String) -> NativeAppRunner.Device,
    /** The server a run of an App may have on the device ([NativeAppRunner.Shell.server]). */
    private val serves: (AppDescription, AppSessionEvents, onScreen: () -> Boolean, send: (String, Map<String, Any?>) -> Unit) -> DeviceHttpRun?,
    /** The user opens the App: returns once no engine of its own runs a task. */
    private val opens: suspend (appId: String) -> Unit,
    /** The instance described an App. */
    private val described: suspend (AppDescription) -> Unit,
) : AppSessionLauncher {
    private val source = InstanceAppSource(origin, token, transport, network)

    /** The themes its native Apps are drawn in. */
    var themes: EngineThemes? = null

    /** The user's background minutes (`GetDeskPreferences`), null without an answer. */
    suspend fun backgroundMinutes(): Int? = source.backgroundMinutes()

    override suspend fun launch(request: AppOpenRequest, events: AppSessionEvents): AppSessionRunner =
        try {
            start(request, events)
        } catch (failure: AppOpenFailure) {
            // The platform UI shows the code; the words (NSH's own, for a refused package) are kept for diagnosis.
            Log.i(TAG, "App ${request.appId} did not open: ${failure.code}: ${failure.message}")
            throw failure
        }

    override suspend fun launchPage(path: String, events: AppSessionEvents): AppSessionRunner =
        try {
            signedIn(WebSurface.Scope.Pages, origin + path, events.end) {}
        } catch (failure: AppOpenFailure) {
            // Its path only: a query may hold what the user wrote.
            Log.i(TAG, "page ${path.substringBefore('#').substringBefore('?')} did not open: ${failure.code}: ${failure.message}")
            throw failure
        }

    private suspend fun start(request: AppOpenRequest, events: AppSessionEvents): AppSessionRunner {
        if (request.widget == null) opens(request.appId)
        val app =
            try {
                source.describe(request.appId)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                if ((error as? PlatformException)?.code == "unauthenticated") unauthorized()
                throw AppOpenFailure.describing(error)
            }
        currentCoroutineContext().ensureActive()
        // Everything below (cache paths, the App's scope) is keyed on the id
        // the platform UI asked for: a description of another App ends the start.
        if (app.appId != request.appId) throw AppOpenFailure(AppOpenFailure.NOT_FOUND, "The instance described another App.")
        // Before it runs: a capability it lost since is gone, consent and all.
        described(app)
        val runtime = AppOpenFailure.runtime(app)
        request.widget?.let { widget ->
            // The platform UI shows a web App's widgets itself: the host runs native ones only.
            val surface =
                WidgetSurface.of(widget.widgetId, widget.instanceId, widget.units.w, widget.units.h)?.takeIf { runtime == "native" }
                    ?: throw AppOpenFailure(AppOpenFailure.UNSUPPORTED_RUNTIME, "The platform UI shows a web App's widget itself.")
            return native(request.appId, app, "", surface, events)
        }
        return when (runtime) {
            "native" -> native(request.appId, app, request.route, null, events)
            else -> web(app, request.route, events.end)
        }
    }

    private suspend fun native(appId: String, app: AppDescription, route: String, widget: WidgetSurface?, events: AppSessionEvents): AppSessionRunner {
        // Read while the package is checked.
        themes?.startsApp(appId)
        val opened = packages.open(appId, app, source)
        val pkg = opened.pkg.handle as? NshPackage
        if (pkg == null) {
            opened.pkg.close()
            throw AppOpenFailure(AppOpenFailure.UNTRUSTED_PACKAGE, "The package was not opened by NSH.")
        }
        try {
            currentCoroutineContext().ensureActive()
            // A deployment made live meanwhile runs instead of the one described before.
            if (opened.app != app) described(opened.app)
        } catch (error: Throwable) {
            pkg.close()
            throw error
        }
        val shell =
            NativeAppRunner.Shell(
                themeJson = { runBlocking(Dispatchers.Main) { themes?.theme(appId) }?.let { Json.stringify(it.nsh) } },
                unauthorized = unauthorized,
                // Off the main thread, on the bridge's own call.
                describe = { runCatching { runBlocking { source.describe(appId) } }.getOrNull() },
                navigate = events.navigate,
                report = events.widget,
                glancesChanged = glancesChanged,
                device = device(opened.app.slug),
                inFront = events.inFront,
                server = { onScreen, send -> serves(opened.app, events, onScreen, send) },
            )
        return try {
            NativeAppRunner(activity, pkg, opened.running, opened.app, route, widget, origin, token, transport, accountDirectory, cacheRoot, shell, downloads, pickFiles, themes?.starting(appId))
        } catch (failure: AppOpenFailure) {
            pkg.close()
            throw failure
        } catch (error: Exception) {
            pkg.close()
            throw AppOpenFailure(AppOpenFailure.PACKAGE_UNAVAILABLE, error.toString())
        }
    }

    private suspend fun web(app: AppDescription, route: String, end: (String) -> Unit): AppSessionRunner {
        val (target, page) =
            WebSurface.appPage(origin, app.slug, route) ?: throw AppOpenFailure(AppOpenFailure.NOT_FOUND, "The App's address is not a plain one.")
        return signedIn(WebSurface.Scope.App(target), page, end, endsSound(app.appId))
    }

    /** A WebView of its own on [page], signed in with a handoff of its own. */
    private suspend fun signedIn(scope: WebSurface.Scope, page: String, end: (String) -> Unit, userCloses: () -> Unit): AppSessionRunner {
        // Without profiles of its own, the view would share its cookies with every other WebView of the app.
        if (!WebProfiles.supported) {
            throw AppOpenFailure(AppOpenFailure.UNSUPPORTED_RUNTIME, "This device's WebView cannot keep a web App's session apart.")
        }
        // A profile directory an earlier session left would reach this one, with what that session kept.
        if (!WebProfiles.ready(activity)) {
            throw AppOpenFailure(AppOpenFailure.UNSUPPORTED_RUNTIME, "What an earlier web App left on this device could not be deleted.")
        }
        val answer =
            try {
                source.createHandoff()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                if ((error as? PlatformException)?.code == "unauthenticated") unauthorized()
                throw AppOpenFailure(AppOpenFailure.PACKAGE_UNAVAILABLE, error.toString())
            }
        val handoff =
            WebHandoff.of(
                origin,
                answer["url"] as? String ?: "",
                answer["ticket"] as? String ?: "",
                answer["expiresAt"] as? String ?: "",
                answer["completionUrl"] as? String ?: "",
            ) ?: throw AppOpenFailure(AppOpenFailure.PACKAGE_UNAVAILABLE, "The sign-in handoff is invalid or expired.")
        currentCoroutineContext().ensureActive()
        val runner = WebAppRunner(activity, origin, handoff, scope, page, end, { WebAppRunner.openOutside(activity, it) }, openLink, pickFiles, downloads, userCloses)
        try {
            runner.start()
        } catch (error: Throwable) {
            runner.stop()
            throw error
        }
        return runner
    }

    private companion object {
        const val TAG = "HatchApps"
    }
}
