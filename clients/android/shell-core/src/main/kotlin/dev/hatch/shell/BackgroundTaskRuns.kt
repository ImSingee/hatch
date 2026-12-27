package dev.hatch.shell

import dev.hatch.app.core.BackgroundSchedule
import dev.hatch.app.core.BackgroundTasks
import dev.hatch.app.core.HeadlessOutcome
import dev.hatch.app.core.HeadlessRun
import dev.hatch.app.core.HeadlessRuns
import dev.hatch.app.core.PlatformException
import java.util.UUID
import kotlin.coroutines.resume
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull

/** One run of an App's background task. */
data class BackgroundTaskRequest(
    val appId: String,
    val name: String,
    /** When the run ends at the latest, in Unix milliseconds; [limitMillis] from its start. */
    val deadline: Long,
    val limitMillis: Long,
)

/** What came of a run (`docs/background-tasks.md`, "What a run came to"). */
enum class BackgroundTaskResult {
    DONE,
    FAILED,
    TIMED_OUT,

    /** Nothing the App did. */
    SKIPPED,

    /** Skipped because its instance did not answer, or not to this session: so would its other Apps' tasks be. */
    UNREACHABLE,

    /** The App has no such task any more, or may not run one. */
    GONE;

    companion object {
        /** A run in an engine of its own; [refused] is what kept the App from starting. */
        fun of(outcome: HeadlessOutcome, refused: Exception?): BackgroundTaskResult =
            when (outcome) {
                is HeadlessOutcome.Answered -> if (outcome.ok) DONE else FAILED
                is HeadlessOutcome.Failed ->
                    when {
                        refused != null -> refused(refused)
                        outcome.code == HeadlessRuns.APP_ERROR -> FAILED
                        // Any other code is the shell's: the engine was ended from outside.
                        else -> SKIPPED
                    }
                is HeadlessOutcome.TimedOut -> timedOut(outcome.ranMillis, outcome.accepted)
            }

        /**
         * An App that had the least time a run is worth and did not answer.
         * One that never took the request does not know it: it registers no
         * tasks any more.
         */
        fun timedOut(ranMillis: Long, accepted: Boolean): BackgroundTaskResult =
            if (ranMillis < BackgroundSchedule.LEAST_TIME) SKIPPED else if (accepted) TIMED_OUT else GONE

        /** What an answer or its absence says of the App. */
        fun refused(error: Exception): BackgroundTaskResult =
            when (error) {
                is PlatformException ->
                    when {
                        // A proxy's answer is no word on the App.
                        error.guessed -> UNREACHABLE
                        error.publicCode == "APP_ARCHIVED" || error.code in setOf("not_found", "permission_denied", "invalid_argument") -> GONE
                        else -> UNREACHABLE
                    }
                is AppOpenFailure ->
                    when {
                        // Only another deployment brings its package back.
                        error.publicCode in setOf("APP_PACKAGE_UNAVAILABLE", "APP_NOT_NATIVE", "APP_NOT_DEPLOYED") -> GONE
                        error.code in setOf(AppOpenFailure.UNTRUSTED_PACKAGE, AppOpenFailure.NOT_DEPLOYED, AppOpenFailure.UNSUPPORTED_RUNTIME) -> GONE
                        // It needs a newer Hatch: tried again, ever more rarely.
                        error.code == AppOpenFailure.INCOMPATIBLE_PACKAGE -> FAILED
                        else -> SKIPPED
                    }
                else -> UNREACHABLE
            }
    }
}

/** The run of [request] in an engine of the App's own. */
fun BackgroundTaskRequest.headless(): HeadlessRun =
    HeadlessRun(
        appId,
        BackgroundTasks.CAPABILITY,
        BackgroundTasks.hostCall(BackgroundTasks.DONE),
        { id -> mapOf("surface" to BackgroundTasks.SURFACE, "backgroundTask" to BackgroundTasks.request(id, name, deadline)) },
        BackgroundTasks.hostCall(BackgroundTasks.STARTED),
    )

/** Runs [run] and waits for how it ended; cancelling the wait gives the run up. */
suspend fun HeadlessRuns.await(run: HeadlessRun, timeoutMillis: Long): HeadlessOutcome =
    suspendCancellableCoroutine { continuation ->
        dispatch(run, timeoutMillis, ready = { giveUp -> continuation.invokeOnCancellation { giveUp() } }) { outcome ->
            if (continuation.isActive) continuation.resume(outcome)
        }
    }

/** A call of an App that is open. */
object OpenAppCall {
    private val ACTS = setOf("hatch.rpc", "hatch.files.upload")

    /**
     * Whether call [name] may have changed what the App's widgets and Live
     * Activities show, going by its [answer]. Not one its session is refused
     * for: it changed nothing, and in a background task the read of them that
     * follows would end the session, which a task never does.
     */
    fun mayHaveActed(name: String, answer: Map<String, Any?>): Boolean = name in ACTS && answer["code"] != "unauthenticated" && answer["status"] != 401
}

/**
 * The background task an open App runs in its own engine: the request goes
 * to it as an event, and it answers with `started` and `done`, which come on
 * any thread.
 */
class OpenAppTask {
    private class Waiting {
        val id = UUID.randomUUID().toString()

        /** Decided once: the App took the request, or this gave it up before. */
        val accepted = CompletableDeferred<Boolean>()
        val result = CompletableDeferred<BackgroundTaskResult>()
    }

    @Volatile private var waiting: Waiting? = null

    /** Whether the App runs a task now. */
    val running: Boolean
        get() = waiting != null

    /** Hands [request] to the App with [send] and waits for its end. On one thread. */
    suspend fun run(request: BackgroundTaskRequest, send: (Map<String, Any>) -> Unit): BackgroundTaskResult {
        if (running) return BackgroundTaskResult.SKIPPED
        val run = Waiting()
        waiting = run
        try {
            send(BackgroundTasks.request(run.id, request.name, request.deadline))
            return withTimeoutOrNull(request.limitMillis) {
                withTimeoutOrNull(ACCEPT_MILLIS) { run.accepted.await() }
                if (run.accepted.complete(false)) BackgroundTaskResult.SKIPPED else run.result.await()
            } ?: BackgroundTaskResult.timedOut(request.limitMillis, accepted = true)
        } finally {
            waiting = null
        }
    }

    /** The App takes the request; false for one that was given up, which it must not run. */
    fun started(requestId: String): Boolean = waiting?.takeIf { it.id == requestId }?.accepted?.complete(true) == true

    fun done(requestId: String, ok: Boolean): Boolean =
        finish(waiting?.takeIf { it.id == requestId }, if (ok) BackgroundTaskResult.DONE else BackgroundTaskResult.FAILED)

    /** The App's session ends. */
    fun end() {
        finish(waiting, BackgroundTaskResult.SKIPPED)
    }

    private fun finish(run: Waiting?, result: BackgroundTaskResult): Boolean {
        if (run?.result?.complete(result) != true) return false
        run.accepted.complete(false)
        return true
    }

    companion object {
        /** How long an open App has to say it took a request. One the system does not let run says nothing. */
        const val ACCEPT_MILLIS = 2_000L
    }
}
