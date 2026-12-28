package dev.hatch.app.core

/**
 * The native capability `fullscreen` (`docs/app-native-runtime.md`, "Full
 * screen"): when one run of an App may enter. Only just after the user
 * touched it, and never on a touch from before its full screen last ended:
 * else an App could go back in each time and hold the user there. While a
 * screen reader runs, whose presses the shell does not see, only that pause
 * holds. [now] is a clock in milliseconds that never goes back. One thread.
 */
class FullscreenRule(private val now: () -> Long) {
    private var touched: Long? = null
    private var left: Long? = null

    /** The user touched the App, or pressed a key in it. */
    fun touched() {
        touched = now()
    }

    /** Its full screen ended, whoever ended it. */
    fun left() {
        touched = null
        left = now()
    }

    fun mayEnter(screenReader: Boolean): Boolean =
        touched?.let { now() - it <= TOUCH_MILLIS } == true ||
            screenReader && left.let { it == null || now() - it >= TOUCH_MILLIS }

    companion object {
        const val CAPABILITY = "fullscreen"
        const val TOUCH_MILLIS = 5_000L
    }
}
