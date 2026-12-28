package dev.hatch.app.core

import java.util.UUID
import java.util.concurrent.Executor
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit

/** A host call's answer: NSH's decoded arguments in, an envelope out. */
fun interface HostCallHandler {
    fun call(args: Any?): Map<String, Any?>
}

/**
 * An engine with no window, started for one job. `params` are added to
 * `host.params`; the engine is granted the base host calls ([HostCalls.names],
 * answered as in any engine) and the names of `handlers`, nothing else.
 */
data class HeadlessEngineSpec(
    val appId: String,
    val params: Map<String, Any>,
    /** The native capability the App must hold to be started for this. */
    val capability: String,
    /** Host calls beyond the base ones, answered off the main thread. */
    val handlers: Map<String, HostCallHandler>,
    /**
     * When the job ends at the latest ([System.nanoTime]): the launcher need
     * not wait on anything (a connection, say) past it. Null: no deadline.
     */
    val deadlineNanos: Long? = null,
) {
    /** The capabilities document for NSH: the base host calls and `handlers`' names, and no capability prefix. */
    val grant: String
        get() = grant(emptySet())

    /** [grant] with [calls] of the capability beside. */
    fun grant(calls: Collection<String>): String =
        "{\"host\":[" + (HostCalls.names + (handlers.keys + calls).sorted()).joinToString(",") { "\"$it\"" } + "]}"
}

/** A running headless engine. */
fun interface HeadlessEngine {
    /** Stops the engine (at once, or as soon as it has started); calling it again does nothing. */
    fun stop()
}

/** Starts engines with no window; each runtime implements it. */
fun interface HeadlessEngineLauncher {
    /**
     * Starts an engine for `spec` and returns at once: the App loads in the
     * background. `failed` is told (once, on any thread) when the engine
     * cannot start or the App fails; a launcher may also throw when it
     * cannot even begin.
     *
     * The launcher starts the App only through `runApp`: it passes the call
     * that runs the App's code (`start`, run at once on the calling thread)
     * and gets back whether it ran. `runApp` does not run it once the job has
     * ended (it timed out or was given up); a job that ends while `start` is
     * running is reported only after `start` returns. So a job that ended
     * never runs its App, and nothing hears it ended before its App's start
     * has returned.
     */
    fun start(
        spec: HeadlessEngineSpec,
        runApp: (start: () -> Unit) -> Boolean,
        failed: (code: String, message: String) -> Unit,
    ): HeadlessEngine
}

/** Runs a task after a delay; the returned function cancels it. */
fun interface TimeoutScheduler {
    fun schedule(delayMillis: Long, task: Runnable): () -> Unit

    companion object {
        private val executor by lazy {
            ScheduledThreadPoolExecutor(1) { Thread(it, "hatch-headless-timeout").apply { isDaemon = true } }.apply {
                removeOnCancelPolicy = true
            }
        }

        /** One daemon thread for every timeout. */
        val DEFAULT = TimeoutScheduler { delayMillis, task ->
            val future = executor.schedule(task, delayMillis, TimeUnit.MILLISECONDS)
            return@TimeoutScheduler { future.cancel(false) }
        }
    }
}

/** One job for an engine with no window: a glance tap, an action or a background task. */
class HeadlessRun(
    val appId: String,
    /** The native capability the App must hold to be started for it. */
    val capability: String,
    /** The host call `{ requestId, ok }` that ends it. */
    val doneCall: String,
    /** What the engine adds to `host.params` for the request with that id. */
    val params: (requestId: String) -> Map<String, Any>,
    /** The host call `{ requestId }` with which the App says it took the request, where there is one. */
    val startedCall: String? = null,
    /** Whether an answer has to say `ok`; otherwise one that does not is an answer too, a failed one. */
    val strict: Boolean = true,
)

/** How a [HeadlessRun] ended. */
sealed class HeadlessOutcome {
    /** [fields]: the whole answer, as decoded JSON. */
    data class Answered(val ok: Boolean, val fields: Map<*, *> = emptyMap<String, Any?>()) : HeadlessOutcome()

    /** Its engine could not start, the App failed (`app_error`), or it was ended from outside. */
    data class Failed(val code: String, val message: String) : HeadlessOutcome()

    /** The App did not answer in time. [ranMillis]: how long it had; 0 when it never started. [accepted]: it took the request. */
    data class TimedOut(val ranMillis: Long, val accepted: Boolean) : HeadlessOutcome()
}

/**
 * Runs jobs in engines with no window: starts one per run with the run's
 * params and calls, and ends when the App answers for this run (another
 * request id is refused and ignored), the engine fails, or the timeout
 * passes; then stops the engine. Every run ends exactly once, and its
 * engine is stopped exactly once.
 */
class HeadlessRuns(
    private val launcher: HeadlessEngineLauncher,
    private val scheduler: TimeoutScheduler = TimeoutScheduler.DEFAULT,
    private val requestIds: () -> String = { UUID.randomUUID().toString() },
    /**
     * Where a timed-out run's engine is stopped and its `done` told. The
     * scheduler's thread only records the timeout, so a slow `done` never
     * holds up another run's timeout.
     */
    private val timeoutDelivery: Executor = TIMEOUT_DELIVERY,
    private val nanos: () -> Long = System::nanoTime,
) {
    companion object {
        /** The run was given up (its caller stopped waiting). */
        const val CANCELLED = "cancelled"

        /** An error the App did not catch. */
        const val APP_ERROR = "app_error"

        val TIMEOUT_DELIVERY: Executor by lazy {
            Executors.newCachedThreadPool { Thread(it, "hatch-headless-timed-out").apply { isDaemon = true } }
        }
    }

    /**
     * Runs [run]; [done] hears how it ended, once: on whichever thread ended
     * it, or for a timeout on [timeoutDelivery]. The returned function gives
     * the run up (it ends as [CANCELLED], and its App does not start if it
     * has not yet); after it ended it does nothing. [ready] gets the same
     * function before the engine starts, so a caller can give the run up
     * while the launcher is still starting it; one given up in [ready]
     * starts nothing.
     */
    fun dispatch(run: HeadlessRun, timeoutMillis: Long, ready: (giveUp: () -> Unit) -> Unit = {}, done: (HeadlessOutcome) -> Unit): () -> Unit {
        val requestId = requestIds()
        val attempt = Attempt(nanos, done)
        val giveUp = { attempt.finish(HeadlessOutcome.Failed(CANCELLED, "The run was given up.")) }
        ready(giveUp)
        if (attempt.ended) return giveUp

        // Another request's answer (a stale engine's) changes nothing here.
        fun waiting(input: Map<*, *>?) = input?.get("requestId") == requestId && !attempt.ended
        fun notFound(input: Map<*, *>) = HostBridge.refuse("not_found", "No request ${input["requestId"]} is waiting.")
        val handlers = buildMap {
            put(run.doneCall, HostCallHandler { args ->
                val input = args as? Map<*, *>
                val ok = input?.get("ok")
                when {
                    input?.get("requestId") !is String || (run.strict && ok !is Boolean) ->
                        HostBridge.refuse("invalid_argument", "${run.doneCall} needs { requestId, ok }.")
                    !waiting(input) -> notFound(input)
                    else -> {
                        attempt.finish(HeadlessOutcome.Answered(ok == true, input))
                        mapOf("ok" to true)
                    }
                }
            })
            run.startedCall?.let { name ->
                put(name, HostCallHandler { args ->
                    val input = args as? Map<*, *>
                    when {
                        input?.get("requestId") !is String -> HostBridge.refuse("invalid_argument", "$name needs { requestId }.")
                        !waiting(input) -> notFound(input)
                        else -> {
                            attempt.accepted = true
                            mapOf("ok" to true)
                        }
                    }
                })
            }
        }
        val deadlineNanos = System.nanoTime() + timeoutMillis * 1_000_000
        attempt.timer(scheduler.schedule(timeoutMillis) { attempt.timedOut(timeoutDelivery) })
        val spec = HeadlessEngineSpec(run.appId, run.params(requestId), run.capability, handlers, deadlineNanos)
        val engine =
            try {
                launcher.start(spec, attempt::runApp) { code, message -> attempt.finish(HeadlessOutcome.Failed(code, message)) }
            } catch (error: Exception) {
                // The platform's code (`unauthenticated` without a session, a
                // public code such as `APP_ARCHIVED`) says why; anything else
                // is `unavailable`.
                val code = (error as? PlatformException)?.let { it.publicCode ?: it.code } ?: "unavailable"
                attempt.finish(HeadlessOutcome.Failed(code, error.message ?: error.toString()))
                return giveUp
            }
        attempt.started(engine)
        return giveUp
    }

    /** One run: its result, its engine and its timer, under one lock. */
    private class Attempt(private val nanos: () -> Long, private val done: (HeadlessOutcome) -> Unit) {
        private val lock = Any()
        private var result: HeadlessOutcome? = null

        /** When the App's start began, while it has. */
        private var ranAt: Long? = null

        /** The App said it took the request. */
        @Volatile var accepted = false
        private var engine: HeadlessEngine? = null
        private var stopped = false
        private var cancelTimer: (() -> Unit)? = null

        /** True while the App's start runs; an end meanwhile waits in [deferred]. */
        private var starting = false
        private var deferred: (() -> Unit)? = null

        val ended: Boolean
            get() = synchronized(lock) { result != null }

        /**
         * Runs `start` (the App's start) unless the run has ended. The check
         * is under the lock that ends the run, so one that ended (its
         * timeout included) never starts its App. An end that comes while
         * `start` runs, on any thread or from `start` itself, is delivered
         * when `start` returns: no one hears the run ended while its App is
         * starting. The lock is not held while `start` runs.
         */
        fun runApp(start: () -> Unit): Boolean {
            synchronized(lock) {
                if (result != null) return false
                starting = true
                ranAt = nanos()
            }
            try {
                start()
            } finally {
                val later = synchronized(lock) {
                    starting = false
                    deferred.also { deferred = null }
                }
                later?.invoke()
            }
            return true
        }

        fun timer(cancel: () -> Unit) {
            val finished = synchronized(lock) { (result != null).also { if (!it) cancelTimer = cancel } }
            if (finished) cancel()
        }

        /** The engine is running; one whose run already ended (it can answer while starting) stops now. */
        fun started(started: HeadlessEngine) {
            synchronized(lock) {
                if (result == null) {
                    engine = started
                    return
                }
                if (stopped) return
                stopped = true
                // Handed over while the App starts: stopped once the start
                // returns, with the end it holds back.
                if (starting) {
                    val end = deferred
                    deferred = {
                        stop(started)
                        end?.invoke()
                    }
                    return
                }
            }
            stop(started)
        }

        fun timedOut(deliver: Executor) {
            val ran = synchronized(lock) { ranAt }?.let { (nanos() - it) / 1_000_000 } ?: 0
            finish(HeadlessOutcome.TimedOut(ran, accepted), deliver)
        }

        /**
         * Ends the run with `next` unless it has ended. The result is
         * recorded at once; the engine's stop and `done` run on `deliver`
         * when given, else on this thread (after the App's start returns,
         * if it is starting).
         */
        fun finish(next: HeadlessOutcome, deliver: Executor? = null) {
            val end: () -> Unit
            synchronized(lock) {
                if (result != null) return
                result = next
                val engine = this.engine?.takeIf { !stopped }
                if (engine != null) stopped = true
                val cancel = cancelTimer
                cancelTimer = null
                end = {
                    cancel?.invoke()
                    engine?.let(::stop)
                    done(next)
                }
                if (starting) {
                    deferred = end
                    return
                }
            }
            if (deliver != null) deliver.execute(end) else end()
        }

        private fun stop(engine: HeadlessEngine) {
            try {
                engine.stop()
            } catch (_: Exception) {
                // Stopping is best effort: the run has its result.
            }
        }
    }
}
