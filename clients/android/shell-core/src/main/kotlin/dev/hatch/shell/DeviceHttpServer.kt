package dev.hatch.shell

import java.io.IOException
import java.util.Base64
import java.util.UUID
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** What an App hears of its server, and what the device tells it. */
internal interface DeviceHttpOutside {
    /** Whether the user has the App before them now. */
    val isOnScreen: Boolean

    /**
     * Calls [then] once the App's grant is known to stand: at once, unless
     * the device slept since it was read. Not at all when it does not.
     */
    fun whenSure(then: () -> Unit)

    /** A request that was let in; the App answers it with `respond`. */
    fun request(request: Map<String, Any?>)

    /** Nobody waits for the answer to request [id] any more. The App says something then, whatever it is ([DeviceHttpServer.heard]). */
    fun left(id: String)

    /** The App said nothing: its engine has stopped, or hangs. */
    fun silent()

    /** The state changed ([DeviceHttpServer.said]). */
    fun changed(state: DeviceHttpState)

    /** It listens now, or no longer does, or waits for something else. */
    fun moved()
}

/** How long each wait may take, in milliseconds: whoever is on the network may open a connection, so every one has an end. */
internal data class DeviceHttpTimes(
    /** A connection on which nothing moves. */
    val idle: Long = 15_000,
    /** How long the device stays awake for a sender that may ask and was not let in yet. */
    val unknown: Long = 3_000,
    /** A body on its way in, and the App's work on an answer. */
    val request: Long = 25_000,
    /** An answer on its way out, however slowly it is taken. */
    val answer: Long = 120_000,
    /** What a server that ends lets its last answers take, and a sender who was answered to hang up. */
    val last: Long = 1_000,
    /** How long a request counts as worked on while the App does not say that it is done with it. */
    val work: Long = 120_000,
    /** An App that hears that nobody waits any more says something in this time, or its engine has stopped. */
    val silent: Long = 10_000,
    /** How often a server looks whether the App is still on screen: the UI may hide an App and say nothing of it for a while. */
    val look: Long = 1_000,
)

/** A server's state, as the App hears it. */
data class DeviceHttpState(
    val running: Boolean = false,
    val link: String? = null,
    val addresses: List<String> = emptyList(),
    val port: Int? = null,
    val reason: Reason? = null,
    val inBackground: Boolean = false,
) {
    /** Why nobody can reach a server that has not ended. */
    enum class Reason(val id: String) {
        OFF_SCREEN("off-screen"),
        NO_NETWORK("no-network"),
        NETWORK_CHANGED("network-changed"),
        NO_PORT("no-port"),
        UNCONFIRMED("unconfirmed"),
    }

    val json: Map<String, Any?>
        get() = mapOf("running" to running, "link" to link, "addresses" to addresses, "port" to port, "reason" to reason?.id, "inBackground" to inBackground)
}

/** What the servers of an account's Apps share. */
internal class DeviceHttpServers(
    /** The main thread's: everything about a server happens there. */
    val scope: CoroutineScope,
    /** Milliseconds of a clock that also counts while the device sleeps. */
    val now: () -> Long,
    val keys: DeviceHttpKeys,
    val networks: DeviceHttpNetworks,
    val sockets: DeviceHttpSockets,
    val connections: DeviceHttpConnections,
    val times: DeviceHttpTimes = DeviceHttpTimes(),
    val log: (String) -> Unit = {},
)

/**
 * One App's server: whether it listens follows from what the App asked for,
 * whether the App is on screen, and the networks ([standing]); everything
 * else here carries that out. The desktop core's `device_http.rs` is the
 * same.
 */
internal class DeviceHttpServer(val app: String, val servers: DeviceHttpServers, private val outside: DeviceHttpOutside) {
    class NoPort : Exception()

    class Ended : Exception()

    /** What let a request in. */
    class LetInBy(val access: DeviceHttp.Access, val key: String)

    /** A request the App was handed and is not done with. */
    private class Handed(
        /** Who waits for the answer. Without one it still counts: the App goes on with what a sender left behind. */
        var waits: ((DeviceHttp.Answer?) -> Unit)?,
        val at: Long,
    )

    /** The sockets of a server, one for each network, all on the same port. */
    class Listening(val places: List<DeviceHttpPlace>, val port: Int, val listeners: List<DeviceHttpListener>) {
        var stands = true
            internal set
    }

    private sealed interface Standing {
        data object Listens : Standing

        data class Waits(val reason: DeviceHttpState.Reason) : Standing

        data object Ended : Standing
    }

    var wish: DeviceHttp.Wish? = null
        private set

    private var isOnScreen = outside.isOnScreen

    /** The network changed under a server everyone may ask, and the user has not seen the App since. */
    private var changed = !isOnScreen
    private var places = emptyList<DeviceHttpPlace>()
    private var listening: Listening? = null

    /** The sockets closed last, until they are. */
    private val closing = mutableListOf<Job>()
    private var settling: CompletableDeferred<Unit>? = null
    private var looking: Job? = null

    /** No port could be had. */
    private var failed = false
    private var ended = false

    /** Whether the App's grant stands could not be learned for a while. */
    private var unconfirmed = false
    private val handed = mutableMapOf<String, Handed>()

    /** How often the App said something. */
    private var words = 0
    private var told = DeviceHttpState()

    // What the App and the device ask for

    /**
     * Starts it, or gives the running one other options; the state once it
     * listens where it can. A failed one changes nothing but that a server
     * without a port ends. Throws [Ended], [NoPort] and [IOException].
     */
    suspend fun start(wish: DeviceHttp.Wish): DeviceHttpState {
        if (ended) throw Ended()
        servers.keys.key(app)
        val before = this.wish
        this.wish = wish
        if (before == null) places = servers.networks.places() else goesTo(servers.networks.places())
        failed = false
        // Other rules, or another port: what is open is not what was asked for.
        if (before?.access != wish.access || wish.port != null && wish.port != listening?.port) pause()
        look()
        lookAgain()
        settle()
        if (failed) {
            stop()
            throw NoPort()
        }
        // It may be another state than the one of before without a socket's move.
        outside.moved()
        return said
    }

    /** Ends it at once, and tells the App. */
    fun stop() {
        if (wish == null) return
        wish = null
        close()
        tell()
        outside.moved()
    }

    /** The App's session is gone, and with it the server for good. */
    fun end() {
        ended = true
        wish = null
        close()
        outside.moved()
    }

    /** Whether others can reach it now. */
    val isOpen: Boolean
        get() = listening != null

    /** Whether the App's grant is known to stand. Until it is, nobody is let in, but nothing has ended. */
    fun setConfirmed(confirmed: Boolean) {
        if (unconfirmed != confirmed) return
        unconfirmed = !confirmed
        reconsider()
    }

    /** The App said something: its engine runs. */
    fun heard() {
        words++
    }

    /** A new key: who has the link of before is let in no more. Throws [IOException]. */
    fun renew(): DeviceHttpState {
        servers.keys.renew(app)
        told = said
        return told
    }

    /** The App may be on screen now, or have left it. */
    fun look() {
        val now = outside.isOnScreen
        if (now == isOnScreen) return
        isOnScreen = now
        if (now) {
            changed = false
            failed = false
        }
        reconsider()
    }

    /** This device may be in other networks now. */
    fun networkChanged() {
        look()
        if (!goesTo(servers.networks.places())) return
        failed = false
        reconsider()
    }

    /**
     * The device is in [now]; whether that is elsewhere, which the user did
     * not see if the App is off screen. The next network may give it the same
     * address, but never the same [DeviceHttpPlace.id].
     */
    private fun goesTo(now: List<DeviceHttpPlace>): Boolean {
        if (now == places) return false
        places = now
        if (!isOnScreen) changed = true
        return true
    }

    // Requests

    /**
     * Hands the App a request that [by] let in. [answered] gets its answer,
     * or null when it or its server is gone. Returns the request's id.
     * Throws [DeviceHttp.Refused].
     */
    fun ask(request: DeviceHttp.Judged.LetIn, body: ByteArray, from: DeviceHttpIp, letInBy: LetInBy, by: Listening, answered: (DeviceHttp.Answer?) -> Unit): String {
        look()
        val now = servers.now()
        handed.values.removeAll { now - it.at >= servers.times.work }
        // What let it in may have ended while the body came in, though the
        // server listens again by other rules.
        if (!by.stands || handed.size >= DeviceHttp.MAX_HANDED) throw DeviceHttp.Refused(503)
        // Or the link was renewed.
        if (letInBy.access == DeviceHttp.Access.LINK && letInBy.key != servers.keys.known(app)) throw DeviceHttp.Refused(401)
        val id = UUID.randomUUID().toString()
        handed[id] = Handed(answered, now)
        val text = DeviceHttp.utf8(body)
        outside.request(
            mapOf(
                "requestId" to id,
                "method" to request.method,
                "path" to request.path,
                "query" to request.query,
                "headers" to request.headers,
                "body" to (text ?: Base64.getEncoder().encodeToString(body)),
                "encoding" to if (text == null) "base64" else "utf8",
                "from" to from.toString(),
                "access" to letInBy.access.id,
            )
        )
        return id
    }

    /** The App's answer to request [id], with which it is done; whether somebody still waited for it. */
    fun respond(id: String, answer: DeviceHttp.Answer): Boolean {
        val waits = handed.remove(id)?.waits ?: return false
        waits(answer)
        return true
    }

    /** The App gave no answer that can be sent to request [id]. */
    fun refuse(id: String) {
        respond(id, DeviceHttp.Answer(500, emptyList(), ByteArray(0)))
    }

    /** Nobody waits for the answer to request [id] any more, if anyone did: the App hears it, and has to show that it runs. */
    fun leave(id: String) {
        val one = handed[id]?.takeIf { it.waits != null } ?: return
        one.waits = null
        outside.left(id)
        expectWord()
    }

    /** Whoever waited is gone, and the App knows: an engine that runs says something then. */
    private fun expectWord() {
        val before = words
        servers.scope.launch {
            delay(servers.times.silent)
            if (wish != null && words == before) outside.silent()
        }
    }

    // The state

    private val standing: Standing
        get() {
            val wish = wish ?: return Standing.Ended
            return when {
                unconfirmed -> Standing.Waits(DeviceHttpState.Reason.UNCONFIRMED)
                places.isEmpty() -> Standing.Waits(DeviceHttpState.Reason.NO_NETWORK)
                isOnScreen -> Standing.Listens
                !wish.background -> Standing.Waits(DeviceHttpState.Reason.OFF_SCREEN)
                wish.access == DeviceHttp.Access.OPEN && changed -> Standing.Waits(DeviceHttpState.Reason.NETWORK_CHANGED)
                else -> Standing.Listens
            }
        }

    private val reason: DeviceHttpState.Reason?
        get() =
            when (val standing = standing) {
                is Standing.Waits -> standing.reason
                Standing.Listens -> DeviceHttpState.Reason.NO_PORT.takeIf { failed }
                Standing.Ended -> null
            }

    /** Its state, as the App hears it. */
    val said: DeviceHttpState
        get() {
            val wish = wish ?: return DeviceHttpState()
            val state = DeviceHttpState(running = true, reason = reason, inBackground = wish.background)
            val listening = listening
            if (state.reason != null || listening == null) return state
            val addresses = listening.places.map { DeviceHttp.Address(it.address, listening.port).origin }
            val key = if (wish.access == DeviceHttp.Access.LINK) servers.keys.known(app) else null
            val link = addresses.firstOrNull()?.let { if (key == null) "$it/" else "$it/?${DeviceHttp.KEY}=$key" }
            return state.copy(port = listening.port, addresses = addresses, link = link)
        }

    /** Tells the App its state, unless it knows. */
    private fun tell() {
        val now = said
        if (ended || told == now) return
        told = now
        outside.changed(now)
        outside.moved()
    }

    /** Whether what listens is what should. */
    private val isSettled: Boolean
        get() = if (standing != Standing.Listens) listening == null else listening?.let { it.places == places } ?: failed

    // The sockets

    /** Nothing listens from now on, and nobody waits for an answer; whether anyone did. */
    private fun close(): Boolean {
        val was = listening
        listening = null
        was?.stands = false
        val waiting = handed.filterValues { it.waits != null }
        for ((id, one) in waiting) {
            val waits = one.waits
            one.waits = null
            outside.left(id)
            waits?.invoke(null)
        }
        if (was != null) {
            servers.connections.close(was)
            closing += was.listeners.map { it.close() }
            outside.moved()
        }
        return waiting.isNotEmpty()
    }

    /** [close] for a server that goes on, if the App still runs. */
    private fun pause() {
        if (close()) expectWord()
    }

    /** Closes at once what should not listen, and has the rest opened. */
    private fun reconsider() {
        if (!isSettled) pause()
        if (isSettled) tell() else servers.scope.launch { settle() }
    }

    /** Opens the sockets the state asks for, as long as it asks for others. */
    private suspend fun settle() {
        val done =
            settling
                ?: CompletableDeferred<Unit>().also {
                    settling = it
                    // Not the caller's: one that is given up leaves none half done.
                    servers.scope.launch { open(it) }
                }
        done.await()
    }

    private suspend fun open(done: CompletableDeferred<Unit>) {
        while (!isSettled) {
            pause()
            val places = places
            val wished = wish?.port
            // The port they had is free then.
            val closed = closing.toList()
            closing.clear()
            closed.forEach { it.join() }
            val opened = listen(places, listOfNotNull(wished, servers.keys.port(app)))
            // It ended, moved or was asked for another port meanwhile: these
            // are not the ones.
            if (standing != Standing.Listens || this.places != places || wish?.port != wished) {
                closing += opened?.listeners.orEmpty().map { it.close() }
                continue
            }
            if (opened == null) {
                servers.log("no port is free for the server of an App")
                failed = true
                continue
            }
            try {
                servers.keys.keep(app, opened.port)
            } catch (error: IOException) {
                servers.log("could not keep the port of an App's server: $error")
            }
            listening = opened
            for ((listener, place) in opened.listeners.zip(places)) accept(listener, place, opened)
            outside.moved()
        }
        // Nothing waits between the last look and this.
        settling = null
        tell()
        done.complete(Unit)
    }

    /** A socket in each of [places], all on one port: the first of [ports] that is free everywhere, or any other. */
    private suspend fun listen(places: List<DeviceHttpPlace>, ports: List<Int>): Listening? {
        // The system's pick for one network may be taken in another.
        for (wish in ports + List(5) { 0 }) {
            var port = wish
            val listeners = mutableListOf<DeviceHttpListener>()
            for (place in places) {
                val listener = servers.sockets.listen(place.address, port) ?: break
                port = listener.port
                listeners += listener
            }
            if (places.isNotEmpty() && listeners.size == places.size) return Listening(places, port, listeners)
            listeners.map { it.close() }.forEach { it.join() }
        }
        return null
    }

    private fun accept(listener: DeviceHttpListener, place: DeviceHttpPlace, listening: Listening) {
        val at = DeviceHttp.Address(place.address, listening.port)
        listener.accept { stream, from ->
            // Near only. Who is not gets no answer at all.
            if (!listening.stands || !place.isNear(from)) return@accept stream.close()
            look()
            serve(stream, from, at, listening)
        }
    }

    /** Answers the request of one connection. */
    fun serve(stream: DeviceHttpStream, from: DeviceHttpIp, at: DeviceHttp.Address, by: Listening) {
        if (!by.stands) return stream.close()
        if (!servers.connections.hasRoom(from)) return DeviceHttpConnection.refuse(stream)
        servers.connections.start(DeviceHttpConnection(stream, from, at, this, by))
    }

    /** Calls [then] once the server may take a request ([DeviceHttpOutside.whenSure]). */
    fun whenSure(then: () -> Unit) = outside.whenSure(then)

    /** Judges a request that [by] took, by the rules of now. Throws [DeviceHttp.Refused]. */
    fun judge(head: DeviceHttp.Head, at: DeviceHttp.Address, by: Listening): Pair<DeviceHttp.Judged, LetInBy> {
        val access = wish?.access?.takeIf { by.stands } ?: throw DeviceHttp.Refused(503)
        val key = servers.keys.known(app) ?: throw DeviceHttp.Refused(503)
        return DeviceHttp.judge(head, at, access, key) to LetInBy(access, key)
    }

    /** Looks again and again while there is a server. */
    private fun lookAgain() {
        if (looking != null) return
        looking =
            servers.scope.launch {
                while (wish != null) {
                    delay(servers.times.look)
                    if (wish != null) look()
                }
                looking = null
            }
    }
}
