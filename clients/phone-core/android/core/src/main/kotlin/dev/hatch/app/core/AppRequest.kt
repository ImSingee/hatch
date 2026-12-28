package dev.hatch.app.core

/** What an App answered a request with: the arguments of its `actionDone`. */
class AppAnswer(
    /** Whether it said `ok: true`. */
    val ok: Boolean,
    /** All of it, as decoded JSON. */
    val fields: Map<*, *> = emptyMap<String, Any?>(),
)

/**
 * Something the user has an App do without opening it: a glance button's tap
 * (`docs/glance.md`, "Taps") or one of its actions (`docs/app-actions.md`,
 * "A run"). An App that is open gets it as the event [event]; for any other
 * an engine with no window starts, with [surface] and, under [param], the
 * same payload in its `host.params`.
 */
class AppRequest(
    val appId: String,
    /** The native capability the App must hold, whose `actionDone` answers. */
    val capability: String,
    val surface: String,
    val param: String,
    val event: String,
    /** Whether an answer has to say `ok`; otherwise one that does not is a failed one. */
    val strict: Boolean = true,
    /** The request as the App reads it. */
    val payload: (requestId: String) -> Map<String, Any>,
) {
    val run: HeadlessRun
        get() = HeadlessRun(appId, capability, doneCall(capability), { mapOf("surface" to surface, param to payload(it)) }, strict = strict)

    companion object {
        /** The method of each such capability that answers a request. */
        const val DONE = "actionDone"

        fun doneCall(capability: String) = "${HostBridge.NATIVE_PREFIX}$capability.$DONE"
    }
}

/** How a request ended. */
sealed class AppRequestOutcome {
    /** [open]: in the engine of the App the user has open. */
    class Answered(val answer: AppAnswer, val open: Boolean) : AppRequestOutcome()

    /** The App did not run, failed or was given up. [cause]: what kept it from running, where something said so. */
    class Failed(val code: String, val message: String, val cause: Exception? = null) : AppRequestOutcome()

    /** The App did not answer in time. */
    object TimedOut : AppRequestOutcome()

    companion object {
        /** A run in an engine of its own; [refused] is what kept the App from starting. */
        fun of(outcome: HeadlessOutcome, refused: Exception? = null): AppRequestOutcome =
            when (outcome) {
                is HeadlessOutcome.Answered -> Answered(AppAnswer(outcome.ok, outcome.fields), open = false)
                is HeadlessOutcome.Failed -> Failed(outcome.code, outcome.message, refused)
                is HeadlessOutcome.TimedOut -> TimedOut
            }
    }
}
