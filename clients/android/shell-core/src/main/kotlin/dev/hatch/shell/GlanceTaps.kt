package dev.hatch.shell

import dev.hatch.app.core.AppDescription
import dev.hatch.app.core.GlanceActionDispatcher
import dev.hatch.app.core.GlanceActionRequest
import dev.hatch.app.core.GlanceActionResult
import dev.hatch.app.core.HeadlessEngineSpec
import dev.hatch.app.core.PlatformException
import kotlinx.coroutines.delay
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Taps on the glances' buttons take turns: one engine per App at a time, so
 * a repeated tap waits for the one before it, and two in all (each has a
 * heap of its own). A tap has 25 seconds from when it reached the client,
 * its wait here included. Glance does not say when the button was tapped,
 * and where it hands a tap over through a worker of its own (vivo below
 * API 35) that can be late. On one thread.
 */
class GlanceTaps(
    /** Runs the App for the tap, until it answered or the call is cancelled. */
    private val act: suspend (origin: String, account: String, request: GlanceActionRequest) -> GlanceActionResult,
    private val now: () -> Long = System::currentTimeMillis,
    /** Whether this app is for the App at all: the one made for one App may hold what an earlier build, for another, left. */
    private val own: (origin: String, appId: String) -> Boolean = { _, _ -> true },
) {
    private val turns = mutableMapOf<String, Mutex>()
    private val engines = Semaphore(ENGINES)

    /** The Apps whose task has their turn. */
    private val tasks = mutableSetOf<String>()

    /**
     * Runs [request], made on a glance of [origin] that [account] was shown,
     * which reached the client at [tappedAt] (milliseconds since the epoch).
     */
    suspend fun run(origin: String, account: String, request: GlanceActionRequest, tappedAt: Long): GlanceActionResult {
        // Tapped before the app became the one for another App.
        if (!own(origin, request.appId)) return GlanceActionResult.Failed("not_found", "This app is not for that App.")
        val left = tappedAt + GlanceActionDispatcher.TIMEOUT_MILLIS - now()
        // Too old to be what the user still wants, or the clock was set back since.
        if (left !in 1..GlanceActionDispatcher.TIMEOUT_MILLIS) return GlanceActionResult.TimedOut
        return withTimeoutOrNull(left) {
            turn(origin, request.appId).withLock { engines.withPermit { act(origin, account, request) } }
        } ?: GlanceActionResult.TimedOut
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
            current?.takeIf { it.second.id == account } ?: throw PlatformException("unauthenticated", message = "Sign in to this instance again.")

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
