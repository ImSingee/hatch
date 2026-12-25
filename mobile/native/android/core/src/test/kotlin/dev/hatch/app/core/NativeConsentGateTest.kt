package dev.hatch.app.core

import java.io.File
import java.nio.file.Files
import java.util.concurrent.CompletableFuture
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** The device's consent as an App meets it: through its host calls, by the shared cases (`mobile/native/fixtures/native-consent`). */
class NativeConsentGateTest {
    private class Handler : NativeCapabilityHandler {
        var calls = 0
        override val methods = setOf("set", "list")
        override val withoutConsent = setOf("list")

        override fun call(method: String, args: Map<*, *>, scope: AppScope): Map<String, Any?> {
            calls += 1
            return mapOf("ok" to true)
        }
    }

    private val answers =
        mapOf("yes" to NativeConsentAnswer.YES, "no" to NativeConsentAnswer.NO, "unanswered" to NativeConsentAnswer.UNANSWERED)

    @Suppress("UNCHECKED_CAST")
    @Test
    fun theSharedCases() {
        val cases = (Json.parse(File("../../fixtures/native-consent/gate.json").readText()) as Map<*, *>)["cases"] as List<Map<*, *>>
        assertTrue(cases.size > 5)
        for (case in cases) {
            val capability = case["capability"] as String? ?: "alarm"
            val store = NativeConsentStore(Files.createTempDirectory("native-consent").toFile())
            val handler = Handler()
            val asked = mutableListOf<String>()
            var answer: String? = null
            val asking =
                NativeConsentPrompt { appName, id, _ ->
                    asked += "$appName $id"
                    CompletableFuture.completedFuture(answers.getValue(answer ?: error("${case["name"]}: asked")))
                }
            var gate = NativeConsentGate(store, asking)
            for ((index, step) in (case["steps"] as List<Map<*, *>>).withIndex()) {
                val at = "${case["name"]}, step ${index + 1}"
                if (step["newRun"] == true) gate = NativeConsentGate(store, asking)
                if (step["withdraw"] == true) store.revoke("app1", capability)
                val expected = step["expected"] as String? ?: continue
                answer = step["asks"] as String?
                asked.clear()
                val before = handler.calls
                val params = step["params"] as Map<String, List<String>>? ?: emptyMap()
                val scope = AppScope.of("app1", "dep1", emptyMap(), false, NativeGrants(listOf(NativeGrant(capability, params))), "Notes")!!
                val bridge =
                    HostBridge(
                        "https://hatch.example.test", scope, { "token" }, FakeTransport(), null,
                        offered = setOf(capability), capabilityHandlers = mapOf(capability to handler),
                        consent = if (step["window"] == false) NativeConsentGate(store, NativeConsentPrompt.NEVER) else gate,
                    )
                val result = bridge.call("hatch.native.$capability.${step["method"] ?: "set"}", emptyMap<String, Any?>())
                val code = mapOf("allowed" to null, "refused" to "not_consented", "notInFront" to "not_in_front").getValue(expected)
                assertEquals(code, result["code"], at)
                assertEquals(if (code == null) 1 else 0, handler.calls - before, at)
                assertEquals(if (answer == null) emptyList() else listOf("Notes $capability"), asked, at)
            }
        }
    }

    @Test
    fun aShellThatCannotAskRefuses() {
        val handler = Handler()
        val scope = AppScope.of("app1", "dep1", emptyMap(), false, NativeGrants(listOf(NativeGrant("alarm"))))!!
        val bridge =
            HostBridge("https://hatch.example.test", scope, { "token" }, FakeTransport(), null, offered = setOf("alarm"), capabilityHandlers = mapOf("alarm" to handler))
        assertEquals("not_consented", bridge.call("hatch.native.alarm.set", null)["code"])
        assertEquals(0, handler.calls)
    }

    @Test
    fun callsMadeWhileTheUserDecidesShareTheAnswer() {
        val store = NativeConsentStore(Files.createTempDirectory("native-consent").toFile())
        val answer = CompletableFuture<NativeConsentAnswer>()
        var asked = 0
        val gate = NativeConsentGate(store) { _, _, _ -> answer.also { asked += 1 } }
        val calls = List(3) { CompletableFuture.supplyAsync({ gate.decide("app1", "Notes", "alarm", emptyMap()) }, { Thread(it).start() }) }
        while (asked == 0) Thread.sleep(1)
        answer.complete(NativeConsentAnswer.NO)
        assertEquals(List(3) { NativeConsentDecision.REFUSED }, calls.map { it.get() })
        assertEquals(1, asked)
    }

    @Test
    fun aBrokenPromptIsNoAnswer() {
        val store = NativeConsentStore(Files.createTempDirectory("native-consent").toFile())
        val gate = NativeConsentGate(store) { _, _, _ -> CompletableFuture.failedFuture(IllegalStateException("gone")) }
        assertEquals(NativeConsentDecision.NOT_IN_FRONT, gate.decide("app1", "Notes", "alarm", emptyMap()))
        assertEquals(emptyList(), store.entries())
    }
}
