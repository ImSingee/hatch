package dev.hatch.shell

import dev.hatch.app.core.Json
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/**
 * Where the host keeps the saved instances: their list (no secrets) and a
 * session token per origin (Keystore-encrypted files in the app).
 */
interface InstanceStorage {
    /** The list as saved, or null when none was ever saved; throws when it is there but cannot be read. */
    fun loadRecords(): ByteArray?

    /** False when the list could not be saved. */
    fun saveRecords(data: ByteArray): Boolean

    /** Keeps a list this build could not read under another name, so that saving one does not replace it. False when it cannot. */
    fun setAsideRecords(): Boolean

    fun token(origin: String): String?

    /** Writes or (null) deletes the token; a write that fails leaves none. */
    fun setToken(token: String?, origin: String)

    /** A session replaced but not yet revoked on the instance. */
    fun retired(origin: String): String?

    /** Writes or (null) deletes the replaced session; a write that fails leaves none. */
    fun setRetired(token: String?, origin: String)
}

/** What the instance host asks of the app. */
interface InstanceHostDelegate {
    /** Stop the running engine (ending its App sessions) and start one for [role], after the call that asked has answered. */
    fun startEngine(role: Role)

    /** A sign-in the picker started ended: send `signIn.ended`. */
    fun signInEnded(attemptId: String, outcome: String)

    /**
     * Before a session is revoked by a sign-out or a removal: drop what
     * waits for the instance (a link) and, with the [token] the device could
     * read (null when it cannot now), the device's push registration there.
     * A failure here never keeps the session.
     */
    suspend fun willSignOut(origin: String, token: String?)

    /** The session is gone after a sign-out, or after a sign-in that could not replace it, whether or not an engine runs. */
    fun signedOut(origin: String) {}

    /** The instance refused the session: what waited for it (a link) goes with it. */
    fun expired(origin: String) {}

    /**
     * The instance is being forgotten: its session is gone, and it leaves the
     * list once this returns. Delete what the app keeps for it (its platform
     * UI packages and trust, the platform UI's storage), giving up work under
     * way for it first.
     */
    suspend fun removed(origin: String)
}

/**
 * The saved instances and their sessions, and the instance picker's calls
 * (`docs/platform-ui-host.md`, "The instance picker"). The app answers the
 * picker's calls through it only from the engine it started as the picker.
 *
 * Not thread-safe: every call and every coroutine runs on [scope]'s single
 * thread (the main thread in the app).
 */
class InstanceHost(
    private val storage: InstanceStorage,
    private val client: InstanceClient,
    private val scope: CoroutineScope,
    private val clock: HostClock = SystemClock,
    /** Plain `http://` on loopback (development builds only). */
    private val allowLoopbackHttp: Boolean,
) {
    /** [signingOut]: a sign-out of it began and did not end (the app stopped): it has no session, and the launch ends it. */
    private class Entry(val origin: String, var user: HostUser?, var expired: Boolean, var signingOut: Boolean = false)

    private class Attempt(val id: String, val origin: String)

    var delegate: InstanceHostDelegate? = null
    private val instances = mutableListOf<Entry>()
    private var current: String? = null
    private var attempt: Attempt? = null

    /** Bumped when the engine that asked for sign-ins stops: a sign-in still waiting to begin starts no more. */
    private var signInsGivenUp = 0
    private var attempts = 0

    /** False while a saved list this build could not read is in the way: set aside before the first write. */
    private var readWhole = true

    /** Entries of the saved list this build cannot read, written back as they were. */
    private var unread = emptyList<Any?>()

    /** Instances being forgotten: no sign-in to them or engine for them starts meanwhile. */
    private val removing = mutableSetOf<String>()

    /** Instances being signed out of: their session is kept until it is revoked, but no engine starts with it. */
    private val signingOutOf = mutableSetOf<String>()

    /**
     * Instances signing out or being forgotten, done when that ended: a
     * sign-in begun or an address added meanwhile waits for it, so the
     * session it brings is not revoked as one saved during the sign-out, and
     * the files the removal deletes are not those of the instance added again.
     */
    private val leaving = mutableMapOf<String, Leaving>()

    /** The sign-outs and removals of one instance under way, done once the last ended. */
    private class Leaving {
        var count = 0
        val done = CompletableDeferred<Unit>()
    }

    /**
     * Runs [body] as [origin] leaves. Overlapping ones (a removal and a
     * sign-out, a removal's own sign-out) share one gate, open once the last
     * ended; none waits for another.
     */
    private suspend fun <T> leave(origin: String, body: suspend () -> T): T {
        val gate = leaving.getOrPut(origin) { Leaving() }
        gate.count += 1
        try {
            return body()
        } finally {
            gate.count -= 1
            if (gate.count == 0) {
                leaving.remove(origin, gate)
                gate.done.complete(Unit)
            }
        }
    }

    /** Once [origin] is not leaving. */
    private suspend fun whenStayed(origin: String) {
        while (true) leaving[origin]?.done?.await() ?: return
    }

    /** Work the host started and does not wait for: sign-ins it follows and sessions it gives back. */
    private val started = mutableListOf<Job>()

    init {
        load()
        // Sessions replaced while the instance did not answer: revoked now. One of an instance the list
        // does not name (a list this build could not read) cannot be: its file names no origin to ask.
        for (entry in instances) {
            if (storage.retired(entry.origin) != null) background { revokeRetired(entry.origin) }
        }
    }

    // State

    private fun load() {
        val bytes =
            try {
                storage.loadRecords()
            } catch (error: Exception) {
                readWhole = false
                return
            } ?: return
        val saved = runCatching { Json.parse(String(bytes)) as? Map<*, *> }.getOrNull()
        val items = saved?.get("instances") as? List<*>
        // Another version's list (a newer build's, before a downgrade) is not this build's to rewrite.
        if (saved == null || items == null || (saved["version"] as? Number)?.toDouble() != VERSION.toDouble()) {
            readWhole = false
            return
        }
        val kept = mutableListOf<Any?>()
        for (item in items) {
            val entry = item as? Map<*, *>
            val origin = entry?.get("origin") as? String
            if (origin == null || InstanceOrigin.normalize(origin) != origin || !takes(origin)) {
                kept.add(item)
                continue
            }
            // Another entry for a saved instance names the same session and directories: it goes.
            if (index(origin) != null) continue
            instances.add(Entry(origin, user(entry["user"]), entry["expired"] == true, entry["signingOut"] == true))
        }
        unread = kept
        current = (saved["current"] as? String)?.takeIf { index(it) != null }
    }

    private fun user(value: Any?): HostUser? {
        val map = value as? Map<*, *> ?: return null
        val id = map["id"] as? String ?: return null
        return HostUser(id, map["name"] as? String ?: "", map["email"] as? String)
    }

    /** False when the list could not be saved. */
    private fun persist(): Boolean {
        // Kept, not replaced; where it cannot be, nothing is written over it.
        if (!readWhole) readWhole = storage.setAsideRecords()
        if (!readWhole) return false
        val saved =
            mapOf(
                "version" to VERSION,
                "instances" to
                    instances.map { entry ->
                        val saved = mapOf("origin" to entry.origin, "user" to entry.user?.json, "expired" to entry.expired)
                        if (entry.signingOut) saved + ("signingOut" to true) else saved
                    } + unread,
                "current" to current,
            )
        return storage.saveRecords(Json.stringify(saved).toByteArray())
    }

    /** Plain http (loopback only) in development builds; a build that takes none also drops an http instance another build saved. */
    private fun takes(origin: String) = allowLoopbackHttp || origin.startsWith("https://")

    private fun index(origin: String): Int? = instances.indexOfFirst { it.origin == origin }.takeIf { it >= 0 }

    /** A saved instance that is not being forgotten. */
    private fun kept(origin: String): Entry? = index(origin)?.takeIf { origin !in removing }?.let { instances[it] }

    /** Moves an instance to the top, as the one used last. */
    private fun use(origin: String) {
        val at = index(origin) ?: return
        instances.add(0, instances.removeAt(at))
        current = origin
    }

    /**
     * The app made for one App has its instance alone, saved before anyone
     * signs in. Any other, which a build made for another address saved, is
     * signed out and removed.
     */
    fun keepOnly(origin: String) {
        if (index(origin) == null) instances.add(0, Entry(origin, null, false))
        current = origin
        persist()
        for (other in origins - origin) background {
            try {
                remove(other)
            } catch (_: PlatformEngineHost.Refusal) {
                // Files of it are left: it stays, signed out, for the next launch.
            }
        }
    }

    /**
     * The instance's signed-in engine could not start: it is no longer the
     * one the host runs, at launch or in the picker's list, and keeps its
     * session for the user to try again.
     */
    fun couldNotStart(origin: String) {
        if (current != origin) return
        current = null
        persist()
    }

    /** The engine to start at launch: the instance used last if it has a session, else the picker. */
    val launchRole: Role
        get() = current?.takeIf { session(it) != null }?.let { Role.SignedIn(it) } ?: Role.Picker

    /** The saved instances, the one used last first. */
    val origins: List<String>
        get() = instances.map { it.origin }

    /** The instance's session: its token and user, while it has one. */
    fun session(origin: String): Pair<String, HostUser>? {
        if (origin in signingOutOf) return null
        val entry = index(origin)?.let { instances[it] } ?: return null
        if (entry.expired || entry.signingOut) return null
        val user = entry.user ?: return null
        val token = storage.token(origin)?.takeIf { SessionToken.isValid(it) } ?: return null
        return token to user
    }

    /** Whether the instance refused its last session, and nobody signed in or out since. */
    fun isExpired(origin: String): Boolean = index(origin)?.let { instances[it].expired } == true

    /** Whether a saved instance is signed in: what the last user chose (the language of the picker) is kept as long. */
    val anySignedIn: Boolean
        get() = instances.any { session(it.origin) != null }

    /** `session.get`'s answer for an engine of [origin]. */
    fun sessionAnswer(origin: String): Map<String, Any?>? {
        val (token, user) = session(origin) ?: return null
        return mapOf("origin" to origin, "token" to token, "user" to user.json)
    }

    /** The user's name and email changed on the instance (the foreground check read them). */
    fun update(user: HostUser, origin: String) {
        val entry = index(origin)?.let { instances[it] } ?: return
        if (entry.user == user) return
        entry.user = user
        persist()
    }

    /**
     * Something was refused [token] with HTTP 401, which an App's backend or
     * a reverse proxy may have said: asks the instance whether it refuses the
     * token too. False for a token that is not the saved session's.
     */
    suspend fun confirmsRefusal(origin: String, token: String): Boolean =
        session(origin)?.first == token && client.checkSession(origin, token) == InstanceClient.SessionCheck.Refused

    /** The instance refused [token]: the session ended. Answers whether it was the saved session. */
    fun expire(origin: String, token: String): Boolean {
        val entry = index(origin)?.let { instances[it] } ?: return false
        if (storage.token(origin) != token) return false
        storage.setToken(null, origin)
        entry.expired = true
        persist()
        delegate?.expired(origin)
        return true
    }

    /** Instances whose sign-out the app stopped in: the launch ends them. */
    val interruptedSignOuts: List<String>
        get() = instances.filter { it.signingOut }.map { it.origin }

    /**
     * Signs out of [origin] as `session.signOut` does: [first] (the App
     * sessions end and what their Apps saved is moved aside), then the push
     * registration, then the session on the instance (offline, it forgets
     * the session anyway). The instance stays saved, signed out. From the
     * start no engine gets the session ([session] answers null), so a screen
     * rebuilt meanwhile starts the picker, not an engine whose Apps the
     * sign-out would miss. The start is saved before [first], so an app that
     * stops on the way comes back signed out, and its launch ends the
     * sign-out: never signed in with what the Apps saved moved aside. Where
     * the start could not be saved, [first] is told to move nothing aside.
     */
    suspend fun signOut(origin: String, first: suspend (moveAside: Boolean) -> Unit = {}): Unit =
        leave(origin) {
            signingOutOf.add(origin)
            // A sign-in under way would clear the mark below with its approval while [first] runs.
            attempt?.takeIf { it.origin == origin }?.let { cancelSignIn(it.id) }
            val marked =
                index(origin)?.let { instances[it] }?.let { entry ->
                    entry.signingOut = true
                    persist()
                } ?: false
            try {
                first(marked)
                signingOut(origin)
            } finally {
                signingOutOf.remove(origin)
            }
        }

    private suspend fun signingOut(origin: String) {
        // A sign-in to it under way would bring the session back.
        attempt?.takeIf { it.origin == origin }?.let { cancelSignIn(it.id) }
        // One the device cannot read now (the Keystore failed) cannot be revoked, but it is forgotten all the same.
        val token = storage.token(origin)
        try {
            delegate?.willSignOut(origin, token)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            // The app logged it; the session goes all the same.
        }
        if (token != null) client.revoke(origin, token, REVOKE_DEADLINE)
        // A session saved while the instance answered goes too.
        storage.token(origin)?.takeIf { it != token }?.let { late -> background { client.revoke(origin, late) } }
        storage.setToken(null, origin)
        // A replaced session the instance did not revoke yet: tried again now, without holding up the
        // sign-out, and at the next launch if the instance still does not answer.
        background { revokeRetired(origin) }
        val entry = index(origin)?.let { instances[it] } ?: return
        entry.user = null
        entry.expired = false
        entry.signingOut = false
        persist()
        delegate?.signedOut(origin)
    }

    // The picker's calls

    private fun shown(entry: Entry): Map<String, Any?> {
        val signedIn = storage.token(entry.origin) != null && !entry.expired && !entry.signingOut
        return mapOf("origin" to entry.origin, "user" to if (signedIn) entry.user?.json else null, "expired" to entry.expired)
    }

    private fun error(code: String, message: String) = mapOf("error" to mapOf("code" to code, "message" to message))

    fun list(): Map<String, Any?> = mapOf("instances" to instances.map(::shown), "current" to current)

    /** Checks an address and saves it. */
    suspend fun add(typed: String): Map<String, Any?> {
        val origin =
            InstanceOrigin.normalize(typed)?.takeIf(::takes)
                ?: return error("invalid_origin", "Enter the instance's https:// address.")
        // Being forgotten: added afresh once it is gone.
        whenStayed(origin)
        index(origin)?.let { return mapOf("instance" to shown(instances[it])) }
        when (client.probe(origin)) {
            InstanceClient.Probe.Ok -> Unit
            InstanceClient.Probe.Unreachable -> return error("unreachable", "No answer from the instance.")
            InstanceClient.Probe.NotHatch -> return error("not_hatch", "This address is not a Hatch instance.")
        }
        // Saved meanwhile by another call, or being forgotten since.
        whenStayed(origin)
        index(origin)?.let { return mapOf("instance" to shown(instances[it])) }
        val entry = Entry(origin, null, false)
        instances.add(0, entry)
        if (!persist()) {
            instances.remove(entry)
            return error("not_saved", "The app could not save the instance on this device.")
        }
        return mapOf("instance" to shown(entry))
    }

    /** Signs out there first, cancels a sign-in under way to it, then forgets the instance with its session. */
    suspend fun remove(origin: String): Map<String, Any?> {
        if (kept(origin) == null) return mapOf("removed" to false)
        removing.add(origin)
        try {
            return leave(origin) {
                signOut(origin)
                // Its files go while it is still listed as being removed: an
                // address added again waits, and keeps what it saves. Files
                // left keep it listed, signed out, to be removed again; the
                // call is refused (`removed: false` means it was not saved).
                try {
                    delegate?.removed(origin)
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (_: Exception) {
                    throw PlatformEngineHost.Refusal(
                        "Some of this instance's files could not be deleted. It stays, signed out: remove it again."
                    )
                }
                val at = index(origin) ?: return@leave mapOf("removed" to false)
                instances.removeAt(at)
                if (current == origin) current = null
                // Forgotten with the instance: tried once more, as no later launch would.
                storage.retired(origin)?.let { late -> background { client.revoke(origin, late) } }
                storage.setRetired(null, origin)
                persist()
                mapOf("removed" to true)
            }
        } finally {
            removing.remove(origin)
        }
    }

    fun select(origin: String): Map<String, Any?> {
        if (kept(origin) == null) return error("not_found", "This instance is not saved.")
        if (session(origin) == null) return error("signed_out", "Sign in to this instance first.")
        use(origin)
        persist()
        delegate?.startEngine(Role.SignedIn(origin))
        return mapOf("selected" to true)
    }

    /** Starts the device login to a saved instance; one at a time. */
    suspend fun beginSignIn(origin: String): Map<String, Any?> {
        if (kept(origin) == null) return error("not_found", "This instance is not saved.")
        val givenUp = signInsGivenUp
        // Signing out: the sign-in starts once the session it ends is revoked.
        whenStayed(origin)
        if (kept(origin) == null) return error("not_found", "This instance is not saved.")
        if (givenUp != signInsGivenUp) return error("cancelled", "The sign-in was given up.")
        attempt?.let { cancelSignIn(it.id) }
        attempts += 1
        val id = "sign-in-$attempts-${UUID.randomUUID().toString().take(8)}"
        attempt = Attempt(id, origin)
        val answer = client.requestDeviceCode(origin)
        if (!live(id)) return error("cancelled", "The sign-in was given up.")
        val code = (answer as? InstanceClient.DeviceCodeAnswer.Code)?.code
        val page = code?.let { SignInPage.check(origin, it.verificationUrl, it.userCode) }
        if (code == null || page == null) {
            attempt = null
            if (answer == InstanceClient.DeviceCodeAnswer.Unreachable) return error("unreachable", "No answer from the instance.")
            if (answer == InstanceClient.DeviceCodeAnswer.Unavailable) return error("unavailable", "The instance cannot serve now.")
            if (code != null && SignInPage.elsewhere(origin, code.verificationUrl)) {
                return error("other_origin", "The instance knows itself by another address.")
            }
            return error("refused", "The instance did not start a sign-in. It may be too old for this app.")
        }
        val expiresAt = clock.now() + code.expiresIn * 1000L
        background { follow(id, origin, code, expiresAt) }
        return mapOf("attemptId" to id, "userCode" to code.userCode, "verificationUrl" to page, "expiresAt" to expiresAt)
    }

    /** Stops polling; a token that still arrives is revoked, never saved. */
    fun cancelSignIn(attemptId: String) {
        if (attempt?.id == attemptId) attempt = null
    }

    /** Gives up the sign-in under way, if any: the picker that began it is gone, and an approval must not switch the app on its own. */
    fun cancelSignIn() {
        signInsGivenUp += 1
        attempt = null
    }

    private fun live(id: String) = attempt?.id == id

    private fun ended(id: String, outcome: String) {
        if (!live(id)) return
        attempt = null
        delegate?.signInEnded(id, outcome)
    }

    /**
     * Polls until the user approves, declines or the request expires, then
     * checks the session and the instance's host contract before it saves it.
     */
    private suspend fun follow(id: String, origin: String, code: InstanceClient.DeviceCode, expiresAt: Long) {
        var interval = code.interval * 1000L
        while (clock.now() < expiresAt) {
            clock.sleep(minOf(interval, maxOf(0, expiresAt - clock.now())))
            if (!live(id)) return
            if (clock.now() >= expiresAt) break
            // A poll under way runs to its answer.
            val poll = client.poll(origin, code.deviceCode)
            if (!live(id)) {
                if (poll is InstanceClient.Poll.Approved) client.revoke(origin, poll.token)
                return
            }
            when (poll) {
                InstanceClient.Poll.Pending, InstanceClient.Poll.Unavailable -> continue
                InstanceClient.Poll.SlowDown -> interval += 5_000
                InstanceClient.Poll.Denied -> return ended(id, "denied")
                InstanceClient.Poll.Expired -> return ended(id, "expired")
                InstanceClient.Poll.Failed -> return ended(id, "failed")
                is InstanceClient.Poll.Approved -> return approved(id, origin, poll.token)
            }
        }
        ended(id, "expired")
    }

    private suspend fun approved(id: String, origin: String, token: String) {
        val check = client.checkSession(origin, token)
        if (!live(id)) {
            client.revoke(origin, token)
            return
        }
        val user = (check as? InstanceClient.SessionCheck.User)?.user
        if (user == null) {
            client.revoke(origin, token)
            return ended(id, "failed")
        }
        // An instance whose platform UI needs another host contract: the session goes before anything uses it.
        val major = client.platformUiMajor(origin, token)
        if (!live(id)) {
            client.revoke(origin, token)
            return
        }
        if (major != null && major != HostContract.MAJOR) {
            client.revoke(origin, token)
            return ended(id, if (major > HostContract.MAJOR) "too_new" else "too_old")
        }
        val entry = kept(origin)
        if (entry == null) {
            client.revoke(origin, token)
            return ended(id, "failed")
        }
        // A session the instance still had for this device is set aside until the instance revoked it,
        // so neither a crash nor an instance that does not answer loses it unrevoked.
        val previous = storage.token(origin)?.takeIf { it != token }
        if (previous != null) {
            val retired = retire(origin, previous)
            // Given up or removed while the instance answered: the saved session stays the one in use.
            if (!retired || !live(id) || kept(origin) == null) {
                if (storage.retired(origin) == previous) storage.setRetired(null, origin)
                client.revoke(origin, token)
                return ended(id, "failed")
            }
        }
        storage.setToken(token, origin)
        // A session the device cannot keep (the Keystore refused it) is given back rather than run once and lost.
        if (storage.token(origin) != token) {
            // Said at once: a cancel while the instance answers would leave it unsaid.
            if (previous != null) delegate?.signedOut(origin)
            client.revoke(origin, token)
            revokeRetired(origin)
            return ended(id, "failed")
        }
        val before = Triple(entry.user, entry.expired, instances.toList())
        val wasSigningOut = entry.signingOut
        val wasCurrent = current
        entry.user = user
        entry.expired = false
        // A sign-out that stopped short (its scope ended, its clean-up failed): this session replaces
        // the one it left, whose token the sign-in retired above.
        entry.signingOut = false
        use(origin)
        // A session the list does not name would be lost at the next launch: given back, the saved one kept.
        if (!persist()) {
            entry.user = before.first
            entry.expired = before.second
            entry.signingOut = wasSigningOut
            instances.clear()
            instances.addAll(before.third)
            current = wasCurrent
            storage.setToken(previous, origin)
            client.revoke(origin, token)
            return ended(id, "failed")
        }
        if (previous != null) background { revokeRetired(origin) }
        ended(id, "signed_in")
        delegate?.startEngine(Role.SignedIn(origin))
    }

    /**
     * Sets the replaced [token] aside until the instance revokes it, once the
     * one set aside before it is revoked. False when it cannot: the session
     * in use is never revoked to make room.
     */
    private suspend fun retire(origin: String, token: String): Boolean {
        if (!revokeRetired(origin)) return false
        storage.setRetired(token, origin)
        return storage.retired(origin) == token
    }

    /** Revokes the session set aside, if any; false while the instance does not answer. */
    private suspend fun revokeRetired(origin: String): Boolean {
        val token = storage.retired(origin) ?: return true
        // Cut short before the new session was saved: the one set aside is still the one in use.
        if (token == storage.token(origin)) {
            storage.setRetired(null, origin)
            return true
        }
        if (!client.revoke(origin, token)) return false
        if (storage.retired(origin) == token) storage.setRetired(null, origin)
        return true
    }

    /** Starts [work] on the host's own: not part of the engine call that started it. */
    private fun background(work: suspend () -> Unit) {
        started.removeAll { it.isCompleted }
        started.add(scope.launch(CallScope.none) { work() })
    }

    /** Waits until the work the host started has finished, including work that work started. */
    suspend fun settled() {
        while (started.isNotEmpty()) {
            val running = started.toList()
            started.clear()
            for (job in running) job.join()
        }
    }

    companion object {
        /** The saved list's format. */
        const val VERSION = 1

        /** How long a sign-out or a removal waits for the instance to revoke the session: less than the UI waits for the answer (30 seconds). */
        const val REVOKE_DEADLINE = 20_000L
    }
}
