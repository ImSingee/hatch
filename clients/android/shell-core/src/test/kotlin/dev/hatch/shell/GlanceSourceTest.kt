package dev.hatch.shell

import dev.hatch.app.core.HttpRequest
import dev.hatch.app.core.HttpResponse
import dev.hatch.app.core.HttpTransport
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlinx.coroutines.test.runTest

/** What the instance's answers mean, as the public RPCs give them. */
class GlanceSourceTest {
    private val requests = mutableListOf<HttpRequest>()
    private var answer: (method: String, body: Map<*, *>) -> Any? = { _, _ -> emptyMap<String, Any?>() }
    private val transport =
        object : HttpTransport {
            override fun send(request: HttpRequest): HttpResponse {
                requests += request
                return json(200, answer(path(request).substringAfterLast('/'), body(request)))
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
