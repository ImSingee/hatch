package dev.hatch.shell

/**
 * What the host hands a signed-in engine from outside the UI: a link the
 * user opened (`link.open`, 1.6) or a push they opened (`push.opened`, 1.3).
 */
sealed class HostOpen {
    /** The event that carries it. */
    abstract val event: HostEvent
    abstract val data: Map<String, Any?>

    /** The capability the engine must have been given for it. */
    abstract val capability: Capability

    data class Link(val path: String) : HostOpen() {
        override val event = HostEvent.LinkOpen
        override val data: Map<String, Any?>
            get() = mapOf("path" to path)
        override val capability = Capability.Links
    }

    data class Push(val notificationId: String) : HostOpen() {
        override val event = HostEvent.PushOpened
        override val data: Map<String, Any?>
            get() = mapOf("notificationId" to notificationId)
        override val capability = Capability.Push
    }
}

/** Where an open goes, given the instance the app shows. */
sealed class OpenPlan {
    /** To that instance's engine, which shows it already. */
    data class Deliver(val origin: String) : OpenPlan()

    /** Nothing signed in is shown: kept for the next signed-in engine. */
    data object Hold : OpenPlan()

    /** To another instance this device is signed in to: its engine starts first, after the user agreed when [confirm]. */
    data class SwitchTo(val origin: String, val confirm: Boolean) : OpenPlan()

    /** To an instance this device holds no session for: nothing opens. */
    data class Unavailable(val origin: String) : OpenPlan()

    companion object {
        /**
         * [instance] is the one the open names (null: the one shown). A link
         * from outside asks before it leaves the instance shown; a push from
         * the instance that sent it ([trusted]) does not.
         */
        fun of(instance: String?, trusted: Boolean, shown: String?, signedIn: (String) -> Boolean): OpenPlan =
            when {
                instance == null -> shown?.let(::Deliver) ?: Hold
                instance == shown -> Deliver(instance)
                !signedIn(instance) -> Unavailable(instance)
                else -> SwitchTo(instance, confirm = !trusted)
            }
    }
}

/**
 * The one open waiting for a signed-in engine to listen: sent once that
 * engine said `hello` (NSH keeps an event until the UI listens for it), so
 * an engine replaced before it ran (a staged package refused, a switch)
 * leaves it for the next one. A newer open replaces it; one older than
 * [LIFETIME_MILLIS] is dropped. On the main thread.
 */
class PendingOpens(private val now: () -> Long) {
    private class Pending(val instance: String?, val open: HostOpen, val at: Long)

    private var pending: Pending? = null

    /** Keeps [open] for [instance]'s engine (null: the next signed-in one). */
    fun put(open: HostOpen, instance: String?) {
        pending = Pending(instance, open, now())
    }

    /** The open for an engine of [origin] that just said `hello`, taken. */
    fun take(origin: String): HostOpen? {
        val pending = pending ?: return null
        if (now() - pending.at > LIFETIME_MILLIS) {
            this.pending = null
            return null
        }
        if (pending.instance != null && pending.instance != origin) return null
        this.pending = null
        return pending.open
    }

    /** Drops what waits for [origin] (its session ended, or the user declined to switch to it). */
    fun drop(origin: String?) {
        if (pending?.instance == origin) pending = null
    }

    companion object {
        const val LIFETIME_MILLIS = 300_000L
    }
}
