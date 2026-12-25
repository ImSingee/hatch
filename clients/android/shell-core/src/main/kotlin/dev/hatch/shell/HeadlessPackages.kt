package dev.hatch.shell

/**
 * The packages an instance's engines without a window run (a glance tap's),
 * as [AppSessions] keeps those of its sessions: one whose key is revoked
 * ends, and one that opened just before the revocation never starts. On one
 * thread.
 */
class HeadlessPackages {
    private class Entry(val running: RunningPackage, val end: () -> Unit)

    /** How many revocations came, and what the last one refuses. */
    var revocations = 0
        private set
    private var refuses: suspend (RunningPackage) -> Boolean = { false }
    private val entries = mutableSetOf<Entry>()

    /** Keeps [running] until the returned function is called; [end] stops its engine. */
    fun add(running: RunningPackage, end: () -> Unit): () -> Unit {
        val entry = Entry(running, end)
        entries += entry
        return { entries -= entry }
    }

    /** Ends the engines whose package [revoked] refuses now. */
    suspend fun endRevoked(revoked: suspend (RunningPackage) -> Boolean) {
        revocations += 1
        refuses = revoked
        for (entry in entries.toList()) if (revoked(entry.running) && entries.remove(entry)) entry.end()
    }

    /** Whether a revocation that came after the [before]th refuses [running]. */
    suspend fun isRevoked(running: RunningPackage, before: Int): Boolean {
        var asked = before
        while (asked != revocations) {
            asked = revocations
            if (refuses(running)) return true
        }
        return false
    }
}
