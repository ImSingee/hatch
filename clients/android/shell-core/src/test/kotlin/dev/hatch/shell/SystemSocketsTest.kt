package dev.hatch.shell

import java.io.IOException
import java.net.InetSocketAddress
import java.net.Socket
import java.nio.channels.Selector
import java.nio.channels.ServerSocketChannel
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFails
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.async
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout

/** The sockets themselves, on this machine alone. */
class SystemSocketsTest {
    private val main = Executors.newSingleThreadExecutor()
    private val scope = CoroutineScope(main.asCoroutineDispatcher())
    private val sockets = SystemSockets(scope)

    @AfterTest
    fun finish() {
        main.shutdown()
    }

    /** Too many open files, say. */
    @Test
    fun `a socket that cannot be made is none, and the next one may be`() {
        var fails = true
        var none = true
        fun <T> orFail(failing: Boolean, make: () -> T) = if (failing) throw IOException("too many open files") else make()
        val sockets = SystemSockets(scope, open = { orFail(fails, ServerSocketChannel::open) }, select = { orFail(none, Selector::open) })
        assertNull(onMain { sockets.listen(DeviceHttpIp.LOCALHOST, 0) })
        none = false
        assertNull(onMain { sockets.listen(DeviceHttpIp.LOCALHOST, 0) })
        fails = false
        assertNull(onMain { sockets.listen(DeviceHttpIp.LOCALHOST, 70_000) })
        val listener = assertNotNull(onMain { sockets.listen(DeviceHttpIp.LOCALHOST, 0) })
        onMain { listener.close().join() }
    }

    private fun <T> onMain(block: suspend () -> T): T = runBlocking { withTimeout(20_000) { scope.async { block() }.await() } }

    private fun listen(port: Int = 0) = onMain { sockets.listen(DeviceHttpIp.LOCALHOST, port) }

    private fun connect(port: Int) = Socket().also { it.connect(InetSocketAddress("127.0.0.1", port), 5_000) }.also { it.soTimeout = 20_000 }

    @Test
    fun `it takes what is said and sends an answer whole to one who reads late`() {
        val listener = assertNotNull(listen())
        val heard = CompletableDeferred<Int>()
        val gone = CompletableDeferred<Unit>()
        val answer = ByteArray(5_000_000) { (it % 251).toByte() }
        val asked = 1_000_000
        listener.accept { stream, from ->
            assertEquals(DeviceHttpIp.LOCALHOST, from)
            var count = 0
            stream.start(
                {
                    count += it.size
                    if (count == asked) {
                        heard.complete(count)
                        stream.send(answer.copyOf(4_000_000), last = false) { stream.send(answer.copyOfRange(4_000_000, answer.size), last = true) {} }
                    }
                },
                { gone.complete(Unit) },
            )
        }
        connect(listener.port).use {
            it.getOutputStream().write(ByteArray(asked))
            assertEquals(asked, runBlocking { withTimeout(20_000) { heard.await() } })
            // To its end: nothing follows the last piece.
            assertContentEquals(answer, it.getInputStream().readBytes())
        }
        runBlocking { withTimeout(20_000) { gone.await() } }
        onMain { listener.close().join() }
    }

    /** The port is free as soon as the job says so, though its connections go on or have just ended. */
    @Test
    fun `a port that was let go is free at once`() {
        val port = assertNotNull(listen()).let { onMain { it.close().join() }; it.port }
        repeat(50) {
            val listener = assertNotNull(listen(port), "round $it")
            assertNull(listen(port))
            val streams = mutableListOf<DeviceHttpStream>()
            val both = List(2) { CompletableDeferred<Unit>() }
            listener.accept { stream, _ ->
                stream.start({}, {})
                streams += stream
                both[streams.size - 1].complete(Unit)
            }
            val senders = List(2) { connect(port) }
            onMain { both.joinAll() }
            onMain { streams[0].close() }
            onMain { listener.close().join() }
            assertFails { connect(port).use { late -> late.getInputStream().read().also { read -> check(read >= 0) } } }
            senders.forEach { sender -> sender.close() }
        }
    }

    @Test
    fun `one who hangs up is heard of once, and never after the end`() {
        val listener = assertNotNull(listen())
        val ends = AtomicInteger()
        val closed = CompletableDeferred<Unit>()
        val first = CompletableDeferred<Unit>()
        var count = 0
        listener.accept { stream, _ ->
            if (count++ == 0) {
                stream.start({}) {
                    ends.incrementAndGet()
                    first.complete(Unit)
                }
            } else {
                stream.start({}, ends::incrementAndGet)
                stream.close()
                closed.complete(Unit)
            }
        }
        connect(listener.port).close()
        runBlocking { withTimeout(20_000) { first.await() } }
        connect(listener.port).use { sender ->
            runBlocking { withTimeout(20_000) { closed.await() } }
            assertTrue(sender.getInputStream().read() < 0)
        }
        onMain { listener.close().join() }
        assertEquals(1, ends.get())
    }
}
