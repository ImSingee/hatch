package dev.hatch.shell

import dev.hatch.app.core.HealthType
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** The system's permissions for health data, on the main thread. */
interface HealthSystem {
    fun isAllowed(permission: String): Boolean

    /** Whether the user refused it once: the system asks about it once more. */
    fun isRefusedOnce(permission: String): Boolean

    /** Shows the system's sheet, which names all of [permissions]; returns when it is gone. */
    suspend fun ask(permissions: List<String>)

    /** Shows the system's settings; returns when the user left them. */
    suspend fun openSettings()
}

/** What [HealthQuestions] keeps on the device. */
interface HealthAnswers {
    /** The permissions the user once allowed or refused. */
    var answered: Set<String>

    /** When any was allowed first, in Unix milliseconds. */
    var firstAllowed: Long?
}

/**
 * What the device's user lets Hatch do with their health data
 * (`docs/health.md`, "Android"), and when the system asks them: once for the
 * whole client, not per App. On the main thread.
 *
 * The system does not tell never asked from refused for good. So this keeps
 * which permissions were once allowed or refused.
 */
class HealthQuestions(
    private val system: HealthSystem,
    private val kept: HealthAnswers,
    /** Those of every type there is. */
    private val all: List<String>,
    /** The one to read what is older than 30 days; null where the system has none. */
    private val history: String?,
    private val now: () -> Long = System::currentTimeMillis,
) {
    /** One sheet at a time, whichever App has it shown. */
    private val sheet = Mutex()

    /** Whether the system's sheet still asks about it. It closes at once for one refused for good, whatever else it was to ask. */
    private fun asks(permission: String) = !system.isAllowed(permission) && (permission !in kept.answered || system.isRefusedOnce(permission))

    private fun learn(permissions: List<String>) {
        val new = permissions.filter { it !in kept.answered && (system.isAllowed(it) || system.isRefusedOnce(it)) }
        if (new.isNotEmpty()) kept.answered += new
    }

    /**
     * Learns what the user changed in the system's settings. The system counts
     * the 30 days anew once all permissions were taken back, also when some
     * were given again before anybody looked: [ended], when Hatch last ended
     * for a permission taken back, may have been that.
     */
    fun look(ended: Long? = null) {
        learn(all.filter(system::isAllowed))
        val first = kept.firstAllowed
        when {
            all.none(system::isAllowed) -> if (first != null) kept.firstAllowed = null
            first == null || (ended != null && ended > first) -> kept.firstAllowed = now()
        }
    }

    fun states(types: List<HealthType>, permission: (HealthType) -> String): Map<HealthType, HealthAccess.State> {
        look()
        learn(types.map(permission))
        return types.associateWith {
            when {
                system.isAllowed(permission(it)) -> HealthAccess.State.ALLOWED
                permission(it) in kept.answered -> HealthAccess.State.REFUSED
                else -> HealthAccess.State.NOT_ASKED
            }
        }
    }

    /**
     * Where reading starts without the permission for the whole history: 30
     * days before the first one. The system does not say when that was, so it
     * is when this saw it first.
     */
    val readableFrom: Long?
        get() = kept.firstAllowed?.takeUnless { history != null && system.isAllowed(history) }?.let { it - HISTORY_MILLIS }

    /** Asks about those the user did not allow; returns when they are done. */
    suspend fun ask(permissions: List<String>, reads: Boolean) =
        sheet.withLock {
            // Another App's question may have been about them, too.
            val open = permissions.filterNot(system::isAllowed)
            if (open.isEmpty()) return@withLock
            val past = listOfNotNull(history.takeIf { reads })
            learn(open + past)
            val asked = open.filter(::asks)
            if (asked.isEmpty()) system.openSettings() else system.ask(asked + past.filter(::asks))
            learn(open + past)
            look()
        }

    companion object {
        internal const val HISTORY_MILLIS = 30 * 24 * 60 * 60_000L
    }
}
