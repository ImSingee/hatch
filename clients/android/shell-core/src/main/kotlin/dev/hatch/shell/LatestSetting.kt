package dev.hatch.shell

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * A setting of the system that takes a while to [apply]: the value set last
 * is the one it ends with, and one it has already is not applied again. On
 * [scope]'s one thread.
 */
class LatestSetting(private val scope: CoroutineScope, private val apply: suspend (Boolean) -> Unit) {
    private var applied: Boolean? = null
    private var wanted = false
    private val turn = Mutex()

    fun set(value: Boolean) {
        wanted = value
        // While another value is being applied, what is there now is not what it ends with.
        if (applied == value && !turn.isLocked) return
        scope.launch {
            turn.withLock {
                val next = wanted
                if (applied == next) return@withLock
                apply(next)
                applied = next
            }
        }
    }
}
