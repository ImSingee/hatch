package dev.hatch.shell

import dev.hatch.app.core.Json
import java.io.File
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * Whose web widget data WebView's default profile holds. NSH's
 * `incognito` keeps nothing apart on Android, so every web widget's page
 * stores into that one profile, and its handoff cookie (a cookie of the
 * account's session) stays there after its view. The profile holds one
 * account's data at a time, recorded in [file]: another account's
 * widgets start only once [clear] confirmed the profile empty, and an
 * account that is no longer signed in loses its data at the next [sweep].
 * A record that is missing or unreadable is anyone's: the next start
 * clears the profile first.
 */
class WidgetWebDataOwner(private val file: File, private val clear: suspend () -> Boolean) {
    private val lock = Mutex()

    private sealed interface Owner {
        data object Unknown : Owner

        data object Nobody : Owner

        data class Account(val origin: String, val user: String) : Owner
    }

    private fun read(): Owner {
        val saved = runCatching { Json.parse(file.readText()) as? Map<*, *> }.getOrNull() ?: return Owner.Unknown
        if (saved.containsKey("origin") && saved["origin"] == null) return Owner.Nobody
        val origin = saved["origin"] as? String ?: return Owner.Unknown
        val user = saved["user"] as? String ?: return Owner.Unknown
        return Owner.Account(origin, user)
    }

    private fun write(owner: Owner.Account?): Boolean =
        runCatching {
                val next = File(file.parentFile, "${file.name}.next")
                next.writeText(Json.stringify(mapOf("origin" to owner?.origin, "user" to owner?.user)))
                next.renameTo(file)
            }
            .getOrDefault(false)

    /**
     * Before a signed-in engine of [user] on [origin] starts (its widgets
     * write into the profile): the profile becomes theirs, cleared first
     * when it held anyone else's. False when that could not be done: the
     * engine does not start, and the next start tries again.
     */
    suspend fun claim(origin: String, user: String): Boolean =
        lock.withLock {
            val wanted = Owner.Account(origin, user)
            when (read()) {
                wanted -> true
                // Cleared already, by a sweep.
                Owner.Nobody -> write(wanted)
                else -> clear() && write(wanted)
            }
        }

    /**
     * With no signed-in engine running (at launch, and as the picker
     * starts): clears the data of an account [signedIn] no longer names
     * (signed out, even offline or in a sign-out the app stopped in;
     * removed; its session expired). A clear that fails is tried again
     * at the next sweep, and keeps the next account's widgets from
     * starting until then.
     */
    suspend fun sweep(signedIn: (origin: String) -> String?) {
        lock.withLock {
            when (val owner = read()) {
                Owner.Nobody -> return@withLock
                is Owner.Account -> if (signedIn(owner.origin) == owner.user) return@withLock
                Owner.Unknown -> Unit
            }
            if (clear()) write(null)
        }
    }
}
