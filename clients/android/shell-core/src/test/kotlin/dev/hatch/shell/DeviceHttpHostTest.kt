package dev.hatch.shell

import dev.hatch.app.core.AppDescription
import dev.hatch.app.core.AppScope
import dev.hatch.app.core.NativeConsentAnswer
import dev.hatch.app.core.NativeConsentPrompt
import dev.hatch.app.core.NativeConsentStore
import dev.hatch.app.core.NativeGrant
import dev.hatch.app.core.NativeGrants
import dev.hatch.app.core.PlatformException
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.util.concurrent.CompletableFuture
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay

/** Who may have a server on this device, and what ends it: the platform's grant, the user's consent, and the screen. */
class DeviceHttpHostTest {
    /** The user, who answers when the test says so. */
    private class User : NativeConsentPrompt {
        val asked = mutableListOf<List<String>>()
        private var answer: CompletableFuture<NativeConsentAnswer>? = null

        /** Given at once, when set. */
        var always: NativeConsentAnswer? = null

        override fun ask(appName: String, capability: String, scope: Map<String, List<String>>, answer: CompletableFuture<NativeConsentAnswer>) {
            asked += scope["access"].orEmpty()
            this.answer = answer
            always?.let(::say)
        }

        fun say(said: NativeConsentAnswer) {
            answer?.complete(said)
        }
    }

    private class Hold(var room: Boolean = true) : AppHold {
        var held = false

        override fun may() = held || room

        override fun hold(held: Boolean): Boolean {
            if (held && !may()) return false
            this.held = held
            return true
        }
    }

    private val thread = PlayedThread()
    private val sockets = PlayedSockets()
    private val avery = DeviceAccount("https://hatch.example.test", "u1")
    private val directory = Files.createTempDirectory("serving").toFile()
    private lateinit var store: NativeConsentStore
    private lateinit var user: User
    private lateinit var host: DeviceHttpHost
    private lateinit var standing: NativeStanding
    private var run: DeviceHttpRun? = null
    private val hold = Hold()

    /** What the instance grants the App, null for no grant for a server; an error when it does not say. */
    private var grants = Result.success<List<String>?>(emptyList())
    private var archived = false

    /** The instance takes the question and never answers. */
    private var hangs = false

    /** How long it takes to answer. */
    private var slow = 0L
    private var reads = 0

    /** How long the device slept, in which no timer moves. */
    private var asleep = 0L

    /** Somebody is connected for whom the device stays awake. */
    private var busy = false
    private var onScreen = true
    private var mayListen: Boolean? = true
    private var places = listOf(PlayedSockets.HERE)
    private val events = mutableListOf<Pair<String, Map<String, Any?>>>()
    private val changes = mutableListOf<List<DeviceHttpServed>>()

    @BeforeTest fun begin() = launch(emptyList())

    @AfterTest
    fun finish() {
        directory.setWritable(true)
        directory.deleteRecursively()
    }

    /** The app starts, and opens the App with a grant for [access]. */
    private fun launch(access: List<String>) {
        store = NativeConsentStore(directory)
        user = User()
        host =
            DeviceHttpHost(
                thread.scope,
                DeviceHttpHost.Shell(
                    store = { store },
                    directory = { directory },
                    ask = { account, app -> standing.ask(account, app) },
                    networks = { places },
                    changed = { changes += it },
                    busy = { busy = it },
                    now = { thread.now + asleep },
                    mayListen = { mayListen },
                ),
                DeviceHttpPatience(),
                sockets,
                DeviceHttpTimes(),
            )
        standing =
            NativeStanding(
                { store },
                { "token-1" to HostUser("u1", "Avery", null) },
                { _, _, _ ->
                    reads++
                    if (hangs) awaitCancellation()
                    app(grants.getOrThrow(), archived).also { delay(slow) }
                },
                { host.apps(it) },
                { account, app, _ -> host.withdrawn(account, app) },
                { account, app -> host.described(account, app) },
                { _, _ -> },
                setOf(DeviceHttp.CAPABILITY),
                EmptyCoroutineContext,
                ending = { account, app, _, granted -> host.ends(account, app, granted) },
            )
        grants = Result.success(access)
        open(access)
    }

    private fun app(access: List<String>?, archived: Boolean = false) =
        AppDescription(
            "garden", "garden", "Garden", "native", 1, "d1", emptyMap(), false, archived,
            if (access == null) NativeGrants.NONE else NativeGrants(listOf(NativeGrant(DeviceHttp.CAPABILITY, mapOf("access" to access)))),
        )

    /** A new run of the App. */
    private fun open(access: List<String>) {
        run?.end()
        events.clear()
        hold.held = false
        run = host.run(avery, app(access), "s1", hold, { onScreen }) { name, data -> events += name to data }?.also { it.gate(user) }
    }

    private fun begin(method: String, args: Map<String, Any?> = emptyMap()): Deferred<Map<String, Any?>> {
        val given = if (method == "respond") runCatching { DeviceHttp.answer(args) } else null
        return thread.scope.async { run!!.answer(method, args, given) }.also { thread.settle() }
    }

    /** A question waits on a thread of its own: what comes of it is there a moment later, on no clock of the test's. */
    private fun until(what: String, met: () -> Boolean) {
        val end = System.nanoTime() + 10_000_000_000
        while (true) {
            thread.settle()
            if (met()) return
            check(System.nanoTime() < end) { "no $what" }
            Thread.sleep(1)
        }
    }

    private fun Deferred<Map<String, Any?>>.end(): Map<String, Any?> {
        until("answer") { isCompleted }
        return getCompleted()
    }

    private fun call(method: String, args: Map<String, Any?> = emptyMap()) = begin(method, args).end()

    private fun start(access: String = "link", background: Boolean = false) = call("start", mapOf("access" to access, "background" to background))

    private fun running() = call("status")["running"] as Boolean

    private fun allow(access: DeviceHttp.Access = DeviceHttp.Access.LINK) = store.record("garden", DeviceHttp.CAPABILITY, access.consent)

    private fun allows(access: DeviceHttp.Access = DeviceHttp.Access.LINK) = store.isConsented("garden", DeviceHttp.CAPABILITY, access.consent)

    private fun check() = thread.now { standing.check(avery.origin) }

    private fun withdraw() = thread.now { standing.withdraw(avery, "garden", DeviceHttp.CAPABILITY) }

    /** The sessions that others can reach. */
    private val reachable: List<String>
        get() = host.served.filter { it.isReachable }.map { it.session }

    private val answer = mapOf("status" to 200, "headers" to emptyMap<String, Any>(), "body" to "", "encoding" to "utf8")

    @Test
    fun `an App answers the network once the user allowed it`() {
        user.always = NativeConsentAnswer.YES
        val state = start()
        assertEquals(true, state["ok"])
        assertEquals(listOf(listOf("link")), user.asked)
        assertEquals(listOf("s1"), reachable)
        assertEquals(host.served, changes.last())

        val port = state["port"] as Int
        val sender = assertNotNull(sockets.connect(port))
        sender.say("POST /water${(state["link"] as String).substringAfter(":$port/")} HTTP/1.1\r\nHost: 192.168.1.7:$port\r\n\r\n")
        val request = events.single { it.first == DeviceHttp.REQUEST_EVENT }.second
        assertEquals("/water", request["path"])
        // An answer that is none: the sender hears so, and the App too.
        val id = mapOf("requestId" to request["requestId"])
        assertEquals("invalid_argument", call("respond", id + answer + ("status" to 99))["code"])
        assertEquals(500, sender.answer?.status)
        assertEquals("not_found", call("respond", id + answer)["code"])

        // The user ends it; the App may start it again, with the same link.
        host.stop("s1")
        assertEquals(emptyList(), host.served)
        assertEquals(DeviceHttp.CHANGED_EVENT to false, events.last().let { it.first to it.second["running"] })
        assertEquals(state["link"], start()["link"])
        assertEquals(1, user.asked.size)
        assertNotEquals(state["link"], call("renewLink")["link"])
    }

    @Test
    fun `a server starts only in front of the user`() {
        allow()
        // As it opens: the UI shows it a moment later.
        onScreen = false
        val opening = begin("start")
        thread.pass(14_000)
        assertFalse(opening.isCompleted)
        onScreen = true
        thread.pass(50)
        assertEquals(true, opening.end()["running"])
        // One that left hears so at once.
        host.stop("s1")
        onScreen = false
        run!!.look()
        assertEquals("not_in_front", begin("start").getCompleted()["code"])
        // One that is never shown waits, but not for ever.
        launch(emptyList())
        val unseen = begin("start")
        thread.pass(15_000)
        assertEquals("not_in_front", unseen.getCompleted()["code"])
        // The App went while the user was asked.
        onScreen = true
        store.revoke("garden", DeviceHttp.CAPABILITY)
        user.always = NativeConsentAnswer.UNANSWERED
        assertEquals("not_in_front", start()["code"])
        assertFalse(allows())
        // It went as the user said yes: that stands, and no server starts.
        user.always = null
        val left = begin("start")
        until("question") { user.asked.size == 2 }
        onScreen = false
        user.say(NativeConsentAnswer.YES)
        assertEquals("not_in_front", left.end()["code"])
        assertTrue(allows())
        assertEquals(emptyList(), host.served)
    }

    @Test
    fun `no server starts against the user or the grant`() {
        user.always = NativeConsentAnswer.YES
        assertEquals("permission_denied", start("open")["code"])
        assertEquals(emptyList(), user.asked)

        // To have a link is not to be open to everyone: that is asked for.
        open(listOf("open"))
        grants = Result.success(listOf("open"))
        start()
        user.always = NativeConsentAnswer.NO
        assertEquals("not_consented", start("open")["code"])
        assertEquals(listOf(listOf("link"), listOf("link", "open")), user.asked)
        // It goes on as it was, and this run asks no more.
        assertNotNull(call("status")["link"])
        start("open")
        assertEquals(2, user.asked.size)
        // Without a consent there is no link to renew.
        assertTrue(withdraw())
        assertEquals("not_consented", call("renewLink")["code"])
    }

    @Test
    fun `what the user or the instance takes back ends at once`() {
        user.always = NativeConsentAnswer.YES
        val first = start()
        withdraw()
        assertEquals(emptyList(), host.served)
        assertTrue(sockets.open.isEmpty())
        assertFalse(running())
        // Allowed again, the links of before lead nowhere.
        val second = start()
        assertEquals(2, user.asked.size)
        assertNotNull(second["link"])
        assertNotEquals(first["link"], second["link"])

        // A server for everyone ends with the grant for it; the user's yes to
        // a link stays, and so does the link.
        grants = Result.success(listOf("open"))
        check()
        assertEquals(true, start("open")["running"])
        grants = Result.success(emptyList())
        check()
        assertFalse(running())
        assertTrue(allows())
        assertFalse(allows(DeviceHttp.Access.OPEN))
        assertEquals(second["link"], start()["link"])
        assertEquals(3, user.asked.size)

        for (gone in listOf(Result.success(null), Result.failure(PlatformException("not_found", message = "")))) {
            grants = Result.success(emptyList())
            check()
            assertEquals(true, start()["running"])
            grants = gone
            check()
            assertFalse(running())
            assertFalse(allows())
            assertEquals("permission_denied", start()["code"])
        }

        // The instance goes on naming the grants of an App that is archived.
        grants = Result.success(emptyList())
        check()
        archived = true
        check()
        val asked = user.asked.size
        assertEquals("permission_denied", start()["code"])
        assertEquals(asked, user.asked.size)
    }

    /** Nothing tells this app that a grant changed: it asks while there is a server, and goes on asking an instance that does not answer. */
    @Test
    fun `a server waits while nobody knows its grant`() {
        allow()
        grants = Result.failure(IOException("offline"))
        val state = start()
        assertEquals(true to null, state["running"] to state["reason"])
        thread.pass(118_000)
        assertEquals(listOf("s1"), reachable)
        thread.pass(2_000)
        assertEquals("unconfirmed", events.last().second["reason"])
        assertEquals(emptyList(), reachable)
        assertTrue(allows())
        // The same link, as soon as the instance says so.
        grants = Result.success(emptyList())
        thread.pass(50_000)
        assertEquals(listOf("s1"), reachable)
        assertEquals(state["link"], call("status")["link"])
        grants = Result.success(null)
        thread.pass(50_000)
        assertEquals(emptyList(), host.served)
        assertFalse(allows())
        // And without a server nothing asks.
        thread.pass(50_000)
        val before = reads
        thread.pass(600_000)
        assertEquals(before, reads)
    }

    /** Whatever the App does meanwhile, and though the request goes on. */
    @Test
    fun `a server waits for an instance that hangs`() {
        allow()
        hangs = true
        repeat(59) {
            assertEquals(null, start()["reason"])
            thread.pass(2_000)
        }
        thread.pass(2_000)
        assertEquals("unconfirmed", call("status")["reason"])
        assertEquals(emptyList(), reachable)
        // One after the other, for 120 seconds: each has its 10 seconds.
        assertEquals(12, reads)
        // A start asks once more, and waits no longer for that.
        val last = begin("start")
        thread.pass(9_000)
        assertFalse(last.isCompleted)
        thread.pass(1_000)
        assertEquals("unconfirmed", last.end()["reason"])
    }

    /** Also one that comes right after the instance looked, and though every answer takes its time. */
    @Test
    fun `a revoke ends a server within a minute`() {
        allow()
        slow = 9_000
        start()
        grants = Result.success(null)
        thread.pass(9_000)
        assertEquals(listOf("s1"), reachable)
        thread.pass(51_000)
        assertEquals(emptyList(), host.served)
    }

    /** What wakes the device is let in once the instance said that the grant still stands. */
    @Test
    fun `a request that wakes the device waits for the grant`() {
        allow()
        val state = start(background = true)
        val port = state["port"] as Int
        val asks = "GET /${(state["link"] as String).substringAfter(":$port/")} HTTP/1.1\r\nHost: 192.168.1.7:$port\r\n\r\n"
        fun requests() = events.count { it.first == DeviceHttp.REQUEST_EVENT }
        thread.pass(1_000)

        asleep += 3_600_000
        hangs = true
        val early = assertNotNull(sockets.connect(port))
        early.say(asks)
        thread.settle()
        assertEquals(0, requests())
        // Nobody says so in time.
        thread.pass(15_000)
        assertTrue(early.closed)
        hangs = false
        thread.pass(10_000)
        val sender = assertNotNull(sockets.connect(port))
        thread.settle()
        sender.say(asks)
        assertEquals(1, requests())

        asleep += 3_600_000
        grants = Result.success(null)
        val late = assertNotNull(sockets.connect(port))
        late.say(asks)
        thread.settle()
        assertEquals(1, requests())
        assertTrue(late.closed)
        assertEquals(emptyList(), host.served)
    }

    /** Also half a minute, and though the instance was asked right before it: it did not answer. */
    @Test
    fun `a short sleep counts too`() {
        for (answered in listOf(true, false)) {
            launch(emptyList())
            allow()
            val port = start(background = true)["port"] as Int
            if (!answered) grants = Result.failure(IOException("offline"))
            thread.pass(51_000)
            asleep += 30_000
            grants = Result.success(null)
            val sender = assertNotNull(sockets.connect(port))
            sender.say("GET / HTTP/1.1\r\nHost: 192.168.1.7:$port\r\n\r\n")
            assertNull(sender.answer, "$answered")
            thread.settle()
            assertTrue(sender.closed, "$answered")
            assertEquals(emptyList(), host.served)
        }
    }

    /** The instance has more time for its answer than a stranger has for a request. */
    @Test
    fun `the device stays awake until a grant is read for a request`() {
        allow()
        val port = start(background = true)["port"] as Int
        thread.pass(1_000)
        asleep += 30_000
        slow = 5_000
        val sender = assertNotNull(sockets.connect(port))
        thread.pass(4_900)
        assertTrue(busy)
        thread.pass(3_000)
        assertTrue(busy)
        thread.pass(200)
        assertFalse(busy)
        assertFalse(sender.closed)
    }

    /** It says what the grant was before the device slept. */
    @Test
    fun `an answer from before the device slept lets nobody in`() {
        allow()
        val port = start(background = true)["port"] as Int
        slow = 5_000
        thread.pass(52_000)
        asleep += 3_600_000
        grants = Result.success(null)
        val sender = assertNotNull(sockets.connect(port))
        thread.pass(4_000)
        sender.say("GET / HTTP/1.1\r\nHost: 192.168.1.7:$port\r\n\r\n")
        assertNull(sender.answer)
        thread.pass(5_000)
        assertTrue(sender.closed)
        assertEquals(emptyList(), host.served)
    }

    /** It also hides no sleep from those who come after it. */
    @Test
    fun `a request after an answer from before the device slept waits for the next one`() {
        allow()
        val state = start(background = true)
        val port = state["port"] as Int
        slow = 5_000
        thread.pass(52_000)
        asleep += 3_600_000
        grants = Result.success(null)
        // The old one is here, the one asked for after it is not.
        thread.pass(5_000)
        val sender = assertNotNull(sockets.connect(port))
        thread.settle()
        sender.say("GET /${(state["link"] as String).substringAfter(":$port/")} HTTP/1.1\r\nHost: 192.168.1.7:$port\r\n\r\n")
        thread.pass(5_000)
        assertEquals(emptyList(), events.filter { it.first == DeviceHttp.REQUEST_EVENT })
        assertTrue(sender.closed)
        assertEquals(emptyList(), host.served)
    }

    /** Nor does it end the wait for an instance that has long said nothing. */
    @Test
    fun `an answer from before the device slept confirms no server`() {
        allow()
        start(background = true)
        grants = Result.failure(IOException("offline"))
        thread.pass(200_000)
        assertEquals("unconfirmed", call("status")["reason"])
        grants = Result.success(emptyList())
        // Between two steps of the time that is counted.
        slow = 4_500
        reads = 0
        while (reads == 0) thread.pass(1_000)
        asleep += 3_600_000
        val before = events.size
        thread.pass(5_000)
        assertEquals(2, reads)
        assertEquals(emptyList(), events.drop(before))
        assertEquals("unconfirmed", call("status")["reason"])
        thread.pass(5_000)
        assertNull(call("status")["reason"])
    }

    /** Its sender connected before the device slept, and is no reason to stay awake until it asks for something. */
    @Test
    fun `a request on a connection from before the device slept waits for the grant`() {
        allow()
        val state = start(background = true)
        val port = state["port"] as Int
        val asks = "POST /${(state["link"] as String).substringAfter(":$port/")} HTTP/1.1\r\nHost: 192.168.1.7:$port\r\nContent-Length: 5\r\n\r\nwater"
        fun requests() = events.filter { it.first == DeviceHttp.REQUEST_EVENT }.map { it.second["body"] }
        thread.pass(1_000)

        val sender = assertNotNull(sockets.connect(port))
        thread.pass(4_000)
        assertFalse(busy)
        asleep += 3_600_000
        slow = 2_000
        sender.say(asks)
        assertTrue(busy)
        thread.pass(1_900)
        assertEquals(emptyList(), requests())
        thread.pass(200)
        assertEquals(listOf<Any?>("water"), requests())
        call("respond", answer + ("requestId" to events.last { it.first == DeviceHttp.REQUEST_EVENT }.second["requestId"]))
        assertEquals(200, sender.answer?.status)

        // Nobody says so in time.
        val early = assertNotNull(sockets.connect(port))
        thread.pass(4_000)
        asleep += 3_600_000
        hangs = true
        early.say(asks)
        thread.pass(14_900)
        assertFalse(early.closed)
        thread.pass(200)
        assertTrue(early.closed)
        assertNull(early.answer)
        hangs = false
        thread.pass(20_000)

        // The grant ended meanwhile.
        val late = assertNotNull(sockets.connect(port))
        thread.pass(4_000)
        asleep += 3_600_000
        grants = Result.success(null)
        late.say(asks)
        thread.pass(3_000)
        assertTrue(late.closed)
        assertNull(late.answer)
        assertEquals(1, requests().size)
        assertEquals(emptyList(), host.served)
    }

    /** What it said as an App opened, or for the check of all consents, may have been asked for before as well. */
    @Test
    fun `only a look of its own says that a grant still stands`() {
        allow()
        val state = start(background = true)
        val port = state["port"] as Int
        thread.pass(1_000)
        asleep += 3_600_000
        hangs = true
        thread.now { host.described(avery, app(emptyList())) }
        val sender = assertNotNull(sockets.connect(port))
        sender.say("GET /${(state["link"] as String).substringAfter(":$port/")} HTTP/1.1\r\nHost: 192.168.1.7:$port\r\n\r\n")
        thread.now { host.described(avery, app(emptyList())) }
        thread.pass(1_000)
        assertEquals(emptyList(), events.filter { it.first == DeviceHttp.REQUEST_EVENT })
    }

    /** Though it was for a `start`, and no look was under way. */
    @Test
    fun `a start that waited while the device slept confirms no server`() {
        allow()
        start(background = true)
        grants = Result.failure(IOException("offline"))
        thread.pass(200_000)
        assertEquals("unconfirmed", call("status")["reason"])
        reads = 0
        while (reads == 0) thread.pass(1_000)
        grants = Result.success(emptyList())
        slow = 1_000
        val started = begin("start", mapOf("access" to "link", "background" to true))
        assertEquals(2, reads)
        hangs = true
        asleep += 3_600_000
        thread.pass(1_000)
        assertEquals("unconfirmed", started.end()["reason"])
        assertEquals(3, reads)
        hangs = false
        thread.pass(65_000)
        assertNull(call("status")["reason"])
    }

    /** Only time in which the grant was asked for says that nobody knows it. */
    @Test
    fun `an old failure keeps no server waiting`() {
        allow()
        grants = Result.failure(IOException("offline"))
        start()
        thread.pass(20_000)
        host.stop("s1")
        thread.pass(600_000)
        assertNull(start()["reason"])

        // Not one that lasted either: the App has the link at once.
        thread.pass(130_000)
        assertEquals("unconfirmed", call("status")["reason"])
        host.stop("s1")
        assertEquals("unconfirmed", start()["reason"])
        host.stop("s1")
        grants = Result.success(emptyList())
        assertNotNull(start()["link"])
    }

    /** The timer may stand still for long then: nobody can wake a device on which nothing listens. */
    @Test
    fun `a network that is back has the grant read at once`() {
        allow()
        start(background = true)
        grants = Result.failure(IOException("offline"))
        thread.pass(200_000)
        assertEquals("unconfirmed", call("status")["reason"])
        grants = Result.success(emptyList())
        host.networkChanged()
        thread.settle()
        assertNotNull(call("status")["link"])
        // Where nothing failed, nothing is asked.
        val before = reads
        host.networkChanged()
        thread.settle()
        assertEquals(before, reads)
    }

    @Test
    fun `a system's question that went away is no refusal`() {
        allow()
        mayListen = false
        assertEquals("system_denied", start()["code"])
        mayListen = null
        assertEquals("not_in_front", start()["code"])
        mayListen = true
        assertEquals(true, start()["running"])
    }

    @Test
    fun `a question ends with what it asks for`() {
        // The grant ended, and is back by the time the user says yes.
        val first = begin("start")
        until("question") { user.asked.size == 1 }
        grants = Result.success(null)
        check()
        assertFalse(run!!.questionStands)
        grants = Result.success(emptyList())
        check()
        user.say(NativeConsentAnswer.YES)
        assertEquals("permission_denied", first.end()["code"])
        assertFalse(allows())
        // Another capability's question in this run is none of its business.
        assertTrue(run!!.questionStands)

        // The user took back what the question adds to.
        grants = Result.success(listOf("open"))
        check()
        allow()
        val second = begin("start", mapOf("access" to "open"))
        until("second question") { user.asked.size == 2 }
        assertTrue(run!!.questionStands)
        withdraw()
        user.say(NativeConsentAnswer.YES)
        assertEquals("not_consented", second.end()["code"])
        assertFalse(allows())

        // A narrower grant ends only the question for more.
        val third = begin("start")
        until("third question") { user.asked.size == 3 }
        grants = Result.success(emptyList())
        check()
        user.say(NativeConsentAnswer.YES)
        assertEquals(true, third.end()["running"])
    }

    @Test
    fun `what is taken back is over though the disk refuses`() {
        user.always = NativeConsentAnswer.YES
        val first = start()
        assertTrue(directory.setWritable(false))
        assertFalse(withdraw())
        assertEquals(emptyList(), host.served)
        // It stays in the list, where the user can try again.
        assertEquals(listOf("garden"), thread.now { standing.consents(avery) }.map { it.appId })
        // That the App still has its grant gives nothing back.
        check()
        assertEquals("not_consented", start()["code"])
        assertEquals(1, user.asked.size)
        // The disk is back: the user is asked, and the old link is none.
        directory.setWritable(true)
        check()
        assertFalse(allows())
        val second = start()
        assertEquals(2, user.asked.size)
        assertNotEquals(first["link"], second["link"])

        // The app stopped before the key was deleted.
        store.revoke("garden", DeviceHttp.CAPABILITY)
        host.end(avery.origin)
        launch(emptyList())
        user.always = NativeConsentAnswer.YES
        val third = start()
        assertEquals(true, third["running"])
        assertNotEquals(second["link"], third["link"])

        // Nor does a grant that was narrower for a while.
        grants = Result.success(listOf("open"))
        check()
        start("open")
        assertTrue(allows(DeviceHttp.Access.OPEN))
        directory.setWritable(false)
        for (access in listOf(emptyList(), listOf("open"))) {
            grants = Result.success(access)
            check()
        }
        directory.setWritable(true)
        val asked = user.asked.size
        start("open")
        assertEquals(asked + 1, user.asked.size)
    }

    /** The session expires, and the same user signs in again. */
    @Test
    fun `what the disk refused to end stays over in the next session`() {
        user.always = NativeConsentAnswer.YES
        val first = start()
        directory.setWritable(false)
        assertFalse(withdraw())
        host.end(avery.origin)
        directory.setWritable(true)
        assertTrue(allows())
        open(emptyList())
        val second = start()
        assertEquals(2, user.asked.size)
        assertNotEquals(first["link"], second["link"])

        // After a sign-out nothing is left of it.
        directory.setWritable(false)
        assertFalse(withdraw())
        host.end(avery.origin)
        directory.setWritable(true)
        host.deleted(avery.origin)
        allow()
        open(emptyList())
        assertEquals(true, start()["running"])
        assertEquals(2, user.asked.size)
    }

    /** The App runs on off screen as long as it has a server there, and as few do as the device has room for. */
    @Test
    fun `an App is held for its server in the background`() {
        allow()
        assertEquals(true, start(background = true)["inBackground"])
        assertTrue(hold.held)
        onScreen = false
        run!!.look()
        thread.settle()
        assertEquals(listOf("s1"), reachable)
        // It waits, and is held all the same: the network may come back.
        places = emptyList()
        host.networkChanged()
        assertEquals("no-network", events.last().second["reason"])
        assertTrue(hold.held)
        assertEquals(1, host.served.size)
        host.stopHeld()
        assertFalse(hold.held)
        assertFalse(running())

        // One that no longer asks for it is let go; the user's stop of those in the background is none of its business.
        onScreen = true
        places = listOf(PlayedSockets.HERE)
        start(background = true)
        start()
        assertFalse(hold.held)
        host.stopHeld()
        assertTrue(running())
        hold.room = false
        assertEquals("too_many", start(background = true)["code"])
        assertEquals(false, call("status")["inBackground"])
        // A start that fails holds nothing.
        call("stop")
        hold.room = true
        sockets.full = true
        assertEquals("failed", start(background = true)["code"])
        assertFalse(hold.held)
    }

    @Test
    fun `the question names the App in one plain line`() {
        assertEquals("Garden desk", AppName.plain("  Garden\n\u202Edesk\u0007 "))
        for (nothing in listOf("\u200F\u2066", "\u200B", " \u2060\u3164 ", "\u200D\uFE0F")) assertEquals("", AppName.plain(nothing))
        // What joins letters and pictures stays.
        val joined = "می\u200Cخواهم 👩\u200D🌾❤\uFE0F"
        assertEquals(joined, AppName.plain(joined))
        assertEquals("花".repeat(40) + "…", AppName.plain("花".repeat(41)))
        assertEquals("花".repeat(40), AppName.plain("花".repeat(40)))
    }

    @Test
    fun `a server ends with its session`() {
        user.always = NativeConsentAnswer.YES
        val state = start()
        // Reloaded: the next run starts its own.
        open(emptyList())
        assertEquals(emptyList(), host.served)
        assertFalse(running())
        assertEquals(state["link"], start()["link"])
        assertEquals(setOf("garden"), host.apps(avery))
        // Signed out: nothing is written where the account's data was.
        directory.deleteRecursively()
        host.end(avery.origin)
        assertEquals(emptyList(), changes.last())
        assertTrue(sockets.open.isEmpty())
        assertEquals("unavailable", start()["code"])
        assertFalse(directory.exists())
    }

    /** How the App calls it: from another thread than the main one. */
    @Test
    fun `an App calls it as every capability`() {
        val scope = AppScope.of("garden", "d1", emptyMap(), false, NativeGrants.NONE, "Garden")!!
        val called = CompletableFuture.supplyAsync { run!!.call("status", emptyMap<String, Any>(), scope) }
        until("answer") { called.isDone }
        assertEquals(mapOf("ok" to true, "running" to false, "restarts" to null), called.get().filterKeys { it in setOf("ok", "running", "restarts") })
    }
}
