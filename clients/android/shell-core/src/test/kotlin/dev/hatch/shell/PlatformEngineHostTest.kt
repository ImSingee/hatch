package dev.hatch.shell

import dev.hatch.app.core.AppAction
import dev.hatch.app.core.HttpRequest
import dev.hatch.app.core.HttpResponse
import dev.hatch.app.core.Json
import dev.hatch.app.core.NativeConsentEntry
import java.io.IOException
import java.time.Instant
import java.util.IdentityHashMap
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest

/**
 * One engine's calls: what each role gets, and what the host does for a
 * signed-in engine (sign-out, a refused token, the foreground check, the
 * theme) and for the picker.
 */
class PlatformEngineHostTest {
    class Events : EngineEvents {
        val sent = mutableListOf<Pair<String, Any?>>()
        val hellos = mutableListOf<Int?>()

        override fun send(event: String, data: Any?) {
            sent.add(event to data)
        }

        override fun helloReceived(contractMajor: Int?) {
            hellos.add(contractMajor)
        }

        fun names() = sent.map { it.first }
    }

    class Services : ShellServices {
        val opened = mutableListOf<Pair<String, Boolean>>()
        val languages = mutableListOf<String?>()

        override suspend fun open(url: String, inApp: Boolean): Boolean {
            opened.add(url to inApp)
            return true
        }

        val downloads = mutableListOf<List<String>>()

        /** Whether another download may start. */
        var takesDownloads = true

        override fun download(url: String, origin: String, token: String): Boolean {
            downloads.add(listOf(url, origin, token))
            return takesDownloads
        }

        override fun showLicenses() = true

        val copied = mutableListOf<String>()
        var clipboardWorks = true

        override fun copy(text: String): Boolean = clipboardWorks && copied.add(text)

        val consents = mutableMapOf<DeviceAccount, List<NativeConsentEntry>>()

        override suspend fun consents(account: DeviceAccount) = consents[account].orEmpty()

        override suspend fun withdraw(account: DeviceAccount, appId: String, capability: String): Boolean {
            consents[account] = consents(account).filterNot { it.appId == appId && it.capability == capability }
            return true
        }

        val stoppedServers = mutableListOf<String>()

        override fun stopServer(session: String) {
            stoppedServers += session
        }

        override var takesActions = false
        val pinned = mutableListOf<String>()

        override suspend fun actions(account: DeviceAccount, appId: String): List<AppAction> =
            if (appId == "notes") listOf(AppAction("add", "Add a note, ${account.user}")) else throw IOException("no way there")

        override suspend fun pin(account: DeviceAccount, appId: String, name: String): Boolean {
            pinned += "${account.user} $appId $name"
            return name == "add"
        }

        override fun languageChanged(language: String?) {
            languages.add(language)
        }

        override val language: String?
            get() = languages.lastOrNull()

        val grounds = mutableListOf<ThemeGround>()
        val below = mutableListOf<ThemeGround>()

        override fun groundRead(ground: ThemeGround, below: ThemeGround) {
            grounds.add(ground)
            this.below.add(below)
        }

        override var push: PushProvider? = null

        val appsSignedOut = mutableListOf<String>()
        var onAppsSignedOut: () -> Unit = {}

        override suspend fun appsSignedOut(origin: String) {
            onAppsSignedOut()
            appsSignedOut.add(origin)
        }
    }

    private val origin = PlayedInstance.ORIGIN
    private val instance = PlayedInstance()
    private val http = FakeHttp { instance.answer(it) }
    private val delegate = RecordingDelegate()
    private val events = Events()
    private val services = Services()

    // A saved session for the instance.
    private val storage =
        MemoryStorage().apply {
            records =
                Json.stringify(
                        mapOf(
                            "version" to 1,
                            "instances" to
                                listOf(
                                    mapOf(
                                        "origin" to origin,
                                        "user" to mapOf("id" to "u1", "name" to "Avery", "email" to null),
                                        "expired" to false,
                                    )
                                ),
                            "current" to origin,
                        )
                    )
                    .toByteArray()
            tokens[origin] = "token-1"
        }

    private lateinit var instances: InstanceHost

    private fun CoroutineScope.setUp() {
        instances = InstanceHost(storage, InstanceClient(http), this, VirtualClock(), allowLoopbackHttp = false)
        instances.delegate = delegate
    }

    private fun CoroutineScope.engine(role: Role) =
        PlatformEngineHost(role, instances, InstanceClient(http), events, services, "1.0", this)

    /** An answer that must be an object. */
    private suspend fun PlatformEngineHost.obj(call: HostCall, data: Any? = null): Map<String, Any?> =
        assertNotNull(answer(call, data) as? Map<*, *>, "${call.wire}").obj()

    /**
     * Every engine, the picker too, lists `window` and hears where the
     * display folds: once its UI said `hello`, with the folds read before,
     * then on each change.
     */
    @Test
    fun anEngineHearsTheFoldsOnceItsUiReadsThem() = runTest {
        setUp()
        val fold = WindowFolds.Region(415.0, 0.0, 0.0, 900.0, vertical = true, halfOpened = false, occludes = false)
        for (role in listOf(Role.Picker, Role.SignedIn(origin))) {
            events.sent.clear()
            val engine = engine(role)
            engine.start()
            engine.foldsRead(listOf(fold))
            assertTrue(events.sent.isEmpty(), "sent before hello")
            val hello = engine.obj(HostCall.Hello, mapOf("contract" to mapOf("major" to 1, "minor" to 12)))
            assertEquals(12, engine.uiMinor)
            assertTrue("window" in (hello["capabilities"] as List<*>), "$hello")
            val told = events.sent.single { it.first == "hatch.host.window.changed" }.second as Map<*, *>
            assertEquals(1, (told["folds"] as List<*>).size)
            engine.foldsRead(listOf(fold.copy(halfOpened = true)))
            engine.foldsRead(listOf(fold.copy(halfOpened = true)))
            engine.foldsRead(emptyList())
            assertEquals(3, events.names().count { it == "hatch.host.window.changed" })
            engine.stop()
        }
    }

    /**
     * An App in full screen lies over a UI that knows what that means: an
     * older one would mark what arrives under the App as read.
     */
    @Test
    fun anAppCoversOnlyAUiThatKnowsIt() = runTest {
        setUp()
        val engine = engine(Role.SignedIn(origin))
        assertFalse(engine.mayBeCovered, "before hello")
        for ((minor, may) in listOf(19 to false, 20 to true)) {
            engine.answer(HostCall.Hello, mapOf("contract" to mapOf("major" to 1, "minor" to minor)))
            assertEquals(may, engine.mayBeCovered, "minor $minor")
        }
        events.sent.clear()
        engine.covered(true)
        engine.covered(false)
        engine.stop()
        engine.covered(true)
        assertEquals(listOf(true, false).map { "hatch.host.covered" to mapOf("covered" to it) }, events.sent.toList())
    }

    /**
     * A build without a central server lists no `announcements`; one with it
     * lists them to the picker too and tells every engine that reads them,
     * at its `hello`, what to show.
     */
    @Test
    fun listsAnnouncementsOnlyWithACentralServer() = runTest {
        setUp()
        val server = CentralServer.of("https://central.example", listOf("A".repeat(43) + "="), allowLoopbackHttp = false)!!
        val store =
            object : AnnouncementStore {
                override fun load(): String? = null

                override fun save(data: String) = Unit
            }
        val feed = AnnouncementFeed(server, AnnouncementClient("android", "1.0", "1", "stable", "15"), FakeHttp { null }, store, this)
        for (role in listOf(Role.Picker, Role.SignedIn(origin))) {
            for (announcements in listOf(null, feed)) {
                events.sent.clear()
                val engine =
                    PlatformEngineHost(role, instances, InstanceClient(http), events, services, "1.0", this, announcements)
                val hello = engine.obj(HostCall.Hello, mapOf("contract" to mapOf("major" to 1, "minor" to 11)))
                assertEquals(announcements != null, "announcements" in (hello["capabilities"] as List<*>))
                assertEquals(announcements != null, "hatch.host.announcements.changed" in events.names())
                engine.stop()
            }
        }
    }

    @Test
    fun aSignInDiesWithThePickerThatBeganIt() = runTest {
        setUp()
        val picker = engine(Role.Picker)
        picker.start()
        val attempt = instances.beginSignIn(origin)
        assertNotNull(attempt["attemptId"], "$attempt")
        picker.stop()
        // The approval that lands afterwards switches nothing.
        instance.polls.add(json(200, mapOf("access_token" to "token-late")))
        instances.settled()
        assertTrue(delegate.started.isEmpty())
        assertEquals("token-1", storage.tokens[origin])
    }

    @Test
    fun aSignInOutlivesAPickerTornDownWithItsScreen() = runTest {
        setUp()
        // The activity went away while the user approves in the browser:
        // the approval still starts the instance once a screen is back.
        val picker = engine(Role.Picker)
        instances.beginSignIn(origin)
        picker.stop(keepSignIn = true)
        instance.polls.add(json(200, mapOf("access_token" to "token-2")))
        instances.settled()
        assertEquals(listOf<Role>(Role.SignedIn(origin)), delegate.started)
        assertEquals("token-2", storage.tokens[origin])
    }

    /** A push channel as one is plugged in: this device's state per instance, kept in memory. */
    class Push : PushProvider {
        val enabled = mutableMapOf<String, Boolean>()
        var refusal: String? = null

        override suspend fun state(origin: String): PushState = PushState(enabled[origin] == true, PushPermission.Granted)

        override suspend fun set(origin: String, enabled: Boolean): PushAnswer {
            refusal?.let { return PushAnswer.Failed(it, "Refused.") }
            this.enabled[origin] = enabled
            return PushAnswer.State(state(origin))
        }

        override suspend fun openSettings() = true

        override suspend fun signedOut(origin: String, token: String) {
            enabled.remove(origin)
        }
    }

    /**
     * Push has no channel on Android yet: `hello` lists no `push`, so
     * the UI says push is not available here, and the calls are refused. A
     * provider plugged in serves them as the contract says.
     */
    @Test
    fun pushIsListedOnlyWithAProvider() = runTest {
        setUp()
        val without = engine(Role.SignedIn(origin))
        assertFalse("push" in (without.obj(HostCall.Hello)["capabilities"] as List<*>))
        assertFalse(HostCall.PushGet in without.handled)
        assertFailsWith<PlatformEngineHost.Refusal> { without.answer(HostCall.PushGet, null) }
        assertFalse("hatch.host.push.get" in (Json.parse(PlatformGrant.narrowed(Repo.platformUi("capabilities.json").readBytes(), Role.SignedIn(origin), without.implemented)) as Map<*, *>)["host"] as List<*>)

        val push = Push()
        services.push = push
        val with = engine(Role.SignedIn(origin))
        assertTrue("push" in (with.obj(HostCall.Hello)["capabilities"] as List<*>))
        assertFalse("push" in (engine(Role.Picker).obj(HostCall.Hello)["capabilities"] as List<*>))
        assertTrue("hatch.host.push.set" in (Json.parse(PlatformGrant.narrowed(Repo.platformUi("capabilities.json").readBytes(), Role.SignedIn(origin), with.implemented)) as Map<*, *>)["host"] as List<*>)
        assertEquals(mapOf("enabled" to false, "permission" to "granted"), with.answer(HostCall.PushGet, null))
        assertEquals(mapOf("enabled" to true, "permission" to "granted"), with.answer(HostCall.PushSet, mapOf("enabled" to true)))
        assertFailsWith<PlatformEngineHost.Refusal> { with.answer(HostCall.PushSet, mapOf("enabled" to "yes")) }
        push.refusal = "permission_denied"
        assertEquals("permission_denied", with.obj(HostCall.PushSet, mapOf("enabled" to true))["error"].obj()["code"])
        assertEquals(mapOf("opened" to true), with.answer(HostCall.PushOpenSettings, null))
        with.pushChanged(PushState(true, PushPermission.Denied))
        assertEquals("hatch.host.push.changed" to mapOf("enabled" to true, "permission" to "denied"), events.sent.last())
    }

    /** A UI that cannot show which Apps others reach, or end that, gets no Apps with a server. */
    @Test
    fun onlyAUiThatShowsTheServersHearsOfThem() = runTest {
        setUp()
        val engine = engine(Role.SignedIn(origin))
        val account = DeviceAccount(origin, "u1")
        val served =
            listOf(
                DeviceHttpServed(account, "s1", "garden", "Garden", DeviceHttpState(running = true, port = 8421, addresses = listOf("http://192.168.1.7:8421"))),
                DeviceHttpServed(account, "s2", "tea", "Tea", DeviceHttpState(running = true, reason = DeviceHttpState.Reason.NO_NETWORK, inBackground = true)),
                DeviceHttpServed(account, "s3", "notes", "Notes", DeviceHttpState(running = true, reason = DeviceHttpState.Reason.OFF_SCREEN)),
            )
        engine.start()
        for ((minor, offers) in listOf(22 to false, 23 to true)) {
            events.sent.clear()
            val hello = engine.obj(HostCall.Hello, mapOf("contract" to mapOf("major" to 1, "minor" to minor)))
            assertEquals(offers, engine.offersServers, "minor $minor")
            assertEquals(offers, "servers" in (hello["capabilities"] as List<*>), "minor $minor")
            engine.serversChanged(served)
            assertEquals(if (offers) 1 else 0, events.names().count { it == "hatch.host.servers.changed" })
        }
        assertEquals(
            mapOf(
                "servers" to
                    listOf(
                        mapOf("sessionId" to "s1", "appId" to "garden", "reachable" to true, "reason" to null),
                        mapOf("sessionId" to "s2", "appId" to "tea", "reachable" to false, "reason" to "no-network"),
                    )
            ),
            events.sent.last().second,
        )
        assertNull(engine.answer(HostCall.ServersStop, mapOf("sessionId" to "s1")))
        assertEquals(listOf("s1"), services.stoppedServers)
        assertFailsWith<PlatformEngineHost.Refusal> { engine.answer(HostCall.ServersStop, emptyMap<String, Any?>()) }
    }

    @Test
    fun eachRoleGetsOnlyItsOwnCalls() = runTest {
        setUp()
        val picker = engine(Role.Picker)
        val signedIn = engine(Role.SignedIn(origin))
        for (call in HostCall.entries) {
            // Every call the grant names is served to some role, or listed as
            // not served by this host yet; push only with a provider, and
            // actions with a launcher that takes them.
            assertNotEquals(
                call in picker.handled || call in signedIn.handled,
                call in PlatformEngineHost.NOT_SERVED || call.capability in setOf(Capability.Push, Capability.Actions),
                call.wire,
            )
            if (call.pickerOnly) assertFalse(call in signedIn.handled, call.wire)
        }
        assertTrue(HostCall.InstancesList in picker.handled)
        assertFalse(HostCall.SessionSignOut in picker.handled)
        assertFalse(HostCall.InstancesChoose in picker.handled)
        assertTrue(HostCall.InstancesChoose in signedIn.handled)
        // A call the engine may not make is refused before anything runs.
        assertFailsWith<PlatformEngineHost.Refusal> { signedIn.answer(HostCall.InstancesList, null) }
        assertEquals(listOf("url.open", "language", "licenses", "instances", "window"), picker.obj(HostCall.Hello)["capabilities"])
        assertEquals(
            listOf("url.open", "apps.open", "apps.attach", "apps.close", "widgets", "session.signOut", "theme", "appThemes", "language", "licenses", "clipboard.write", "consents", "instances.choose", "links", "window", "downloads", "pages"),
            signedIn.obj(HostCall.Hello)["capabilities"],
        )
        assertEquals("android", picker.obj(HostCall.Hello)["host"].obj()["platform"])
        // An App host call this host does not serve answers with the flat
        // envelope of `docs/app-native-runtime.md`, not a rejection.
        val opened = signedIn.obj(HostCall.NavOpen, mapOf("url" to "/apps/notes"))
        assertEquals(false, opened["ok"])
        assertEquals("unimplemented", opened["code"])
        assertNotNull(opened["message"] as? String)
        assertNull(opened["error"])
    }

    @Test
    fun putsOnlyShortEnoughTextOnTheClipboard() = runTest {
        setUp()
        val engine = engine(Role.SignedIn(origin))
        val edge = "é".repeat(PlatformEngineHost.MAX_COPIED / 2)
        assertEquals(true, engine.obj(HostCall.ClipboardWrite, mapOf("text" to edge))["copied"])
        for (refused in listOf(edge + "a", 7, null)) {
            assertFailsWith<PlatformEngineHost.Refusal> { engine.answer(HostCall.ClipboardWrite, mapOf("text" to refused)) }
        }
        services.clipboardWorks = false
        assertEquals(false, engine.obj(HostCall.ClipboardWrite, mapOf("text" to "a"))["copied"])
        assertEquals(listOf(edge), services.copied)
        assertFalse(HostCall.ClipboardWrite in engine(Role.Picker).handled)
    }

    /** Only where the launcher takes them, and of the engine's own account. */
    @Test
    fun offersAnAppsActionsToTheLauncher() = runTest {
        setUp()
        val without = engine(Role.SignedIn(origin))
        without.start()
        assertFalse(HostCall.ActionsPin in without.handled)
        services.takesActions = true
        val engine = engine(Role.SignedIn(origin))
        engine.start()
        assertTrue("actions" in engine.obj(HostCall.Hello)["capabilities"] as List<*>)
        assertEquals(listOf(mapOf("name" to "add", "title" to "Add a note, u1")), engine.obj(HostCall.ActionsList, mapOf("appId" to "notes"))["actions"])
        assertFailsWith<PlatformEngineHost.Refusal> { engine.answer(HostCall.ActionsList, mapOf("appId" to "far")) }
        assertEquals(mapOf("asked" to true), engine.answer(HostCall.ActionsPin, mapOf("appId" to "notes", "name" to "add")))
        assertEquals(mapOf("asked" to false), engine.answer(HostCall.ActionsPin, mapOf("appId" to "notes", "name" to "gone")))
        assertEquals(listOf("u1 notes add", "u1 notes gone"), services.pinned)
        val picker = engine(Role.Picker)
        picker.start()
        assertFailsWith<PlatformEngineHost.Refusal> { picker.answer(HostCall.ActionsList, mapOf("appId" to "notes")) }
    }

    /** The account is the engine's own session, whatever the UI names. */
    @Test
    fun listsAndWithdrawsTheConsentsOfItsOwnAccountOnly() = runTest {
        setUp()
        val own = DeviceAccount(origin, "u1")
        val other = DeviceAccount(origin, "u2")
        val consent = NativeConsentEntry("notes", "alarm", emptyMap(), Instant.parse("2026-12-25T08:00:00Z"))
        val types = mapOf("read" to listOf("steps"))
        services.consents[own] = listOf(consent, NativeConsentEntry("tea", "health", types, null))
        services.consents[other] = listOf(consent)
        val engine = engine(Role.SignedIn(origin))
        engine.start()
        assertEquals(
            listOf(
                mapOf("appId" to "notes", "capability" to "alarm", "params" to emptyMap<String, Any?>(), "at" to "2026-12-25T08:00:00Z"),
                mapOf("appId" to "tea", "capability" to "health", "params" to types, "at" to null),
            ),
            engine.obj(HostCall.ConsentsList)["consents"],
        )
        val request = mapOf("appId" to "notes", "capability" to "alarm", "user" to "u2")
        assertEquals(mapOf("withdrawn" to true), engine.answer(HostCall.ConsentsWithdraw, request))
        assertEquals(listOf("tea"), services.consents[own]?.map { it.appId })
        assertEquals(listOf(consent), services.consents[other])
        assertFailsWith<PlatformEngineHost.Refusal> { engine.answer(HostCall.ConsentsWithdraw, mapOf("appId" to "tea")) }
        val picker = engine(Role.Picker)
        picker.start()
        assertFailsWith<PlatformEngineHost.Refusal> { picker.answer(HostCall.ConsentsList, null) }
    }

    @Test
    fun thePickerGetsNoSessionAndOnlyItHearsSignInsEnd() = runTest {
        setUp()
        val picker = engine(Role.Picker)
        assertNull(picker.answer(HostCall.SessionGet, null))
        picker.signInEnded("a1", "denied")
        engine(Role.SignedIn(origin)).signInEnded("a1", "denied")
        assertEquals(listOf("hatch.host.signIn.ended"), events.names())
        // A stopped engine hears nothing more and answers nothing.
        picker.stop()
        picker.signInEnded("a2", "failed")
        assertEquals(1, events.sent.size)
        assertFailsWith<PlatformEngineHost.Refusal> { picker.answer(HostCall.InstancesList, null) }
    }

    @Test
    fun signOutRevokesThenSignsTheEngineOutAndStartsThePicker() = runTest {
        setUp()
        val engine = engine(Role.SignedIn(origin))
        assertEquals("token-1", engine.obj(HostCall.SessionGet)["token"])
        assertEquals(true, engine.obj(HostCall.SessionSignOut)["signedOut"])
        assertEquals(listOf(origin), delegate.signedOut)
        assertEquals(listOf("token-1"), instance.revoked)
        // Revoked as the instance's own page would: with its origin.
        val signOut = http.requests.first { path(it) == "/api/auth/sign-out" }
        assertEquals(origin, signOut.headers["origin"])
        assertNull(storage.tokens[origin])
        assertEquals("hatch.host.session.changed", events.names().last())
        assertNull(events.sent.last().second)
        assertEquals(listOf<Role>(Role.Picker), delegate.started)
        // Still saved, signed out.
        val listed = (instances.list()["instances"] as List<*>).first().obj()
        assertEquals(origin, listed["origin"])
        assertNull(listed["user"])
    }

    /**
     * App sessions end with the account, and what the Apps kept on the
     * device goes before the session is forgotten: an app stopped on the
     * way leaves the account signed in, never its Apps' data behind.
     */
    @Test
    fun signingOutEndsTheAppSessionsAndForgetsWhatTheAppsKept() = runTest {
        setUp()
        val engine = engine(Role.SignedIn(origin))
        // An engine whose sessions are not set up runs no App, and says so with a contract code.
        assertEquals("package_unavailable", (engine.obj(HostCall.AppsOpen, mapOf("appId" to "a1", "slug" to "notes", "name" to "Notes", "runtime" to "native", "surface" to "app"))["error"] as Map<*, *>)["code"])
        val launcher = AppSessionsTest.Launcher()
        val closed = mutableListOf<Pair<String, String>>()
        engine.apps = AppSessions(launcher, 3, backgroundScope, { id, reason -> closed += id to reason }, { _, _ -> }, now = { 0L })
        val opened = engine.obj(HostCall.AppsOpen, mapOf("appId" to "a1", "slug" to "notes", "name" to "Notes", "runtime" to "native", "surface" to "app"))
        val sessionId = assertNotNull(opened["sessionId"] as? String)
        // A request the contract cannot read finds no App, as the contract answers it.
        assertEquals("not_found", (engine.obj(HostCall.AppsOpen, mapOf("slug" to "notes"))["error"] as Map<*, *>)["code"])
        assertEquals(mapOf("attached" to false), engine.answer(HostCall.AppsAttach, mapOf("sessionId" to "other", "viewId" to "v1")))
        var whenForgotten: Triple<Boolean, Boolean, Role>? = null
        services.onAppsSignedOut = {
            whenForgotten = Triple(launcher.runners.single().stopped, storage.tokens[origin] != null, instances.launchRole)
        }
        engine.obj(HostCall.SessionSignOut)
        // The session is kept until the data went, but no engine starts with it meanwhile (a screen rebuilt gets the picker).
        assertEquals(
            Triple(true, true, Role.Picker),
            whenForgotten,
            "(sessions ended, session kept, engine a new screen starts) when the Apps' data went",
        )
        assertEquals(listOf(sessionId to "signed_out"), closed)
        assertTrue(launcher.runners.single().stopped)
        assertEquals(listOf(origin), services.appsSignedOut)
    }

    /**
     * Failing to move the Apps' data aside never keeps the session: the
     * sign-out still drops the push registration, revokes and forgets it.
     */
    @Test
    fun aSignOutWhoseAppDataFailedStillRevokesAndForgetsTheSession() = runTest {
        setUp()
        val engine = engine(Role.SignedIn(origin))
        services.onAppsSignedOut = { throw java.io.IOException("The disk failed.") }
        assertEquals(true, engine.obj(HostCall.SessionSignOut)["signedOut"])
        assertEquals(listOf(origin), delegate.signedOut)
        assertEquals(listOf("token-1"), instance.revoked)
        assertNull(storage.tokens[origin])
        assertEquals(listOf<Role>(Role.Picker), delegate.started)
    }

    /** The start of a sign-out could not be saved: its Apps still end, but what they kept is not moved aside. */
    @Test
    fun aSignOutWhoseStartCannotBeSavedLeavesTheAppDataInPlace() = runTest {
        setUp()
        val engine = engine(Role.SignedIn(origin))
        var moved = false
        services.onAppsSignedOut = { moved = true }
        storage.refusesRecords = true
        assertEquals(true, engine.obj(HostCall.SessionSignOut)["signedOut"])
        assertFalse(moved, "App data moved aside with no saved start")
        assertEquals(listOf("token-1"), instance.revoked)
        assertNull(storage.tokens[origin])
    }

    /** A widget's size and refresh reach its session; a size that is no whole number of units is refused. */
    @Test
    fun widgetPostsReachTheirSessionAndBadUnitsAreRefused() = runTest {
        setUp()
        val engine = engine(Role.SignedIn(origin))
        val launcher = AppSessionsTest.Launcher()
        engine.apps = AppSessions(launcher, 3, backgroundScope, { _, _ -> }, { _, _ -> }, now = { 0L })
        val opened =
            engine.obj(
                HostCall.AppsOpen,
                mapOf("appId" to "a1", "slug" to "notes", "name" to "Notes", "runtime" to "native", "surface" to "widget:count", "widget" to mapOf("instanceId" to "p1", "units" to mapOf("w" to 4, "h" to 2))),
            )
        val sessionId = assertNotNull(opened["sessionId"] as? String, "$opened")
        for (units in listOf(mapOf("w" to 4.5, "h" to 2), mapOf("w" to 0, "h" to 2), mapOf("w" to 4), "4x2")) {
            assertFailsWith<PlatformEngineHost.Refusal>("$units") { engine.answer(HostCall.WidgetsUnits, mapOf("sessionId" to sessionId, "units" to units)) }
        }
        engine.answer(HostCall.WidgetsUnits, mapOf("sessionId" to sessionId, "units" to mapOf("w" to 6, "h" to 3)))
        engine.answer(HostCall.WidgetsRefresh, mapOf("sessionId" to sessionId, "requestId" to "r1"))
        assertEquals(listOf(WidgetUnits.of(6, 3)), launcher.runners.single().units)
        assertEquals(listOf("r1"), launcher.runners.single().refreshes)
    }

    /** The UI also closes an App to start it again: only `byUser` stops what the App plays. */
    @Test
    fun aCloseSaysWhetherItIsTheUsers() = runTest {
        setUp()
        val engine = engine(Role.SignedIn(origin))
        val launcher = AppSessionsTest.Launcher()
        engine.apps = AppSessions(launcher, 3, backgroundScope, { _, _ -> }, { _, _ -> }, now = { 0L })
        for ((more, byUser) in listOf(emptyMap<String, Any?>() to false, mapOf("byUser" to true) to true, mapOf("byUser" to false) to false)) {
            val opened = engine.obj(HostCall.AppsOpen, mapOf("appId" to "a1", "slug" to "notes", "name" to "Notes", "runtime" to "native", "surface" to "app"))
            engine.answer(HostCall.AppsClose, mapOf("sessionId" to opened["sessionId"]) + more)
            assertTrue(launcher.runners.last().stopped)
            assertEquals(byUser, launcher.runners.last().userClosed, "$more")
        }
    }

    @Test
    fun opensOnlyThePagesTheAppShows() = runTest {
        setUp()
        val engine = engine(Role.SignedIn(origin))
        val launcher = AppSessionsTest.Launcher()
        engine.apps = AppSessions(launcher, 3, backgroundScope, { _, _ -> }, { _, _ -> }, now = { 0L })
        for (path in listOf("/api/rpc", "/app/notes", "//evil.example", "/login", "settings", 7, null)) {
            val answer = engine.obj(HostCall.AppsOpen, mapOf("surface" to "page", "path" to path))
            assertEquals("not_found", answer["error"].obj()["code"], "$path")
        }
        val first = engine.obj(HostCall.AppsOpen, mapOf("surface" to "page", "path" to "/passkeys/add"))
        val second = engine.obj(HostCall.AppsOpen, mapOf("surface" to "page", "path" to "/passkeys/add"))
        assertNotNull(first["sessionId"])
        assertNotEquals(first["sessionId"], second["sessionId"])
        assertEquals(listOf("/passkeys/add", "/passkeys/add"), launcher.pages)
    }

    @Test
    fun anEngineHasItsAnswerBeforeItIsReplaced() = runTest {
        setUp()
        val engine = engine(Role.SignedIn(origin))
        engine.reply(
            HostCall.SessionSignOut,
            null,
            resolve = { delegate.log.add("answered $it") },
            reject = { throw AssertionError(it) },
        )
        assertEquals(2, delegate.log.size, "${delegate.log}")
        assertTrue(delegate.log.first().startsWith("answered"), "${delegate.log}")
        assertEquals("start Picker", delegate.log.last())
        // A sign-in the picker began outlives the call: its approval still starts the instance.
        val picker = engine(Role.Picker)
        picker.reply(HostCall.SignInBegin, mapOf("origin" to origin), resolve = {}, reject = { throw AssertionError(it) })
        instance.polls.add(json(200, mapOf("access_token" to "token-2")))
        instances.settled()
        assertEquals(Role.SignedIn(origin), delegate.started.last())
    }

    @Test
    fun aRefusedTokenEndsTheSessionOnlyWhenItIsTheSavedOne() = runTest {
        setUp()
        val engine = engine(Role.SignedIn(origin))
        instance.statusFor["token-1"] = json(401, mapOf("code" to "unauthenticated"))
        // Another token, or another instance, changes nothing.
        engine.answer(HostCall.SessionExpired, mapOf("origin" to origin, "token" to "older"))
        engine.answer(HostCall.SessionExpired, mapOf("origin" to "https://other.example.test", "token" to "token-1"))
        testScheduler.advanceUntilIdle()
        assertEquals(emptyList(), http.paths())
        // The origin as the UI writes it, spelled differently.
        engine.answer(HostCall.SessionExpired, mapOf("origin" to "HTTPS://Hatch.Example.test:443", "token" to "token-1"))
        testScheduler.advanceUntilIdle()
        assertEquals(listOf<Role>(Role.Picker), delegate.started)
        assertNull(instances.sessionAnswer(origin))
        assertEquals(true, (instances.list()["instances"] as List<*>).first().obj()["expired"])
    }

    /**
     * An App's backend, or a reverse proxy, may answer 401 too: only what
     * `AuthService.GetStatus` says ends the session, asked once for the
     * refusals that come together.
     */
    @Test
    fun aRefusalEndsTheSessionOnlyOnceTheInstanceConfirmsIt() = runTest {
        setUp()
        val engine = engine(Role.SignedIn(origin))
        val answers =
            listOf(
                json(200, mapOf("session" to mapOf("user" to mapOf("id" to "u1", "name" to "Avery", "email" to null)))),
                HttpResponse(401, body = "<html>Sign in to the proxy</html>".toByteArray()),
                json(401, mapOf("message" to "no")),
                HttpResponse(503),
            )
        for (answer in answers) {
            instance.statusFor["token-1"] = answer
            val before = http.requests.size
            repeat(3) { engine.refused("token-1") }
            testScheduler.advanceUntilIdle()
            assertEquals(before + 1, http.requests.size)
            assertEquals(emptyList(), delegate.started)
            assertNotNull(instances.session(origin))
        }
        instance.statusFor["token-1"] = json(401, mapOf("code" to "unauthenticated"))
        engine.refused("token-1")
        testScheduler.advanceUntilIdle()
        assertEquals(listOf<Role>(Role.Picker), delegate.started)
        assertNull(instances.session(origin))
    }

    @Test
    fun theForegroundCheckEndsARefusedSessionAndKeepsOneWithoutAnswer() = runTest {
        setUp()
        val engine = engine(Role.SignedIn(origin))
        instance.statusFor["token-1"] =
            json(200, mapOf("session" to mapOf("user" to mapOf("id" to "u1", "name" to "Avery Q", "email" to null))))
        engine.checkSession()
        assertEquals(listOf("hatch.host.session.changed"), events.names())
        assertEquals("Avery Q", events.sent.last().second.obj()["user"].obj()["name"])
        // The same user again: nothing to send.
        engine.checkSession()
        assertEquals(1, events.sent.size)
        // No answer keeps the session.
        http.answer = { null }
        engine.checkSession()
        assertEquals(emptyList(), delegate.started)
        http.answer = { instance.answer(it) }
        instance.statusFor["token-1"] = json(401, mapOf("code" to "unauthenticated"))
        engine.checkSession()
        assertEquals(listOf<Role>(Role.Picker), delegate.started)
        assertNull(instances.sessionAnswer(origin))
    }

    /**
     * Two theme reads under way at once: the one asked for last wins
     * whichever ends first, for who waited on the earlier one too, and one
     * that fails takes nothing from the other.
     */
    @Test
    fun aLateThemeReadNeverAnswersWithTheOlderTheme() = runTest {
        setUp()
        val held = List(4) { CompletableDeferred<HttpResponse?>() }
        val answers = IdentityHashMap<HttpRequest, HttpResponse?>()
        var reads = 0
        http.hold = { answers[it] = held[reads++].await() }
        http.answer = { answers[it] }
        val engine = engine(Role.SignedIn(origin))
        fun primary(value: Any?) = value.obj()["theme"]?.let { it.obj()["cssVars"].obj()["light"].obj()["primary"] }
        fun answer(index: Int, primary: String?) {
            held[index].complete(primary?.let { json(200, mapOf("key" to it, "theme" to PlayedInstance.theme(it))) })
            runCurrent()
        }
        engine.start()
        val first = async { engine.obj(HostCall.ThemeGet) }
        runCurrent()
        engine.answer(HostCall.ThemeChanged, null)
        runCurrent()
        answer(1, "#222222")
        answer(0, "#111111")
        assertEquals("#222222", primary(first.await()))
        assertEquals(listOf<Any?>("#222222"), events.sent.map { primary(it.second) })

        engine.answer(HostCall.ThemeChanged, null)
        val second = async { engine.obj(HostCall.ThemeGet) }
        runCurrent()
        engine.answer(HostCall.ThemeChanged, null)
        runCurrent()
        answer(3, null)
        answer(2, "#333333")
        assertEquals("#333333", primary(second.await()))
        assertEquals(listOf<Any?>("#222222", "#333333"), events.sent.map { primary(it.second) })
    }

    @Test
    fun theThemeIsTheInstancesAndTheNewestReadWins() = runTest {
        setUp()
        val engine = engine(Role.SignedIn(origin))
        engine.start()
        val first = engine.obj(HostCall.ThemeGet)
        assertEquals(true, first["ok"])
        assertEquals("#111111", first["theme"].obj()["cssVars"].obj()["light"].obj()["primary"])
        instance.theme = json(200, mapOf("appearance" to "dark", "key" to "k2", "theme" to PlayedInstance.theme("#222222")))
        engine.answer(HostCall.ThemeChanged, null)
        val second = engine.obj(HostCall.ThemeGet)
        assertEquals("#222222", second["theme"].obj()["cssVars"].obj()["light"].obj()["primary"])
        assertEquals(listOf("hatch.theme", "hatch.theme"), events.names())
        assertEquals(listOf(false, true), services.grounds.map { it.isDark })
        // Two reads under way, answered in order: the newer one's theme stays.
        instance.theme = json(200, mapOf("key" to "k3", "theme" to PlayedInstance.theme("#333333")))
        engine.answer(HostCall.ThemeChanged, null)
        instance.theme = json(200, mapOf("key" to "k4", "theme" to PlayedInstance.theme("#444444")))
        engine.answer(HostCall.ThemeChanged, null)
        val newest = engine.obj(HostCall.ThemeGet)
        assertEquals("#444444", newest["theme"].obj()["cssVars"].obj()["light"].obj()["primary"])
        val sent = events.sent.size
        assertEquals("#444444", events.sent.last().second.obj()["theme"].obj()["cssVars"].obj()["light"].obj()["primary"])
        // An answer that is no theme keeps the one shown.
        instance.theme = json(200, mapOf("key" to "k5", "theme" to "dark"))
        engine.answer(HostCall.ThemeChanged, null)
        engine.answer(HostCall.ThemeGet, null)
        assertEquals(sent, events.sent.size)
        // The picker has no instance to read a theme from.
        val picker = engine(Role.Picker)
        picker.start()
        assertFailsWith<PlatformEngineHost.Refusal> { picker.answer(HostCall.ThemeChanged, null) }
        assertTrue("theme" in picker.obj(HostCall.ThemeGet))
        assertNull(picker.obj(HostCall.ThemeGet)["theme"])
    }

    /** The session goes with the instance's own files only. */
    @Test
    fun downloadsOnlyTheInstancesFilesWithTheSession() = runTest {
        setUp()
        val engine = engine(Role.SignedIn(origin))
        val file = "$origin/api/agent/attachments/at_1"
        assertEquals(true, engine.obj(HostCall.UrlOpen, mapOf("url" to file, "mode" to "download"))["opened"])
        for (other in listOf("$origin/api/auth/get-session", "https://elsewhere.example/api/agent/attachments/at_1")) {
            assertFailsWith<PlatformEngineHost.Refusal>(other) {
                engine.answer(HostCall.UrlOpen, mapOf("url" to other, "mode" to "download"))
            }
        }
        assertEquals(listOf(file, origin), services.downloads.single().take(2))
        services.takesDownloads = false
        assertEquals(false, engine.obj(HostCall.UrlOpen, mapOf("url" to file, "mode" to "download"))["opened"])
        assertEquals(emptyList(), services.opened)
    }

    @Test
    fun opensOnlyLinksTheUiMayOpen() = runTest {
        setUp()
        val engine = engine(Role.Picker)
        for ((url, opened) in
            listOf(
                "https://hatch.example.test/cli/authorize?user_code=AB" to true,
                "mailto:a@example.test" to true,
                "tel:+15550100" to true,
                "javascript:alert(1)" to false,
                "file:///etc/hosts" to false,
                "intent://scan/#Intent;scheme=zxing;end" to false,
                "hatch://open" to false,
                "not a url" to false,
            )) {
            assertEquals(opened, engine.obj(HostCall.UrlOpen, mapOf("url" to url, "mode" to "browser"))["opened"], url)
        }
        engine.answer(HostCall.UrlOpen, mapOf("url" to "mailto:a@example.test", "mode" to "inApp"))
        engine.answer(HostCall.UrlOpen, mapOf("url" to "https://example.test/", "mode" to "inApp"))
        // In the app only for web pages.
        assertEquals(listOf(false, true), services.opened.takeLast(2).map { it.second })
    }

    @Test
    fun theGrantIsTheBuiltInOneNarrowedForTheRole() {
        // The grant the app ships, as `nsh build` wrote it (`clients/android/scripts/build.sh prepare`).
        val builtIn = Repo.platformUi("capabilities.json").readBytes()
        fun read(text: String) = (Json.parse(text) as Map<*, *>).obj()
        val original = read(String(builtIn))
        val picker = read(PlatformGrant.narrowed(builtIn, Role.Picker))
        assertEquals(emptyList<Any?>(), picker["network"].obj()["hosts"])
        assertEquals(emptyList<Any?>(), picker["network"].obj()["http"])
        assertNull(picker["webview"])
        // Each grant names exactly the calls the role is handled for: the
        // picker gets no signed-in call, neither role a call not served.
        val builtInCalls = original["host"] as List<*>
        for (role in listOf(Role.Picker, Role.SignedIn("https://hatch.example.com"))) {
            val granted = read(PlatformGrant.narrowed(builtIn, role))["host"] as List<*>
            val handled = PlatformEngineHost.handled(role).map { it.wire }
            assertEquals(handled.toSet(), granted.toSet(), "$role")
            assertEquals(builtInCalls.filter { it in handled }, granted, "$role")
        }
        val pickerCalls = picker["host"] as List<*>
        assertTrue("hatch.host.instances.list" in pickerCalls)
        for (absent in
            listOf(
                "hatch.host.session.signOut",
                "hatch.host.instances.choose",
                "hatch.host.theme.changed",
                "hatch.host.theme.shown",
                "hatch.host.apps.open",
                "hatch.host.widgets.units",
                "hatch.host.camera.capture",
                "hatch.host.push.get",
            )) {
            assertFalse(absent in pickerCalls, absent)
        }
        // Only the instance itself: its scheme, host and port, never the
        // whole host. The host as NSH reads requests: an `xn--` name as
        // written, an IPv6 address in brackets, no trailing dot.
        for ((origin, host, scheme, port) in
            listOf(
                listOf("http://127.0.0.1:3000", "127.0.0.1", "http", 3000),
                listOf("https://xn--bcher-kva.example", "xn--bcher-kva.example", "https", 443),
                listOf("https://hatch.example.com.", "hatch.example.com", "https", 443),
                listOf("https://[2001:db8::1]:8443", "[2001:db8::1]", "https", 8443),
            )) {
            val network = read(PlatformGrant.narrowed(builtIn, Role.SignedIn(origin as String)))["network"].obj()
            assertEquals(emptyList<Any?>(), network["hosts"], origin)
            val rules = network["http"] as List<*>
            assertEquals(1, rules.size, origin)
            val rule = rules[0].obj()
            assertEquals(host, rule["host"], origin)
            assertEquals(listOf(scheme), rule["schemes"], origin)
            assertEquals(port, (rule["port"] as Number).toInt(), origin)
        }
        val signedIn = read(PlatformGrant.narrowed(builtIn, Role.SignedIn("http://127.0.0.1:3000")))
        assertNotNull(signedIn["webview"])
        val calls = signedIn["host"] as List<*>
        assertFalse(calls.any { call -> HostCall.entries.first { it.wire == call }.pickerOnly })
        assertTrue("hatch.host.instances.choose" in calls)
        assertTrue("hatch.host.apps.open" in calls)
        assertTrue("hatch.host.widgets.units" in calls)
        // Everything else is the built-in grant as it is.
        for (key in original.keys - setOf("network", "webview", "host")) {
            assertEquals(Json.stringify(original[key]), Json.stringify(signedIn[key]), key)
        }
        assertEquals(original.keys, signedIn.keys)
        assertFailsWith<PlatformGrant.Unreadable> { PlatformGrant.narrowed("[]".toByteArray(), Role.Picker) }
    }
}
