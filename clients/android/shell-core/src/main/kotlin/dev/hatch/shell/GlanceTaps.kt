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
 * heap of its own). A tap has 25 seconds from when it was made, its wait
 * included. On one thread.
 */
class GlanceTaps(
    /** Runs the App for the tap, until it answered or the call is cancelled. */
    private val act: suspend (origin: String, request: GlanceActionRequest) -> GlanceActionResult,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val turns = mutableMapOf<String, Mutex>()
    private val engines = Semaphore(ENGINES)

    /** Runs [request], made on a glance of [origin] at [tappedAt] (milliseconds since the epoch). */
    suspend fun run(origin: String, request: GlanceActionRequest, tappedAt: Long): GlanceActionResult {
        val left = tappedAt + GlanceActionDispatcher.TIMEOUT_MILLIS - now()
        // Too old to be what the user still wants, or the clock was set back since.
        if (left !in 1..GlanceActionDispatcher.TIMEOUT_MILLIS) return GlanceActionResult.TimedOut
        return withTimeoutOrNull(left) {
            turns.getOrPut("$origin ${request.appId}") { Mutex() }.withLock { engines.withPermit { act(origin, request) } }
        } ?: GlanceActionResult.TimedOut
    }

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
         * Throws unless the App, as the instance describes it now, may run
         * for [spec]: an archived App keeps its records but no longer runs,
         * and one without the capability gets no tap.
         */
        fun check(app: AppDescription, spec: HeadlessEngineSpec) {
            if (app.appId != spec.appId) throw AppOpenFailure(AppOpenFailure.NOT_FOUND, "The instance described another App.")
            if (app.archived) throw PlatformException("failed_precondition", "APP_ARCHIVED", "This App is archived.")
            if (AppOpenFailure.runtime(app) != "native") throw AppOpenFailure(AppOpenFailure.UNSUPPORTED_RUNTIME, "This is not a native App.")
            if (!app.nativeGrants.holds(spec.capability)) {
                throw PlatformException("permission_denied", "ERR_ACCESS_DENIED", "This App does not hold the native capability ${spec.capability}.")
            }
        }
    }
}
