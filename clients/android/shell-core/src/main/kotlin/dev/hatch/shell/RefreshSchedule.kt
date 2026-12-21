package dev.hatch.shell

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.yield

/**
 * When an engine checks its instance's platform UI package and trust
 * material (`docs/platform-ui-host.md`, "Revocation"): at once when it
 * starts, again 5 seconds after a check that failed and then at most a minute
 * apart while the engine runs, and at once when the app returns to the
 * foreground or the network comes back. A check under way is never cut
 * short; a nudge while one runs changes nothing.
 *
 * Runs on [scope], the host's thread; [check] answers true when it reached
 * the instance, false to try again.
 */
class RefreshSchedule(private val scope: CoroutineScope, private val check: suspend () -> Boolean) {
    private var job: Job? = null
    private var checking = false
    private var again = false
    private var stopped = false
    private var delayMillis = FIRST_RETRY

    /** Checks now, unless a check is under way: at the start, on returning to the foreground, when the network comes back. */
    fun now() {
        if (stopped || checking) return
        job?.cancel()
        job = scope.launch { run() }
    }

    /**
     * Checks now, or once more after a check under way ended: the trust
     * material changed (an App's open applied a newer revocation list) and
     * the check under way may have read the platform UI before it did.
     */
    fun recheck() {
        if (checking) again = true else now()
    }

    /** The engine stopped: no more checks. */
    fun stop() {
        stopped = true
        job?.cancel()
        job = null
    }

    private suspend fun run() {
        while (!stopped && currentCoroutineContext().isActive) {
            // A recheck asked for before this check began is answered by it.
            again = false
            checking = true
            val reached =
                try {
                    check()
                } finally {
                    checking = false
                }
            if (stopped) return
            if (again) continue
            if (reached) {
                delayMillis = FIRST_RETRY
                return
            }
            val wait = delayMillis
            delayMillis = minOf(delayMillis * 2, LONGEST_RETRY)
            delay(wait)
            yield()
        }
    }

    companion object {
        const val FIRST_RETRY = 5_000L
        const val LONGEST_RETRY = 60_000L
    }
}

/**
 * Whether an engine started the instance's package
 * (`docs/platform-ui-host.md`, "Fallback": "The engine failed to start the
 * instance's package"). The package started once the UI called `hello` with
 * a contract major the host serves. It did not start when the engine
 * reported an error before that, when the UI asked for a major the host does
 * not serve (it refuses the host), or when no `hello` came within [TIMEOUT].
 * [failed] runs at most once, on a later turn of [scope], never inside the
 * engine's own callback.
 */
class StartWatch(private val scope: CoroutineScope, private val major: Int, failed: () -> Unit) {
    private var failed: (() -> Unit)? = failed

    var settled = false
        private set

    private val timer: Job =
        scope.launch {
            delay(TIMEOUT)
            fail()
        }

    /** The UI called `hello` with [contractMajor]. */
    fun hello(contractMajor: Int?) {
        if (contractMajor != major) return fail()
        settle()
    }

    /** The engine reported an error. */
    fun error() {
        fail()
    }

    /** The engine stopped: nothing more to decide. */
    fun cancel() {
        settle()
    }

    private fun settle() {
        if (settled) return
        settled = true
        timer.cancel()
        failed = null
    }

    private fun fail() {
        val failed = failed?.takeIf { !settled } ?: return
        settle()
        scope.launch { failed() }
    }

    companion object {
        const val TIMEOUT = 20_000L
    }
}
