package dev.hatch.shell

import dev.hatch.app.core.AppAction
import java.time.ZoneId
import java.time.ZonedDateTime
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * One press on an action's shortcut: what the user is asked, and what came
 * of it. It goes on when nobody watches; the user is told of its end then
 * ([Host.left]). On one thread.
 */
class ActionPress(
    private val id: ActionId,
    private val center: AppActionCenter,
    private val scope: CoroutineScope,
    private val host: Host,
    private val now: () -> Long = System::currentTimeMillis,
) {
    /** The app's words, and what it does for a run. */
    interface Host {
        fun words(failure: AppActionException): String

        /** Said where the App has no words of its own. */
        fun done(title: String): String

        /** Nothing ran: the action needs an answer, and nobody was there for the question. */
        fun unanswered(title: String): String

        /** A run has begun: the process is kept for it. */
        fun began(run: Job)

        /** A run ended that nobody watched. */
        suspend fun left(end: ActionEnd)
    }

    sealed class State {
        abstract val app: String?
        abstract val title: String?

        /** [title]: the action's, where this device knows it. */
        class Running(override val app: String?, override val title: String?) : State()

        class Asking(override val app: String, val action: AppAction, val inputs: List<AppAction.Input>, val account: String) : State() {
            override val title: String
                get() = action.title
        }

        class Ended(override val app: String?, override val title: String?, val text: String, val failed: Boolean) : State() {
            /** How long it is shown, longer for each letter of it; null for a failure, which stays until the user has read it. */
            val shownMillis: Int?
                get() = if (failed) null else SHOWN_MILLIS + text.length * READ_MILLIS
        }
    }

    private val mutableState = MutableStateFlow<State>(State.Running(null, null))
    val state: StateFlow<State> = mutableState.asStateFlow()

    /** What the user entered so far. */
    var fields = AppAction.Fields()

    /** Whether a screen shows [state]. */
    var watched = true

    private var begun = false

    /** Runs the action with [fields], as far as the user's next answer. Nothing where it runs already, or is over. */
    fun run() {
        val asked = mutableState.value as? State.Asking
        if (asked == null && begun) return
        begun = true
        // Here and not in the run, which starts later: a second press on Run may come before.
        mutableState.value = State.Running(asked?.app, asked?.action?.title)
        val account = asked?.account ?: center.account(id.origin)?.user
        host.began(scope.launch { run(asked, account) })
    }

    private suspend fun run(asked: State.Asking?, account: String?) {
        val known = asked?.let { it.app to it.action.title } ?: center.shortcuts().find(id)?.let { it.app to it.title }
        if (asked == null) mutableState.value = State.Running(known?.first, known?.second)
        val state =
            try {
                when (val run = center.run(id, if (asked == null) AppAction.Fields() else fields, account)) {
                    is ActionRun.Ask ->
                        if (watched) State.Asking(run.app, run.action, run.inputs, run.account)
                        else State.Ended(run.app, run.action.title, host.unanswered(run.action.title), failed = true)
                    is ActionRun.Done -> State.Ended(run.app, run.action.title, run.say?.takeIf { it.isNotBlank() } ?: host.done(run.action.title), failed = false)
                }
            } catch (error: AppActionException) {
                State.Ended(known?.first ?: error.app, known?.second, host.words(error), failed = true)
            }
        mutableState.value = state
        // Not for the next account's eyes, once this one signed out.
        if (watched || state !is State.Ended || account != null && !center.isKept(DeviceAccount(id.origin, account))) return
        host.left(ActionEnd(id.origin, account, state.title, state.app, state.text, now()))
    }

    companion object {
        private const val SHOWN_MILLIS = 4_000
        private const val READ_MILLIS = 50

        /** The moment of [stamp], a date the user entered, in [zone]: a stamp has an offset alone, and that of another day may differ. */
        fun moment(stamp: String?, zone: ZoneId): ZonedDateTime? = stamp?.let { runCatching { ZonedDateTime.parse(it).withZoneSameInstant(zone) }.getOrNull() }
    }
}
