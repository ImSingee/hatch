package dev.hatch.shell

import java.io.IOException
import java.net.Inet4Address
import java.net.InetSocketAddress
import java.nio.ByteBuffer
import java.nio.channels.CancelledKeyException
import java.nio.channels.ClosedChannelException
import java.nio.channels.SelectableChannel
import java.nio.channels.SelectionKey
import java.nio.channels.Selector
import java.nio.channels.ServerSocketChannel
import java.nio.channels.SocketChannel
import java.util.concurrent.ConcurrentLinkedQueue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/** The bytes of one connection. */
internal interface DeviceHttpStream {
    /** Gives every piece that comes to [received], until the sender hangs up or the connection fails: [ended]. */
    fun start(received: (ByteArray) -> Unit, ended: () -> Unit)

    /** Sends [data], after the [last] of which nothing follows. [sent] hears once there is room for more, or that the connection failed. */
    fun send(data: ByteArray, last: Boolean, sent: (Boolean) -> Unit)

    /** Closes it. What was sent still goes out; nobody is called any more. */
    fun close()
}

/** A socket that takes connections. */
internal interface DeviceHttpListener {
    val port: Int

    /** Hands over every connection from now on; until then they wait. */
    fun accept(taken: (DeviceHttpStream, DeviceHttpIp) -> Unit)

    /** Takes no more; the job is done once the port is free. */
    fun close(): Job
}

internal fun interface DeviceHttpSockets {
    /** A socket on [address] at [port], or at any that is free for 0; null when it cannot be had. */
    suspend fun listen(address: DeviceHttpIp, port: Int): DeviceHttpListener?
}

/**
 * The sockets of this device: one thread waits for all of them, and calls
 * what it learns of on [scope]'s, in order. The thread starts with the first
 * socket and stays: it costs nothing while it waits.
 */
internal class SystemSockets(
    private val scope: CoroutineScope,
    private val log: (String) -> Unit = {},
    private val open: () -> ServerSocketChannel = ServerSocketChannel::open,
    private val select: () -> Selector = Selector::open,
) : DeviceHttpSockets {
    private val selector by lazy { select().also { Thread(::run, "device-http").apply { isDaemon = true }.start() } }
    private val tasks = ConcurrentLinkedQueue<() -> Unit>()
    private val buffer = ByteBuffer.allocate(PIECE)

    /** Listeners that rest after a connection could not be taken, and until when. */
    private val resting = mutableMapOf<Listener, Long>()

    override suspend fun listen(address: DeviceHttpIp, port: Int): DeviceHttpListener? {
        val answer = CompletableDeferred<Listener?>()
        try {
            selector
        } catch (error: IOException) {
            log("no sockets: ${error.message}")
            return null
        }
        post {
            var channel: ServerSocketChannel? = null
            answer.complete(
                try {
                    channel = open()
                    // The connections of before may still end (`TIME_WAIT`).
                    // Linux gives a port on which a program listens to nobody
                    // else all the same.
                    channel.socket().reuseAddress = true
                    channel.bind(InetSocketAddress(address.address, port), BACKLOG)
                    channel.configureBlocking(false)
                    Listener(channel)
                } catch (error: Exception) {
                    // Whatever it is: somebody waits for this.
                    log("no socket on port $port: ${error.message}")
                    runCatching { channel?.close() }
                    null
                }
            )
        }
        return answer.await()
    }

    private fun post(task: () -> Unit) {
        tasks += task
        selector.wakeup()
    }

    private fun run() {
        while (true) {
            try {
                selector.select(if (resting.isEmpty()) 0 else REST_MILLIS)
                while (true) (tasks.poll() ?: break)()
                val due = System.nanoTime() / 1_000_000
                for (listener in resting.filterValues { it <= due }.keys) {
                    resting -= listener
                    listener.waits()
                }
                val ready = selector.selectedKeys().toList()
                selector.selectedKeys().clear()
                for (key in ready) if (key.isValid) (key.attachment() as Ready).ready(key)
            } catch (error: IOException) {
                log("the sockets of the Apps' servers failed: $error")
            } catch (_: CancelledKeyException) {
                // Closed since it was ready.
            }
        }
    }

    /** Closes [channel] for real: while the selector has its key, the system keeps the socket. */
    private fun free(channel: SelectableChannel) {
        runCatching { channel.close() }
        selector.selectNow()
    }

    private fun interface Ready {
        fun ready(key: SelectionKey)
    }

    private inner class Listener(private val channel: ServerSocketChannel) : DeviceHttpListener, Ready {
        override val port = channel.socket().localPort
        private var taken: ((DeviceHttpStream, DeviceHttpIp) -> Unit)? = null

        override fun accept(taken: (DeviceHttpStream, DeviceHttpIp) -> Unit) = post {
            this.taken = taken
            waits()
        }

        fun waits() {
            if (channel.isOpen) channel.register(selector, SelectionKey.OP_ACCEPT, this)
        }

        override fun ready(key: SelectionKey) {
            val socket =
                try {
                    channel.accept() ?: return
                } catch (error: IOException) {
                    // Too many open files, say: at once it would fail again.
                    log("a connection could not be taken: ${error.message}")
                    key.interestOps(0)
                    resting[this] = System.nanoTime() / 1_000_000 + REST_MILLIS
                    return
                }
            val from = (socket.socket().inetAddress as? Inet4Address)
            if (from == null) return socket.close()
            try {
                socket.configureBlocking(false)
            } catch (_: IOException) {
                return socket.close()
            }
            val stream = Stream(socket)
            val taken = taken
            scope.launch { taken?.invoke(stream, DeviceHttpIp(from)) }
        }

        override fun close(): Job {
            val closed = CompletableDeferred<Unit>()
            post {
                resting -= this
                try {
                    free(channel)
                } finally {
                    closed.complete(Unit)
                }
            }
            return closed
        }
    }

    private inner class Stream(private val channel: SocketChannel) : DeviceHttpStream, Ready {
        private var received: ((ByteArray) -> Unit)? = null
        private var ended: (() -> Unit)? = null
        private var key: SelectionKey? = null
        private var writing: ByteBuffer? = null
        private var last = false
        private var sent: (Boolean) -> Unit = {}

        /** On the caller's thread: nobody is called after [close]. */
        private var closed = false

        override fun start(received: (ByteArray) -> Unit, ended: () -> Unit) = post {
            this.received = received
            this.ended = ended
            try {
                key = channel.register(selector, SelectionKey.OP_READ, this)
            } catch (_: ClosedChannelException) {
                tell(ended)
            }
        }

        override fun send(data: ByteArray, last: Boolean, sent: (Boolean) -> Unit) = post {
            writing = ByteBuffer.wrap(data)
            this.last = last
            this.sent = sent
            write()
        }

        override fun close() {
            closed = true
            post { free(channel) }
        }

        override fun ready(key: SelectionKey) {
            if (key.isReadable) read(key)
            if (key.isValid && key.isWritable) write()
        }

        /** One piece at a time: the next is read once this one was looked at. */
        private fun read(key: SelectionKey) {
            buffer.clear()
            val count =
                try {
                    channel.read(buffer)
                } catch (_: IOException) {
                    -1
                }
            if (count == 0) return
            interest(SelectionKey.OP_READ, false)
            if (count < 0) return tell(ended)
            val piece = buffer.array().copyOf(count)
            tell {
                received?.invoke(piece)
                post { interest(SelectionKey.OP_READ, true) }
            }
        }

        private fun write() {
            val data = writing ?: return
            val done =
                try {
                    channel.write(data)
                    if (data.hasRemaining()) return interest(SelectionKey.OP_WRITE, true)
                    if (last) channel.shutdownOutput()
                    true
                } catch (_: IOException) {
                    false
                }
            writing = null
            interest(SelectionKey.OP_WRITE, false)
            val sent = sent
            // It may have the whole answer, which is out.
            this.sent = {}
            tell { sent(done) }
        }

        private fun interest(what: Int, wanted: Boolean) {
            val key = key?.takeIf { it.isValid } ?: return
            key.interestOps(if (wanted) key.interestOps() or what else key.interestOps() and what.inv())
        }

        private fun tell(what: (() -> Unit)?) {
            scope.launch { if (!closed) what?.invoke() }
        }
    }

    private companion object {
        const val PIECE = 64 * 1024
        const val BACKLOG = 64
        const val REST_MILLIS = 200L
    }
}
