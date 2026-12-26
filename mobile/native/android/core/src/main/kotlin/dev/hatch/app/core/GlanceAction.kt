package dev.hatch.app.core

import java.util.UUID
import java.util.concurrent.Executor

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
        get() = doneCall(source.capability)

    /** What the engine adds to `host.params` for this tap. */
    fun engineParams(requestId: String): Map<String, Any> =
        mapOf("surface" to SURFACE, "glanceAction" to payload(requestId))

    /** The tap as the App reads it, in its engine's `host.params` or from [EVENT]. */
    fun payload(requestId: String): Map<String, Any> = mapOf("requestId" to requestId, "actionId" to actionId, "source" to source.toParams())

    companion object {
        /** `host.params.surface` of an engine started for a tap. */
        const val SURFACE = "glance-action"

        /** The event that brings a tap to an App that is open. */
        const val EVENT = "hatch.glance-action"

        /** The method of each glance capability that answers a tap. */
        const val DONE = "actionDone"

        fun doneCall(capability: String) = "${HostBridge.NATIVE_PREFIX}$capability.$DONE"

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

/** How a tap ended. */
sealed class GlanceActionResult {
    /** The App answered `ok: true`. */
    object Ok : GlanceActionResult()

    /** The App answered `ok: false` (`action_failed`), or its engine could not start or failed. */
    data class Failed(val code: String, val message: String) : GlanceActionResult()

    /** The App did not answer in time. */
    object TimedOut : GlanceActionResult()

    companion object {
        /** The App's own answer to [request]. */
        fun answered(request: GlanceActionRequest, ok: Boolean): GlanceActionResult =
            if (ok) Ok else Failed(GlanceActionDispatcher.ACTION_FAILED, "The App could not do ${request.actionId}.")
    }
}

/**
 * Runs glance taps, each in an engine of its own ([HeadlessRuns]) until its
 * App answers with `actionDone`, it fails, or the timeout passes.
 */
class GlanceActionDispatcher(
    launcher: HeadlessEngineLauncher,
    scheduler: TimeoutScheduler = TimeoutScheduler.DEFAULT,
    private val timeoutMillis: Long = TIMEOUT_MILLIS,
    requestIds: () -> String = { UUID.randomUUID().toString() },
    timeoutDelivery: Executor = HeadlessRuns.TIMEOUT_DELIVERY,
) {
    companion object {
        /** How long an App has to answer a tap, from the tap. */
        const val TIMEOUT_MILLIS = 25_000L

        /** `ok: false` from the App. */
        const val ACTION_FAILED = "action_failed"

        /** The tap was given up (its caller stopped waiting). */
        const val CANCELLED = HeadlessRuns.CANCELLED

        /** The device was locked when the App was to start. */
        const val DEVICE_LOCKED = "device_locked"
    }

    private val runs = HeadlessRuns(launcher, scheduler, requestIds, timeoutDelivery)

    /** Runs `request`; `done` hears how it ended, once: see [HeadlessRuns.dispatch]. */
    fun dispatch(
        request: GlanceActionRequest,
        ready: (giveUp: () -> Unit) -> Unit = {},
        done: (GlanceActionResult) -> Unit,
    ): () -> Unit =
        runs.dispatch(HeadlessRun(request.appId, request.source.capability, request.doneCall, request::engineParams), timeoutMillis, ready) { outcome ->
            done(
                when (outcome) {
                    is HeadlessOutcome.Answered -> GlanceActionResult.answered(request, outcome.ok)
                    is HeadlessOutcome.Failed -> GlanceActionResult.Failed(outcome.code, outcome.message)
                    is HeadlessOutcome.TimedOut -> GlanceActionResult.TimedOut
                }
            )
        }
}
