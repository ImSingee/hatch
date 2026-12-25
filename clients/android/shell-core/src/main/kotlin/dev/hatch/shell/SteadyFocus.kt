package dev.hatch.shell

/**
 * Whether a question to the user may be answered: only once it had the focus
 * for [HOLD_MILLIS] without a break, counted anew each time it was covered.
 * Whoever makes the question appear, or covers and uncovers it, could
 * otherwise have a tap meant for something else answer it
 * (`docs/app-native-runtime.md`, "Device consent").
 */
class SteadyFocus(private val now: () -> Long) {
    private var since: Long? = null

    /** The window got the focus, or lost it. */
    fun changed(focused: Boolean) {
        since = if (focused) since ?: now() else null
    }

    val steady: Boolean
        get() = since?.let { now() - it >= HOLD_MILLIS } == true

    companion object {
        const val HOLD_MILLIS = 1_000L
    }
}
