package dev.hatch.shell

import dev.hatch.app.core.AppDescription
import dev.hatch.app.core.AppScope
import dev.hatch.app.core.GlanceActionRequest
import dev.hatch.app.core.GlanceActionResult
import dev.hatch.app.core.HostBridge
import dev.hatch.app.core.OpenAppResult
import dev.hatch.app.core.PlatformException
import dev.hatch.app.core.RunLedger
import dev.hatch.app.core.WidgetSurface
import java.lang.ref.WeakReference
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/** A widget's footprint on the Desk grid: up to 12 columns and 100 rows. */
class WidgetUnits private constructor(val w: Int, val h: Int) {
    val json: Map<String, Any?>
        get() = mapOf("w" to w, "h" to h)

    override fun equals(other: Any?) = other is WidgetUnits && other.w == w && other.h == h

    override fun hashCode() = w * 101 + h

    override fun toString() = "${w}x$h"

    companion object {
        fun of(w: Int, h: Int): WidgetUnits? = if (w in 1..12 && h in 1..100) WidgetUnits(w, h) else null

        /** Units as the UI sends them: whole numbers only. */
        fun read(value: Any?): WidgetUnits? {
            val units = value as? Map<*, *> ?: return null
            return of(whole(units["w"]) ?: return null, whole(units["h"]) ?: return null)
        }

        private fun whole(value: Any?): Int? {
            val number = (value as? Number)?.toDouble() ?: return null
            return if (number == Math.floor(number) && number in -1e9..1e9) number.toInt() else null
        }
    }
}

/**
 * `apps.open`'s `widget`: the Desk placement a `widget:<id>` surface
 * shows, and its units at the open.
 */
data class WidgetOpen(
    /** The widget's id in the App's manifest. */
    val widgetId: String,
    /** The placement: a widget placed twice runs twice. Letters, digits, `_` and `-` only, so it may name a directory. */
    val instanceId: String,
    val units: WidgetUnits,
)

/**
 * What the platform UI asks `apps.open` for (`docs/platform-ui-host.md`,
 * "App sessions").
 */
data class AppOpenRequest(
    val appId: String,
    val slug: String? = null,
    val name: String? = null,
    /** The runtime the UI read; the host checks it again from `GetApp`. */
    val runtime: String? = null,
    val surface: String = "app",
    val route: String = "",
    /** With a `widget:<id>` surface only. */
    val widget: WidgetOpen? = null,
) {
    companion object {
        /** Null for a request the UI could not have sent. */
        fun read(input: Map<*, *>): AppOpenRequest? {
            val appId = input["appId"] as? String ?: return null
            if (!AppScope.isAppId(appId)) return null
            val unread = Any()

            fun optional(key: String, limit: Int): Any? =
                when (val value = input[key]) {
                    null -> null
                    is String -> if (value.toByteArray().size <= limit) value else unread
                    else -> unread
                }

            val values =
                listOf(
                    optional("slug", 191),
                    optional("name", 1024),
                    optional("runtime", 64),
                    optional("surface", 256),
                    optional("route", HostBridge.MAX_ROUTE_LENGTH),
                )
            if (values.any { it === unread }) return null
            val (slug, name, runtime, surface, route) = values.map { it as String? }
            if (surface == null) return null
            var widget: WidgetOpen? = null
            if (surface.startsWith(WIDGET)) {
                // A widget surface names a valid widget and comes with its placement and units.
                val widgetId = surface.removePrefix(WIDGET)
                val open = input["widget"] as? Map<*, *> ?: return null
                val instanceId = open["instanceId"] as? String ?: return null
                if (!WidgetSurface.isName(widgetId) || !WidgetSurface.isName(instanceId)) return null
                widget = WidgetOpen(widgetId, instanceId, WidgetUnits.read(open["units"]) ?: return null)
            }
            return AppOpenRequest(appId, slug, name, runtime, surface, route ?: "", widget)
        }

        private const val WIDGET = "widget:"
    }
}

/** Why an App did not open: one of the contract's codes, a message for logs, and the platform's own code where it refused. */
class AppOpenFailure(val code: String, message: String, val publicCode: String? = null) : Exception(message) {
    override fun toString() = "$code: $message"

    companion object {
        const val NOT_FOUND = "not_found"
        const val NOT_DEPLOYED = "not_deployed"
        const val UNSUPPORTED_RUNTIME = "unsupported_runtime"
        const val PACKAGE_UNAVAILABLE = "package_unavailable"
        const val UNTRUSTED_PACKAGE = "untrusted_package"
        const val INCOMPATIBLE_PACKAGE = "incompatible_package"

        /** A web App or a page was led to one the app may not show. */
        const val PAGE_REFUSED = "page_refused"
        const val TOO_MANY = "too_many"

        /** The next open gets the package the instance signed again. */
        fun revokedAsItStarted() = AppOpenFailure(PACKAGE_UNAVAILABLE, "The App's package was revoked as it started.")

        /**
         * Why no App opens once the user signed out (or the engine stops):
         * the contract has no code of its own for it, and the UI is going away.
         */
        fun signedOut(message: String) = AppOpenFailure(PACKAGE_UNAVAILABLE, message)

        /** The instance's `GetApp` failed. */
        fun describing(error: Throwable): AppOpenFailure {
            val failure = error as? PlatformException ?: return AppOpenFailure(PACKAGE_UNAVAILABLE, error.toString())
            return when (failure.code) {
                "not_found", "permission_denied", "invalid_argument" -> AppOpenFailure(NOT_FOUND, failure.message ?: "")
                "unauthenticated" -> signedOut(failure.message ?: "")
                else -> AppOpenFailure(PACKAGE_UNAVAILABLE, failure.message ?: "")
            }
        }

        /** The runtime of the App's live deployment, or why it has none the host can show. */
        fun runtime(app: AppDescription): String {
            if (app.archived || app.deploymentId == null) throw AppOpenFailure(NOT_DEPLOYED, "The App has no live deployment.")
            return when (val runtime = app.runtime) {
                // The UI checks this before it asks; a deployment that changed
                // since has, for the contract, nothing live to run.
                null -> throw AppOpenFailure(NOT_DEPLOYED, "The App's live deployment has no frontend.")
                "native", "web" -> runtime
                else -> throw AppOpenFailure(UNSUPPORTED_RUNTIME, "This app cannot show a $runtime frontend.")
            }
        }

        /** NSH's words for a package it does not run because of its runtime or its build (0.11.0). */
        private val INCOMPATIBLE =
            listOf(
                "or newer; the host runs",
                "or newer; this runtime is",
                "a newer runtime does",
                "this runtime reads",
                "this runtime knows",
                "which the host does not link",
                "is older than build",
                "is not newer than the installed build",
            )

        /**
         * The trust store refused the package. NSH says so in words: a
         * package for a newer runtime, or older than a build the store
         * accepted, is incompatible; any other refusal (its signature, a
         * revoked or unknown key, a damaged file) is a failed verification.
         */
        fun refused(message: String): AppOpenFailure =
            AppOpenFailure(if (INCOMPATIBLE.any { message.contains(it) }) INCOMPATIBLE_PACKAGE else UNTRUSTED_PACKAGE, message)
    }
}

/** One running App session: a native App's engine or a web App's view. */
interface AppSessionRunner {
    /** The package it runs; null for a web App and a page. */
    val runningPackage: RunningPackage?
        get() = null

    /** Ends it for good; the session's view goes with it. */
    fun stop()

    /**
     * What the user's close ends that [stop] leaves, such as the App's sound.
     * It may be called after [stop] and keeps no engine.
     */
    val userCloses: () -> Unit
        get() = {}

    /** The App's theme changed (`hatch.theme`). */
    fun theme(theme: NativeTheme)

    /** Whether the user can see it, or the app went to the background. */
    fun visibilityChanged(visible: Boolean)

    /** Shown in a surface that is in a window, and not hidden, now. */
    val isOnScreen: Boolean

    /**
     * The App waits for the system's picker, an app of its own that sends
     * this one to the background: the session counts as shown until the user
     * is done there.
     */
    val isPicking: Boolean
        get() = false

    /** A widget session's card spans other units now (`hatch.widget.units`). */
    fun widgetUnits(units: WidgetUnits) {}

    /** The user refreshed a widget session (`hatch.widget.refresh`). */
    fun widgetRefresh(requestId: String) {}

    /** Runs a background task in the App's engine, as it is open. */
    suspend fun backgroundTask(request: BackgroundTaskRequest): BackgroundTaskResult = BackgroundTaskResult.SKIPPED

    /** Whether the App, as it is open, can run and answer a tap on a glance of [capability] (`widget`, `live-activity`). */
    fun takesGlanceActions(capability: String): Boolean = false

    /** Runs a glance tap in the App's engine, as it is open; cancelled, nothing waits for its answer any more. */
    suspend fun glanceAction(request: GlanceActionRequest): GlanceActionResult =
        GlanceActionResult.Failed("unavailable", "This App runs no glance actions.")
}

/** What runs an App now, for a background task or a glance tap: only one engine of an App may. */
sealed class AppEngine {
    /** The App is not open: the work needs an engine of its own. */
    data object None : AppEngine()

    /** The App opens now. */
    data object Starting : AppEngine()

    /** The App is open, on screen or off: it does the work itself. */
    data class Open(val runner: AppSessionRunner) : AppEngine()
}

/**
 * A native App's package as a session runs it: its file in the cache
 * ([AppPackages]) is checked again when a key is revoked, if it is still the
 * one of [sha256] (the instance may sign a build again).
 */
data class RunningPackage(val appId: String, val build: Int, val sha256: String)

/** What a widget engine said, for the `widgets.*` events. */
sealed class WidgetReport {
    /** Its entry module ran. */
    data object Started : WidgetReport()

    /** `hatch.widget.refreshable`. */
    data class Refreshable(val supported: Boolean) : WidgetReport()

    /** `hatch.widget.refreshed`. */
    data class Refreshed(val requestId: String, val ok: Boolean) : WidgetReport()
}

/** Whether an App may run on off screen for what others ask of it ([RunLedger.hold]). */
interface AppHold {
    /** There is room for one more, or it does already. */
    fun may(): Boolean

    /** It does from now on, or no longer. False when as many as may be do. */
    fun hold(held: Boolean): Boolean

    /** Nothing does. */
    object Never : AppHold {
        override fun may() = false

        override fun hold(held: Boolean) = !held
    }
}

/** What a running session tells the host, bound to its session; on the host's thread. */
class AppSessionEvents(
    /**
     * Ends the session from the runner's side (it crashed, its sign-in
     * lapsed) with an `apps.closed` reason. One that comes before the launch
     * answers makes the open fail.
     */
    val end: (String) -> Unit,
    /** A widget session's reports. */
    val widget: (WidgetReport) -> Unit = {},
    /** The App asked to open an App (`hatch.nav.open`): `apps.navigate`. */
    val navigate: (slug: String, route: String) -> OpenAppResult = { _, _ -> OpenAppResult.Unavailable },
    /** Whether the user sees the App, or just opened it. */
    val inFront: () -> Boolean = { false },
    /** The session, as the UI knows it. */
    val session: String = "",
    val hold: AppHold = AppHold.Never,
)

/** Starts the runners of App sessions. */
interface AppSessionLauncher {
    /** Starts [request]'s App (or one of its widgets) and answers once it runs, or throws [AppOpenFailure]. */
    suspend fun launch(request: AppOpenRequest, events: AppSessionEvents): AppSessionRunner

    /** Shows the instance's page at [path] ([InstancePages]), signed in as the user, or throws [AppOpenFailure]. */
    suspend fun launchPage(path: String, events: AppSessionEvents): AppSessionRunner
}

/** A `HatchAppSurface` the platform UI rendered, by its `viewId`. */
interface AppSurfaceSlot {
    /** Moves the session's view into this surface, out of any it showed in. */
    fun show(runner: AppSessionRunner)
}

/**
 * The App sessions of one engine of the platform UI, for the signed-in
 * instance it runs for: `apps.open`, `apps.attach`, `apps.close` and the
 * sessions' ends (`apps.closed`). The Desk's rules decide how many run
 * ([RunLedger]): at the limit the session shown least recently ends
 * (`evicted`), and one off screen ends (`closed`) once it waited the user's
 * background minutes; neither happens to one that is held ([AppHold]). Desk widgets run as sessions of their own, one
 * per placement, counted apart: the UI runs them only while the Desk shows,
 * so they never evict an App, never wait out the background minutes and end
 * only when the UI closes them, past [WIDGET_LIMIT] or at sign-out. A
 * session outlives the surfaces that show it.
 *
 * Runs on [scope]'s single thread, as the engine's host does. A start does
 * not rely on the engine still being there when it finishes: the engine
 * may stop meanwhile, and the session it started is then stopped at once.
 */
class AppSessions(
    private val launcher: AppSessionLauncher,
    limit: Int,
    private val scope: CoroutineScope,
    /** Sends `apps.closed` (session id, reason). */
    private val closed: (String, String) -> Unit,
    /** Sends the sessions' other events (`widgets.*`, `apps.navigate`). */
    private val send: (String, Map<String, Any?>) -> Unit,
    /** The clock of the background time, in milliseconds; it keeps counting while the device sleeps. */
    private val now: () -> Long,
    /** No App ends for its time off screen (the app made for one App). */
    private val stays: Boolean = false,
    /** Whether an App that opens another (its slug, the route) leaves this app for it: then the UI hears nothing. */
    private val leaves: (String, String) -> Boolean = { _, _ -> false },
) {
    object Reason {
        const val CLOSED = "closed"
        const val CRASHED = "crashed"
        const val EVICTED = "evicted"
        const val SIGNED_OUT = "signed_out"
    }

    private class Session(
        val id: String,
        val key: String,
        val runner: AppSessionRunner,
        val widget: Boolean,
        /** The App it runs; null for a page. */
        val appId: String?,
    ) {
        /** The user saw it, now or before. */
        var wasShown = false
    }

    private class Waiter(val sessionId: String, val answer: CompletableDeferred<Boolean>)

    private val ledger = RunLedger(limit)
    private val sessions = mutableMapOf<String, Session>()
    private val byKey = mutableMapOf<String, String>()
    private val opening = mutableMapOf<String, Deferred<Map<String, Any?>>>()

    /** Widget opens admitted and still starting. */
    private var openingWidgets = 0

    /** The ids of sessions still starting: what an App or a widget says may come before its open answers. */
    private val starting = mutableSetOf<String>()

    /** An App closed other than by the user: its last session, and what the user's close still ends. */
    private class Restarting(val sessionId: String, val userCloses: () -> Unit)

    /** By key, until the App runs again. */
    private val restarting = mutableMapOf<String, Restarting>()
    private val slots = mutableMapOf<String, WeakReference<AppSurfaceSlot>>()

    /** `apps.attach` calls whose surface has no `viewId` yet. */
    private val waiting = mutableMapOf<String, MutableList<Waiter>>()
    private var visible = emptySet<String>()
    private var appActive = true
    private var timer: Job? = null

    /** Ended for good (the engine stops, or the user signed out). */
    var stopped = false
        private set

    /** How many revocations came, and what the last one refuses. */
    private var revocations = 0
    private var refuses: suspend (RunningPackage) -> Boolean = { false }

    /** The themes its Apps start with ([PlatformEngineHost.themes]). */
    var themes: EngineThemes? = null

    val sessionIds: Set<String>
        get() = sessions.keys.toSet()

    // Calls

    /**
     * `apps.open`: the session that runs the App on that surface, or a new
     * one once it started. Opens of the same App and surface share one start.
     */
    suspend fun open(request: AppOpenRequest): Map<String, Any?> {
        if (stopped) return answer(AppOpenFailure.signedOut("Signed out."))
        val key =
            when {
                request.widget != null -> "${request.appId}\n${request.surface}\n${request.widget.instanceId}"
                request.surface == "app" -> "${request.appId}\napp"
                else -> return answer(AppOpenFailure(AppOpenFailure.UNSUPPORTED_RUNTIME, "This app shows no ${request.surface} surface."))
            }
        byKey[key]?.let { return embedded(it) }
        val started =
            opening[key]
                ?: run {
                    // Widgets are admitted as they are asked for: a Desk that
                    // opens more than the limit at once gets `too_many` for the extra ones.
                    if (request.widget != null) {
                        if (sessions.values.count { it.widget } + openingWidgets >= WIDGET_LIMIT) {
                            return answer(AppOpenFailure(AppOpenFailure.TOO_MANY, "Too many widgets run at once."))
                        }
                        openingWidgets += 1
                    }
                    val id = UUID.randomUUID().toString().lowercase()
                    scope
                        .async {
                            starting += id
                            try {
                                start(id, key, request.route, request.appId, request.widget != null) { launcher.launch(request, it) }
                            } finally {
                                // Once it runs (counted as a session) or failed, in one turn.
                                starting -= id
                                if (request.widget != null) openingWidgets -= 1
                            }
                        }
                        .also { opening[key] = it }
                }
        return answered(key, started)
    }

    /**
     * `apps.open` for a page of the instance: a session of its own
     * each time, so a page never shows another's address. It counts as an App
     * does; the App the user came from was on screen last, so it is the last
     * one a page ends.
     */
    suspend fun openPage(path: String): Map<String, Any?> {
        if (stopped) return answer(AppOpenFailure.signedOut("Signed out."))
        val id = UUID.randomUUID().toString().lowercase()
        val key = "page\n$id"
        val started = scope.async { start(id, key, route = "", appId = null, widget = false) { launcher.launchPage(path, it) } }
        opening[key] = started
        return answered(key, started)
    }

    private suspend fun answered(key: String, started: Deferred<Map<String, Any?>>): Map<String, Any?> =
        try {
            started.await()
        } catch (cancelled: CancellationException) {
            // The caller itself given up goes on as given up; a start
            // `endAll` cancelled answers as signed out.
            currentCoroutineContext().ensureActive()
            answer(AppOpenFailure.signedOut("Signed out."))
        } finally {
            if (opening[key] === started) opening.remove(key)
        }

    private suspend fun start(
        id: String,
        key: String,
        route: String,
        appId: String?,
        widget: Boolean,
        launch: suspend (AppSessionEvents) -> AppSessionRunner,
    ): Map<String, Any?> {
        // What the user sees as they ask, which the UI may have changed
        // without a word: it is the last this session may end.
        refreshVisibility()
        // A runner may end before its start returns (its page crashed as it
        // loaded): it never becomes a session, as if it had not started.
        var endedEarly = false
        val events =
            AppSessionEvents(
                end = { reason -> if (id in sessions) end(id, reason) else endedEarly = true },
                widget = { report -> report(id, report) },
                navigate = { slug, route ->
                    if (endedEarly) OpenAppResult.Unavailable else navigate(id, widget, slug, route)
                },
                inFront = { !endedEarly && inFront(id, widget) },
                session = id,
                hold = if (widget || appId == null) AppHold.Never else Hold(id, key),
            )
        val before = revocations
        val theme = appId?.let { themes?.current(it) }
        val runner =
            try {
                launch(events)
            } catch (failure: AppOpenFailure) {
                return if (stopped) answer(AppOpenFailure.signedOut("Signed out.")) else answer(failure)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                if (stopped) return answer(AppOpenFailure.signedOut("Signed out."))
                return answer(AppOpenFailure(AppOpenFailure.PACKAGE_UNAVAILABLE, error.toString()))
            }
        val revoked =
            try {
                revokedSince(before, runner)
            } catch (cancelled: CancellationException) {
                runner.stop()
                throw cancelled
            }
        // The engine stopped while it started: answered to no one.
        if (stopped) {
            runner.stop()
            return answer(AppOpenFailure.signedOut("Signed out."))
        }
        if (endedEarly || revoked) {
            runner.stop()
            return answer(AppOpenFailure(AppOpenFailure.PACKAGE_UNAVAILABLE, "The App ended while it opened."))
        }
        sessions[id] = Session(id, key, runner, widget, appId)
        byKey[key] = id
        restarting.remove(key)
        if (!widget) {
            for (victim in ledger.start(key, route, now())) {
                byKey[victim]?.let { end(it, Reason.EVICTED) }
            }
        }
        // One read while it started: it may have been given the one before.
        appId?.let { themes?.current(it) }?.takeIf { it != theme }?.let(runner::theme)
        runner.visibilityChanged(false)
        refreshVisibility()
        return embedded(id)
    }

    private inner class Hold(private val id: String, private val key: String) : AppHold {
        override fun may() = !stopped && ledger.mayHold(key)

        override fun hold(held: Boolean): Boolean {
            // One that ended holds nothing any more: another session may run the App.
            if (stopped || byKey[key] != id) return !held
            // Off screen, its background minutes begin as it is let go.
            return ledger.hold(key, held, now()).also { refreshVisibility() }
        }
    }

    private fun embedded(id: String): Map<String, Any?> = mapOf("sessionId" to id, "presentation" to "embedded")

    /**
     * `apps.attach`: shows the session in the surface [viewId], once that
     * surface has its `viewId`; false when the session ended.
     */
    suspend fun attach(sessionId: String, viewId: String): Boolean {
        if (sessionId !in sessions) return false
        slots[viewId]?.get()?.let { slot ->
            show(sessionId, slot)
            return true
        }
        val answer = CompletableDeferred<Boolean>()
        waiting.getOrPut(viewId) { mutableListOf() } += Waiter(sessionId, answer)
        return answer.await()
    }

    /** What runs the App now. One whose background minutes passed is not open any more. */
    fun engine(appId: String): AppEngine {
        refreshVisibility()
        val key = "$appId\napp"
        return when {
            key in opening -> AppEngine.Starting
            else -> byKey[key]?.let(sessions::get)?.let { AppEngine.Open(it.runner) } ?: AppEngine.None
        }
    }

    /** Returns once the App that starts now runs or failed to. */
    suspend fun started(appId: String) {
        val key = "$appId\napp"
        val start = opening[key] ?: return
        start.join()
        // As the open's own caller does, whichever of the two comes first.
        if (opening[key] === start) opening.remove(key)
    }

    /**
     * `apps.close`: ends the session; one that ended changes nothing. The UI
     * asked, so no `apps.closed` goes back. [byUser]: the user closed the App;
     * the UI also closes one to start it again, and the user may still close
     * that one before it does.
     */
    fun close(sessionId: String, byUser: Boolean = false) {
        val session = sessions[sessionId]
        if (session == null) {
            val (key, left) = restarting.entries.find { it.value.sessionId == sessionId } ?: return
            if (byUser) {
                restarting.remove(key)
                left.userCloses()
            }
            return
        }
        val userCloses = session.runner.userCloses
        if (byUser) userCloses() else if (!session.widget) restarting[session.key] = Restarting(sessionId, userCloses)
        end(sessionId, null)
    }

    /** `widgets.units`: a running widget session's card spans [units] now. */
    fun widgetUnits(sessionId: String, units: WidgetUnits) {
        sessions[sessionId]?.takeIf { it.widget }?.runner?.widgetUnits(units)
    }

    /** `widgets.refresh`: the user refreshed a running widget session. */
    fun widgetRefresh(sessionId: String, requestId: String) {
        sessions[sessionId]?.takeIf { it.widget }?.runner?.widgetRefresh(requestId)
    }

    /**
     * A widget's report, as its `widgets.*` event. One that comes before the
     * open's answer still goes (the UI keeps it until the answer); one from a
     * session that ended does not.
     */
    private fun report(sessionId: String, report: WidgetReport) {
        if (stopped || (sessionId !in sessions && sessionId !in starting)) return
        when (report) {
            WidgetReport.Started -> send(HostEvent.WidgetsStarted.wire, mapOf("sessionId" to sessionId))
            is WidgetReport.Refreshable -> send(HostEvent.WidgetsRefreshable.wire, mapOf("sessionId" to sessionId, "supported" to report.supported))
            is WidgetReport.Refreshed ->
                send(HostEvent.WidgetsRefreshed.wire, mapOf("sessionId" to sessionId, "requestId" to report.requestId, "ok" to report.ok))
        }
    }

    /** The App asked to open another. One the user does not see would pull them out of what they do, so it is refused. */
    private fun navigate(sessionId: String, widget: Boolean, slug: String, route: String): OpenAppResult {
        // To ask may end a session that is past its background minutes.
        if (!inFront(sessionId, widget)) return if (runs(sessionId)) OpenAppResult.NotInFront else OpenAppResult.Unavailable
        if (leaves(slug, route)) return OpenAppResult.Opened
        send(HostEvent.AppsNavigate.wire, mapOf("sessionId" to sessionId, "slug" to slug, "route" to route))
        return OpenAppResult.Opened
    }

    private fun runs(sessionId: String) = !stopped && (sessionId in sessions || sessionId in starting)

    /**
     * Whether the user sees the session. One that was not shown yet counts,
     * as when an App moves on at once: they just opened it. A widget has no
     * such start.
     */
    private fun inFront(sessionId: String, widget: Boolean): Boolean {
        // What shows may have changed inside the UI, which says nothing.
        refreshVisibility()
        return runs(sessionId) && (sessionId in visible || !(widget || sessions[sessionId]?.wasShown == true))
    }

    // Surfaces

    /** A `HatchAppSurface` got its `viewId`: an `apps.attach` waiting for it shows its session there now. */
    fun register(slot: AppSurfaceSlot, viewId: String) {
        // A surface whose view id changed no longer answers to the old one.
        slots.entries.removeAll { it.value.get().let { known -> known == null || known === slot } }
        slots[viewId] = WeakReference(slot)
        for (waiter in waiting.remove(viewId).orEmpty()) {
            if (waiter.sessionId !in sessions) {
                waiter.answer.complete(false)
                continue
            }
            show(waiter.sessionId, slot)
            waiter.answer.complete(true)
        }
    }

    private fun show(sessionId: String, slot: AppSurfaceSlot) {
        val session = sessions[sessionId] ?: return
        slot.show(session.runner)
        refreshVisibility()
    }

    // Ends

    /** Ends one session; [reason] null when the UI closed it. */
    fun end(sessionId: String, reason: String?) {
        if (stopping(sessionId, reason)) refreshVisibility()
    }

    /** Ends one session without reading what is on screen again; false when it had ended. */
    private fun stopping(sessionId: String, reason: String?): Boolean {
        val session = sessions.remove(sessionId) ?: return false
        byKey.remove(session.key)
        visible = visible - sessionId
        if (!session.widget) ledger.stop(session.key)
        session.runner.stop()
        answerWaiting(sessionId)
        if (reason != null) closed(sessionId, reason)
        return true
    }

    /**
     * Ends the sessions whose package [revoked] refuses now: a revoked
     * package must not keep the user's session. The UI offers to open the
     * App again, and that open says why it is refused. An App that opens
     * meanwhile is asked about before it becomes a session.
     */
    suspend fun endRevoked(revoked: suspend (RunningPackage) -> Boolean) {
        revocations += 1
        refuses = revoked
        for (session in sessions.values.toList()) {
            val running = session.runner.runningPackage ?: continue
            // One that ended meanwhile changes nothing: ids are not reused.
            if (revoked(running)) end(session.id, Reason.CLOSED)
        }
    }

    /** Whether a revocation that came after the [before]th refuses what [runner] runs: its package may have opened first. */
    private suspend fun revokedSince(before: Int, runner: AppSessionRunner): Boolean {
        val running = runner.runningPackage ?: return false
        var asked = before
        while (asked != revocations) {
            asked = revocations
            if (refuses(running)) return true
        }
        return false
    }

    /**
     * Ends every session (`signed_out` when the engine stops or the user
     * signs out); no session starts afterwards. A start under way is
     * cancelled, and one that finishes anyway is stopped.
     */
    fun endAll(reason: String) {
        stopped = true
        timer?.cancel()
        timer = null
        for (started in opening.values) started.cancel()
        opening.clear()
        restarting.clear()
        for (id in sessions.keys.toList()) end(id, reason)
        for (waiters in waiting.values) for (waiter in waiters) waiter.answer.complete(false)
        waiting.clear()
    }

    private fun answerWaiting(sessionId: String) {
        val iterator = waiting.iterator()
        while (iterator.hasNext()) {
            val entry = iterator.next()
            val (gone, kept) = entry.value.partition { it.sessionId == sessionId }
            for (waiter in gone) waiter.answer.complete(false)
            if (kept.isEmpty()) iterator.remove() else entry.setValue(kept.toMutableList())
        }
    }

    // Themes, visibility and background time

    /** The Apps that are drawn in a theme now. */
    val nativeApps: Set<String>
        get() = sessions.values.filter { it.runner.runningPackage != null }.mapNotNullTo(mutableSetOf()) { it.appId }

    /** The theme of an App changed: its page and its widgets hear of it. */
    fun themeChanged(appId: String, theme: NativeTheme) {
        for (session in sessions.values) if (session.appId == appId) session.runner.theme(theme)
    }

    /** The app went to the background (false) or came back (true). */
    fun setAppActive(active: Boolean) {
        val returning = active && !appActive
        appActive = active
        refreshVisibility(returning)
    }

    /** The window became a tablet's (a foldable opened): the Apps' limit rises; it never falls while the engine runs. */
    fun raiseLimit(limit: Int) {
        ledger.raiseLimit(limit)
    }

    fun setBackgroundMinutes(minutes: Int) {
        ledger.setBackgroundMinutes(minutes)
        refreshVisibility()
    }

    /**
     * Which sessions the user sees: told to them, counted for the limit,
     * and the background time of the rest. Checked again on every change
     * the host hears of, and at least every 30 seconds while a session runs
     * (a surface hidden inside the UI says nothing).
     */
    fun refreshVisibility() = refreshVisibility(returning = false)

    /**
     * [returning]: the app is in the foreground again. The system may have
     * kept its process from running meanwhile (Doze, a cached process), so
     * sessions that waited past the background minutes end before any is
     * shown again. Otherwise what is on screen now is read first: a session
     * the user went back to inside the UI (which says nothing) is not
     * overdue.
     */
    private fun refreshVisibility(returning: Boolean) {
        if (stopped) return
        val at = now()
        if (returning) endOverdue(at)
        if (stopped) return
        val shown = sessions.values.filter { if (appActive) it.runner.isOnScreen else it.runner.isPicking }.map { it.id }.toSet()
        for (session in sessions.values) {
            if ((session.id in shown) != (session.id in visible)) session.runner.visibilityChanged(session.id in shown)
        }
        visible = shown
        for (id in shown) sessions[id]?.wasShown = true
        ledger.setVisible(shown.mapNotNull { id -> sessions[id]?.takeUnless { it.widget }?.key }.toSet(), at)
        if (!returning) endOverdue(at)
        if (stopped) return
        val nextDue = if (stays) null else ledger.stopWaiting(at).second
        timer?.cancel()
        timer = null
        if (sessions.isEmpty()) return
        val wait = nextDue?.let { (it - at).coerceIn(500L, POLL_MILLIS) } ?: POLL_MILLIS
        timer =
            scope.launch {
                delay(wait)
                refreshVisibility()
            }
    }

    /** Ends every overdue session before the caller reads what is on screen: none is shown on its way out. */
    private fun endOverdue(at: Long) {
        if (stays) return
        for (key in ledger.stopWaiting(at).first) {
            byKey[key]?.let { stopping(it, Reason.CLOSED) }
        }
    }

    companion object {
        /** The most widget sessions that run at once. */
        const val WIDGET_LIMIT = 12

        /** How often what is on screen is read while a session runs. */
        const val POLL_MILLIS = 30_000L

        fun answer(failure: AppOpenFailure): Map<String, Any?> =
            mapOf("error" to mapOf("code" to failure.code, "message" to (failure.message ?: "")))
    }
}
