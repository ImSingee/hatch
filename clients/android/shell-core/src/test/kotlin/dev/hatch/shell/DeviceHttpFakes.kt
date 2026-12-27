package dev.hatch.shell

import java.io.ByteArrayOutputStream
import java.nio.file.Files
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent

/** An answer as it came over a connection. */
class ReceivedAnswer(val status: Int, val headers: Map<String, List<String>>, val body: ByteArray) {
    val text: String
        get() = String(body)

    companion object {
        fun of(data: ByteArray): ReceivedAnswer? {
            val text = String(data, Charsets.ISO_8859_1)
            val end = text.indexOf("\r\n\r\n").takeIf { it >= 0 } ?: return null
            val lines = text.take(end).split("\r\n")
            val headers = lines.drop(1).groupBy({ it.substringBefore(": ") }, { it.substringAfter(": ") })
            return ReceivedAnswer(lines[0].split(' ')[1].toInt(), headers, data.copyOfRange(end + 4, data.size))
        }
    }
}

/** A connection without a network, and who is at its other end. */
internal class Pipe : DeviceHttpStream {
    private var received: ((ByteArray) -> Unit)? = null
    private var ended: (() -> Unit)? = null
    private val out = ByteArrayOutputStream()
    private val held = mutableListOf<() -> Unit>()

    /** The sender takes what it is sent. */
    var takes = true
        set(value) {
            field = value
            if (value) held.toList().also { held.clear() }.forEach { it() }
        }

    var closed = false
        private set

    /** Nothing follows what was sent. */
    var last = false
        private set

    val sent: ByteArray
        get() = out.toByteArray()

    val answer: ReceivedAnswer?
        get() = ReceivedAnswer.of(sent)

    fun say(text: String) = say(text.toByteArray())

    fun say(bytes: ByteArray) {
        if (!closed) received?.invoke(bytes)
    }

    fun hangUp() {
        if (!closed) ended?.invoke()
    }

    override fun start(received: (ByteArray) -> Unit, ended: () -> Unit) {
        this.received = received
        this.ended = ended
    }

    override fun send(data: ByteArray, last: Boolean, sent: (Boolean) -> Unit) {
        val go = {
            out.write(data)
            this.last = last
            if (!closed) sent(true)
        }
        if (takes) go() else held += go
    }

    override fun close() {
        closed = true
    }
}

/** The device's sockets, in memory. */
internal class PlayedSockets : DeviceHttpSockets {
    /** What listens: address and port. */
    val open = mutableMapOf<Pair<DeviceHttpIp, Int>, Listener>()

    /** Ports that other programs have. */
    val taken = mutableSetOf<Int>()

    /** No port is to be had. */
    var full = false

    /** Every answer waits for this. */
    var hold: CompletableDeferred<Unit>? = null
    private var next = 40_000

    inner class Listener(private val at: Pair<DeviceHttpIp, Int>) : DeviceHttpListener {
        override val port = at.second
        private var take: ((DeviceHttpStream, DeviceHttpIp) -> Unit)? = null

        override fun accept(taken: (DeviceHttpStream, DeviceHttpIp) -> Unit) {
            take = taken
        }

        override fun close(): Job {
            open -= at
            return CompletableDeferred(Unit)
        }

        fun connect(from: DeviceHttpIp) = Pipe().also { take!!(it, from) }
    }

    override suspend fun listen(address: DeviceHttpIp, port: Int): DeviceHttpListener? {
        hold?.await()
        val at = address to if (port == 0) next++ else port
        if (full || at in open || at.second in taken) return null
        return Listener(at).also { open[at] = it }
    }

    fun connect(port: Int, from: DeviceHttpIp = SENDER, to: DeviceHttpIp = HERE.address): Pipe? = open[to to port]?.connect(from)

    companion object {
        val HERE = DeviceHttpPlace(DeviceHttpIp(192, 168, 1, 7), DeviceHttpIp.mask(24), id = 1)
        val SENDER = DeviceHttpIp(192, 168, 1, 40)
    }
}

/** The main thread, whose time moves only as a test says. */
@OptIn(ExperimentalCoroutinesApi::class)
internal class PlayedThread {
    val scope = TestScope(StandardTestDispatcher())
    val now: Long
        get() = scope.testScheduler.currentTime

    fun settle() = scope.runCurrent()

    fun pass(millis: Long) {
        scope.advanceTimeBy(millis)
        scope.runCurrent()
    }

    /** What [block] answers without any time passing. */
    fun <T> now(block: suspend () -> T): T {
        val answer = scope.async { runCatching { block() } }
        settle()
        return answer.getCompleted().getOrThrow()
    }
}

/** An App with a server. */
internal class ServedApp(
    val thread: PlayedThread = PlayedThread(),
    app: String = "app1",
    beside: ServedApp? = null,
    kept: String? = null,
    times: DeviceHttpTimes = DeviceHttpTimes(),
    memory: Long = 1L shl 40,
) : DeviceHttpOutside {
    var places = listOf(PlayedSockets.HERE)
    val sockets: PlayedSockets = beside?.sockets ?: PlayedSockets()
    val directory = Files.createTempDirectory("device-http").toFile().also { it.deleteOnExit() }
    val busy = mutableListOf<Boolean>()
    val log = mutableListOf<String>()
    val servers: DeviceHttpServers =
        DeviceHttpServers(
            thread.scope,
            { thread.now },
            DeviceHttpKeys(directory.also { if (kept != null) it.resolve(DeviceHttpKeys.FILE_NAME).writeText(kept) }),
            { places },
            sockets,
            beside?.servers?.connections ?: DeviceHttpConnections({ busy += it }, DeviceHttpMemory(memory)),
            times,
            { log += it },
        )

    override var isOnScreen = true
    val requests = mutableListOf<Map<String, Any?>>()
    val gone = mutableListOf<String>()
    var silences = 0
    val states = mutableListOf<DeviceHttpState>()

    /** Answers every request at once, when set. */
    var answers: ((Map<String, Any?>) -> DeviceHttp.Answer)? = null

    /** Says something once it hears that nobody waits, as an App that runs. */
    var speaks = false
    val server: DeviceHttpServer = DeviceHttpServer(app, servers, this)

    override fun whenSure(then: () -> Unit) = then()

    override fun request(request: Map<String, Any?>) {
        requests += request
        answers?.let { server.respond(request["requestId"] as String, it(request)) }
    }

    override fun left(id: String) {
        gone += id
        if (speaks) thread.scope.async { server.heard() }
    }

    override fun silent() {
        silences++
    }

    override fun changed(state: DeviceHttpState) {
        states += state
    }

    override fun moved() = Unit

    fun start(wish: DeviceHttp.Wish = DeviceHttp.Wish(DeviceHttp.Access.OPEN)): Int = checkNotNull(thread.now { server.start(wish) }.port)

    /** The id of request number [count]. */
    fun id(count: Int = 1) = requests[count - 1]["requestId"] as String

    /** Someone asks at [port]. */
    fun ask(port: Int, rest: String = "\r\n", path: String = "/", method: String = "POST"): Pipe =
        checkNotNull(sockets.connect(port)).also {
            it.say("$method $path HTTP/1.1\r\nHost: 192.168.1.7:$port\r\n$rest")
            thread.settle()
        }
}
