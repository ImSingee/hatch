package dev.hatch.shell

/**
 * Asks once for the permission to show notifications: when there is a Live
 * Activity to show and the app's screen is in front. It counts as asked
 * once the user answered (or closed) the question; one the system dropped
 * with the screen under it is asked again. On one thread.
 */
class NotificationAsk(private val device: Device) {
    interface Device {
        /** Whether there is nothing to ask: granted already, or no such permission here. */
        val settled: Boolean

        /** Kept on the device: the user's answer, or the system settings, decide from then on. */
        var asked: Boolean

        /** Asks over the app's screen, to be [answered]. False, with nothing asked, when no screen is in front. */
        fun ask(): Boolean
    }

    private val unshown = mutableSetOf<Pair<String, String>>()
    private var asking = false

    /** [origin]'s activity could not be shown for want of the permission. */
    fun missed(origin: String, activityId: String) {
        unshown += origin to activityId
        ask()
    }

    /** That activity is shown, or over. */
    fun settled(origin: String, activityId: String) {
        unshown -= origin to activityId
    }

    /** The app's screen came to the front. */
    fun inFront() = ask()

    /** The question is gone: answered, or ([seen] false) dropped before the user did. */
    fun answered(seen: Boolean) {
        asking = false
        if (seen) device.asked = true
    }

    private fun ask() {
        if (asking || unshown.isEmpty() || device.settled || device.asked) return
        // Before the call: over another question the system answers this one within it.
        asking = true
        if (!device.ask()) asking = false
    }
}
