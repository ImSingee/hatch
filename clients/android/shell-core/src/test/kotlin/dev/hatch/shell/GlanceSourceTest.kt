package dev.hatch.shell

import dev.hatch.app.core.HttpRequest
import dev.hatch.app.core.HttpResponse
import dev.hatch.app.core.HttpTransport
import dev.hatch.app.core.PlatformException
import java.time.Instant
import kotlin.coroutines.ContinuationInterceptor
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runTest

/** What the instance's answers mean, as the public RPCs give them. */
@OptIn(ExperimentalCoroutinesApi::class)
class GlanceSourceTest {
    private val requests = mutableListOf<HttpRequest>()
    private var answer: (method: String, body: Map<*, *>) -> Any? = { _, _ -> emptyMap<String, Any?>() }
    private val directory = kotlin.io.path.createTempDirectory("glances").toFile()

    @AfterTest
    fun clean() {
        directory.deleteRecursively()
    }

    private val transport =
        object : HttpTransport {
            override fun send(request: HttpRequest): HttpResponse {
                requests += request
                val answer = answer(path(request).substringAfterLast('/'), body(request))
                return answer as? HttpResponse ?: json(200, answer)
            }

            override fun lines(request: HttpRequest, deadlineMillis: Long, line: (String) -> Boolean) = throw UnsupportedOperationException()
        }
    private val source = InstanceGlanceSource("https://hatch.example.test", "token", transport, { it.run() })

    @Test
    fun `a grant counts only while it is in effect`() = runTest {
        answer = { _, _ ->
            fun capability(id: String, state: String, declared: Boolean) = mapOf("capability" to id, "state" to state, "declared" to declared)
            mapOf(
                "grants" to
                    mapOf(
                        "capabilities" to
                            listOf(capability("widget", "granted", true), capability("live-activity", "lapsed", true), capability("health", "granted", true))
                    )
            )
        }
        assertEquals(GlanceGrants(setOf("widget", "live-activity"), setOf("widget")), source.grants("water"))
        // proto3 JSON leaves a false `declared` out.
        answer = { _, _ -> mapOf("grants" to mapOf("capabilities" to listOf(mapOf("capability" to "widget", "state" to "undeclared")))) }
        assertEquals(GlanceGrants(emptySet(), emptySet()), source.grants("water"))
    }

    @Test
    fun `every page of an App's widgets is read`() = runTest {
        answer = { _, body ->
            val first = body["cursor"] == null
            val widget = mapOf("widgetId" to if (first) "a" else "b", "document" to mapOf("v" to 1))
            mapOf("widgets" to listOf(widget)) + if (first) mapOf("nextCursor" to "a") else emptyMap()
        }
        assertEquals(listOf("a", "b"), source.widgets("water").map { it.id })
        assertEquals("Bearer token", requests.last().headers["authorization"])
    }

    @Test
    fun `an App that takes no theme any more is drawn in the user's`() = runTest {
        answer = { method, _ ->
            if (method == "ListAppThemes") mapOf("themes" to listOf(mapOf("appId" to "water", "theme" to "night")))
            else json(409, mapOf("code" to "aborted", "message" to "Not a native App."))
        }
        assertEquals(setOf("water"), source.themedApps())
        assertNull(source.theme("water"))
        assertEquals("water", body(requests.last())["app"])
    }

    /** What is left out of a list counts as gone, so no list may be cut short. */
    @Test
    fun `a long list is read to its end, and ended activities as far as one may still show`() = runTest {
        val now = System.currentTimeMillis()
        answer = { method, body ->
            val page = (body["cursor"] as? String)?.toInt() ?: 0
            val more = if (page < 9) mapOf("nextCursor" to "${page + 1}") else emptyMap()
            if (method == "ListAppGlanceWidgets") mapOf("widgets" to listOf(mapOf("widgetId" to "w$page", "document" to mapOf("v" to 1)))) + more
            else {
                // Newest first; an ended one started 3 hours before the one ahead of it.
                val started = Instant.ofEpochMilli(now - page * 3 * 60 * 60 * 1000L).toString()
                val activity = mapOf("id" to "${body["state"]}$page", "state" to body["state"], "startedAt" to started, "document" to mapOf("v" to 1))
                mapOf("activities" to listOf(activity)) + more
            }
        }
        assertEquals(List(10) { "w$it" }, source.widgets("water").map { it.id })
        assertEquals(List(10) { "active$it" } + List(5) { "ended$it" }, source.activities("water").map { it.id })
        // An answer that leads nowhere is no list.
        answer = { _, _ -> mapOf("widgets" to emptyList<Any>(), "nextCursor" to "a") }
        assertFailsWith<PlatformException> { source.widgets("water") }
    }

    /** Only the instance itself can say that an App is gone or a session ended: a proxy in front of it answers too while it restarts. */
    @Test
    fun `a proxy's 404 or 401 clears nothing, the instance's own does`() = runTest {
        val document = mapOf("v" to 1, "layouts" to mapOf("small" to mapOf("type" to "text", "text" to "5 of 8")))
        var grants: Any? = mapOf("grants" to mapOf("capabilities" to listOf(mapOf("capability" to "widget", "state" to "granted", "declared" to true))))
        answer = { method, _ ->
            when (method) {
                "ListApps" -> mapOf("resources" to listOf(mapOf("id" to APP, "slug" to "water", "name" to "Water", "currentVersion" to 1, "status" to "active")))
                "ListNativeGrants" -> grants
                "ListAppGlanceWidgets" -> mapOf("widgets" to listOf(mapOf("widgetId" to "today", "document" to document)))
                else -> emptyMap<String, Any?>()
            }
        }
        val refused = mutableListOf<String>()
        val host =
            GlanceHost(
                GlanceFiles(directory),
                backgroundScope,
                { "token" to HostUser("u1", "Avery", null) },
                { _, _ -> source },
                NoSystem,
                { _, token -> refused += token },
                io = coroutineContext[ContinuationInterceptor]!!,
            )
        assertTrue(host.place(7, host.choices(listOf(ORIGIN)).single().choices.single()))
        host.sync(ORIGIN)
        assertIs<GlanceWidgetView.Shown>(host.views.value[7])

        for (status in listOf(404, 401)) {
            grants = HttpResponse(status, mapOf("content-type" to "text/plain"), "$status page not found".toByteArray())
            assertEquals(GlanceSync.Incomplete, host.sync(ORIGIN))
            assertIs<GlanceWidgetView.Shown>(host.views.value[7])
        }
        assertEquals(emptyList(), refused)

        grants = json(404, mapOf("code" to "not_found", "message" to "Resource not found."))
        host.sync(ORIGIN)
        assertEquals(GlanceWidgetView.Refused, host.views.value[7])
        grants = json(401, mapOf("code" to "unauthenticated", "message" to "Authentication required."))
        host.sync(ORIGIN)
        assertEquals(listOf("token"), refused)
    }

    private object NoSystem : GlanceSystem {
        override fun widgets(): Set<Int> = emptySet()

        override fun widgetsChanged(ids: Set<Int>) = Unit

        override fun show(origin: String, notification: GlanceNotification, surface: GlanceSurface?, alert: Boolean) = Unit

        override fun cancel(origin: String, activityId: String) = Unit

        override fun shown(origin: String): Set<String> = emptySet()

        override fun refreshNeeded(needed: Boolean) = Unit
    }

    private companion object {
        const val APP = "01JZZZZZZZZZZZZZZZZZZZZZZZ"
        const val ORIGIN = "https://hatch.example.test"
    }

    @Test
    fun `a glance is drawn in the user's theme, or whole in the built-in one`() {
        fun resolved(card: String, seven: String) =
            mapOf(
                "appearance" to "dark",
                "colors" to
                    mapOf(
                        "background" to "#000000",
                        "card" to card,
                        "muted" to "#111111",
                        "foreground" to "#FFFFFF",
                        "muted-foreground" to "#CCCCCC",
                        "destructive-text" to "#FFAAAA",
                    ),
                "ramps" to
                    listOf("primary", "red", "orange", "amber", "green", "teal", "blue", "violet", "pink").associateWith {
                        mapOf("shades" to List(7) { "#101010" } + listOf(seven, "#BBBBBB", "#EEEEEE"))
                    },
            )
        assertEquals("#AAAAAA", assertNotNull(GlanceSurface.of(resolved("#101010", "#AAAAAA"))).colors["primary"])
        // Shade 7 does not read on the card: the next one that does.
        assertEquals("#BBBBBB", GlanceSurface.of(resolved("#101010", "#333333"))?.colors?.get("blue"))
        assertNull(GlanceSurface.of(resolved("rgba(16, 16, 16, 0.5)", "#AAAAAA")))
        assertNull(GlanceSurface.of(null))
    }
}
