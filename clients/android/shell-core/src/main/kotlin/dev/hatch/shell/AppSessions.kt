package dev.hatch.shell

import dev.hatch.app.core.AppDescription
import dev.hatch.app.core.AppScope
import dev.hatch.app.core.HostBridge
import dev.hatch.app.core.PlatformException
import dev.hatch.app.core.RunLedger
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

/**
 * What the platform UI asks `apps.open` for (`docs/platform-ui-host.md`,
 * "App sessions"). A 1.0 request names only `appId` and `route`: an `app`
 * surface of an App the host looks up itself.
 */
data class AppOpenRequest(
    val appId: String,
    val slug: String? = null,
    val name: String? = null,
    /** The runtime the UI read; the host checks it again from `GetApp`. */
    val runtime: String? = null,
    val surface: String = "app",
    val route: String = "",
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
            return AppOpenRequest(appId, slug, name, runtime, surface ?: "app", route ?: "")
        }
    }
}

/** Why an App did not open: one of the contract's codes, and a message for logs. */
class AppOpenFailure(val code: String, message: String) : Exception(message) {
    override fun toString() = "$code: $message"

    companion object {
        const val NOT_FOUND = "not_found"
        const val NOT_DEPLOYED = "not_deployed"
        const val UNSUPPORTED_RUNTIME = "unsupported_runtime"
        const val PACKAGE_UNAVAILABLE = "package_unavailable"
        const val UNTRUSTED_PACKAGE = "untrusted_package"
        const val INCOMPATIBLE_PACKAGE = "incompatible_package"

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

        /** NSH's words for a package it does not run because of its runtime or its build (0.10.1). */
        private val INCOMPATIBLE =
            listOf(
                "or newer; the host runs",
                "or newer; this runtime is",
                "a newer runtime does",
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
    /** Ends it for good; the session's view goes with it. */
    fun stop()

    /** The host's NSH theme, as `hatch.theme` sends it. */
    fun theme(theme: Any)

    /** Whether the user can see it, or the app went to the background. */
    fun visibilityChanged(visible: Boolean)

    /** Shown in a surface that is in a window, and not hidden, now. */
    val isOnScreen: Boolean
}

/** Starts the runners of App sessions. */
interface AppSessionLauncher {
    /**
     * Starts [request]'s App and answers once it runs, or throws
     * [AppOpenFailure]. [end] ends the session from the runner's side (it
     * crashed, its sign-in lapsed) with an `apps.closed` reason; before the
     * launch answers it does nothing, so a launch that fails throws.
     */
    suspend fun launch(request: AppOpenRequest, end: (String) -> Unit): AppSessionRunner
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
 * background minutes. A session outlives the surfaces that show it.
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
    /** The clock of the background time, in milliseconds; it keeps counting while the device sleeps. */
    private val now: () -> Long,
) {
    object Reason {
        const val CLOSED = "closed"
        const val CRASHED = "crashed"
        const val EVICTED = "evicted"
        const val SIGNED_OUT = "signed_out"
    }

    private class Session(val id: String, val key: String, val runner: AppSessionRunner)

    private class Waiter(val sessionId: String, val answer: CompletableDeferred<Boolean>)

    private val ledger = RunLedger(limit)
    private val sessions = mutableMapOf<String, Session>()
    private val byKey = mutableMapOf<String, String>()
    private val opening = mutableMapOf<String, Deferred<Map<String, Any?>>>()
    private val slots = mutableMapOf<String, WeakReference<AppSurfaceSlot>>()

    /** `apps.attach` calls whose surface has no `viewId` yet. */
    private val waiting = mutableMapOf<String, MutableList<Waiter>>()
    private var visible = emptySet<String>()
    private var appActive = true
    private var timer: Job? = null

    /** Ended for good (the engine stops, or the user signed out). */
    var stopped = false
        private set

    /** The NSH theme every session gets. */
    /** Read by native Apps' bridges off the main thread too (`hatch.theme.get`). */
    @Volatile
    var theme: Any? = null
        private set

    val sessionIds: Set<String>
        get() = sessions.keys.toSet()

    // Calls

    /**
     * `apps.open`: the session that runs the App on that surface, or a new
     * one once it started. Opens of the same App and surface share one start.
     */
    suspend fun open(request: AppOpenRequest): Map<String, Any?> {
        if (stopped) return answer(AppOpenFailure.signedOut("Signed out."))
        // Desk widgets (1.2) run from a later version of this app.
        if (request.surface != "app") {
            return answer(AppOpenFailure(AppOpenFailure.UNSUPPORTED_RUNTIME, "This app shows no widgets yet."))
        }
        val key = "${request.appId}\n${request.surface}"
        byKey[key]?.let { return embedded(it) }
        val started =
            opening[key]
                ?: scope.async { start(request, UUID.randomUUID().toString().lowercase(), key) }.also { opening[key] = it }
        return try {
            started.await()
        } catch (cancelled: CancellationException) {
            // The caller itself given up goes on as given up; a start
            // `endAll` cancelled answers as signed out.
            currentCoroutineContext().ensureActive()
            answer(AppOpenFailure.signedOut("Signed out."))
        } finally {
            if (opening[key] === started) opening.remove(key)
        }
    }

    private suspend fun start(request: AppOpenRequest, id: String, key: String): Map<String, Any?> {
        // A runner may end before its start returns (its page crashed as it
        // loaded): it never becomes a session, as if it had not started.
        var endedEarly = false
        val runner =
            try {
                launcher.launch(request) { reason -> if (id in sessions) end(id, reason) else endedEarly = true }
            } catch (failure: AppOpenFailure) {
                return if (stopped) answer(AppOpenFailure.signedOut("Signed out.")) else answer(failure)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                if (stopped) return answer(AppOpenFailure.signedOut("Signed out."))
                return answer(AppOpenFailure(AppOpenFailure.PACKAGE_UNAVAILABLE, error.toString()))
            }
        // The engine stopped while it started: answered to no one.
        if (stopped) {
            runner.stop()
            return answer(AppOpenFailure.signedOut("Signed out."))
        }
        if (endedEarly) {
            runner.stop()
            return answer(AppOpenFailure(AppOpenFailure.PACKAGE_UNAVAILABLE, "The App ended while it opened."))
        }
        sessions[id] = Session(id, key, runner)
        byKey[key] = id
        for (victim in ledger.start(key, request.route, now())) {
            byKey[victim]?.let { end(it, Reason.EVICTED) }
        }
        theme?.let(runner::theme)
        runner.visibilityChanged(false)
        refreshVisibility()
        return embedded(id)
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

    /** `apps.close`: ends the session; one that ended changes nothing. The UI asked, so no `apps.closed` goes back. */
    fun close(sessionId: String) {
        end(sessionId, null)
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
        ledger.stop(session.key)
        session.runner.stop()
        answerWaiting(sessionId)
        if (reason != null) closed(sessionId, reason)
        return true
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

    // Theme, visibility and background time

    fun setTheme(theme: Any) {
        this.theme = theme
        for (session in sessions.values) session.runner.theme(theme)
    }

    /** The app went to the background (false) or came back (true). */
    fun setAppActive(active: Boolean) {
        val returning = active && !appActive
        appActive = active
        refreshVisibility(returning)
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
        val shown = if (appActive) sessions.values.filter { it.runner.isOnScreen }.map { it.id }.toSet() else emptySet()
        for (session in sessions.values) {
            if ((session.id in shown) != (session.id in visible)) session.runner.visibilityChanged(session.id in shown)
        }
        visible = shown
        ledger.setVisible(shown.mapNotNull { sessions[it]?.key }.toSet(), at)
        if (!returning) endOverdue(at)
        if (stopped) return
        val nextDue = ledger.stopWaiting(at).second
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
        for (key in ledger.stopWaiting(at).first) {
            byKey[key]?.let { stopping(it, Reason.CLOSED) }
        }
    }

    companion object {
        /** How often what is on screen is read while a session runs. */
        const val POLL_MILLIS = 30_000L

        fun answer(failure: AppOpenFailure): Map<String, Any?> =
            mapOf("error" to mapOf("code" to failure.code, "message" to (failure.message ?: "")))
    }
}
