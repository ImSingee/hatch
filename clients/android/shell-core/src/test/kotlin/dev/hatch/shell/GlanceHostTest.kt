package dev.hatch.shell

import dev.hatch.app.core.GlanceActionRequest
import dev.hatch.app.core.GlanceActionSource
import dev.hatch.app.core.PlatformException
import java.io.File
import java.io.IOException
import kotlin.coroutines.ContinuationInterceptor
import kotlin.coroutines.CoroutineContext
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.yield

/** What the host keeps and shows of the Apps' widgets and activities, and when it goes. */
@OptIn(ExperimentalCoroutinesApi::class)
class GlanceHostTest {
    private val directory = kotlin.io.path.createTempDirectory("glances").toFile()

    @AfterTest
    fun clean() {
        directory.deleteRecursively()
    }

    /** An instance with Apps whose grants, widgets and activities a test sets. */
    private class Instance : GlanceSource {
        val apps = linkedMapOf<String, GlanceApp>()
        val grants = mutableMapOf<String, GlanceGrants>()
        val widgets = mutableMapOf<String, List<GlanceWidget>>()
        val activities = mutableMapOf<String, List<GlanceActivity>>()
        val asked = mutableListOf<String>()
        var failure: Exception? = null
        val failures = mutableMapOf<String, Exception>()
        var hold: suspend () -> Unit = {}

        fun app(id: String, vararg held: String, declared: Set<String> = held.toSet()) {
            apps[id] = GlanceApp(id, "$id-slug", "App $id", 1, archived = false)
            grants[id] = GlanceGrants(declared, held.toSet())
        }

        private suspend fun <T> answer(call: String, app: String?, value: () -> T): T {
            asked += if (app == null) call else "$call $app"
            yield()
            hold()
            failure?.let { throw it }
            (failures["$call $app"] ?: failures[app])?.let { throw it }
            return value()
        }

        override suspend fun apps() = answer("apps", null) { apps.values.toList() }

        override suspend fun grants(appId: String) = answer("grants", appId) { grants.getValue(appId) }

        override suspend fun widgets(appId: String) = answer("widgets", appId) { widgets[appId].orEmpty() }

        override suspend fun activities(appId: String) = answer("activities", appId) { activities[appId].orEmpty() }

        override suspend fun theme(): GlanceSurface? = answer("theme", null) { theme }

        var theme: GlanceSurface? = null
        val appThemes = mutableMapOf<String, GlanceSurface?>()

        override suspend fun themedApps(): Set<String> = answer("themed", null) { appThemes.keys.toSet() }

        override suspend fun theme(appId: String): GlanceSurface? = answer("theme", appId) { appThemes[appId] }
    }

    private class System : GlanceSystem {
        val up = mutableMapOf<String, GlanceNotification>()
        val surfaces = mutableMapOf<String, GlanceSurface?>()
        val alerts = mutableListOf<String>()
        var placed = emptySet<Int>()
        var changed = emptySet<Int>()
        var needed: Boolean? = null

        override fun widgets(): Set<Int> = placed

        override fun widgetsChanged(ids: Set<Int>) {
            changed = changed + ids
        }

        override fun show(origin: String, notification: GlanceNotification, surface: GlanceSurface?, alert: Boolean) {
            up[notification.activity.id] = notification
            surfaces[notification.activity.id] = surface
            if (alert) alerts += notification.activity.id
        }

        override fun cancel(origin: String, activityId: String) {
            up.remove(activityId)
        }

        override fun shown(origin: String): Set<String> = up.keys.toSet()

        override fun refreshNeeded(needed: Boolean) {
            this.needed = needed
        }
    }

    private val instance = Instance()
    private val system = System()
    private var session: Pair<String, HostUser>? = "token-1" to HostUser("u1", "Avery", null)
    private val refused = mutableListOf<String>()
    private var time = 1_800_000_000_000L

    /** The one App this app is made for; null in Hatch. */
    private var only: String? = null

    private fun TestScope.host(vararg origins: String = arrayOf(ORIGIN), io: CoroutineContext = coroutineContext[ContinuationInterceptor]!!) =
        GlanceHost(
            GlanceFiles(directory),
            backgroundScope,
            { origin -> session.takeIf { origin in origins } },
            { _, _ -> instance },
            system,
            { _, token -> refused += token },
            now = { time },
            io = io,
            own = { _, app -> only.let { it == null || it == app } },
        )

    private fun document(text: String) = mapOf("v" to 1, "layouts" to mapOf("small" to mapOf("type" to "text", "text" to text)))

    private fun activity(id: String, text: String = id, active: Boolean = true, dismissAt: Long? = null) =
        GlanceActivity(id, document(text), active, startedAt = time, updatedAt = time, staleAt = null, dismissAt = dismissAt)

    private suspend fun GlanceHost.placeFirst(id: Int = 7) {
        val choice = choices(listOf(ORIGIN)).single().choices.first()
        assertTrue(place(id, choice))
        assertEquals(GlanceSync.Done, sync(ORIGIN))
    }

    private fun GlanceHost.shownText(id: Int = 7) =
        ((assertIs<GlanceWidgetView.Shown>(views.value[id]).document["layouts"] as Map<*, *>)["small"] as Map<*, *>)["text"]

    private fun widgetApp() {
        instance.app("water", "widget", "live-activity")
        instance.widgets["water"] = listOf(GlanceWidget("today", document("5 of 8")))
        instance.activities["water"] = listOf(activity("01A"))
    }

    /** An App with a theme of its own is drawn in it, its Live Activity too; one that does not read keeps the last. */
    @Test
    fun `a glance is drawn in the theme of its App`() = runTest {
        fun surface(card: String) = GlanceSurface(dark = false, card, emptyMap())
        widgetApp()
        instance.app("notes", "live-activity")
        instance.activities["notes"] = listOf(activity("01B"))
        instance.theme = surface("#FFFFFF")
        instance.appThemes += mapOf("water" to surface("#101418"), "unseen" to surface("#222222"))
        val host = host()
        host.placeFirst()
        fun card() = assertIs<GlanceWidgetView.Shown>(host.views.value[7]).surface?.card
        assertEquals("#101418", card())
        assertEquals(mapOf("01A" to "#101418", "01B" to "#FFFFFF"), system.surfaces.mapValues { it.value?.card })
        assertTrue("theme unseen" !in instance.asked)

        instance.appThemes["water"] = surface("#FDF6E3")
        instance.failures["theme water"] = IOException("The network is down.")
        assertEquals(GlanceSync.Incomplete, host.sync(ORIGIN))
        assertEquals("#101418", card())
        instance.failures.clear()
        host.sync(ORIGIN)
        assertEquals("#FDF6E3", card())
        assertEquals("#FDF6E3", system.surfaces["01A"]?.card)
        // Another process reads the same from its file.
        val next = host()
        next.loaded()
        assertEquals("#FDF6E3", assertIs<GlanceWidgetView.Shown>(next.views.value[7]).surface?.card)

        // One that cannot be read once keeps the theme of the activity that stays up.
        instance.appThemes["notes"] = surface("#22242C")
        host.sync(ORIGIN)
        assertEquals("#22242C", system.surfaces["01B"]?.card)
        instance.failures["grants notes"] = PlatformException("internal", message = "broken")
        assertEquals(GlanceSync.Incomplete, host.sync(ORIGIN))
        assertEquals("#22242C", system.surfaces["01B"]?.card)
        instance.failures.clear()

        instance.appThemes.clear()
        host.sync(ORIGIN)
        assertEquals("#FFFFFF", card())
    }

    /** Everything the instance's file holds, as text: what an App sent must not be in it once it was cleared. */
    private fun kept(): String = directory.walk().filter(File::isFile).joinToString("\n") { it.readText() }

    @Test
    fun `a placed widget and an activity follow the instance`() = runTest {
        widgetApp()
        val host = host()
        host.placeFirst()
        assertEquals("5 of 8", host.shownText())
        assertEquals(setOf("01A"), system.up.keys)
        assertEquals(true, system.needed)

        instance.widgets["water"] = listOf(GlanceWidget("today", document("6 of 8")))
        instance.activities["water"] = listOf(activity("01A", "later"))
        system.changed = emptySet()
        host.sync(ORIGIN)
        assertEquals("6 of 8", host.shownText())
        assertEquals(setOf(7), system.changed)
        assertEquals(document("later"), system.up.getValue("01A").activity.document)
        // It alerted when it started, not when it changed.
        assertEquals(listOf("01A"), system.alerts)

        // Ended: gone at once, or at its dismissal time.
        instance.activities["water"] = listOf(activity("01A", active = false, dismissAt = time + 1000))
        host.sync(ORIGIN)
        assertEquals(setOf("01A"), system.up.keys)
        time += 2000
        host.sync(ORIGIN)
        assertEquals(emptySet(), system.up.keys)
    }

    @Test
    fun `the app made for one App shows nothing of the App an earlier build was for, also offline`() = runTest {
        widgetApp()
        host().placeFirst()
        assertEquals(setOf("01A"), system.up.keys)
        system.placed = setOf(7)
        system.changed = emptySet()

        only = "todo"
        instance.failure = IOException("offline")
        val host = host()
        host.loaded()
        assertEquals(emptyMap(), host.views.value)
        // Drawn again: the launcher still has what it showed.
        assertEquals(setOf(7), system.changed)
        assertEquals(emptySet(), system.up.keys)
        assertNull(host.account(ORIGIN, "01A"))
        assertNull(host.tapped(7, GlanceActionRequest("water", "add", GlanceActionSource.of("widget", "today")!!), GlanceHost.owner(ORIGIN, "u1")))
        assertEquals(false, system.needed)
        runCurrent()
        assertFalse("5 of 8" in kept())
    }

    @Test
    fun `an ended activity without a dismissal time shows what it ended with for 15 minutes`() = runTest {
        widgetApp()
        val host = host()
        host.sync(ORIGIN)
        val started = time
        time += 60 * MINUTE
        instance.activities["water"] = listOf(activity("01A", "delivered", active = false).copy(startedAt = started))
        host.sync(ORIGIN)
        assertEquals(document("delivered"), system.up.getValue("01A").activity.document)
        time += 14 * MINUTE
        host.sync(ORIGIN)
        assertEquals(setOf("01A"), system.up.keys)
        time += 2 * MINUTE
        host.sync(ORIGIN)
        assertEquals(emptySet(), system.up.keys)

        // Listed as ended because its 8 hours are over: it left the screen then, and does not come back.
        instance.activities["water"] = listOf(activity("01B", active = false).copy(startedAt = time - 8 * 60 * MINUTE))
        host.sync(ORIGIN)
        assertEquals(emptySet(), system.up.keys)
        // One that began and ended since the last read is not news any more.
        instance.activities["water"] = listOf(activity("01C", active = false))
        host.sync(ORIGIN)
        assertEquals(setOf("01C"), system.up.keys)
        assertEquals(listOf("01A"), system.alerts)
    }

    @Test
    fun `a widget placed during a read that did not ask about its App shows what it was placed with`() = runTest {
        instance.app("water", "widget")
        instance.app("tea", "live-activity")
        instance.widgets["water"] = listOf(GlanceWidget("today", document("5 of 8")))
        val host = host()
        // It learns what the App declares; with nothing placed, the next read does not ask about it.
        host.sync(ORIGIN)
        val choice = host.choices(listOf(ORIGIN)).single().choices.first()
        val gate = CompletableDeferred<Unit>()
        instance.hold = { if (instance.asked.last() == "grants tea") gate.await() }
        instance.asked.clear()
        val reading = async { host.sync(ORIGIN) }
        runCurrent()
        assertEquals(listOf("apps", "grants tea"), instance.asked)
        assertTrue(host.place(7, choice))
        // The read under way ends; the one the placement asked for does not answer.
        instance.hold = {}
        gate.complete(Unit)
        instance.failures["grants water"] = PlatformException("internal", message = "broken")
        reading.await()
        assertEquals("5 of 8", host.shownText())
    }

    @Test
    fun `an ended activity is not shown for longer than its instance is asked about it`() {
        val hour = 60 * MINUTE
        val ended = activity("01A", active = false, dismissAt = time + 24 * hour)
        assertEquals(time + 12 * hour, GlanceHost.endsAt(ended))
        assertEquals(time + 10 * hour, GlanceHost.endsAt(ended.copy(dismissAt = time + 10 * hour)))
    }

    @Test
    fun `an instance is unfinished until a sync read all of it`() = runTest {
        widgetApp()
        val host = host()
        assertTrue(host.unfinished(ORIGIN))
        instance.failures["activities water"] = PlatformException("internal", message = "broken")
        host.sync(ORIGIN)
        assertTrue(host.unfinished(ORIGIN))
        instance.failures.clear()
        host.sync(ORIGIN)
        assertFalse(host.unfinished(ORIGIN))
        instance.failure = IOException("offline")
        host.sync(ORIGIN)
        assertTrue(host.unfinished(ORIGIN))
    }

    @Test
    fun `only an App that holds the grant shows anything`() = runTest {
        instance.app("water", declared = setOf("widget", "live-activity"))
        instance.widgets["water"] = listOf(GlanceWidget("today", document("secret")))
        // The platform lists an App's activities whatever its grant.
        instance.activities["water"] = listOf(activity("01A", "secret"))
        val host = host()
        host.sync(ORIGIN)
        assertEquals(emptyMap<String, GlanceNotification>(), system.up)
        assertFalse("activities water" in instance.asked)
        assertFalse("secret" in kept())
        // One grant is not the other.
        instance.grants["water"] = GlanceGrants(setOf("widget", "live-activity"), setOf("widget"))
        host.placeFirst()
        assertIs<GlanceWidgetView.Shown>(host.views.value[7])
        assertEquals(emptyMap<String, GlanceNotification>(), system.up)
    }

    @Test
    fun `a revoked grant clears what the App sent, and a new one brings it back`() = runTest {
        widgetApp()
        val host = host()
        host.placeFirst()
        instance.grants["water"] = GlanceGrants(setOf("widget", "live-activity"), emptySet())
        host.sync(ORIGIN)
        assertEquals(GlanceWidgetView.Refused, host.views.value[7])
        assertEquals(emptySet(), system.up.keys)
        assertFalse("5 of 8" in kept() || "01A" in kept())

        widgetApp()
        host.sync(ORIGIN)
        assertEquals("5 of 8", host.shownText())
        assertEquals(setOf("01A"), system.up.keys)
    }

    @Test
    fun `a revoked grant clears its part also when the App's other part cannot be read`() = runTest {
        for (failure in listOf(PlatformException("internal", message = "broken"), IOException("offline"))) {
            for ((left, call) in listOf("live-activity" to "activities water", "widget" to "widgets water")) {
                widgetApp()
                val host = host()
                host.placeFirst()
                instance.grants["water"] = GlanceGrants(setOf("widget", "live-activity"), setOf(left))
                instance.failures[call] = failure
                assertEquals(GlanceSync.Incomplete, host.sync(ORIGIN))
                // What the App may still show stays as it was.
                if (left == "widget") assertEquals("5 of 8", host.shownText()) else assertEquals(GlanceWidgetView.Refused, host.views.value[7])
                assertEquals(if (left == "widget") emptySet() else setOf("01A"), system.up.keys)
                assertEquals(left == "widget", "5 of 8" in kept())
                instance.failures.clear()
                host.signedOut(ORIGIN)
            }
        }
    }

    @Test
    fun `an archived or deleted App clears what it sent`() = runTest {
        for (gone in listOf<(GlanceApp) -> Unit>({ instance.apps[it.id] = it.copy(archived = true) }, { instance.apps.remove(it.id) })) {
            widgetApp()
            val host = host()
            host.placeFirst()
            assertEquals(setOf("01A"), system.up.keys)
            gone(instance.apps.getValue("water"))
            host.sync(ORIGIN)
            assertEquals(GlanceWidgetView.Refused, host.views.value[7])
            assertEquals(emptySet(), system.up.keys)
            assertFalse("5 of 8" in kept())
            host.signedOut(ORIGIN)
        }
    }

    @Test
    fun `signing out leaves nothing, not even which widget was placed`() = runTest {
        widgetApp()
        val host = host()
        host.placeFirst()
        system.changed = emptySet()
        session = null
        host.signedOut(ORIGIN)
        assertEquals(null, host.views.value[7])
        assertEquals(setOf(7), system.changed)
        assertEquals(emptySet(), system.up.keys)
        assertEquals("", kept())
        assertEquals(false, system.needed)
        assertEquals(null, host.placement(7))
    }

    @Test
    fun `an answer that comes after a sign-out is not kept`() = runTest {
        widgetApp()
        val host = host()
        host.placeFirst()
        val gate = CompletableDeferred<Unit>()
        instance.hold = { gate.await() }
        val sync = async { host.sync(ORIGIN) }
        runCurrent()
        // Signed out and in again as the same user meanwhile.
        session = null
        host.signedOut(ORIGIN)
        session = "token-2" to HostUser("u1", "Avery", null)
        gate.complete(Unit)
        sync.await()
        assertEquals(null, host.views.value[7])
        assertEquals(emptySet(), system.up.keys)
        assertEquals("", kept())
    }

    @Test
    fun `an ended session keeps only the placement, for the same account`() = runTest {
        widgetApp()
        val host = host()
        host.placeFirst()
        val signedIn = session
        session = null
        host.expired(ORIGIN)
        runCurrent()
        assertEquals(GlanceWidgetView.SignedOut(ORIGIN), host.views.value[7])
        assertEquals(emptySet(), system.up.keys)
        assertFalse("5 of 8" in kept() || "App water" in kept())

        session = signedIn
        host.sync(ORIGIN)
        assertEquals("5 of 8", host.shownText())

        // Another account's session: the placement was not its own, and a tap on it before the sync is not its tap.
        assertEquals("u1", assertIs<GlanceWidgetView.Shown>(host.views.value[7]).account)
        assertEquals("u1", host.account(ORIGIN, "01A"))
        session = null
        host.expired(ORIGIN)
        session = "token-3" to HostUser("u2", "Blake", null)
        assertEquals(null, host.account(ORIGIN, "01A"))
        host.sync(ORIGIN)
        assertEquals(null, host.views.value[7])
    }

    @Test
    fun `a session that ended just before the process did leaves nothing for the next one to show`() = runTest {
        widgetApp()
        host().placeFirst()
        // The session's end was kept, and the process ended before the glances' was.
        session = null
        val again = host()
        runCurrent()
        assertEquals(GlanceWidgetView.SignedOut(ORIGIN), again.views.value[7])
        assertEquals(emptySet(), system.up.keys)
        assertFalse("5 of 8" in kept() || "App water" in kept())
    }

    @Test
    fun `an instance that does not answer changes nothing`() = runTest {
        widgetApp()
        instance.app("other", "live-activity")
        instance.activities["other"] = listOf(activity("01B"))
        val host = host()
        host.placeFirst()
        for (failure in listOf(IOException("offline"), PlatformException("unavailable", message = "restarting"))) {
            instance.failure = failure
            assertEquals(GlanceSync.Incomplete, host.sync(ORIGIN))
            assertEquals("5 of 8", host.shownText())
            assertEquals(setOf("01A", "01B"), system.up.keys)
        }
        assertEquals(emptyList(), refused)
        // One App's failure leaves the others read.
        instance.failure = null
        instance.failures["water"] = PlatformException("internal", message = "broken")
        instance.activities["other"] = emptyList()
        assertEquals(GlanceSync.Incomplete, host.sync(ORIGIN))
        assertEquals("5 of 8", host.shownText())
        assertEquals(setOf("01A"), system.up.keys)

        instance.failure = PlatformException("unauthenticated", message = "Sign in")
        host.sync(ORIGIN)
        assertEquals(listOf("token-1"), refused)
    }

    @Test
    fun `an activity swiped away stays away, and one lost to a restart comes back`() = runTest {
        widgetApp()
        val host = host()
        host.sync(ORIGIN)
        system.up.clear()
        // The process starts again after the device did.
        val again = host()
        again.sync(ORIGIN)
        assertEquals(setOf("01A"), system.up.keys)
        assertEquals(listOf("01A"), system.alerts)

        system.up.clear()
        again.dismissed(ORIGIN, "01A")
        instance.activities["water"] = listOf(activity("01A", "changed"))
        again.sync(ORIGIN)
        assertEquals(emptySet(), system.up.keys)
        // Kept across a restart too.
        host().sync(ORIGIN)
        assertEquals(emptySet(), system.up.keys)
    }

    @Test
    fun `an activity a refresh put back as it was swiped away goes again`() = runTest {
        widgetApp()
        val host = host()
        host.sync(ORIGIN)
        // The swipe: the system took it down, and says so only after the next refresh.
        system.up.clear()
        host.sync(ORIGIN)
        assertEquals(setOf("01A"), system.up.keys)
        host.dismissed(ORIGIN, "01A")
        assertEquals(emptySet(), system.up.keys)
        host.sync(ORIGIN)
        assertEquals(emptySet(), system.up.keys)
    }

    @Test
    fun `a session that ends before the device's copy is read keeps the placement too`() = runTest {
        widgetApp()
        host().placeFirst()
        val signedIn = session
        // The process starts again, and its first check finds the session gone.
        val again = host()
        session = null
        again.expired(ORIGIN)
        runCurrent()
        assertEquals(GlanceWidgetView.SignedOut(ORIGIN), again.views.value[7])
        assertEquals(emptySet(), system.up.keys)
        assertFalse("5 of 8" in kept())

        session = signedIn
        again.sync(ORIGIN)
        assertEquals("5 of 8", again.shownText())
    }

    @Test
    fun `a process that starts draws every widget, also one whose clearing the last did not get to draw`() = runTest {
        widgetApp()
        val host = host()
        host.placeFirst()
        system.placed = setOf(7, 8)
        host.signedOut(ORIGIN)
        // Ended before the system drew that.
        system.changed = emptySet()
        val again = host()
        again.loaded()
        assertEquals(setOf(7, 8), system.changed)
        assertEquals(emptyMap<Int, GlanceWidgetView>(), again.views.value)
    }

    @Test
    fun `a choice does not bring back what its App may not show any more`() = runTest {
        widgetApp()
        val host = host()
        val choice = host.choices(listOf(ORIGIN)).single().choices.first()
        // While the chooser was open.
        instance.app("water", "live-activity", declared = setOf("widget", "live-activity"))
        host.sync(ORIGIN)
        assertFalse(host.place(7, choice))
        instance.apps.remove("water")
        host.sync(ORIGIN)
        assertFalse(host.place(7, choice))
        assertEquals(emptyMap<Int, GlanceWidgetView>(), host.views.value)
        assertFalse("5 of 8" in kept())
        // Granted again, it is offered and placed again.
        widgetApp()
        host.placeFirst()
        assertEquals("5 of 8", host.shownText())
    }

    @Test
    fun `a tap runs only where its button was drawn, also between copies of one instance`() = runTest {
        widgetApp()
        val host = host(ORIGIN, OTHER)
        host.placeFirst()
        val drawn = assertIs<GlanceWidgetView.Shown>(host.views.value[7]).owner
        val tap = GlanceActionRequest("water", "add", GlanceActionSource.Widget("today"))
        assertEquals(ORIGIN to "u1", host.tapped(7, tap, drawn))
        assertNull(host.tapped(7, tap, null))
        assertNull(host.tapped(7, tap.copy(appId = "tea"), drawn))
        // The other instance answers with the same ids, and the tap comes late.
        assertTrue(host.place(7, host.choices(listOf(OTHER)).single().choices.first()))
        assertNull(host.tapped(7, tap, drawn))
        assertEquals(OTHER to "u1", host.tapped(7, tap, assertIs<GlanceWidgetView.Shown>(host.views.value[7]).owner))
    }

    @Test
    fun `a choice of an App no read had seen yet is not placed once the App is deleted`() = runTest {
        widgetApp()
        val host = host()
        val choice = host.choices(listOf(ORIGIN)).single().choices.first()
        val water = instance.apps.remove("water")!!
        host.sync(ORIGIN)
        assertFalse(host.place(7, choice))
        assertFalse("5 of 8" in kept())
        // One that came after the last read is placed: that read could not list it.
        instance.apps["water"] = water
        assertTrue(host.place(7, host.choices(listOf(ORIGIN)).single().choices.first()))
    }

    @Test
    fun `a widget moved to another instance is never kept for both`() = runTest {
        widgetApp()
        val host = host(ORIGIN, OTHER)
        host.placeFirst()
        val choice = host.choices(listOf(OTHER)).single().choices.first()
        val before = directory.listFiles()!!.single()
        try {
            // The move stops half way: what is kept for the instance it leaves cannot be changed.
            assertTrue(before.setWritable(false))
            assertFailsWith<IOException> { host.place(7, choice) }
        } finally {
            before.setWritable(true)
        }
        assertEquals(1, kept().split("\"placements\":[{").size - 1)
        assertTrue(host.place(7, choice))
        assertEquals(1, kept().split("\"placements\":[{").size - 1)
        assertEquals(OTHER, host.placement(7)?.first)
    }

    @Test
    fun `of two choices made at once for a widget the later one is kept`() = runTest {
        widgetApp()
        val third = "https://third.example.test"
        // Writes on a dispatcher of their own, so that a choice waits for its writes as on a device.
        val host = host(ORIGIN, OTHER, third, io = StandardTestDispatcher(testScheduler))
        // The first choice's instance is looked at before the one the widget leaves.
        host.sync(OTHER)
        host.placeFirst()
        val (first, second) = host.choices(listOf(OTHER, third)).map { it.choices.first() }
        listOf(async { host.place(7, first) }, async { host.place(7, second) }).forEach { assertTrue(it.await()) }
        assertEquals(1, kept().split("\"placements\":[{").size - 1)
        assertEquals(third, host.placement(7)?.first)
    }

    @Test
    fun `a widget taken off while a choice for it is placed does not come back`() = runTest {
        widgetApp()
        val host = host(ORIGIN, OTHER, io = StandardTestDispatcher(testScheduler))
        host.placeFirst()
        val choice = host.choices(listOf(OTHER)).single().choices.first()
        listOf(async { host.place(7, choice) }, async { host.remove(setOf(7)) }).awaitAll()
        assertNull(host.placement(7))
        assertFalse("\"placements\":[{" in kept())
    }

    @Test
    fun `a choice read for one account is not placed for another`() = runTest {
        widgetApp()
        val host = host()
        val choice = host.choices(listOf(ORIGIN)).single().choices.first()
        // While the chooser was open.
        session = "token-2" to HostUser("u2", "Blake", null)
        assertFalse(host.place(7, choice))
        assertEquals(emptyMap<Int, GlanceWidgetView>(), host.views.value)
        // The same account signed in again may still place it.
        session = "token-3" to HostUser("u1", "Avery", null)
        assertTrue(host.place(7, choice))
    }

    @Test
    fun `Apps of one name are told apart by their address when choosing`() = runTest {
        for (id in listOf("water", "water-2", "tea")) {
            instance.app(id, "widget")
            instance.widgets[id] = listOf(GlanceWidget("today", document(id)))
        }
        for (id in listOf("water", "water-2")) instance.apps[id] = instance.apps.getValue(id).copy(name = "Water")
        val listed = host().choices(listOf(ORIGIN)).single()
        assertEquals(
            listOf("App tea" to "today", "Water" to "today · water-2-slug", "Water" to "today · water-slug"),
            listed.choices.map { it.app.name to listed.detail(it) },
        )
    }

    @Test
    fun `an App that declares no glance is asked about once per deployment`() = runTest {
        instance.app("plain")
        val host = host()
        host.sync(ORIGIN)
        host.sync(ORIGIN)
        assertEquals(1, instance.asked.count { it == "grants plain" })
        assertEquals(false, system.needed)
        instance.app("plain", "live-activity")
        instance.apps["plain"] = instance.apps.getValue("plain").copy(version = 2)
        instance.activities["plain"] = listOf(activity("01C"))
        host.sync(ORIGIN)
        assertEquals(setOf("01C"), system.up.keys)
    }

    private companion object {
        const val MINUTE = 60_000L
        const val ORIGIN = "https://hatch.example.test"
        const val OTHER = "https://other.example.test"
    }
}
