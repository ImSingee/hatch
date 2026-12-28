package dev.hatch.shell

import dev.hatch.app.core.AppDescription
import dev.hatch.app.core.AppStorage
import dev.hatch.app.core.HttpResponse
import dev.hatch.app.core.Json
import dev.hatch.app.core.Media
import dev.hatch.app.core.MediaPlayback.Status
import dev.hatch.app.core.NativeGrants
import dev.hatch.app.core.PlatformException
import java.io.File
import java.io.IOException
import java.nio.file.Files
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest

/** The player's rules on a played device (`docs/media.md`; the shared cases are `clients/phone-core/fixtures/media/player.json`). */
@OptIn(ExperimentalCoroutinesApi::class)
class MediaCenterTest {
    private class Apps : MediaApps {
        val sessions = mutableMapOf<String, Pair<String, HostUser>>()
        val grants = mutableMapOf<String, MediaGrant>()

        /** Holds each grant's answer until it completes. */
        var gate: CompletableDeferred<Unit>? = null
        val asked = mutableListOf<String>()
        val refused = mutableListOf<String>()
        var loads = false

        override fun session(origin: String) = sessions[origin]

        override suspend fun grant(account: DeviceAccount, token: String, appId: String): MediaGrant {
            asked += appId
            val grant = grants[appId] ?: MediaGrant.HELD
            gate?.await()
            return grant
        }

        override fun refused(origin: String, token: String) {
            refused += "$origin $token"
        }

        override fun loads(loads: Boolean) {
            this.loads = loads
        }
    }

    private class Device : MediaDevice {
        override var report: (MediaReport) -> Unit = {}
        val calls = mutableListOf<String>()
        var loaded: MediaLoad? = null
        override var position: MediaDevice.Position? = null

        override fun load(load: MediaLoad) {
            loaded = load
            calls += "load ${load.request.url.substringAfterLast('/')} ${load.seconds} ${load.plays}"
        }

        override fun play() {
            calls += "play"
        }

        override fun pause() {
            calls += "pause"
        }

        override fun seek(seconds: Double) {
            position = MediaDevice.Position(seconds, position?.duration)
            calls += "seek $seconds"
        }

        override fun setRate(rate: Double) {
            calls += "rate $rate"
        }

        override fun unload() {
            loaded = null
            position = null
        }

        override fun stop() {
            unload()
            calls += "stop"
        }
    }

    private class Controls : MediaControls {
        override var command: (MediaCommand) -> Unit = {}
        var shown: MediaShown? = null

        override fun show(shown: MediaShown?) {
            this.shown = shown
        }
    }

    private class Picture : MediaPicture {
        var shows = false

        override fun show(shows: Boolean) {
            this.shows = shows
        }
    }

    /** An engine of an App, and the states it was told. */
    private class Engine(val calls: MediaCalls, val states: List<Map<*, *>?>) {
        val last: Map<*, *>?
            get() = states.last()

        val status: Any?
            get() = last?.get("status")
    }

    /** One player and all around it. */
    private inner class World(private val test: TestScope) {
        val root: File = Files.createTempDirectory("media").toFile().also { roots += it }
        val apps = Apps().apply { for (origin in listOf(ONE, TWO)) sessions[origin] = "ada@$origin" to HostUser("ada", "Ada", null) }
        val device = Device()
        val controls = Controls()
        val http = FakeHttp { null }
        var clock = 1_800_000_000_000
        val center = center(device, controls)

        fun center(device: Device, controls: Controls) =
            MediaCenter(apps, device, controls, http, MediaPlaces(root, test.backgroundScope, StandardTestDispatcher(test.testScheduler)), test.backgroundScope) { clock }

        fun engine(
            appId: String = "podcasts",
            origin: String = ONE,
            surface: MediaCalls.Surface = MediaCalls.Surface.App { true },
            center: MediaCenter = this.center,
            onScreen: () -> Boolean = { false },
        ): Engine {
            val states = mutableListOf<Map<*, *>?>()
            val calls = MediaCalls(center, test.backgroundScope, origin, apps.sessions.getValue(origin).first, appId, surface, { states += it["state"] as Map<*, *>? }, onScreen)
            return Engine(calls, states)
        }

        suspend fun play(engine: Engine, vararg more: Pair<String, Any?>): Map<String, Any?> =
            engine.calls.answer("play", mapOf("items" to ITEMS) + more).also { test.runCurrent() }

        /** The device reports that the item is at [seconds] and sounds. */
        fun sounds(seconds: Double = 0.0, duration: Double? = 1800.0) {
            device.position = MediaDevice.Position(seconds, duration)
            device.report(MediaReport.Moves(true))
        }

        fun kept(origin: String, account: String, appId: String): Boolean {
            val directory = AppStorage.accountDirectory(File(root, InstanceKeys.of(origin)), AppStorage.accountKey(account))
            return File(directory, "media.json").let { it.exists() && appId in Json.parse(it.readText()) as Map<*, *> }
        }
    }

    private val roots = mutableListOf<File>()

    @AfterTest
    fun clean() = roots.forEach { it.deleteRecursively() }

    private fun media(test: suspend TestScope.(World) -> Unit) = runTest { test(World(this)) }

    private suspend fun code(engine: Engine, method: String, args: Map<String, Any?> = emptyMap()) =
        assertFailsWith<PlatformException>(method) { engine.calls.answer(method, args) }.code

    @Test
    fun aQueuePlaysThroughAndItsAppAndTheSystemsControlsHearOfIt() = media { world ->
        val app = world.engine()
        val answer = world.play(app, "start" to mapOf("seconds" to 30), "rate" to 1.5)
        assertEquals("loading", (answer["state"] as Map<*, *>)["status"])
        assertEquals(listOf("load 41.m4a 30.0 true"), world.device.calls)
        assertEquals("$ONE/api/app/podcasts/hook/41.m4a", world.device.loaded?.request?.url)
        assertEquals("ada@$ONE", world.device.loaded?.token)
        assertTrue(world.apps.loads)

        world.sounds(30.0, 1799.5)
        assertFalse(world.apps.loads)
        assertEquals("playing", app.status)
        assertEquals(1799.5, app.last?.get("duration"))
        assertEquals(
            MediaShown("41", "Episode 41", null, null, null, false, Status.PLAYING, 30.0, 1799.5, 1.5, queue = true, hasNext = true),
            world.controls.shown,
        )

        // The next item, once the App may still play.
        world.device.report(MediaReport.Ended)
        assertEquals(1, world.device.calls.size)
        runCurrent()
        assertEquals(listOf("podcasts", "podcasts"), world.apps.asked)
        assertEquals("load 42.mp4 0.0 true", world.device.calls.last())
        world.sounds(0.0, 60.0)
        world.device.position = MediaDevice.Position(60.0, 60.0)
        world.device.report(MediaReport.Ended)
        assertEquals("ended", app.status)
        assertEquals(Status.ENDED, world.controls.shown?.status)
    }

    @Test
    fun whatIsAskedWhileTheGrantIsConfirmedIsWhatItLoadsWith() = media { world ->
        val gate = CompletableDeferred<Unit>()
        world.apps.gate = gate
        val app = world.engine()
        world.play(app)
        app.calls.answer("seek", mapOf("seconds" to 90))
        app.calls.answer("setRate", mapOf("rate" to 2))
        app.calls.answer("pause")
        assertEquals(emptyList(), world.device.calls)
        gate.complete(Unit)
        runCurrent()
        assertEquals(listOf("load 41.m4a 90.0 false"), world.device.calls)
        assertEquals(2.0, world.device.loaded?.rate)
    }

    @Test
    fun movesThroughTheQueueShareOneQuestionForTheGrant() = media { world ->
        val gate = CompletableDeferred<Unit>()
        world.apps.gate = gate
        val app = world.engine()
        world.play(app)
        repeat(50) {
            app.calls.answer("next")
            app.calls.answer("previous")
        }
        runCurrent()
        assertEquals(listOf("podcasts"), world.apps.asked)
        assertEquals(0, world.http.requests.size, "no artwork before the answer")
        // Another App's answer is its own.
        val other = world.engine("radio")
        world.play(other)
        assertEquals(listOf("podcasts", "radio"), world.apps.asked)
        gate.complete(Unit)
        runCurrent()
        assertEquals(listOf("stop", "load 41.m4a 0.0 true"), world.device.calls)
        // The next item is asked for again.
        other.calls.answer("next")
        runCurrent()
        assertEquals(3, world.device.calls.size)
        assertEquals(listOf("podcasts", "radio", "radio"), world.apps.asked)
    }

    /** What an ended session was told says nothing of the next one. */
    @Test
    fun theAnswerToAnEndedSessionIsNotTheNextOnes() = media { world ->
        val late = CompletableDeferred<Unit>()
        world.apps.gate = late
        world.apps.grants["podcasts"] = MediaGrant.GONE
        world.play(world.engine())
        world.center.signedOut(ONE)
        world.apps.sessions[ONE] = "new" to HostUser("ada", "Ada", null)
        world.apps.gate = null
        world.apps.grants["podcasts"] = MediaGrant.HELD
        val app = world.engine()
        world.play(app)
        assertEquals("new", world.device.loaded?.token)
        late.complete(Unit)
        runCurrent()
        assertNotNull(app.calls.answer("status")["playback"])
    }

    @Test
    fun theAppHearsEachSecondOnScreenOnlyAndWhereItIsIsSaved() = media { world ->
        var onScreen = false
        val app = world.engine(onScreen = { onScreen })
        world.play(app)
        world.sounds()
        val changes = app.states.size
        fun second(second: Int) {
            world.device.position = MediaDevice.Position(second.toDouble(), 1800.0)
            advanceTimeBy(1000)
            runCurrent()
        }
        second(1)
        assertEquals(changes, app.states.size, "off screen it hears of changes only")
        onScreen = true
        for (at in 2..10) second(at)
        assertEquals(changes + 9, app.states.size)
        assertEquals(10.0, app.last?.get("seconds"))
        // As if the app had ended there without a word.
        val again = world.engine(center = world.center(Device(), Controls()))
        val last = again.calls.answer("status")["last"] as Map<*, *>
        assertEquals("41" to 10.0, last["itemId"] to last["seconds"])
        // Paused, no second passes.
        world.device.report(MediaReport.Paused)
        val paused = app.states.size
        second(11)
        assertEquals(paused, app.states.size)
    }

    @Test
    fun onlyTheAppInFrontStartsToPlay() = media { world ->
        for (surface in listOf(MediaCalls.Surface.App { false }, MediaCalls.Surface.Widget, MediaCalls.Surface.Headless)) {
            assertEquals("not_in_front", code(world.engine(surface = surface), "play", mapOf("items" to ITEMS)))
        }
        world.play(world.engine())
        val widget = world.engine(surface = MediaCalls.Surface.Widget)
        val headless = world.engine(surface = MediaCalls.Surface.Headless)
        assertEquals("paused", (widget.calls.answer("pause")["state"] as Map<*, *>)["status"])
        for ((engine, method) in listOf(widget to "next", widget to "stop", headless to "resume", headless to "stop")) {
            assertEquals("not_in_front", code(engine, method))
        }
        assertEquals("paused", (headless.calls.answer("status")["playback"] as Map<*, *>)["status"])
    }

    @Test
    fun anAppMayStartToPlay30TimesAMinute() = media { world ->
        val app = world.engine()
        repeat(30) { world.play(app) }
        assertEquals("too_many", code(app, "play", mapOf("items" to ITEMS)))
        world.clock += 60_000
        assertEquals(true, world.play(app)["ok"])
    }

    @Test
    fun anAppHearsAndMovesNothingOfWhatAnotherPlays() = media { world ->
        world.play(world.engine())
        val notes = world.engine("notes")
        assertNull(notes.calls.answer("status")["playback"])
        assertNull(notes.calls.answer("pause")["state"])
        world.sounds()
        assertEquals(0, notes.states.size)
        assertFalse("pause" in world.device.calls)
    }

    @Test
    fun aCallPausesAndTheSystemSaysWhetherItGoesOn() = media { world ->
        val app = world.engine()
        world.play(app)
        world.sounds()
        world.device.report(MediaReport.Interrupted)
        assertEquals("paused", app.status)
        world.device.report(MediaReport.InterruptionEnded(true))
        assertEquals("play", world.device.calls.last())
        // The player may stop before the system says why.
        world.sounds()
        world.device.report(MediaReport.Paused)
        world.device.report(MediaReport.Interrupted)
        world.device.report(MediaReport.InterruptionEnded(true))
        assertEquals("loading", app.status)
        // Headphones unplugged, and a call later: it stays paused.
        world.sounds()
        world.device.report(MediaReport.Paused)
        world.clock += 5000
        world.device.report(MediaReport.Interrupted)
        world.device.report(MediaReport.InterruptionEnded(true))
        assertEquals("paused", app.status)
        // The user paused it: a call that ends does not start it.
        world.controls.command(MediaCommand.Play)
        world.sounds()
        world.controls.command(MediaCommand.Pause)
        world.device.report(MediaReport.Interrupted)
        world.device.report(MediaReport.InterruptionEnded(true))
        assertEquals("paused", app.status)
    }

    /** The device goes on by itself after a call, unless it was told to pause. */
    @Test
    fun aPauseDuringACallReachesTheDevice() = media { world ->
        val app = world.engine()
        world.play(app)
        world.sounds()
        world.device.report(MediaReport.Interrupted)
        world.controls.command(MediaCommand.Pause)
        assertEquals("pause", world.device.calls.last())
        world.device.report(MediaReport.InterruptionEnded(true))
        assertEquals("paused", app.status)
        assertEquals("pause", world.device.calls.last())
    }

    /** A call holds the sound of the device, whether it has an item or not. */
    @Test
    fun aCallThatBeginsBeforeTheItemIsLoaded() = media { world ->
        val late = CompletableDeferred<Unit>()
        world.apps.gate = late
        val app = world.engine()
        world.play(app)
        world.device.report(MediaReport.Interrupted)
        assertEquals("paused", app.status)
        late.complete(Unit)
        runCurrent()
        assertEquals(false, world.device.loaded?.plays)
        world.device.report(MediaReport.InterruptionEnded(true))
        assertEquals("play", world.device.calls.last())
    }

    @Test
    fun theSystemsControls() = media { world ->
        val app = world.engine()
        world.play(app, "start" to mapOf("seconds" to 100))
        world.sounds(100.0)
        for (command in listOf(MediaCommand.Skip(15.0), MediaCommand.Skip(-30.0), MediaCommand.Seek(5000.0))) world.controls.command(command)
        assertEquals(listOf("seek 115.0", "seek 85.0", "seek 1800.0"), world.device.calls.takeLast(3))
        world.controls.command(MediaCommand.Pause)
        assertEquals("paused", app.status)
        world.controls.command(MediaCommand.Play)
        assertEquals("play", world.device.calls.last())
        world.controls.command(MediaCommand.Next)
        runCurrent()
        assertEquals("42", app.last?.get("itemId"))
        world.controls.command(MediaCommand.Previous)
        assertEquals("41", app.last?.get("itemId"))
    }

    @Test
    fun thePictureShowsForItsOwnAppsVideoOnly() = media { world ->
        val app = world.engine()
        val (mine, other) = Picture() to Picture()
        app.calls.add(mine)
        world.engine("notes").calls.add(other)
        world.play(app)
        assertFalse(mine.shows, "sound has no picture")
        app.calls.answer("next")
        assertTrue(mine.shows)
        assertFalse(other.shows)
        app.calls.answer("stop")
        assertFalse(mine.shows)
    }

    @Test
    fun artworkGetsTheTokenWhereItMayGoOnly() = media { world ->
        val picture = byteArrayOf(1, 2, 3)
        world.http.answer = { request ->
            when (request.url) {
                "$ONE/api/app/podcasts/hook/41.jpg" -> HttpResponse(302, mapOf("location" to "/api/rpc/x"), ByteArray(0))
                "$ONE/api/rpc/x" -> HttpResponse(302, mapOf("location" to "/api/app/podcasts/hook/b.jpg"), ByteArray(0))
                else -> HttpResponse(200, emptyMap(), picture)
            }
        }
        world.play(world.engine())
        assertContentEquals(picture, world.controls.shown?.artwork)
        assertEquals(listOf("Bearer ada@$ONE", null, null), world.http.requests.map { it.headers["authorization"] })
        assertEquals(List(3) { Media.ARTWORK_LIMIT }, world.http.requests.map { it.maxBodyBytes })
    }

    /** One that played natively may run as a web App after a rollback, and its sound goes on. */
    @Test
    fun closingAnAppThatRunsWithoutAnEngineEndsItsSound() = media { world ->
        val app = world.engine()
        world.play(app)
        app.calls.end()
        world.center.closes(ONE, "ada@$ONE", "radio")()
        world.center.closes(TWO, "ada@$TWO", "podcasts")()
        world.center.closes(ONE, "of an ended session", "podcasts")()
        assertNotNull(world.controls.shown, "none of them is the one that plays")
        world.center.closes(ONE, "ada@$ONE", "podcasts")()
        assertNull(world.controls.shown)
        assertEquals("stop", world.device.calls.last())
    }

    /** `ends` of the shared cases, but for what a file is answered with ([MediaFileTest]). */
    @Test
    fun whatEndsAQueue() = runTest {
        val cases = (Json.parse(Repo.file("clients/phone-core/fixtures/media/player.json").readText()) as Map<*, *>)["ends"] as List<*>
        var ran = 0
        for (case in cases) {
            case as Map<*, *>
            val name = case["name"] as String
            val event = case["event"] as Map<*, *>
            val expected = case["expected"] as Map<*, *>
            val origin = event["instance"] as String? ?: continue
            ran += 1
            val world = World(this)
            val appId = event["app"] as String? ?: ""
            var onScreen = true
            val app = world.engine(onScreen = { onScreen })
            world.play(app, "start" to mapOf("seconds" to 30))
            world.sounds(31.0)
            val before = app.states.size
            when (val kind = event["kind"]) {
                "offScreen" -> onScreen = false
                "engineEnded" -> app.calls.end()
                "appClosed" -> world.engine(appId, origin).calls.userCloses()
                "played" -> world.play(world.engine(appId, origin))
                "signedOut", "sessionEnded" -> world.center.signedOut(origin, except = "ada".takeIf { event["account"] != it })
                "notAllowed", "grantUnknown" -> {
                    world.apps.grants[appId] = if (kind == "notAllowed") MediaGrant.GONE else MediaGrant.UNKNOWN
                    world.device.report(MediaReport.Ended)
                }
                "deployed" -> {}
                else -> error("$name: an unknown event")
            }
            runCurrent()
            assertEquals(expected["last"] == "kept", world.kept(ONE, "ada", "podcasts"), name)
            if (expected["playback"] == "stops") {
                assertNull(app.last, name)
                assertEquals(listOfNotNull(expected["error"]), app.states.drop(before).mapNotNull { it?.get("error") }, name)
                assertTrue("stop" in world.device.calls, name)
            } else {
                assertFalse("stop" in world.device.calls, name)
                assertNotNull(world.controls.shown, name)
            }
        }
        assertTrue(ran > 10)
    }

    @Test
    fun aLastPlaceIsKeptUntilTheAppPlaysAgain() = media { world ->
        val app = world.engine()
        world.play(app)
        world.device.position = MediaDevice.Position(77.0, 1800.0)
        app.calls.answer("stop")
        val stopped = app.calls.answer("status")["last"] as Map<*, *>
        assertEquals(77.0 to world.clock, stopped["seconds"] to stopped["at"])
        world.play(app)
        assertNull(app.calls.answer("status")["last"])
    }

    @Test
    fun whatAnInstanceSaysOfTheGrant() = runTest {
        fun app(grant: String, archived: Boolean = false) =
            AppDescription("a1", "a", "A", "native", 1, "d", emptyMap(), false, archived, NativeGrants.parse(listOf(mapOf("capability" to grant))))
        fun refusal(code: String, publicCode: String? = null, guessed: Boolean = false) = PlatformException(code, publicCode, "", guessed)
        val answers: List<Pair<() -> AppDescription, MediaGrant>> =
            listOf(
                { app("media") } to MediaGrant.HELD,
                { app("widget") } to MediaGrant.GONE,
                { app("media", archived = true) } to MediaGrant.GONE,
                { throw refusal("not_found") } to MediaGrant.GONE,
                { throw refusal("failed_precondition", "APP_ARCHIVED") } to MediaGrant.GONE,
                { throw refusal("not_found", guessed = true) } to MediaGrant.UNKNOWN,
                { throw refusal("unauthenticated") } to MediaGrant.UNKNOWN,
                { throw IOException("offline") } to MediaGrant.UNKNOWN,
            )
        var refused = 0
        for ((index, case) in answers.withIndex()) assertEquals(case.second, MediaGrant.ask({ refused += 1 }) { case.first() }, "case $index")
        assertEquals(1, refused)
    }

    @Test
    fun anEngineOfAnEndedSessionMovesNothing() = media { world ->
        val app = world.engine()
        world.apps.sessions[ONE] = "new" to HostUser("ada", "Ada", null)
        assertEquals("unauthenticated", code(app, "play", mapOf("items" to ITEMS)))
    }

    @Test
    fun aQueueGoesOnWithTheSessionItsAccountHasNow() = media { world ->
        world.play(world.engine())
        world.sounds()
        world.apps.sessions[ONE] = "new" to HostUser("ada", "Ada", null)
        world.controls.command(MediaCommand.Next)
        runCurrent()
        assertEquals("new", world.device.loaded!!.token)
        // Another account's session is not its own.
        world.apps.sessions[ONE] = "another" to HostUser("bob", "Bob", null)
        world.controls.command(MediaCommand.Previous)
        runCurrent()
        assertEquals("new", world.device.loaded!!.token)
    }

    @Test
    fun theSystemsStopEndsItAndKeepsThePlace() = media { world ->
        val app = world.engine()
        world.play(app)
        world.sounds(20.0)
        world.controls.command(MediaCommand.Pause)
        world.controls.command(MediaCommand.Stop)
        runCurrent()
        assertNull(world.controls.shown)
        assertNull(app.last)
        assertEquals("stop", world.device.calls.last())
        assertTrue(world.kept(ONE, "ada", "podcasts"))
    }

    private companion object {
        const val ONE = "https://hatch.example"
        const val TWO = "https://other.example"
        val ITEMS =
            listOf(
                mapOf("id" to "41", "path" to "/41.m4a", "title" to "Episode 41", "artwork" to "/41.jpg", "seconds" to 1800),
                mapOf("id" to "42", "path" to "/42.mp4", "title" to "Episode 42", "kind" to "video"),
            )
    }
}
