package dev.hatch.shell

/**
 * A dialog the shell shows on its screen [S]. One asked for while no screen
 * is there waits for the next screen, as on iOS; a later one replaces it.
 */
class WaitingAlert<S : Any> {
    private var waiting: ((S) -> Unit)? = null

    /** Shows it on [screen], or keeps it for the next one. */
    fun show(screen: S?, present: (S) -> Unit) {
        if (screen == null) waiting = present else present(screen)
    }

    /** A screen is there: the dialog that waited shows on it. */
    fun attached(screen: S) {
        val present = waiting ?: return
        waiting = null
        present(screen)
    }
}
