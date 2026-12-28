package dev.hatch.shell

import dev.hatch.app.core.Json
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest

/** The app made for one App: the file it reads, its links, and what its engines may ask. */
class StandaloneTest {
    private class MemorySlug : SlugStore {
        var kept: String? = null

        override fun read() = kept

        override fun write(value: String) {
            kept = value
        }
    }

    private val origin = PlayedInstance.ORIGIN
    private val app = StandaloneApp(origin, "a1", "todo", "To do")
    private val store = MemorySlug()
    private val left = mutableListOf<HatchLink>()
    private var links = started()

    /** The app starts, made for [app]. */
    private fun started(app: StandaloneApp = this.app): StandaloneLinks {
        left.clear()
        // As text and back: what Hatch gets.
        return StandaloneLinks(app, store).apply { leave = { left += HatchLinks.parse(HatchLinks.write(it))!! } }
    }

    private fun takes(link: String) = links.takes(assertNotNull(HatchLinks.parse(link), link))

    /** The build (`standalone-app.ts`) runs the same cases: a file it takes and the app does not would stop the app at launch. */
    @Test
    fun readsTheFilesTheBuildTakes() {
        val file = Json.parse(Repo.file("packages/hatch-platform-api/standalone-app-vectors.json").readText()).obj()
        val vectors = file["vectors"] as List<*>
        assertTrue(vectors.size > 10)
        for (vector in vectors.map { it.obj() }) {
            val config = file["base"].obj().toMutableMap()
            for ((path, value) in vector["set"].obj()) {
                val key = path.substringBefore('.')
                config[key] = if ('.' in path) config[key].obj() + (path.substringAfter('.') to value) else value
            }
            val read = StandaloneApp.read(Json.stringify(config).toByteArray())
            assertEquals(vector["valid"], read != null, "${vector["set"]}")
            if (read != null) assertEquals(config["app"].obj()["name"], read.name)
        }
        assertNull(StandaloneApp.read("{".toByteArray()))
    }

    @Test
    fun opensItsOwnAppAndLeavesTheRest() {
        for (own in listOf("hatch://app/todo", "hatch://app/todo?instance=$origin#/list/2", "hatch://app/todo/embed")) assertTrue(takes(own), own)
        assertFalse(takes("hatch://"))
        assertEquals(emptyList(), left)
        for (other in
            listOf(
                "hatch://app/notes#/n/1",
                "hatch://app/todo/manage",
                "hatch://agent/c1?x=1",
                "hatch://app/todo?instance=https://other.example",
                // Where an address in this App's own page may lead.
                "hatch:settings",
                "hatch:executions",
                "hatch:app/notes/manage#data/rows",
                "hatch:app/todo/tasks/runs?task=sync",
            )) assertFalse(takes(other), other)
        // Each names its instance.
        assertEquals(
            listOf(
                HatchLink(origin, "/app/notes#/n/1"),
                HatchLink(origin, "/app/todo/manage"),
                HatchLink(origin, "/agent/c1?x=1"),
                HatchLink("https://other.example", "/app/todo"),
                HatchLink(origin, "/settings"),
                HatchLink(origin, "/executions"),
                HatchLink(origin, "/app/notes/manage#data/rows"),
                HatchLink(origin, "/app/todo/tasks/runs?task=sync"),
            ),
            left,
        )
    }

    /** The App was renamed, and another one has its old slug: a link opened before the UI said so was not this App's. */
    @Test
    fun aLinkByAnOldSlugLeavesOnceTheAppIsKnown() {
        assertTrue(takes("hatch://app/todo#/list/2"))
        links.learned("tasks")
        assertEquals(listOf("/app/todo#/list/2"), left.map { it.path })
        assertFalse(takes("hatch://app/todo"))
        assertTrue(takes("hatch://app/tasks"))
        links.learned("tasks")
        assertEquals(2, left.size)
    }

    /** A link to the slug the App has now may start the app. */
    @Test
    fun opensItsOwnLinksAtTheNextStartAfterARename() {
        links.learned("tasks")
        links = started()
        assertTrue(takes("hatch://app/tasks#/list/2"))
        assertFalse(takes("hatch://app/todo"))
        // Renamed again meanwhile: that link was another App's.
        links.learned("errands")
        assertEquals(listOf("/app/todo", "/app/tasks#/list/2"), left.map { it.path })
        // What was kept is about the App this app was made for, under the slug it had then.
        for (other in listOf(app.copy(slug = "chores"), app.copy(id = "a2"), app.copy(origin = "https://other.example"))) {
            links = started(other)
            assertTrue(takes("hatch://app/${other.slug}"))
            assertFalse(takes("hatch://app/errands"))
        }
    }

    /** A widget, an activity or an alarm may be from before a rename. It names the App by id. */
    @Test
    fun itsOwnTapsOpenHereUnderAnySlug() {
        val tap = HatchLink(origin, GlanceHost.appPath("a1", "todo", "/list/2")!!)
        // Before the app heard of the rename, and after.
        assertTrue(links.takes(tap))
        links.learned("tasks")
        assertTrue(links.takes(tap))
        assertEquals(emptyList(), left)
        for (other in
            listOf(
                "hatch://app/todo?appId=a2",
                "hatch://app/todo/manage?appId=a1",
                "hatch://app/todo?appId=a1&instance=https://other.example",
            )) assertFalse(takes(other), other)
    }

    @Test
    fun anAppThatOpensAnotherLeaves() {
        assertFalse(links.leaves("todo", "/x"))
        assertTrue(links.leaves("notes", "/n/1"))
        // No link carries this route.
        assertTrue(links.leaves("notes", "/n 1"))
        assertEquals(listOf("/app/notes#/n/1", "/app/notes"), left.map { it.path })
    }

    @Test
    fun itsEnginesReachOneAppOfOneInstance() = runTest {
        val client = InstanceClient(FakeHttp { json(404, emptyMap<String, Any?>()) })
        val instances = InstanceHost(MemoryStorage(), client, this, VirtualClock(), allowLoopbackHttp = false)
        fun engine(role: Role) =
            PlatformEngineHost(role, instances, client, PlatformEngineHostTest.Events(), PlatformEngineHostTest.Services(), "1.0", this, standalone = links)
        val picker = engine(Role.Picker)
        val signedIn = engine(Role.SignedIn(origin))
        val builtIn = Repo.platformUi("capabilities.json").readBytes()
        for ((host, listed, unlisted) in
            listOf(
                Triple(picker, setOf("instances", "commands"), emptySet()),
                Triple(
                    signedIn,
                    setOf("apps.open", "links", "consents", "commands"),
                    setOf("instances.choose", "pages", "widgets", "notifications.deleted", "servers"),
                ),
            )) {
            val hello = host.answer(HostCall.Hello, mapOf("contract" to mapOf("major" to 1, "minor" to HostContract.SERVERS_MINOR))).obj()
            assertEquals(mapOf<String, Any?>("origin" to origin, "id" to "a1", "slug" to "todo", "name" to "To do"), hello["app"])
            val capabilities = (hello["capabilities"] as List<*>).toSet()
            assertTrue(capabilities.containsAll(listed), "$capabilities")
            assertTrue(capabilities.none { it in unlisted }, "$capabilities")
            // NSH refuses what the host does.
            val grant = Json.parse(PlatformGrant.narrowed(builtIn, host.role, host.implemented, standalone = true)).obj()
            assertEquals(host.handled.map { it.wire }.toSet(), (grant["host"] as List<*>).toSet())
        }
        assertEquals(
            setOf(HostCall.InstancesList, HostCall.SignInBegin, HostCall.SignInCancel),
            picker.handled.filter { it.pickerOnly }.toSet(),
        )
        assertTrue(signedIn.handled.none { it == HostCall.InstancesChoose || it == HostCall.WidgetsUnits })

        val other = signedIn.answer(HostCall.AppsOpen, mapOf("appId" to "a2", "slug" to "todo", "surface" to "app")).obj()
        assertEquals("not_found", other.errorCode())
        // Its own, whose slug the links go by from then on.
        signedIn.answer(HostCall.AppsOpen, mapOf("appId" to "a1", "slug" to "tasks", "surface" to "app"))
        assertTrue(takes("hatch://app/tasks"))
    }

    /** The instance is saved before anyone signs in, and one from a build made for another address goes, with its session. */
    @Test
    fun keepsItsInstanceAlone() = runTest {
        val old = "https://old.example"
        val storage = MemoryStorage()
        storage.records =
            Json.stringify(
                    mapOf(
                        "version" to 1,
                        "instances" to listOf(mapOf("origin" to old, "user" to mapOf("id" to "u1", "name" to "Avery", "email" to null), "expired" to false)),
                        "current" to old,
                    )
                )
                .toByteArray()
        storage.tokens[old] = "token-1"
        val client = InstanceClient(FakeHttp { json(200, emptyMap<String, Any?>()) })
        fun host() = InstanceHost(storage, client, this, VirtualClock(), allowLoopbackHttp = false)
        val instances = host()
        val delegate = RecordingDelegate()
        instances.delegate = delegate
        instances.keepOnly(origin)
        // At once, not when the old instance answered.
        assertEquals(Role.Picker, instances.launchRole)
        instances.settled()
        assertEquals(listOf(origin), instances.origins)
        assertNull(storage.tokens[old])
        assertEquals(listOf(old), delegate.removed)
        // The next launch reads it back, and changes nothing.
        val saved = storage.records!!
        host().keepOnly(origin)
        assertTrue(saved.contentEquals(storage.records))
    }

    /** Its widgets are its App's alone, and the list says the App's slug. */
    @Test
    fun itsGlancesAreItsOwnApps() = runTest {
        val source =
            object : GlanceSource {
                override suspend fun apps() =
                    listOf("a1" to "tasks", "a2" to "todo").map { (id, slug) -> GlanceApp(id, slug, slug, 1, archived = false) }

                override suspend fun grants(appId: String) = GlanceGrants(emptySet(), emptySet())

                override suspend fun widgets(appId: String) = emptyList<GlanceWidget>()

                override suspend fun activities(appId: String) = emptyList<GlanceActivity>()

                override suspend fun theme(): GlanceSurface? = null

                override suspend fun themedApps() = emptySet<String>()

                override suspend fun theme(appId: String): GlanceSurface? = null
            }
        assertEquals(listOf("a1"), StandaloneGlanceSource(source, links).apps().map { it.id })
        assertTrue(app.isOwn(origin, "a1"))
        // The same id on another instance: one is a copy of the other.
        assertFalse(app.isOwn("https://other.example.com", "a1"))
        assertTrue(takes("hatch://app/tasks"))
        assertFalse(takes("hatch://app/todo"))
    }
}
