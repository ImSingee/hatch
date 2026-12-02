package dev.hatch.app.core

import java.io.File
import java.nio.file.Files
import java.time.Instant
import java.util.concurrent.CompletableFuture
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import org.json.JSONObject

class NativeCapabilitiesTest {
    private val health = NativeGrant("health", mapOf("types" to listOf("steps")))
    private val widget = NativeGrant("widget")

    private fun refused(answer: Map<String, Any?>, code: String) {
        assertEquals(false, answer["ok"], answer.toString())
        assertEquals(code, answer["code"], answer.toString())
    }

    private class Recorder(override val methods: Set<String>) : NativeCapabilityHandler {
        val calls = mutableListOf<Pair<String, Map<*, *>>>()

        override fun call(method: String, args: Map<*, *>, scope: AppScope): Map<String, Any?> {
            calls.add(method to args)
            return mapOf("ok" to true, "app" to scope.appId)
        }
    }

    private fun bridge(
        grants: NativeGrants,
        offered: Set<String> = NativeCapabilities.offered,
        handlers: Map<String, NativeCapabilityHandler> = emptyMap(),
        transport: FakeTransport = FakeTransport(),
    ) =
        HostBridge(
            "https://hatch.example.test",
            AppScope.of("app1", "dep1", emptyMap(), false, grants)!!,
            { "token" },
            transport,
            null,
            offered = offered,
            capabilityHandlers = handlers,
        )

    @Test
    fun sensitivityFollowsTheCatalog() {
        for (id in listOf("device-http", "alarm", "health")) assertTrue(NativeCapabilities.isSensitive(id, emptyMap()), id)
        for (id in NativeCapabilities.ids - setOf("device-http", "alarm", "health")) {
            assertFalse(NativeCapabilities.isSensitive(id, emptyMap()), id)
        }
        assertTrue(NativeCapabilities.isSensitive("media", mapOf("capture" to listOf("camera"))))
        assertFalse(NativeCapabilities.isSensitive("media", mapOf("capture" to emptyList())))
        assertEquals(emptySet(), NativeCapabilities.offered)
    }

    @Test
    fun theGrantAddsExactlyEachGrantedPrefix() {
        val grant = JSONObject(HostCalls.grant(NativeGrants(listOf(widget, health))))
        assertEquals(setOf("host"), grant.keySet())
        assertEquals(
            HostCalls.names + listOf("hatch.native.widget.*", "hatch.native.health.*"),
            Json.toJava(grant.getJSONArray("host")),
        )
        // Built by hand or parsed, grants hold catalog ids only, each once.
        val odd = NativeGrants(listOf(NativeGrant("teleport"), health, NativeGrant("health")))
        assertEquals(HostCalls.names + "hatch.native.health.*", Json.toJava(JSONObject(HostCalls.grant(odd)).getJSONArray("host")))
    }

    @Test
    fun parseKeepsOnlyWellFormedCatalogEntries() {
        val value =
            Json.parse(
                """[
                {"capability":"teleport","params":{}},
                {"capability":"health","params":{"types":"steps"}},
                {"capability":"health","params":{"types":[1]}},
                {"capability":"media","params":[]},
                {"params":{}},
                "widget",
                null,
                {"capability":"health","params":{"types":["steps","sleep"]}},
                {"capability":"health","params":{}},
                {"capability":"widget"},
                {"capability":"alarm","params":null}
                ]"""
            )
        val grants = NativeGrants.parse(value)
        assertEquals(listOf("health", "widget", "alarm"), grants.ids)
        assertEquals(mapOf("types" to listOf("steps", "sleep")), grants.params("health"))
        assertEquals(emptyMap(), grants.params("widget"))
        assertNull(grants.params("media"))
        assertTrue(grants.holds("alarm"))
        assertFalse(grants.holds("teleport"))
        for (malformed in listOf(null, "[]", "x", mapOf("capability" to "health"), 3)) {
            assertEquals(NativeGrants.NONE, NativeGrants.parse(malformed), malformed.toString())
        }
    }

    @Test
    fun describingAnAppWithoutGrantsHoldsNone() {
        val transport = FakeTransport()
        transport.answer = {
            HttpResponse(
                200,
                body = """{"resource":{"view":{"id":"app1","frontend":{"runtime":"native","nativeGrants":"health"}}}}""".toByteArray(),
            )
        }
        assertEquals(NativeGrants.NONE, PlatformClient("https://h.test", { "t" }, transport).describeApp("app1").nativeGrants)
    }

    @Test
    fun supportsAnswersOfferedAndGrantedInCatalogOrder() {
        val answer =
            bridge(NativeGrants(listOf(health, widget, NativeGrant("media"))), offered = setOf("widget", "health", "siri", "teleport"))
                .call("hatch.native.supports", null)
        assertEquals(true, answer["ok"])
        assertEquals(listOf("widget", "health"), answer["capabilities"])
        assertEquals(listOf("widget", "siri", "health"), answer["offered"])
        assertEquals(listOf("media", "widget", "health"), answer["granted"])
        assertEquals(1, answer["catalogVersion"])

        val none = bridge(NativeGrants.NONE).call("hatch.native.supports", null)
        assertEquals(emptyList<String>(), none["capabilities"])
        assertEquals(emptyList<String>(), none["offered"])
    }

    @Test
    fun capabilityCallsNeedAGrantAndAnOffer() {
        val transport = FakeTransport()
        val handler = Recorder(setOf("read"))
        val held = NativeGrants(listOf(health, widget))
        val shell = bridge(held, offered = setOf("health", "widget"), handlers = mapOf("health" to handler), transport = transport)

        refused(shell.call("hatch.native.alarm.ring", null), "ERR_ACCESS_DENIED")
        // An id is matched whole: `healthx` is not `health`.
        refused(shell.call("hatch.native.healthx.read", null), "ERR_ACCESS_DENIED")
        // Offered without a handler, or granted but not offered here.
        val unavailable = shell.call("hatch.native.widget.reload", null)
        refused(unavailable, "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM")
        assertEquals("widget is not available in this app.", unavailable["message"])
        refused(bridge(held).call("hatch.native.health.read", null), "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM")
        for (name in listOf("hatch.native.health", "hatch.native.health.", "hatch.native..read", "hatch.native.health.write")) {
            refused(shell.call(name, null), "unimplemented")
        }
        assertTrue(handler.calls.isEmpty())

        assertEquals(mapOf("ok" to true, "app" to "app1"), shell.call("hatch.native.health.read", mapOf("type" to "steps")))
        assertEquals(listOf<Pair<String, Map<*, *>>>("read" to mapOf("type" to "steps")), handler.calls)
        assertTrue(transport.requests.isEmpty())
    }

    @Test
    fun theRuntimeRegistersOnlyOfferedCapabilityCalls() {
        assertEquals(HostCalls.names, bridge(NativeGrants(listOf(health))).hostCalls)
        val shell =
            bridge(
                NativeGrants.NONE,
                offered = setOf("health", "teleport"),
                handlers = mapOf("health" to Recorder(setOf("read", "authorize")), "teleport" to Recorder(setOf("go"))),
            )
        assertEquals(setOf("health"), shell.offered)
        assertEquals(HostCalls.names + listOf("hatch.native.health.authorize", "hatch.native.health.read"), shell.hostCalls)
    }

    @Test
    fun aNewDeploymentKeepsTheGrants() {
        val scope = AppScope.of("app1", "dep1", emptyMap(), false, NativeGrants(listOf(health)))!!
        assertEquals(scope.nativeGrants, scope.withDeployment("dep2").nativeGrants)
        assertEquals(NativeGrants.NONE, AppScope.of("app1", "dep1", emptyMap(), false)!!.nativeGrants)
    }

    @Test
    fun componentsRenderOnlyWithAGrantAndAnOffer() {
        val held = NativeGrants(listOf(widget))
        fun gate(grants: NativeGrants, offered: Set<String>) =
            NativeComponentGate.make("widget", grants, offered, { "component" }, { "placeholder" })
        assertEquals("component", gate(held, setOf("widget")))
        assertEquals("placeholder", gate(NativeGrants.NONE, setOf("widget")))
        assertEquals("placeholder", gate(held, emptySet()))
        assertEquals("placeholder", gate(NativeGrants(listOf(health)), setOf("widget", "health")))
    }
}

class NativeConsentTest {
    private val directory: File = Files.createTempDirectory("native-consent").toFile()
    private var clock = Instant.parse("2026-12-01T10:00:00Z")
    private val store = NativeConsentStore(directory) { clock }

    @Test
    fun scopeIsTheSensitivePart() {
        assertNull(NativeConsent.scope("widget", emptyMap()))
        assertNull(NativeConsent.scope("media", emptyMap()))
        assertEquals(
            mapOf("capture" to listOf("camera")),
            NativeConsent.scope("media", mapOf("capture" to listOf("camera"), "kind" to listOf("audio"))),
        )
        assertEquals(mapOf("types" to listOf("steps")), NativeConsent.scope("health", mapOf("types" to listOf("steps"))))
        assertEquals(emptyMap(), NativeConsent.scope("alarm", emptyMap()))
    }

    @Test
    fun theStoreCoversOnlyWhatWasConsented() {
        assertFalse(store.isConsented("a1", "alarm", emptyMap()))
        store.record("a1", "alarm", emptyMap())
        assertTrue(store.isConsented("a1", "alarm", emptyMap()))

        store.record("a1", "media", mapOf("capture" to listOf("camera")))
        assertTrue(store.isConsented("a1", "media", mapOf("capture" to listOf("camera"))))
        assertFalse(store.isConsented("a1", "media", mapOf("capture" to listOf("camera", "microphone"))))
        clock = Instant.parse("2026-12-02T10:00:00Z")
        store.record("a1", "media", mapOf("capture" to listOf("microphone")))
        assertTrue(store.isConsented("a1", "media", mapOf("capture" to listOf("camera", "microphone"))))
        assertFalse(store.isConsented("a2", "media", mapOf("capture" to listOf("camera"))))

        store.record("a2", "health", mapOf("types" to listOf("sleep")))
        assertEquals(
            listOf(
                NativeConsentEntry("a1", "alarm", emptyMap(), Instant.parse("2026-12-01T10:00:00Z")),
                NativeConsentEntry("a1", "media", mapOf("capture" to listOf("camera", "microphone")), clock),
                NativeConsentEntry("a2", "health", mapOf("types" to listOf("sleep")), clock),
            ),
            store.entries(),
        )
        // Another store over the same directory reads the same file.
        assertTrue(NativeConsentStore(directory).isConsented("a2", "health", mapOf("types" to listOf("sleep"))))

        store.revoke("a1", "media")
        assertFalse(store.isConsented("a1", "media", mapOf("capture" to listOf("camera"))))
        assertTrue(store.isConsented("a1", "alarm", emptyMap()))
        store.revokeApp("a1")
        assertEquals(listOf("a2"), store.entries().map { it.appId })
        assertEquals(listOf(NativeConsentStore.FILE_NAME), directory.list()!!.toList())
    }

    @Test
    fun aCorruptFileReadsAsNoConsent() {
        for (
            text in
                listOf(
                    "{",
                    "[]",
                    """{"a1":[]}""",
                    """{"a1":{"alarm":"yes"}}""",
                    """{"a1":{"alarm":{}}}""",
                    """{"a1":{"alarm":{"params":3}}}""",
                    """{"a1":{"alarm":{"params":{"types":"steps"}}}}""",
                    """{"a1":{"alarm":{"params":{"types":[1]}}}}""",
                )
        ) {
            File(directory, NativeConsentStore.FILE_NAME).writeText(text)
            assertFalse(store.isConsented("a1", "alarm", emptyMap()), text)
            assertEquals(emptyList(), store.entries(), text)
        }
        store.record("a1", "alarm", emptyMap())
        assertTrue(store.isConsented("a1", "alarm", emptyMap()))
    }

    @Test
    fun theGateAsksOnceAndKeepsOnlyAYes() {
        val asked = mutableListOf<Triple<String, String, Map<String, List<String>>>>()
        var answer = false
        val gate =
            NativeConsentGate(store) { appName, capability, scope ->
                asked.add(Triple(appName, capability, scope))
                CompletableFuture.completedFuture(answer)
            }
        val camera = mapOf("capture" to listOf("camera"))

        assertTrue(gate.allow("a1", "Notes", "widget", emptyMap()).get())
        assertTrue(gate.allow("a1", "Notes", "media", emptyMap()).get())
        assertTrue(asked.isEmpty())

        assertFalse(gate.allow("a1", "Notes", "media", camera).get())
        assertFalse(gate.allow("a1", "Notes", "media", camera).get())
        assertEquals(2, asked.size)
        assertEquals(Triple("Notes", "media", camera), asked.last())

        answer = true
        assertTrue(gate.allow("a1", "Notes", "media", camera + ("kind" to listOf("video"))).get())
        assertEquals(3, asked.size)
        assertTrue(gate.allow("a1", "Notes", "media", camera).get())
        assertEquals(3, asked.size)

        val failing = NativeConsentGate(store) { _, _, _ -> CompletableFuture.failedFuture(IllegalStateException("gone")) }
        assertFalse(failing.allow("a1", "Notes", "alarm", emptyMap()).get())
        assertFalse(store.isConsented("a1", "alarm", emptyMap()))
    }
}
