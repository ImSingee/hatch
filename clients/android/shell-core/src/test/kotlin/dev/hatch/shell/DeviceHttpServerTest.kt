package dev.hatch.shell

import dev.hatch.shell.DeviceHttp.Access
import dev.hatch.shell.DeviceHttp.Wish
import dev.hatch.shell.DeviceHttpState.Reason
import java.io.File
import java.io.IOException
import java.net.Inet4Address
import java.net.InetAddress
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async

/** An App's server without a network, on a clock of its own. */
class DeviceHttpServerTest {
    private val yes = DeviceHttp.Answer(200, emptyList(), "yes".toByteArray())

    private fun ServedApp.get(port: Int, path: String = "/", method: String = "GET") = ask(port, path = path, method = method).answer

    @Test
    fun `a server ends at once and comes back on its port with its key`() {
        val app = ServedApp()
        app.answers = { yes }
        val port = app.start(Wish())
        val link = assertNotNull(app.server.said.link)
        val path = link.removePrefix("http://192.168.1.7:$port")
        assertEquals(listOf("http://192.168.1.7:$port"), app.server.said.addresses)
        assertTrue(path.startsWith("/?key="))
        val answer = assertNotNull(app.get(port, path))
        assertEquals(200 to "yes", answer.status to answer.text)
        assertEquals(listOf("3"), answer.headers["content-length"])
        val refused = assertNotNull(app.get(port))
        assertEquals(401 to "This link is not valid, or no longer. Ask for a new one.", refused.status to refused.text)
        assertEquals(listOf("no-store"), refused.headers["cache-control"])

        app.server.stop()
        assertEquals(DeviceHttpState(), app.server.said)
        assertEquals(DeviceHttpState(), app.states.last())
        assertTrue(app.sockets.open.isEmpty())
        assertEquals(link, app.thread.now { app.server.start(Wish()) }.link)

        // A new key: the link given away is worth nothing.
        assertNotEquals(link, app.server.renew().link)
        assertEquals(401, app.get(port, path)?.status)
        // The same after the app was started again.
        val kept = DeviceHttpKeys(app.directory)
        assertEquals(port, kept.port("app1"))
        assertEquals(app.servers.keys.known("app1"), kept.known("app1"))
    }

    @Test
    fun `it takes a port another program has from nobody`() {
        val app = ServedApp()
        app.sockets.taken += 8421
        val port = app.start(Wish(Access.OPEN, port = 8421))
        assertNotEquals(8421, port)
        app.sockets.full = true
        assertFailsWith<DeviceHttpServer.NoPort> { app.thread.now { app.server.start(Wish(Access.OPEN, port = 8500)) } }
        assertEquals(DeviceHttpState(), app.states.last())
    }

    /** All its addresses have one port, whatever is free in only one of the networks. */
    @Test
    fun `it has one port in every network`() {
        val app = ServedApp()
        val ethernet = DeviceHttpPlace(DeviceHttpIp(10, 1, 2, 3), DeviceHttpIp.mask(8), id = 2)
        app.places += ethernet
        val beside = ServedApp(app.thread, "app2", beside = app)
        beside.places = listOf(ethernet)
        val taken = beside.start(Wish(Access.OPEN, port = 8421))
        val port = app.start(Wish(Access.OPEN, port = taken))
        assertNotEquals(taken, port)
        assertEquals(listOf("http://192.168.1.7:$port", "http://10.1.2.3:$port"), app.server.said.addresses)
        assertEquals(3, app.sockets.open.size)
    }

    @Test
    fun `the port asked for last is the one`() {
        val app = ServedApp()
        val hold = CompletableDeferred<Unit>()
        app.sockets.hold = hold
        val states = listOf(8421, 8422).map { app.thread.scope.async { app.server.start(Wish(Access.OPEN, port = it)) } }
        app.thread.settle()
        hold.complete(Unit)
        app.thread.settle()
        assertEquals(listOf<Int?>(8422, 8422), states.map { it.getCompleted().port })
        assertEquals(setOf(PlayedSockets.HERE.address to 8422), app.sockets.open.keys)
    }

    /** What was opened for a server that ended meanwhile closes again. */
    @Test
    fun `a server that ends as it starts leaves nothing open`() {
        val app = ServedApp()
        val hold = CompletableDeferred<Unit>()
        app.sockets.hold = hold
        val started = app.thread.scope.async { app.server.start(Wish()) }
        app.thread.settle()
        app.server.stop()
        hold.complete(Unit)
        app.thread.settle()
        assertFalse(started.getCompleted().running)
        assertTrue(app.sockets.open.isEmpty())
    }

    /** What was let in without a key is not handed over once one is needed. */
    @Test
    fun `a request under way ends with the access it came by`() {
        val app = ServedApp()
        app.answers = { yes }
        val port = app.start()
        val sender = app.ask(port, "Content-Length: 6\r\n\r\nabc")
        app.thread.now { app.server.start(Wish()) }
        sender.say("def")
        assertNotEquals(200, sender.answer?.status)
        assertTrue(app.requests.isEmpty())
    }

    /** What the App has by then is still answered. */
    @Test
    fun `a new key counts for a request under way`() {
        val app = ServedApp()
        val port = app.start(Wish())
        val key = app.server.said.link?.substringAfter("/?")
        val handed = app.ask(port, path = "/?$key")
        val under = app.ask(port, "Content-Length: 6\r\n\r\nabc", path = "/?$key")
        app.server.renew()
        under.say("def")
        assertEquals(401, under.answer?.status)
        assertEquals(1, app.requests.size)
        assertTrue(app.server.respond(app.id(), yes))
        assertEquals(200, handed.answer?.status)
    }

    @Test
    fun `it listens only while the App is on screen`() {
        val app = ServedApp()
        val port = app.start()
        // Nobody tells it: the UI may hide an App and say nothing.
        app.isOnScreen = false
        app.thread.pass(1_000)
        assertEquals(DeviceHttpState(running = true, reason = Reason.OFF_SCREEN), app.states.last())
        assertTrue(app.sockets.open.isEmpty())
        app.isOnScreen = true
        app.thread.pass(1_000)
        assertEquals(port, app.states.last().port)
        // Nor is anything handed to it in the moment before that is seen.
        val sender = app.ask(port, "Content-Length: 1\r\n\r\n")
        app.isOnScreen = false
        app.log.clear()
        sender.say("a")
        assertTrue(sender.closed && sender.sent.isEmpty())
        assertEquals(emptyList(), app.log)
        assertTrue(app.requests.isEmpty())
        assertFalse(app.server.isOpen)
    }

    @Test
    fun `one that may goes on off screen`() {
        val app = ServedApp()
        val port = app.start(Wish(background = true))
        assertTrue(app.server.said.inBackground)
        app.isOnScreen = false
        app.thread.pass(60_000)
        assertEquals(port, app.server.said.port)
        // Its next network is as good, for those with the link.
        app.places = listOf(app.places.single().copy(id = 2))
        app.server.networkChanged()
        app.thread.settle()
        assertEquals(port, app.server.said.port)
    }

    /** The network an open server was started in is not the one the device came to since: the user has to see it there first. */
    @Test
    fun `an open server waits in another network until the App is seen`() {
        val app = ServedApp()
        val port = app.start(Wish(Access.OPEN, background = true))
        app.isOnScreen = false
        app.server.look()
        // The same place: nothing changed.
        app.server.networkChanged()
        app.thread.settle()
        assertTrue(app.server.isOpen)
        val here = app.places
        for (next in listOf(here.map { it.copy(id = 2) }, listOf(DeviceHttpPlace(DeviceHttpIp(10, 0, 0, 7), DeviceHttpIp.mask(24), id = 3)))) {
            app.places = next
            app.server.networkChanged()
            assertFalse(app.server.isOpen)
            assertEquals(Reason.NETWORK_CHANGED, app.states.last().reason)
            // Back in the first one, it is no better: the App has not been seen.
            app.places = here
            app.server.networkChanged()
            app.thread.settle()
            assertFalse(app.server.isOpen)
            app.isOnScreen = true
            app.server.look()
            app.thread.settle()
            assertEquals(port, app.states.last().port)
            app.isOnScreen = false
            app.server.look()
        }
        // Nor after a while without any.
        app.places = emptyList()
        app.server.networkChanged()
        assertEquals(Reason.NO_NETWORK, app.states.last().reason)
        app.places = here
        app.server.networkChanged()
        app.thread.settle()
        assertEquals(Reason.NETWORK_CHANGED, app.states.last().reason)
        assertTrue(app.sockets.open.isEmpty())
    }

    @Test
    fun `it waits for a network and for a grant that is known`() {
        val app = ServedApp()
        app.places = emptyList()
        assertEquals(DeviceHttpState(running = true, reason = Reason.NO_NETWORK), app.thread.now { app.server.start(Wish()) })
        app.places = listOf(PlayedSockets.HERE)
        app.server.networkChanged()
        app.thread.settle()
        val link = assertNotNull(app.states.last().link)
        app.server.setConfirmed(false)
        assertEquals(Reason.UNCONFIRMED, app.states.last().reason)
        assertFalse(app.server.isOpen)
        app.server.setConfirmed(true)
        app.thread.settle()
        assertEquals(link, app.states.last().link)
    }

    @Test
    fun `a sender from elsewhere gets no answer`() {
        val near = PlayedSockets.HERE
        for ((sender, isNear) in
            listOf(
                DeviceHttpIp(192, 168, 1, 40) to true, DeviceHttpIp(192, 168, 1, 7) to true,
                DeviceHttpIp(192, 168, 2, 40) to false,
                // A VPN's own addresses, a phone line's, the internet's.
                DeviceHttpIp(100, 100, 3, 4) to false, DeviceHttpIp(10, 0, 0, 2) to false,
                DeviceHttpIp(8, 8, 8, 8) to false, DeviceHttpIp.LOCALHOST to false,
            )) {
            assertEquals(isNear, near.isNear(sender), sender.toString())
        }
        val app = ServedApp()
        val sender = assertNotNull(app.sockets.connect(app.start(), DeviceHttpIp(192, 168, 2, 40)))
        assertTrue(sender.closed)
        assertEquals(0, sender.sent.size)
        assertTrue(app.busy.isEmpty())
    }

    @Test
    fun `a server is reached over Wi-Fi and Ethernet only`() {
        fun place(address: String = "10.0.0.7", isLan: Boolean = true, isVpn: Boolean = false, isOwn: Boolean = false) =
            DeviceHttpPlace.of(DeviceHttpPlace.Network(InetAddress.getByName(address) as Inet4Address, 24, 1, isLan, isVpn, isOwn))
        assertEquals(DeviceHttpPlace(DeviceHttpIp(10, 0, 0, 7), DeviceHttpIp(255, 255, 255, 0), 1), place())
        assertNull(place(isLan = false), "a phone line")
        assertNull(place(isVpn = true), "a VPN over Wi-Fi")
        assertNull(place(isOwn = true), "its own hotspot")
        assertNull(place("169.254.3.4"), "a cable to a computer")
        assertNull(place("127.0.0.1"), "itself")
    }

    @Test
    fun `it hands the App only so many requests and refuses those left as it ends`() {
        val app = ServedApp()
        val port = app.start()
        val waiting = List(DeviceHttp.MAX_HANDED) { app.ask(port) }
        assertEquals(DeviceHttp.MAX_HANDED, app.requests.size)
        assertEquals(503, app.get(port)?.status)
        app.server.stop()
        assertEquals(DeviceHttp.MAX_HANDED, app.gone.size)
        for (sender in waiting) {
            assertEquals(503, sender.answer?.status)
            assertEquals("Not available now. Try again in a moment.", sender.answer?.text)
        }
        app.thread.pass(1_000)
        assertTrue(app.servers.connections.isEmpty)
        assertEquals(listOf(true, false), app.busy)
    }

    /** The App goes on with a request whose sender left: it still counts, until the App is done with it or a long time has passed. */
    @Test
    fun `a sender who left makes no room for another request`() {
        val app = ServedApp()
        val port = app.start()
        fun leave() =
            repeat(DeviceHttp.MAX_HANDED) {
                val sender = app.ask(port)
                sender.hangUp()
                assertEquals(app.requests.last()["requestId"], app.gone.last())
            }
        leave()
        assertEquals(503, app.get(port)?.status)
        // Not once the App is done with one, though nobody waits for that.
        assertFalse(app.server.respond(app.gone[0], yes))
        val next = app.ask(port)
        assertTrue(app.server.respond(app.id(DeviceHttp.MAX_HANDED + 1), yes))
        assertEquals(200, next.answer?.status)

        // Nor for ever after an App that is never done.
        app.ask(port).hangUp()
        assertEquals(503, app.get(port)?.status)
        app.thread.pass(119_000)
        assertEquals(503, app.get(port)?.status)
        app.thread.pass(1_000)
        assertNull(app.get(port))
    }

    /** A slow App says something once nobody waits; one whose engine stopped says nothing at all. */
    @Test
    fun `an App that says nothing is told from a slow one`() {
        for (speaks in listOf(true, false)) {
            val app = ServedApp()
            app.speaks = speaks
            val sender = app.ask(app.start())
            app.thread.pass(24_000)
            assertNull(sender.answer)
            app.thread.pass(1_000)
            assertEquals(504, sender.answer?.status)
            assertEquals(listOf(app.id()), app.gone)
            app.thread.pass(9_000)
            assertEquals(0, app.silences)
            app.thread.pass(1_000)
            assertEquals(if (speaks) 0 else 1, app.silences)
            assertFalse(app.server.respond(app.id(), yes))
        }
    }

    @Test
    fun `one sender has only so many connections, and all together too`() {
        val app = ServedApp()
        app.answers = { yes }
        val port = app.start()
        val open = List(DeviceHttp.MAX_OF_ONE) { assertNotNull(app.sockets.connect(port)) }
        val more = assertNotNull(app.sockets.connect(port))
        assertEquals(503, more.answer?.status)
        assertTrue(more.closed)
        // Not of each App.
        val other = ServedApp(app.thread, "app2", beside = app)
        val its = other.start()
        assertEquals(503, other.sockets.connect(its)?.answer?.status)
        // Another sender has its own, until there are too many of all.
        repeat(DeviceHttp.MAX_CONNECTIONS - DeviceHttp.MAX_OF_ONE) { assertNull(app.sockets.connect(port, DeviceHttpIp(192, 168, 1, 100 + it / 30))?.answer) }
        assertEquals(503, app.sockets.connect(port, DeviceHttpIp(192, 168, 1, 200))?.answer?.status)
        open.forEach { it.hangUp() }
        assertEquals(200, app.get(port)?.status)
    }

    /** As many as may connect, from as many addresses as that takes. */
    private fun ServedApp.crowd(port: Int) = List(DeviceHttp.MAX_CONNECTIONS) { assertNotNull(sockets.connect(port, DeviceHttpIp(192, 168, 1, 100 + it / DeviceHttp.MAX_OF_ONE))) }

    /** They would be more than the memory of many a phone. */
    @Test
    fun `answers that are taken slowly fill only so much memory`() {
        val long = ByteArray(1024 * 1024) { 7 }
        val app = ServedApp(memory = 10L * long.size)
        app.answers = { DeviceHttp.Answer(200, emptyList(), long) }
        val port = app.start()
        fun slow() =
            app.crowd(port).onEach {
                it.takes = false
                it.say("GET / HTTP/1.1\r\nHost: 192.168.1.7:$port\r\n\r\n")
            }
        // Given up, they make room again.
        slow()
        app.thread.pass(15_000)
        assertTrue(app.servers.connections.isEmpty)
        val taken = slow()
        taken.forEach { it.takes = true }
        assertEquals(mapOf<Int?, Int>(200 to 10, 503 to 86), taken.groupingBy { it.answer?.status }.eachCount())
        assertContentEquals(long, taken.first().answer?.body)
        // So do those that are out, though nobody hung up yet.
        taken.last().hangUp()
        assertEquals(200, app.get(port)?.status)
    }

    @Test
    fun `bodies that never end fill only so much memory`() {
        val app = ServedApp(memory = 10L * DeviceHttp.MAX_BODY)
        val port = app.start()
        val most = ByteArray(DeviceHttp.MAX_BODY - 1) { 'a'.code.toByte() }
        repeat(2) {
            val slow = app.crowd(port)
            for (sender in slow) {
                sender.say("POST / HTTP/1.1\r\nHost: 192.168.1.7:$port\r\nContent-Length: ${DeviceHttp.MAX_BODY}\r\n\r\n")
                sender.say(most)
            }
            assertEquals(mapOf<Int?, Int>(null to 10, 503 to 86), slow.groupingBy { sender -> sender.answer?.status }.eachCount())
            // The App has this one now, and another may come.
            slow.first().say("b")
            assertEquals(DeviceHttp.MAX_BODY, (app.requests.last()["body"] as String).length)
            slow.drop(10).forEach { sender -> sender.hangUp() }
            assertNull(app.ask(port, "Content-Length: ${DeviceHttp.MAX_BODY}\r\n\r\n").answer)
            assertEquals(503, app.ask(port, "Content-Length: 1\r\n\r\n").answer?.status)
            app.thread.pass(26_000)
            assertTrue(app.servers.connections.isEmpty)
        }
    }

    /** Else one empty connection after another keeps a phone awake for a night, and nobody would know. */
    @Test
    fun `the device stays awake for those let in`() {
        val app = ServedApp()
        val port = app.start(Wish())
        val key = app.server.said.link?.substringAfter("/?")
        val sender = assertNotNull(app.sockets.connect(port))
        app.thread.pass(2_999)
        assertEquals(listOf(true), app.busy)
        app.thread.pass(1)
        assertEquals(listOf(true, false), app.busy)
        sender.say("GET /?$key HTTP/1.1\r\nHost: 192.168.1.7:$port\r\n\r\n")
        app.thread.pass(20_000)
        assertEquals(listOf(true, false, true), app.busy)
        assertTrue(app.server.respond(app.id(), yes))
        sender.hangUp()
        assertEquals(listOf(true, false, true, false), app.busy)
        assertEquals(200, sender.answer?.status)

        app.log.clear()
        repeat(100) { assertNotNull(app.sockets.connect(port)).hangUp() }
        assertEquals(7, app.log.size)
        assertEquals("64 connections asked the servers of the Apps nothing, the last one from 192.168.1.40", app.log.last())
    }

    /** A sender that says nothing, half a request, or half a body. */
    @Test
    fun `nobody waits for a sender for ever`() {
        val app = ServedApp()
        val port = app.start()
        for (said in listOf("", "GET / HT", "POST / HTTP/1.1\r\nHost: 192.168.1.7:$port\r\nContent-Length: 9\r\n\r\nabc")) {
            val sender = assertNotNull(app.sockets.connect(port))
            sender.say(said)
            app.thread.pass(14_000)
            assertFalse(sender.closed, said)
            app.thread.pass(1_000)
            assertTrue(sender.closed && sender.sent.isEmpty(), said)
        }
        // One that goes on and on, a byte at a time: its head, or its body.
        val head = assertNotNull(app.sockets.connect(port))
        head.say("GET / HTTP/1.1\r\nX: ")
        val body = app.ask(port, "Content-Length: 90000\r\n\r\n")
        repeat(25) {
            head.say("a")
            body.say("a")
            app.thread.pass(1_000)
        }
        assertTrue(head.closed)
        assertEquals(408, body.answer?.status)
        assertTrue(app.requests.isEmpty())
    }

    /** The longest answer comes whole, also after the server ended, to one who takes it in time; one that is not taken is given up. */
    @Test
    fun `a long answer goes out whole`() {
        val app = ServedApp()
        val long = ByteArray(DeviceHttp.MAX_ANSWER) { 7 }
        app.answers = { DeviceHttp.Answer(200, emptyList(), long) }
        val port = app.start()
        val late = assertNotNull(app.sockets.connect(port))
        late.takes = false
        late.say("GET / HTTP/1.1\r\nHost: 192.168.1.7:$port\r\n\r\n")
        app.thread.pass(14_000)
        app.server.stop()
        late.takes = true
        assertContentEquals(long, late.answer?.body)
        assertTrue(late.last)
        // It may take it, and hang up; it need not.
        assertFalse(late.closed)
        app.thread.pass(1_000)
        assertTrue(late.closed)

        app.thread.now { app.server.start(Wish(Access.OPEN)) }
        val never = assertNotNull(app.sockets.connect(port))
        never.takes = false
        never.say("GET / HTTP/1.1\r\nHost: 192.168.1.7:$port\r\n\r\n")
        app.thread.pass(15_000)
        assertTrue(never.closed)
        assertTrue(app.servers.connections.isEmpty)
    }

    @Test
    fun `what an answer has no body for`() {
        val app = ServedApp()
        app.answers = { DeviceHttp.Answer(if (it["path"] == "/none") 204 else 200, emptyList(), "yes".toByteArray()) }
        val port = app.start()
        val head = assertNotNull(app.get(port, method = "HEAD"))
        assertEquals(listOf("3") to "", head.headers["content-length"] to head.text)
        val none = assertNotNull(app.get(port, "/none"))
        assertEquals(204, none.status)
        assertEquals(null to "", none.headers["content-length"] to none.text)
        // A command line tool asks first whether it may send a long body.
        val sender = app.ask(port, "Expect: 100-continue\r\nContent-Length: 3\r\n\r\n")
        val may = "HTTP/1.1 100 Continue\r\n\r\n"
        assertEquals(may, String(sender.sent))
        assertEquals(2, app.requests.size)
        sender.say("abc")
        assertEquals(200, ReceivedAnswer.of(sender.sent.drop(may.length).toByteArray())?.status)
        assertEquals("abc", app.requests.last()["body"])
    }

    // Keys

    @Test
    fun `a key is given away once it is kept, and forgotten for good`() {
        val directory = Files.createTempDirectory("keys").toFile()
        var fails = false
        fun kept() = DeviceHttpKeys(directory).known("app1")
        val keys = DeviceHttpKeys(directory) { file: File, data: ByteArray -> if (fails) throw IOException("full") else file.writeBytes(data) }
        val key = keys.key("app1")
        assertEquals(key, kept())
        fails = true
        assertFailsWith<IOException> { keys.renew("app1") }
        assertEquals(key, keys.known("app1"))
        // The disk still has it; nobody gets in with it, and it goes with the
        // next write, whichever App's.
        assertFailsWith<IOException> { keys.forget("app1") }
        assertNull(keys.known("app1"))
        assertEquals(key, kept())
        fails = false
        keys.forget("app2")
        assertNull(kept())
        // After a sign-out the file would be the next account's.
        keys.end()
        assertFailsWith<IOException> { keys.key("app1") }
        assertNull(kept())
    }
}
