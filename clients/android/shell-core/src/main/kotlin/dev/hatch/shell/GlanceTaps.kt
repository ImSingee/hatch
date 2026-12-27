package dev.hatch.shell

import dev.hatch.app.core.AppAnswer
import dev.hatch.app.core.AppDescription
import dev.hatch.app.core.AppRequest
import dev.hatch.app.core.AppRequestOutcome
import dev.hatch.app.core.AppScope
import dev.hatch.app.core.GlanceActionDispatcher
import dev.hatch.app.core.HeadlessEngineSpec
import dev.hatch.app.core.HostBridge
import dev.hatch.app.core.NativeCapabilityHandler
import dev.hatch.app.core.PlatformException
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withTimeoutOrNull

/** The Apps a request may run in: what [GlanceTaps] asks of the host. On its thread. */
interface GlanceTapApps {
    /** The instance's session now: its token and account. */
    fun session(origin: String): Pair<String, HostUser>?

    /** What runs the App on [origin] now. */
    fun engine(origin: String, appId: String): AppEngine

    /** Returns once the App that starts now runs or failed to. */
    suspend fun started(origin: String, appId: String)

    /** The App as the instance describes it now, to the session [token]. */
    suspend fun describe(origin: String, token: String, appId: String): AppDescription

    /** The instance refused the session's [token]. */
    fun refused(origin: String, token: String)

    /** Whether the device is locked. */
    fun locked(): Boolean

    /** Runs the App in an engine with no window, until it answered or the call is cancelled; that engine is stopped when this returns. */
    suspend fun windowless(origin: String, account: String, request: AppRequest): AppRequestOutcome
}

/**
 * What the user has Apps do without opening them ([AppRequest]): taps on the
 * glances' buttons and the Apps' actions. They take turns, one per App at a
 * time, so a repeated tap waits for the one before it. An App that is open runs its
 * taps itself; any other gets an engine with no window, two in all (each has
 * a heap of its own). A tap has 25 seconds from when it reached the client,
 * its wait here included. Glance does not say when the button was tapped,
 * and where it hands a tap over through a worker of its own (vivo below
 * API 35) that can be late. On one thread.
 */
class GlanceTaps(
    private val apps: GlanceTapApps,
    private val now: () -> Long = System::currentTimeMillis,
    /** Whether this app is for the App at all: the one made for one App may hold what an earlier build, for another, left. */
    private val own: (origin: String, appId: String) -> Boolean = { _, _ -> true },
) {
    private val turns = mutableMapOf<String, Mutex>()
    private val engines = Semaphore(ENGINES)

    /** The Apps whose task has their turn. */
    private val tasks = mutableSetOf<String>()

    /** The taps that run with no window, by their App. */
    private val windowless = mutableMapOf<String, Job>()

    /**
     * Runs [request] of [account] on [origin] (for a tap, whose glance was
     * shown), which reached the client at [tappedAt] (milliseconds since the epoch).
     */
    suspend fun run(origin: String, account: String, request: AppRequest, tappedAt: Long): AppRequestOutcome {
        // Tapped before the app became the one for another App.
        if (!own(origin, request.appId)) return AppRequestOutcome.Failed("not_found", "This app is not for that App.")
        val left = tappedAt + GlanceActionDispatcher.TIMEOUT_MILLIS - now()
        // Too old to be what the user still wants, or the clock was set back since.
        if (left !in 1..GlanceActionDispatcher.TIMEOUT_MILLIS) return AppRequestOutcome.TimedOut
        // It runs with the session it was made under, not with one that follows while it waits.
        val token = apps.session(origin)?.takeIf { it.second.id == account }?.first ?: return SIGNED_OUT
        return withTimeoutOrNull(left) {
            turn(origin, request.appId).withLock { perform(origin, account, token, request) }
        } ?: AppRequestOutcome.TimedOut
    }

    private suspend fun perform(origin: String, account: String, token: String, request: AppRequest): AppRequestOutcome {
        val capability = request.capability
        try {
            while (apps.session(origin)?.first == token) {
                val engine = apps.engine(origin, request.appId)
                if (engine == AppEngine.Starting) {
                    apps.started(origin, request.appId)
                    continue
                }
                val open = answering(engine, capability)
                if (open == null) return ownEngine(origin, account, token, request) ?: continue
                // An open App keeps the grant it started with, so it is read again. Not its
                // deployment: the App on screen is the one the user acts on, also when a newer one is live.
                val described =
                    try {
                        apps.describe(origin, token, request.appId)
                    } catch (error: PlatformException) {
                        if (error.says("unauthenticated")) apps.refused(origin, token)
                        throw error
                    }
                check(described, request.appId, capability)
                if (apps.session(origin)?.first != token || answering(apps.engine(origin, request.appId), capability) !== open) continue
                if (apps.locked()) return AppRequestOutcome.Failed(GlanceActionDispatcher.DEVICE_LOCKED, "The device is locked.")
                return open.request(request)
            }
            return SIGNED_OUT
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: PlatformException) {
            return AppRequestOutcome.Failed(error.publicCode ?: error.code, error.message ?: error.code, error)
        } catch (error: AppOpenFailure) {
            return AppRequestOutcome.Failed(error.code, error.message ?: error.code, error)
        } catch (error: Exception) {
            return AppRequestOutcome.Failed("unavailable", error.message ?: error.toString(), error)
        }
    }

    /**
     * The open App that can run and answer the tap. A web App's page cannot,
     * nor an App opened before it got the capability: their taps get an
     * engine with no window, as those of an App that is not open.
     */
    private fun answering(engine: AppEngine, capability: String): AppSessionRunner? =
        (engine as? AppEngine.Open)?.runner?.takeIf { it.takesRequests(capability) }

    /** Runs the tap with no window; null when the App opened or the session ended while this waited for an engine. */
    private suspend fun ownEngine(origin: String, account: String, token: String, request: AppRequest): AppRequestOutcome? =
        engines.withPermit {
            val engine = apps.engine(origin, request.appId)
            if (apps.session(origin)?.first != token || engine == AppEngine.Starting || answering(engine, request.capability) != null) return null
            val key = key(origin, request.appId)
            coroutineScope {
                val tap = async(start = CoroutineStart.UNDISPATCHED) { apps.windowless(origin, account, request) }
                windowless[key] = tap
                try {
                    tap.await()
                } catch (cancelled: CancellationException) {
                    currentCoroutineContext().ensureActive()
                    AppRequestOutcome.Failed(GlanceActionDispatcher.CANCELLED, "The user opened the App.")
                } finally {
                    windowless -= key
                }
            }
        }

    /**
     * The user opens the App: returns once no tap of it runs with no window.
     * One that does has a moment to end by itself, then it is given up; those
     * behind it go to the App.
     */
    suspend fun userOpens(origin: String, appId: String) {
        val tap = windowless[key(origin, appId)] ?: return
        withTimeoutOrNull(OPEN_WAITS_MILLIS) { tap.join() } ?: tap.cancelAndJoin()
    }

    /**
     * Runs [body], a background task of the App: null while a tap of it runs
     * or waits. In an engine of its own the task has the App's turn, as a
     * tap would; it does not count as one of the engines, which are for what
     * the user asked. An [open] App runs it itself, and keeps no tap waiting.
     */
    suspend fun <T : Any> unlessTapped(origin: String, appId: String, open: Boolean, body: suspend () -> T): T? {
        val turn = turn(origin, appId)
        if (!turn.tryLock()) return null
        if (open) {
            turn.unlock()
            return body()
        }
        val key = key(origin, appId)
        tasks += key
        return try {
            body()
        } finally {
            tasks -= key
            turn.unlock()
        }
    }

    /** Whether a tap of the App would wait for its task's engine. */
    fun waitsForTask(origin: String, appId: String): Boolean = key(origin, appId) in tasks

    private fun key(origin: String, appId: String) = "$origin $appId"

    private fun turn(origin: String, appId: String) = turns.getOrPut(key(origin, appId)) { Mutex() }

    companion object {
        const val ENGINES = 2

        /** How long an App the user opens waits for its tap with no window. */
        const val OPEN_WAITS_MILLIS = 5_000L

        private const val UNLOCKING_MILLIS = 3_000L

        /**
         * Whether a tap may run, on a device that says with [locked] whether
         * it is locked. When the system [asked] to unlock for this tap, it
         * sends the tap as the user confirms, moments before the device
         * counts as unlocked: that is waited for.
         */
        suspend fun unlocked(asked: Boolean, locked: () -> Boolean): Boolean {
            if (!asked) return !locked()
            return withTimeoutOrNull(UNLOCKING_MILLIS) {
                while (locked()) delay(50)
                true
            } ?: false
        }

        /**
         * The session a tap runs in: [current], the instance's as its App
         * starts, if it is still the [account]'s whose glance was tapped.
         * Another may have signed in while the tap waited.
         */
        fun session(current: Pair<String, HostUser>?, account: String): Pair<String, HostUser> =
            current?.takeIf { it.second.id == account } ?: throw PlatformException("unauthenticated", message = SIGN_IN)

        private const val SIGN_IN = "Sign in to this instance again."
        private val SIGNED_OUT = AppRequestOutcome.Failed("unauthenticated", SIGN_IN)

        /**
         * Throws unless the App, as the instance describes it now, may run
         * for [spec]: an archived App keeps its records but no longer runs,
         * and one without the capability gets no tap.
         */
        fun check(app: AppDescription, spec: HeadlessEngineSpec) = check(app, spec.appId, spec.capability)

        fun check(app: AppDescription, appId: String, capability: String) {
            if (app.appId != appId) throw AppOpenFailure(AppOpenFailure.NOT_FOUND, "The instance described another App.")
            if (app.archived) throw PlatformException("failed_precondition", "APP_ARCHIVED", "This App is archived.")
            if (AppOpenFailure.runtime(app) != "native") throw AppOpenFailure(AppOpenFailure.UNSUPPORTED_RUNTIME, "This is not a native App.")
            if (!app.nativeGrants.holds(capability)) {
                throw PlatformException("permission_denied", "ERR_ACCESS_DENIED", "This App does not hold the native capability $capability.")
            }
        }
    }
}

/**
 * The requests an open App runs in its own engine: each goes to it as an
 * event, and it answers with `actionDone`, which comes on any thread. Whoever
 * runs one ends it by cancelling it.
 */
class OpenAppTaps {
    private class Waiting(val capability: String) {
        val result = CompletableDeferred<AppRequestOutcome>()
    }

    private val waiting = ConcurrentHashMap<String, Waiting>()

    /** Hands [request] to the App with [send] and waits for its answer. */
    suspend fun run(request: AppRequest, send: (Map<String, Any>) -> Unit): AppRequestOutcome {
        val id = UUID.randomUUID().toString()
        val tap = Waiting(request.capability)
        waiting[id] = tap
        try {
            send(request.payload(id))
            return tap.result.await()
        } finally {
            waiting.remove(id)
        }
    }

    /** The App's answer; false when no request for [capability] waits for it. */
    fun done(requestId: String, capability: String, answer: AppAnswer): Boolean {
        val tap = waiting[requestId]?.takeIf { it.capability == capability } ?: return false
        if (!waiting.remove(requestId, tap)) return false
        return tap.result.complete(AppRequestOutcome.Answered(answer, open = true))
    }

    /** The App's session ends. */
    fun end() {
        for (tap in waiting.values) tap.result.complete(AppRequestOutcome.Failed("unavailable", "The App stopped."))
    }
}

/**
 * Answers `hatch.native.<capability>.actionDone` in an open App's engine;
 * an engine started for a request has its run's own. [strict]: as [AppRequest.strict].
 */
class OpenAppCalls(private val capability: String, private val open: OpenAppTaps, private val strict: Boolean = true) : NativeCapabilityHandler {
    override val methods = setOf(AppRequest.DONE)

    override fun call(method: String, args: Map<*, *>, scope: AppScope): Map<String, Any?> {
        val id = args["requestId"] as? String
        val ok = args["ok"] as? Boolean
        if (id == null || (strict && ok == null)) return HostBridge.refuse("invalid_argument", "${AppRequest.doneCall(capability)} needs { requestId, ok }.")
        return if (open.done(id, capability, AppAnswer(ok == true, args))) mapOf("ok" to true) else HostBridge.refuse("not_found", "No request $id is waiting.")
    }
}
