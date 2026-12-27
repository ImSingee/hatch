package dev.hatch.shell

import java.io.ByteArrayOutputStream
import java.time.ZoneOffset
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** The connections open to all servers of this device, whichever account's. One stays until its last answer is out, also when its server ended. */
internal class DeviceHttpConnections(
    /** There is one now, or none any more. */
    private val busy: (Boolean) -> Unit = {},
) {
    private val open = mutableSetOf<DeviceHttpConnection>()

    val isEmpty: Boolean
        get() = open.isEmpty()

    /** Whether [sender] may have one more. */
    fun hasRoom(sender: DeviceHttpIp) = open.size < DeviceHttp.MAX_CONNECTIONS && open.count { it.from == sender } < DeviceHttp.MAX_OF_ONE

    fun start(connection: DeviceHttpConnection) {
        open += connection
        if (open.size == 1) busy(true)
        connection.start()
    }

    fun ended(connection: DeviceHttpConnection) {
        if (open.remove(connection) && open.isEmpty()) busy(false)
    }

    fun close(listening: DeviceHttpServer.Listening) {
        for (connection in open.filter { it.listening === listening }) connection.serverEnded()
    }
}

/**
 * One connection of an App's server: it reads one request, has it judged,
 * hands it to the App and sends the answer, after which it is closed. So
 * what else a sender wrote is never taken for a request.
 */
internal class DeviceHttpConnection(
    private val stream: DeviceHttpStream,
    val from: DeviceHttpIp,
    private val at: DeviceHttp.Address,
    private val server: DeviceHttpServer,
    val listening: DeviceHttpServer.Listening,
) {
    private sealed interface Phase {
        data object Head : Phase

        class Body(val request: DeviceHttp.Judged.LetIn, val letInBy: DeviceHttpServer.LetInBy) : Phase

        /** The App works on it; its id once it is known. */
        class Asks(val id: String?) : Phase

        data object Answers : Phase

        /** The answer is out: the sender may take it and hang up. */
        data object Lasts : Phase

        data object Ended : Phase
    }

    private val servers = server.servers
    private val times = servers.times
    private val scope: CoroutineScope = servers.scope
    private val head = DeviceHttpHead()
    private val body = ByteArrayOutputStream()
    private var method = ""
    private var phase: Phase = Phase.Head

    /** The sender said all it has to say. */
    private var hungUp = false
    private var moved = servers.now()
    private var idle: Job? = null
    private var deadline: Job? = null

    fun start() {
        limit(times.idle, ::finish)
        idle =
            scope.launch {
                while (true) {
                    val left = moved + times.idle - servers.now()
                    // The App's time has a limit of its own.
                    if (phase is Phase.Asks) delay(times.idle) else if (left > 0) delay(left) else return@launch finish()
                }
            }
        server.whenSure {
            if (phase != Phase.Head) return@whenSure
            moved = servers.now()
            limit(times.idle, ::finish)
            stream.start(::received, ::senderEnded)
        }
    }

    /** The server ended: what the App was asked is refused already, and that answer may still go out. */
    fun serverEnded() {
        when (phase) {
            Phase.Answers -> limit(times.last, ::finish)
            Phase.Lasts, Phase.Ended -> Unit
            else -> finish()
        }
    }

    // The request

    private fun received(data: ByteArray) {
        moved = servers.now()
        when (val phase = phase) {
            Phase.Head ->
                when (val read = head.read(data)) {
                    DeviceHttpHead.Read.More -> Unit
                    is DeviceHttpHead.Read.Refused -> refuse(read.status)
                    is DeviceHttpHead.Read.Whole -> judge(read.head, read.body)
                }
            is Phase.Body -> take(data, phase)
            else -> Unit
        }
    }

    private fun judge(head: DeviceHttp.Head, rest: ByteArray) {
        method = head.method
        val (judged, letInBy) =
            try {
                server.judge(head, at, listening)
            } catch (refused: DeviceHttp.Refused) {
                return refuse(refused.status)
            }
        when (judged) {
            is DeviceHttp.Judged.Remember -> own(303, listOf("location" to judged.location, "set-cookie" to judged.cookie), "")
            is DeviceHttp.Judged.LetIn -> {
                val body = Phase.Body(judged, letInBy)
                phase = body
                limit(times.request) { refuse(408) }
                if (rest.size < judged.body && judged.headers["expect"].equals("100-continue", ignoreCase = true)) {
                    stream.send("HTTP/1.1 100 Continue\r\n\r\n".toByteArray(), last = false) {}
                }
                take(rest, body)
            }
        }
    }

    private fun take(data: ByteArray, by: Phase.Body) {
        body.write(data, 0, minOf(data.size, by.request.body - body.size()))
        if (body.size() < by.request.body) return
        phase = Phase.Asks(null)
        limit(times.request, ::tooLate)
        val id =
            try {
                server.ask(by.request, body.toByteArray(), from, by.letInBy, listening) { answer ->
                    if (phase is Phase.Asks) if (answer == null) refuse(503) else answer(answer)
                }
            } catch (refused: DeviceHttp.Refused) {
                return refuse(refused.status)
            }
        body.reset()
        if (phase is Phase.Asks) phase = Phase.Asks(id)
    }

    private fun tooLate() {
        val id = (phase as? Phase.Asks)?.id
        phase = Phase.Asks(null)
        id?.let(server::leave)
        refuse(504)
    }

    private fun senderEnded() {
        hungUp = true
        // Who hangs up while the App works waits for nothing; one that took
        // its answer is done.
        if (phase != Phase.Answers) finish()
    }

    // The answer

    /** An answer of Hatch's own, with a word for whoever sees it in a browser. */
    private fun refuse(status: Int) {
        val word =
            when (status) {
                401 -> "This link is not valid, or no longer. Ask for a new one."
                503 -> "Not available now. Try again in a moment."
                else -> REASONS[status].orEmpty()
            }
        own(status, listOf("content-type" to "text/plain; charset=utf-8"), word)
    }

    private fun own(status: Int, headers: List<Pair<String, String>>, word: String) =
        answer(DeviceHttp.Answer(status, headers + listOf("cache-control" to "no-store", "referrer-policy" to "same-origin"), word.toByteArray()))

    private fun answer(answer: DeviceHttp.Answer) {
        phase = Phase.Answers
        moved = servers.now()
        limit(times.answer, ::finish)
        // What was asked, and by which way in, is nobody's here.
        servers.log("the server of an App answered ${method.takeIf { it in LOGGED } ?: "a request"} from $from with ${answer.status}")
        val hasBody = answer.status != 204 && answer.status != 304
        val text = StringBuilder("HTTP/1.1 ${answer.status} ${REASONS[answer.status].orEmpty()}\r\n")
        for ((name, value) in answer.headers) text.append("$name: $value\r\n")
        if (answer.headers.none { it.first == "date" }) text.append("date: ${DATE.format(ZonedDateTime.now(ZoneOffset.UTC))}\r\n")
        if (hasBody) text.append("content-length: ${answer.body.size}\r\n")
        text.append("connection: close\r\n\r\n")
        send(text.toString().toByteArray() + if (hasBody && method != "HEAD") answer.body else ByteArray(0), 0)
    }

    /** Sends the rest of [data] piece by piece, so that one that is taken slowly is told from one that nobody takes. */
    private fun send(data: ByteArray, start: Int) {
        val end = minOf(start + PIECE, data.size)
        stream.send(data.copyOfRange(start, end), last = end == data.size) { sent ->
            if (phase != Phase.Answers) return@send
            if (!sent) return@send finish()
            moved = servers.now()
            if (end < data.size) return@send send(data, end)
            // Closed with something of the sender's unread, the connection
            // would be reset, and the answer may be lost.
            if (hungUp) return@send finish()
            phase = Phase.Lasts
            limit(times.last, ::finish)
        }
    }

    // Its end

    private fun finish() {
        val was = phase
        if (was == Phase.Ended) return
        phase = Phase.Ended
        idle?.cancel()
        deadline?.cancel()
        (was as? Phase.Asks)?.id?.let(server::leave)
        stream.close()
        servers.connections.ended(this)
    }

    /** [late] is called unless the connection moves on within [millis]. */
    private fun limit(millis: Long, late: () -> Unit) {
        deadline?.cancel()
        deadline =
            scope.launch {
                delay(millis)
                late()
            }
    }

    companion object {
        private const val PIECE = 64 * 1024

        /** Answers a sender for whom there is no room. */
        fun refuse(stream: DeviceHttpStream) {
            stream.start({}, stream::close)
            stream.send("HTTP/1.1 503 Service Unavailable\r\nconnection: close\r\ncontent-length: 0\r\n\r\n".toByteArray(), last = true) { stream.close() }
        }

        /** The methods the log may have: the sender writes what they like. */
        private val LOGGED = setOf("GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS")

        private val DATE = DateTimeFormatter.ofPattern("EEE, dd MMM yyyy HH:mm:ss 'GMT'", Locale.US)

        private val REASONS =
            mapOf(
                200 to "OK", 201 to "Created", 202 to "Accepted", 204 to "No Content", 206 to "Partial Content",
                301 to "Moved Permanently", 302 to "Found", 303 to "See Other", 304 to "Not Modified", 307 to "Temporary Redirect",
                308 to "Permanent Redirect", 400 to "Bad Request", 401 to "Unauthorized", 403 to "Forbidden", 404 to "Not Found",
                405 to "Method Not Allowed", 408 to "Request Timeout", 409 to "Conflict", 410 to "Gone", 411 to "Length Required",
                413 to "Payload Too Large", 415 to "Unsupported Media Type", 421 to "Misdirected Request",
                422 to "Unprocessable Entity", 429 to "Too Many Requests", 431 to "Request Header Fields Too Large",
                500 to "Internal Server Error", 501 to "Not Implemented", 502 to "Bad Gateway", 503 to "Service Unavailable",
                504 to "Gateway Timeout",
            )
    }
}
