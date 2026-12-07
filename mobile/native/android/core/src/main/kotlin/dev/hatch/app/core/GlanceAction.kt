package dev.hatch.app.core

import java.util.UUID
import java.util.concurrent.Executor
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit

/**
 * A tap on a glance button runs the App on the device without opening it
 * (`docs/glance.md`, "Taps"): the shell starts a fresh engine for the App
 * with no window, tells it about the tap in `host.params`, and stops it when
 * the App answers with `hatch.native.<capability>.actionDone` or after 25 s.
 * This is the host-independent part: the request, the engine's params and
 * grant, and the wait. Each runtime supplies the engine
 * ([HeadlessEngineLauncher]).
 */
sealed class GlanceActionSource {
    /** `source.kind` in the App's params. */
    abstract val kind: String

    /** The widget's or the activity's id. */
    abstract val id: String

    /** The native capability whose `actionDone` answers a tap from here. */
    abstract val capability: String

    /** `source` as the App reads it. */
    abstract fun toParams(): Map<String, Any>

    /** A widget the App named (`widgets.update(id, ...)`). */
    data class Widget(val widgetId: String) : GlanceActionSource() {
        override val kind: String
            get() = KIND_WIDGET

        override val id: String
            get() = widgetId

        override val capability: String
            get() = "widget"

        override fun toParams(): Map<String, Any> = mapOf("kind" to kind, "widgetId" to widgetId)
    }

    /** A Live Activity, by the platform's id. */
    data class Activity(val activityId: String) : GlanceActionSource() {
        override val kind: String
            get() = KIND_ACTIVITY

        override val id: String
            get() = activityId

        override val capability: String
            get() = "live-activity"

        override fun toParams(): Map<String, Any> = mapOf("kind" to kind, "activityId" to activityId)
    }

    companion object {
        const val KIND_WIDGET = "widget"
        const val KIND_ACTIVITY = "activity"

        private val WIDGET_ID = Regex("^[a-z][a-z0-9-]{0,39}$")

        /** The source of `kind` with `id`; null for an unknown kind or an id that is not one. */
        fun of(kind: String, id: String): GlanceActionSource? =
            when (kind) {
                KIND_WIDGET -> if (WIDGET_ID.matches(id)) Widget(id) else null
                // The platform's ids are like App ids.
                KIND_ACTIVITY -> if (AppScope.isAppId(id)) Activity(id) else null
                else -> null
            }
    }
}

/** A tap on the button with `actionId`, in `appId`'s glance at `source`. */
data class GlanceActionRequest(val appId: String, val actionId: String, val source: GlanceActionSource) {
    /** The host call the App answers with: `hatch.native.<capability>.actionDone`. */
    val doneCall: String
        get() = "${HostBridge.NATIVE_PREFIX}${source.capability}.actionDone"

    /** What the engine adds to `host.params` for this tap. */
    fun engineParams(requestId: String): Map<String, Any> =
        mapOf(
            "surface" to SURFACE,
            "glanceAction" to mapOf("requestId" to requestId, "actionId" to actionId, "source" to source.toParams()),
        )

    companion object {
        /** `host.params.surface` of an engine started for a tap. */
        const val SURFACE = "glance-action"

        private val ACTION_ID = Regex("^[a-z][a-z0-9._-]{0,63}$")

        /**
         * A request from a button's parameters; null when any is not what a
         * glance carries (an App id, an action id, a known source).
         */
        fun of(appId: String, actionId: String, sourceKind: String, sourceId: String): GlanceActionRequest? {
            if (!AppScope.isAppId(appId) || !ACTION_ID.matches(actionId)) return null
            val source = GlanceActionSource.of(sourceKind, sourceId) ?: return null
            return GlanceActionRequest(appId, actionId, source)
        }
    }
}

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
        get() = "{\"host\":[" + (HostCalls.names + handlers.keys.sorted()).joinToString(",") { "\"$it\"" } + "]}"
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

/**
 * This launcher, but an App starts only while the device is unlocked.
 * `locked` is read again just before the App starts: a tap that began on an
 * unlocked device can wait for its package while the device locks. A tap
 * whose App would start on a locked device fails as
 * [GlanceActionDispatcher.DEVICE_LOCKED] instead.
 */
fun HeadlessEngineLauncher.whileUnlocked(locked: () -> Boolean): HeadlessEngineLauncher =
    HeadlessEngineLauncher { spec, runApp, failed ->
        start(
            spec,
            { app ->
                if (locked()) {
                    failed(GlanceActionDispatcher.DEVICE_LOCKED, "The device is locked.")
                    false
                } else {
                    runApp(app)
                }
            },
            failed,
        )
    }

/** Runs a task after a delay; the returned function cancels it. */
fun interface TimeoutScheduler {
    fun schedule(delayMillis: Long, task: Runnable): () -> Unit

    companion object {
        private val executor by lazy {
            ScheduledThreadPoolExecutor(1) { Thread(it, "hatch-glance-timeout").apply { isDaemon = true } }.apply {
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

/** How a tap ended. */
sealed class GlanceActionResult {
    /** The App answered `ok: true`. */
    object Ok : GlanceActionResult()

    /** The App answered `ok: false` (`action_failed`), or its engine could not start or failed. */
    data class Failed(val code: String, val message: String) : GlanceActionResult()

    /** The App did not answer in time. */
    object TimedOut : GlanceActionResult()
}

/**
 * Runs glance taps: starts a headless engine per tap with the tap's params
 * and its `actionDone` handler, and ends when the App answers for this tap
 * (another request id is refused and ignored), the engine fails, or the
 * timeout passes; then stops the engine. Every tap ends exactly once, and its
 * engine is stopped exactly once.
 */
class GlanceActionDispatcher(
    private val launcher: HeadlessEngineLauncher,
    private val scheduler: TimeoutScheduler = TimeoutScheduler.DEFAULT,
    private val timeoutMillis: Long = TIMEOUT_MILLIS,
    private val requestIds: () -> String = { UUID.randomUUID().toString() },
    /**
     * Where a timed-out tap's engine is stopped and its `done` told. The
     * scheduler's thread only records the timeout, so a slow `done` never
     * holds up another tap's timeout.
     */
    private val timeoutDelivery: Executor = TIMEOUT_DELIVERY,
) {
    companion object {
        /** How long an App has to answer a tap, from the tap. */
        const val TIMEOUT_MILLIS = 25_000L

        /** `ok: false` from the App. */
        const val ACTION_FAILED = "action_failed"

        /** The tap was given up (its caller stopped waiting). */
        const val CANCELLED = "cancelled"

        /** The device was locked when the App was to start. */
        const val DEVICE_LOCKED = "device_locked"

        private val TIMEOUT_DELIVERY: Executor by lazy {
            Executors.newCachedThreadPool { Thread(it, "hatch-glance-timed-out").apply { isDaemon = true } }
        }
    }

    /**
     * Runs `request`; `done` hears how it ended, once: on whichever thread
     * ended it, or for a timeout on [timeoutDelivery]. The returned function
     * gives the tap up (it ends as [CANCELLED], and its App does not start
     * if it has not yet); after the tap ended it does nothing. `ready` gets
     * the same function before the engine starts, so a caller can give the
     * tap up while the launcher is still starting it; a tap given up in
     * `ready` starts nothing.
     */
    fun dispatch(
        request: GlanceActionRequest,
        ready: (giveUp: () -> Unit) -> Unit = {},
        done: (GlanceActionResult) -> Unit,
    ): () -> Unit {
        val requestId = requestIds()
        val attempt = Attempt(done)
        val giveUp = { attempt.finish(GlanceActionResult.Failed(CANCELLED, "The tap was given up.")) }
        ready(giveUp)
        if (attempt.ended) return giveUp
        val doneCall = request.doneCall
        val handler = HostCallHandler { args ->
            val input = args as? Map<*, *>
            val ok = input?.get("ok")
            when {
                input?.get("requestId") !is String || ok !is Boolean ->
                    HostBridge.refuse("invalid_argument", "$doneCall needs { requestId, ok }.")
                // Another request's answer (a stale engine's) changes nothing here.
                input["requestId"] != requestId -> HostBridge.refuse("not_found", "No glance action ${input["requestId"]} is waiting.")
                else -> {
                    attempt.finish(
                        if (ok) GlanceActionResult.Ok
                        else GlanceActionResult.Failed(ACTION_FAILED, "The App could not do ${request.actionId}.")
                    )
                    mapOf("ok" to true)
                }
            }
        }
        val deadlineNanos = System.nanoTime() + timeoutMillis * 1_000_000
        attempt.timer(scheduler.schedule(timeoutMillis) { attempt.finish(GlanceActionResult.TimedOut, timeoutDelivery) })
        val spec =
            HeadlessEngineSpec(
                appId = request.appId,
                params = request.engineParams(requestId),
                capability = request.source.capability,
                handlers = mapOf(doneCall to handler),
                deadlineNanos = deadlineNanos,
            )
        val engine =
            try {
                launcher.start(spec, attempt::runApp) { code, message ->
                    attempt.finish(GlanceActionResult.Failed(code, message))
                }
            } catch (error: Exception) {
                // The platform's code (`unauthenticated` without a session, a
                // public code such as `APP_ARCHIVED`) says why; anything else
                // is `unavailable`.
                val code = (error as? PlatformException)?.let { it.publicCode ?: it.code } ?: "unavailable"
                attempt.finish(GlanceActionResult.Failed(code, error.message ?: error.toString()))
                return giveUp
            }
        attempt.started(engine)
        return giveUp
    }

    /** One tap: its result, its engine and its timer, under one lock. */
    private class Attempt(private val done: (GlanceActionResult) -> Unit) {
        private val lock = Any()
        private var result: GlanceActionResult? = null
        private var engine: HeadlessEngine? = null
        private var stopped = false
        private var cancelTimer: (() -> Unit)? = null

        /** True while the App's start runs; an end meanwhile waits in [deferred]. */
        private var starting = false
        private var deferred: (() -> Unit)? = null

        val ended: Boolean
            get() = synchronized(lock) { result != null }

        /**
         * Runs `start` (the App's start) unless the tap has ended. The check
         * is under the lock that ends the tap, so a tap that ended (its
         * timeout included) never starts its App. An end that comes while
         * `start` runs, on any thread or from `start` itself, is delivered
         * when `start` returns: no one hears the tap ended while its App is
         * starting. The lock is not held while `start` runs.
         */
        fun runApp(start: () -> Unit): Boolean {
            synchronized(lock) {
                if (result != null) return false
                starting = true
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

        /** The engine is running; one whose tap already ended (it can answer while starting) stops now. */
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

        /**
         * Ends the tap with `next` unless it has ended. The result is
         * recorded at once; the engine's stop and `done` run on `deliver`
         * when given, else on this thread (after the App's start returns,
         * if it is starting).
         */
        fun finish(next: GlanceActionResult, deliver: Executor? = null) {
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
                // Stopping is best effort: the tap has its result.
            }
        }
    }
}
