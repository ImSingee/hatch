package dev.hatch.shell

import dev.hatch.app.core.AppDescription
import dev.hatch.app.core.AppScope
import dev.hatch.app.core.HostBridge
import dev.hatch.app.core.NativeCapabilityHandler
import dev.hatch.app.core.NativeConsentAnswer
import dev.hatch.app.core.NativeConsentDecision
import dev.hatch.app.core.NativeConsentGate
import dev.hatch.app.core.NativeConsentPrompt
import dev.hatch.app.core.NativeConsentStore
import dev.hatch.app.core.PlatformException
import java.io.File
import java.io.IOException
import java.util.concurrent.CompletableFuture
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/** How long something around a server is waited for, in milliseconds. */
data class DeviceHttpPatience(
    /** An App that starts its server as it opens, until the UI shows it. */
    val shown: Long = 15_000,
    /**
     * From one look at the grant of an App with a server to the next: nothing
     * tells this app that it changed. A revoke is promised to end a server
     * within a minute, [answer] included.
     */
    val again: Long = 50_000,
    /** For the instance to say what the grant is. */
    val answer: Long = 10_000,
    /** Until a grant that could not be read is asked for again; then twice as long each time, at most [again]. */
    val first: Long = 5_000,
    /** Until a server waits because nobody knows whether its grant stands: since the instance last said so, of the time in which it was asked. */
    val unconfirmed: Long = 120_000,
) {
    /** That time is counted in steps, each by a sleep that ends: the device may stand still for hours. */
    val step: Long
        get() = unconfirmed / 60
}

/** A server an open App has, also one that waits. */
data class DeviceHttpServed(
    val account: DeviceAccount,
    /** The App's session, as the platform UI knows it. */
    val session: String,
    val appId: String,
    val name: String,
    val state: DeviceHttpState,
) {
    /** Whether others can reach it now. */
    val isReachable: Boolean
        get() = state.port != null
}

/**
 * The servers the open Apps have on this device: who may have one, by the
 * platform's grant and the user's consent, and what ends it
 * (`docs/device-http.md`). What the user allows is in the account's
 * [NativeConsentStore], and [NativeStanding] says when it is over. On
 * [scope]'s thread, the main one.
 */
class DeviceHttpHost internal constructor(
    internal val scope: CoroutineScope,
    internal val shell: Shell,
    internal val patience: DeviceHttpPatience,
    private val sockets: DeviceHttpSockets,
    private val times: DeviceHttpTimes,
) {
    /** What the app does for it. */
    class Shell(
        /** The account's consents. */
        val store: (DeviceAccount) -> NativeConsentStore,
        /** The directory of what the account's Apps saved. */
        val directory: (DeviceAccount) -> File,
        /** Asks the instance what the App may do now ([NativeStanding.ask]); whether it said so. */
        val ask: suspend (DeviceAccount, appId: String) -> Boolean,
        val networks: DeviceHttpNetworks,
        /** [served] is another one now. */
        val changed: (List<DeviceHttpServed>) -> Unit,
        /** The device has to stay awake for somebody who is connected to a server, or no longer has to. */
        val busy: (Boolean) -> Unit,
        /** Milliseconds of a clock that also counts while the device sleeps. */
        val now: () -> Long,
        /** Whether the system lets this app take connections, after it asked the user where it has to; null when that question went away unanswered. */
        val mayListen: suspend () -> Boolean? = { true },
        val log: (String) -> Unit = {},
        /** Where a call waits for the user. */
        val waiting: CoroutineContext = Dispatchers.IO,
    )

    constructor(scope: CoroutineScope, shell: Shell) : this(scope, shell, DeviceHttpPatience(), SystemSockets(scope, shell.log), DeviceHttpTimes())

    private val connections = DeviceHttpConnections(shell.busy)
    private val accounts = mutableMapOf<DeviceAccount, DeviceHttpAccount>()

    /** Longer than [accounts]: their files are the next session's too. */
    private val owed = mutableMapOf<DeviceAccount, DeviceHttpOwed>()

    /** Every server of an open App. */
    var served = emptyList<DeviceHttpServed>()
        private set

    /** For one run of an App on the screen; null when it may have no server. [send] gives the App an event. */
    fun run(
        account: DeviceAccount,
        app: AppDescription,
        session: String,
        hold: AppHold,
        onScreen: () -> Boolean,
        send: (event: String, data: Map<String, Any?>) -> Unit,
    ): DeviceHttpRun? {
        val access = DeviceHttp.access(app) ?: return null
        val its = account(account)
        return DeviceHttpRun(this, its, app, access, session, hold, onScreen, send).also { its.runs += it }
    }

    private fun account(account: DeviceAccount) =
        accounts.getOrPut(account) {
            val owed = owed.getOrPut(account, ::DeviceHttpOwed)
            val keys = DeviceHttpKeys(shell.directory(account), owed.keys)
            DeviceHttpAccount(account, shell.store(account), owed.consents, DeviceHttpServers(scope, shell.now, keys, shell.networks, sockets, connections, times, shell.log))
        }

    // What the user sees and asks for

    /** The user ends the server of the App in [session]. */
    fun stop(session: String) = runs.filter { it.session == session }.forEach { it.stop() }

    /** The user ends every server that goes on off screen. */
    fun stopHeld() = runs.filter { it.isHeld }.forEach { it.stop() }

    private val runs: List<DeviceHttpRun>
        get() = accounts.values.flatMap { it.runs }

    internal fun moved() {
        val now = runs.mapNotNull { it.served }
        if (now == served) return
        served = now
        shell.changed(now)
    }

    fun networkChanged() = runs.forEach { it.networkChanged() }

    // What ends

    /** The open Apps that may have a server: the instance is asked about them too. */
    fun apps(account: DeviceAccount): Set<String> = accounts[account]?.runs.orEmpty().map { it.app }.toSet()

    /**
     * The consent of [appId] is about to end: with its grant, or the user
     * takes it back ([granted]). A question on the screen asks for nothing
     * any more.
     */
    fun ends(account: DeviceAccount, appId: String, granted: Boolean) {
        for (run in accounts[account]?.of(appId).orEmpty()) if (granted) run.takenBack() else run.granted(null)
    }

    /** It ended, and with it the servers and the key that let others in. */
    fun withdrawn(account: DeviceAccount, appId: String) {
        val its = account(account)
        its.of(appId).forEach { it.stop() }
        its.narrow(appId, null)
        try {
            // No key outlives a consent: where this fails, the next question
            // comes after it.
            its.servers.keys.forget(appId)
        } catch (error: IOException) {
            shell.log("could not delete the key of an App's server: $error")
        }
    }

    /** The App as the instance describes it now. */
    fun described(account: DeviceAccount, app: AppDescription) {
        val access = DeviceHttp.access(app) ?: return
        val its = account(account)
        its.of(app.appId).forEach { it.granted(access) }
        its.narrow(app.appId, access)
    }

    /** The session on [origin] ends: what a sign-out moves away is not written again. */
    fun end(origin: String) {
        for ((account, its) in accounts.filterKeys { it.origin == origin }) {
            its.servers.keys.end()
            its.runs.toList().forEach { it.end() }
            accounts -= account
        }
    }

    /** What the accounts of [origin] saved is gone, and with it what the disk refused to end. */
    fun deleted(origin: String) {
        for (its in owed.filterKeys { it.origin == origin }.values) {
            its.consents.clear()
            its.keys.clear()
        }
    }
}

/** What of an account's is over though the disk refused to end it: until this app stops, or a write works. */
internal class DeviceHttpOwed {
    /** What the consents on disk count for at most; null: for nothing. */
    val consents = mutableMapOf<String, DeviceHttp.Access?>()

    /** The Apps whose key on disk is none. */
    val keys = mutableSetOf<String>()
}

/** What the servers of one account share. */
internal class DeviceHttpAccount(
    val account: DeviceAccount,
    val store: NativeConsentStore,
    /** [DeviceHttpOwed.consents]. */
    private val owed: MutableMap<String, DeviceHttp.Access?>,
    val servers: DeviceHttpServers,
) {
    val runs = mutableListOf<DeviceHttpRun>()

    fun of(app: String) = runs.filter { it.app == app }

    /** Whether the user allows the App a server for those [access] lets in. */
    fun allows(app: String, access: DeviceHttp.Access): Boolean {
        if (app in owed && owed[app].let { it == null || access > it }) return false
        return store.isConsented(app, DeviceHttp.CAPABILITY, access.consent)
    }

    /**
     * Ends what the user allowed beyond [most], or all of it. Where the disk
     * refuses it is over all the same, until this app stops: what is owed is
     * less than [most] then, and is what gets written.
     */
    fun narrow(app: String, most: DeviceHttp.Access?) {
        val least = if (app in owed) owed[app]?.let { less -> most?.let { minOf(less, it) } } else most
        try {
            if (least == null) store.revoke(app, DeviceHttp.CAPABILITY) else store.narrow(app, DeviceHttp.CAPABILITY, least.consent)
            owed -= app
        } catch (_: NativeConsentStore.Damaged) {
            // It allows nothing, and the next yes starts it anew.
            owed -= app
        } catch (error: IOException) {
            servers.log("could not end a consent on the disk: $error")
            owed[app] = least
        }
    }

    /** Before the user is asked: nothing of an earlier yes is left. */
    fun clear(app: String) {
        if (app in owed) narrow(app, owed[app])
        if (app in owed) throw DeviceHttpRun.notConsented()
        if (allows(app, DeviceHttp.Access.LINK)) return
        try {
            servers.keys.forget(app)
        } catch (_: IOException) {
            throw PlatformException("failed", message = "The key of before could not be deleted.")
        }
    }
}

/**
 * One run of an App that may have a server: what the App asks of it
 * (`hatch.native.device-http.*`) and what it hears.
 */
class DeviceHttpRun internal constructor(
    private val host: DeviceHttpHost,
    private val account: DeviceHttpAccount,
    description: AppDescription,
    /** What its grant allows now. */
    private var access: DeviceHttp.Access?,
    val session: String,
    private val hold: AppHold,
    private val onScreen: () -> Boolean,
    private val send: (String, Map<String, Any?>) -> Unit,
) : NativeCapabilityHandler {
    /** A question to the user, and why a yes to it counts no more, if so. */
    private class Asked(val access: DeviceHttp.Access) {
        var over: PlatformException? = null
            private set

        fun end(why: PlatformException) {
            if (over == null) over = why
        }
    }

    val app = description.appId
    private val name = description.name
    private val patience = host.patience
    private val scope = host.scope
    private lateinit var gate: NativeConsentGate
    private var server: DeviceHttpServer? = null
    private var holds = false

    /** The question asked last, and whether it is open. */
    private var asked: Asked? = null
    private var isAsking = false

    /** The user saw the App in this run. */
    private var wasShown = false
    private var ended = false
    private var watching: Job? = null
    private var isReading = false

    /** When the instance was asked for the grant last. */
    private var lookedAt = 0L

    /** The device slept since the grant was read, and what waits until it is again. */
    private var slept = false
    private val unsure = mutableListOf<() -> Unit>()

    /** How long until the next try, after one that failed. */
    private var wait = 0L

    /** For how long the instance was asked for the grant since it last said what it is, while the device was awake. */
    private var unread = 0L

    /** When [unread] began: what passed since and is not in it, the device slept. */
    private var unreadSince = 0L
    private var isCounting = false

    /** The gate of this run, for all its capabilities: a no counts until it ends, and one question comes after another. */
    fun gate(prompt: NativeConsentPrompt): NativeConsentGate =
        NativeConsentGate(account.store) { appName, capability, scope, answer ->
                if (capability == DeviceHttp.CAPABILITY) this.scope.launch { ask(prompt, appName, scope, answer) } else prompt.ask(appName, capability, scope, answer)
            }
            .also { gate = it }

    /** Asks as [prompt] does. A yes that comes after the grant or the consent it adds to ended is none, though the grant returned. */
    private fun ask(prompt: NativeConsentPrompt, appName: String, scope: Map<String, List<String>>, answer: CompletableFuture<NativeConsentAnswer>) {
        val access = DeviceHttp.Access.of(scope)
        if (ended || this.access.let { it == null || access > it }) {
            answer.complete(NativeConsentAnswer.UNANSWERED)
            return
        }
        val asked = Asked(access)
        this.asked = asked
        isAsking = true
        watch()
        val given = CompletableFuture<NativeConsentAnswer>()
        // On the thread that gives it: a yes is kept before that goes on.
        given.whenComplete { said, _ ->
            isAsking = false
            answer.complete(said?.takeIf { asked.over == null } ?: NativeConsentAnswer.UNANSWERED)
        }
        runCatching { prompt.ask(appName, DeviceHttp.CAPABILITY, scope, given) }.onFailure { given.complete(NativeConsentAnswer.UNANSWERED) }
    }

    /** Whether the question on the screen, if it is this run's, still asks for something. */
    val questionStands: Boolean
        get() = !isAsking || asked?.over == null

    /** The App may be on screen now, or have left it. */
    fun look() {
        if (isOnScreen) wasShown = true
        server?.look()
    }

    /** The App ended, or reloads. */
    fun end() {
        if (ended) return
        ended = true
        asked?.end(over())
        watching?.cancel()
        server?.end()
        account.runs -= this
        moved()
    }

    // What the App asks for

    override val methods = setOf("start", "stop", "status", "renewLink", "respond")

    /** Each asks for itself: the access it needs is not all that is granted. */
    override val withoutConsent = methods

    override fun call(method: String, args: Map<*, *>, scope: AppScope): Map<String, Any?> {
        // Read here: it may be long, and the main thread draws.
        val answer = if (method == "respond") runCatching { DeviceHttp.answer(args) } else null
        return runBlocking { this@DeviceHttpRun.scope.async { answer(method, args, answer) }.await() }
    }

    internal suspend fun answer(method: String, args: Map<*, *>, answer: Result<DeviceHttp.Answer>? = null): Map<String, Any?> {
        server?.heard()
        return try {
            when (method) {
                "start" -> said(start(DeviceHttp.wish(args)))
                "stop" -> OK.also { stop() }
                // No App starts again with this app.
                "status" -> said(server?.said ?: DeviceHttpState()) + ("restarts" to null)
                "renewLink" -> said(renewLink())
                else -> OK.also { respond(args, checkNotNull(answer)) }
            }
        } catch (error: PlatformException) {
            HostBridge.refuse(error.code, error.message.orEmpty())
        } catch (error: DeviceHttp.Invalid) {
            HostBridge.refuse("invalid_argument", error.message)
        }
    }

    private fun said(state: DeviceHttpState) = OK + state.json

    private suspend fun start(wish: DeviceHttp.Wish): DeviceHttpState {
        // One that may not have it hears so at once.
        mayStart(wish)
        if (!isShown()) throw if (ended) over() else unseen()
        mayStart(wish)
        if (!account.allows(app, wish.access)) ask(wish.access)
        when (host.shell.mayListen()) {
            true -> Unit
            false -> throw PlatformException("system_denied", message = "The user of this device did not let this app reach the local network.")
            null -> throw PlatformException("not_in_front", message = "The user was asked whether this app may reach the local network, and did not answer.")
        }
        if (!isConfirmed) readOnce()
        // From here to the server's start nothing else runs: none begins by
        // a grant or a consent that is over.
        mayStart(wish)
        if (!account.allows(app, wish.access)) throw notConsented()
        if (!isOnScreen) throw unseen()
        if (wish.background && !hold.hold(true)) throw tooMany()
        val server = server ?: DeviceHttpServer(app, account.servers, Outside()).also { server = it }
        server.setConfirmed(isConfirmed)
        try {
            holds = holds || wish.background
            return server.start(wish)
        } catch (_: DeviceHttpServer.Ended) {
            throw over()
        } catch (_: DeviceHttpServer.NoPort) {
            throw PlatformException("failed", message = "No port of this device is free.")
        } catch (error: IOException) {
            host.shell.log("could not start an App's server: $error")
            throw PlatformException("failed", message = "The key of the server could not be saved.")
        } finally {
            moved()
            watch()
        }
    }

    private fun mayStart(wish: DeviceHttp.Wish) {
        if (ended) throw over()
        val most = access ?: throw notGranted()
        if (wish.access > most) {
            throw PlatformException(
                "permission_denied",
                message = "This App may not open its server to everyone: it declares device-http without access: ['open'], or was not granted it.",
            )
        }
        if (wish.background && !hold.may()) throw tooMany()
    }

    private suspend fun ask(access: DeviceHttp.Access) {
        account.clear(app)
        when (withContext(host.shell.waiting) { gate.decide(app, name, DeviceHttp.CAPABILITY, access.consent) }) {
            NativeConsentDecision.ALLOWED -> return
            NativeConsentDecision.REFUSED -> throw notConsented()
            NativeConsentDecision.NOT_IN_FRONT ->
                throw asked?.over ?: PlatformException("not_in_front", message = "The user has to be asked first, and the App is not in front of them.")
        }
    }

    /** Whether the user looks at the App: waits for one that was just opened, which starts its server before the UI shows it. */
    private suspend fun isShown(): Boolean {
        val until = host.shell.now() + patience.shown
        while (!ended) {
            if (isOnScreen) {
                wasShown = true
                return true
            }
            if (wasShown || host.shell.now() >= until) return false
            delay(50)
        }
        return false
    }

    private fun renewLink(): DeviceHttpState {
        if (ended) throw over()
        if (!account.allows(app, DeviceHttp.Access.LINK)) throw notConsented()
        try {
            server?.let { return it.renew().also { moved() } }
            // The next one has it.
            account.servers.keys.renew(app)
            return DeviceHttpState()
        } catch (error: IOException) {
            host.shell.log("could not make a new key for an App's server: $error")
            throw PlatformException("failed", message = "The new key could not be saved.")
        }
    }

    private fun respond(args: Map<*, *>, answer: Result<DeviceHttp.Answer>) {
        val id = args["requestId"] as? String ?: throw DeviceHttp.Invalid("respond needs the requestId.")
        val given = answer.getOrElse {
            server?.refuse(id)
            throw it
        }
        if (server?.respond(id, given) != true) throw PlatformException("not_found", message = "No request $id waits for an answer.")
    }

    // What the device tells it

    internal val served: DeviceHttpServed?
        get() = server?.said?.takeIf { it.running }?.let { DeviceHttpServed(account.account, session, app, name, it) }

    /** It goes on off screen. */
    internal val isHeld: Boolean
        get() = server?.wish?.background == true

    internal fun stop() {
        server?.stop()
    }

    internal fun networkChanged() {
        server?.networkChanged()
        // The instance may be in reach again, and the timer of [watch] stands
        // still while the device sleeps.
        if (wait > 0 && needsGrant) {
            wait = 0
            watch()
        }
    }

    /** The user took back what they allowed; the App may ask again. */
    internal fun takenBack() {
        asked?.end(notConsented())
    }

    /** Its grant allows [access] now. */
    internal fun granted(access: DeviceHttp.Access?) {
        this.access = access
        asked?.let { if (access == null || it.access > access) it.end(notGranted()) }
        server?.wish?.let { if (access == null || it.access > access) stop() }
        // This may have been asked for before the device slept.
        noticeSleep()
        if (!slept) known() else if (needsGrant) watch()
    }

    /** What the server is may be another now: the App runs on off screen as long as that has one there. */
    private fun moved() {
        if (holds != isHeld) {
            holds = isHeld
            hold.hold(holds)
        }
        host.moved()
    }

    // The question and the grant

    private fun known() {
        // First: what follows forgets that the device slept.
        if (isOld) return
        unread = 0
        unreadSince = host.shell.now()
        wait = 0
        server?.setConfirmed(true)
        slept = false
        unsure.toList().also { unsure.clear() }.forEach { it() }
    }

    /** Whether its grant is known to stand, or was not long ago. */
    private val isConfirmed: Boolean
        get() = unread < patience.unconfirmed

    /** Whether anything hangs on the grant. */
    private val needsGrant: Boolean
        get() = !ended && (isAsking || server?.wish != null)

    /**
     * Asks the instance for the grant, now and again and again, while there
     * is a server or a question. A request under way goes on: an App that
     * starts its server over and over must not keep it from failing.
     */
    private fun watch() {
        count()
        noticeSleep()
        if (isReading) return
        watching?.cancel()
        lookedAt = host.shell.now()
        watching =
            scope.launch {
                while (true) {
                    delay(readGrant() ?: break)
                    noticeSleep()
                }
            }
    }

    /** A moment of sleep is let pass: [count] is a step behind, and its timer may be late. */
    private fun noticeSleep() {
        if (isCounting && host.shell.now() - unreadSince - unread > patience.answer) slept = true
    }

    /** The answer that comes now was asked for before the device slept. */
    private val isOld: Boolean
        get() = isReading && host.shell.now() - lookedAt > patience.answer

    /** Reads the grant once; how long until the next time, null for never. */
    private suspend fun readGrant(): Long? {
        lookedAt = host.shell.now()
        if (!needsGrant) return null
        isReading = true
        var old = false
        val said =
            try {
                (withTimeoutOrNull(patience.answer) { host.shell.ask(account.account, app) } == true).also { old = it && isOld }
            } finally {
                isReading = false
            }
        if (ended) return null
        if (old) return 0
        if (said) {
            known()
            return maxOf(patience.again - (host.shell.now() - lookedAt), 0)
        }
        wait = minOf(if (wait == 0L) patience.first else wait * 2, patience.again)
        return wait
    }

    /** For a start that would wait for the next look: the failure may be long over. */
    private suspend fun readOnce() {
        val began = host.shell.now()
        val said = withTimeoutOrNull(patience.answer) { host.shell.ask(account.account, app) } == true
        // One from before the device slept says nothing of now.
        if (said && !ended && host.shell.now() - began <= patience.answer) known()
    }

    /**
     * Counts the time without an answer, whatever becomes of the requests,
     * and has the server wait after too much of it. Every step counts in
     * full, also one in which the server ended.
     */
    private fun count() {
        if (isCounting || !needsGrant) return
        isCounting = true
        unreadSince = host.shell.now() - unread
        scope.launch {
            do {
                delay(patience.step)
                unread += patience.step
                server?.setConfirmed(isConfirmed)
            } while (needsGrant)
            isCounting = false
        }
    }

    private val isOnScreen: Boolean
        get() = !ended && onScreen()

    private inner class Outside : DeviceHttpOutside {
        override val isOnScreen: Boolean
            get() = this@DeviceHttpRun.isOnScreen

        override fun whenSure(then: () -> Unit) {
            noticeSleep()
            if (!slept) return then()
            unsure += then
            watch()
        }

        override fun request(request: Map<String, Any?>) = send(DeviceHttp.REQUEST_EVENT, request)

        override fun left(id: String) = send(DeviceHttp.LEFT_EVENT, mapOf("requestId" to id))

        override fun silent() {
            host.shell.log("the App $app does not run: its server ends")
            stop()
        }

        override fun changed(state: DeviceHttpState) = send(DeviceHttp.CHANGED_EVENT, state.json)

        override fun moved() = this@DeviceHttpRun.moved()
    }

    internal companion object {
        private val OK = mapOf<String, Any?>("ok" to true)

        fun notGranted() = PlatformException("permission_denied", message = "The App is no longer granted this server.")

        fun notConsented() = PlatformException("not_consented", message = "The user of this device did not allow the App a server.")

        private fun unseen() = PlatformException("not_in_front", message = "An App starts its server while the user looks at it.")

        private fun over() = PlatformException("unavailable", message = "The App's session ended.")

        private fun tooMany() = PlatformException("too_many", message = "As many Apps as may answer in the background do.")
    }
}
