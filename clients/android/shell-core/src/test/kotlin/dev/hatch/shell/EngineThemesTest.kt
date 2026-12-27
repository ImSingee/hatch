package dev.hatch.shell

import dev.hatch.app.core.HttpRequest
import dev.hatch.app.core.HttpResponse
import dev.hatch.app.core.Json
import java.io.File
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest

/** The theme each App of a signed-in engine is drawn in (`docs/app-native-runtime.md`, "Themes in the native hosts"). */
class EngineThemesTest {
    /** `/api/theme/native`: a background per App id, "" for the user's own. */
    private val served = mutableMapOf("" to "#edebe6")
    private val reads = mutableListOf<String>()
    private val http = FakeHttp(::answer)
    private val events = PlatformEngineHostTest.Events()
    private val services = PlatformEngineHostTest.Services()
    private val launcher = AppSessionsTest.Launcher()
    private lateinit var sessions: AppSessions
    private val directory: File = kotlin.io.path.createTempDirectory("themes").toFile()

    @AfterTest
    fun clean() {
        directory.deleteRecursively()
    }

    private fun answer(request: HttpRequest): HttpResponse? {
        val address = java.net.URI(request.url)
        if (address.path != "/api/theme/native") return json(200, emptyMap<String, Any?>())
        val app = address.query?.removePrefix("app=") ?: ""
        reads += app
        val background = served[app] ?: return json(503, emptyMap<String, Any?>())
        return json(
            200,
            mapOf(
                "appearance" to if (background < "#8") "dark" else "light",
                "key" to background,
                "theme" to mapOf("cssVars" to mapOf("light" to mapOf("background" to background))),
            ),
        )
    }

    /** An engine on the instance, as the app starts one. */
    private fun TestScope.engine(standalone: StandaloneLinks? = null): PlatformEngineHost {
        val storage = MemoryStorage()
        val user = mapOf("id" to "u1", "name" to "Avery", "email" to null)
        val saved = mapOf("origin" to ORIGIN, "user" to user, "expired" to false)
        storage.records = Json.stringify(mapOf("version" to 1, "instances" to listOf(saved), "current" to ORIGIN)).toByteArray()
        storage.tokens[ORIGIN] = "token-1"
        val instances = InstanceHost(storage, InstanceClient(http), backgroundScope, VirtualClock(), allowLoopbackHttp = false)
        instances.delegate = RecordingDelegate()
        sessions = AppSessions(launcher, 3, backgroundScope, closed = { _, _ -> }, send = { _, _ -> }, now = { 0 })
        val engine =
            PlatformEngineHost(
                Role.SignedIn(ORIGIN), instances, InstanceClient(http), events, services, "1.0", backgroundScope, standalone = standalone, accountDirectory = directory)
        engine.apps = sessions
        engine.start()
        return engine
    }

    /** Opens a native App whose theme was read as it started. */
    private suspend fun open(appId: String, engine: PlatformEngineHost): AppSessionsTest.Runner {
        launcher.runningPackage = RunningPackage(appId, 1, "x")
        sessions.open(AppOpenRequest(appId))
        engine.themes?.theme(appId)
        return launcher.runners.last()
    }

    private fun AppSessionsTest.Runner.keys() = themes.map { it.key }

    @Test
    fun anAppHasTheThemeItsUserGaveIt() = runTest {
        served["a1"] = "#101418"
        val engine = engine()
        // Two of its widgets that start together share a read.
        engine.themes?.startsApp("a1")
        engine.themes?.startsApp("a1")
        assertEquals("#101418", engine.themes?.theme("a1")?.key)
        assertEquals(ThemeGround(0x101418, isDark = true), engine.themes?.starting("a1")?.ground)
        val own = engine.answer(HostCall.ThemeGet, null).obj()["theme"].obj()["cssVars"].obj()["light"].obj()
        assertEquals("#edebe6", own["background"])
        assertEquals(listOf("", "a1"), reads.sorted())
    }

    /** The theme an App and its widgets are started with is the one `hatch.theme.get` answers there, once it is read. */
    @Test
    fun anAppStartsInItsOwnThemeOrTheUsersUntilThatIsRead() = runTest {
        served["a1"] = "#101418"
        val engine = engine()
        runCurrent()
        assertEquals("#edebe6", engine.themes?.starting("a1")?.key)
        engine.themes?.startsApp("a1")
        val answered = engine.themes?.theme("a1")
        assertEquals("#101418", answered?.key)
        assertEquals(answered, engine.themes?.starting("a1"))
    }

    @Test
    fun anAppWhoseThemeDoesNotReadGetsTheUsers() = runTest {
        val engine = engine()
        engine.themes?.startsApp("a1")
        assertEquals("#edebe6", engine.themes?.theme("a1")?.key)
    }

    /** After a change in the platform UI, and when the app comes back: the phone hears of none made elsewhere. */
    @Test
    fun onlyTheAppWhoseThemeChangedHearsOfIt() = runTest {
        served += mapOf("a1" to "#101418", "a2" to "#fdf6e3")
        val engine = engine()
        val one = open("a1", engine)
        val two = open("a2", engine)
        val heard = one.themes.size
        served["a2"] = "#22242c"
        engine.refreshThemes()
        runCurrent()
        assertEquals("#22242c", two.keys().last())
        assertEquals(heard, one.themes.size)
        assertEquals(1, events.sent.size)
        // The platform UI asked: it hears of the user's theme, new or not.
        served["a1"] = "#30343c"
        engine.answer(HostCall.ThemeChanged, null)
        runCurrent()
        assertEquals("#30343c", one.keys().last())
        assertEquals("#22242c", two.keys().last())
        assertEquals(2, events.sent.size)
    }

    /** An App reads its theme once: one that changed until its session is there is sent to it. */
    @Test
    fun aThemeReadWhileTheAppStartsReachesIt() = runTest {
        served["a1"] = "#101418"
        val engine = engine()
        engine.themes?.theme("a1")
        served["a1"] = "#fdf6e3"
        val gate = CompletableDeferred<Unit>()
        launcher.gate = gate
        launcher.runningPackage = RunningPackage("a1", 1, "x")
        val opened = launch { sessions.open(AppOpenRequest("a1")) }
        runCurrent()
        engine.themes?.startsApp("a1")
        runCurrent()
        gate.complete(Unit)
        opened.join()
        assertEquals(listOf("#fdf6e3"), launcher.runners.single().keys())
    }

    @Test
    fun theBarsGoWithTheAppThatHasTheWholeScreen() = runTest {
        served["a1"] = "#101418"
        val engine = engine()
        runCurrent()
        engine.answer(HostCall.ThemeShown, mapOf("appId" to "a1"))
        runCurrent()
        assertEquals(ThemeGround(0x101418, isDark = true), services.grounds.last())
        // The platform UI's own bar is under the App, and the navigation bar on it.
        assertEquals(ThemeGround.BUILT_IN, services.below.last())
        engine.answer(HostCall.ThemeShown, mapOf("appId" to null))
        assertEquals(ThemeGround.BUILT_IN, services.grounds.last())
    }

    /** Most Apps follow the user's theme: what was read of them before is not what they start in after it changed. */
    @Test
    fun anAppThatDidNotRunStartsInTheUsersNewTheme() = runTest {
        for (app in listOf("", "a1", "a2", "a3")) served[app] = "#fdf6e3"
        val engine = engine()
        engine.themes?.theme("a1")
        engine.themes?.theme("a2")
        engine.answer(HostCall.ThemeShown, mapOf("appId" to "a2"))
        // One that starts meanwhile: its read is of before, and ends after.
        val gate = CompletableDeferred<Unit>()
        http.hold = { if ("app=a3" in it.url && !gate.isCompleted) gate.await() }
        engine.themes?.startsApp("a3")
        runCurrent()
        for (app in listOf("", "a1", "a2", "a3")) served[app] = "#101418"
        engine.answer(HostCall.ThemeChanged, null)
        runCurrent()
        assertEquals(ThemeGround(0x101418, isDark = true), services.grounds.last())
        assertEquals("#101418", engine.themes?.current("a2")?.key)
        gate.complete(Unit)
        runCurrent()
        assertEquals("#101418", engine.themes?.current("a3")?.key)
        assertEquals("#101418", engine.themes?.theme("a1")?.key)
        engine.stop()

        // One the user gives a theme on its page, which only an earlier process ran.
        val next = engine()
        runCurrent()
        served["a1"] = "#22242c"
        next.answer(HostCall.ThemeChanged, null)
        runCurrent()
        assertEquals("#22242c", next.themes?.current("a1")?.key)
    }

    /** The next start draws an App in its theme at once. A sign-out takes it, and no read that ends later brings it back. */
    @Test
    fun theThemeAnAppHadLastIsKeptUntilTheSignOut() = runTest {
        served["a1"] = "#101418"
        val first = engine()
        first.themes?.theme("a1")
        first.stop()
        val second = engine()
        assertEquals("#101418", second.themes?.current("a1")?.key)

        served["a1"] = "#fdf6e3"
        val gate = CompletableDeferred<Unit>()
        http.hold = { if ("app=a1" in it.url) gate.await() }
        second.themes?.startsApp("a1")
        runCurrent()
        services.onAppsSignedOut = {
            directory.deleteRecursively()
            gate.complete(Unit)
        }
        second.answer(HostCall.SessionSignOut, null)
        runCurrent()
        assertFalse(directory.exists())
    }

    private companion object {
        const val ORIGIN = PlayedInstance.ORIGIN
    }

    /** The app made for one App, its own screens included. */
    @Test
    fun theAppMadeForOneAppIsDrawnInItsTheme() = runTest {
        served["a1"] = "#101418"
        val slug =
            object : SlugStore {
                override fun read(): String? = null

                override fun write(value: String) = Unit
            }
        val links = StandaloneLinks(StandaloneApp(ORIGIN, "a1", "todo", "To do"), slug)
        val first = engine(links)
        runCurrent()
        assertEquals(listOf(true), services.grounds.map { it.isDark })
        assertEquals(listOf(true), services.below.map { it.isDark })
        assertEquals(listOf("a1"), reads)
        first.stop()
        // The next launch is dark before anything answered.
        services.grounds.clear()
        val second = engine(links)
        assertEquals(listOf(true), services.grounds.map { it.isDark })
        assertFalse(HostCall.ThemeShown in second.handled)
    }
}
