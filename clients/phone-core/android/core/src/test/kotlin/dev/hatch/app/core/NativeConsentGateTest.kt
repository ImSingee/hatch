package dev.hatch.app.core

import java.io.File
import java.nio.file.Files
import java.util.concurrent.CompletableFuture
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/** The device's consent as an App meets it: through its host calls, by the shared cases (`clients/phone-core/fixtures/native-consent`). */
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
                NativeConsentPrompt { appName, id, _, given ->
                    asked += "$appName $id"
                    given.complete(answers.getValue(answer ?: error("${case["name"]}: asked")))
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
        for ((given, expected) in
            listOf(NativeConsentAnswer.NO to NativeConsentDecision.REFUSED, NativeConsentAnswer.UNANSWERED to NativeConsentDecision.NOT_IN_FRONT)) {
            val questions = LinkedBlockingQueue<CompletableFuture<NativeConsentAnswer>>()
            val gate = NativeConsentGate(store) { _, _, _, answer -> questions.put(answer) }
            val threads = mutableListOf<Thread>()
            // Daemons, ended by the answer also where this fails: none keeps the tests from ending.
            val calls =
                List(3) {
                    CompletableFuture.supplyAsync({ gate.decide("app1", "Notes", "alarm", emptyMap()) }, { threads += thread(isDaemon = true) { it.run() } })
                }
            val question = assertNotNull(questions.poll(5, TimeUnit.SECONDS))
            try {
                val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
                while (threads.any { it.state != Thread.State.WAITING }) check(System.nanoTime() < deadline) { "a call does not wait" }
            } finally {
                question.complete(given)
            }
            assertEquals(List(3) { expected }, calls.map { it.get(5, TimeUnit.SECONDS) })
            assertEquals(0, questions.size)
        }
    }

    /** A question that went away unanswered is not a no: the next call asks. */
    @Test
    fun aCallAfterAnUnansweredQuestionAsks() {
        val store = NativeConsentStore(Files.createTempDirectory("native-consent").toFile())
        var asked = 0
        val gate = NativeConsentGate(store) { _, _, _, answer -> answer.complete(if (asked++ == 0) NativeConsentAnswer.UNANSWERED else NativeConsentAnswer.YES) }
        assertEquals(NativeConsentDecision.NOT_IN_FRONT, gate.decide("app1", "Notes", "alarm", emptyMap()))
        assertEquals(NativeConsentDecision.ALLOWED, gate.decide("app1", "Notes", "alarm", emptyMap()))
    }

    /** What the shell does after the answer, a sign-out say, comes after the consent, however late the asking thread is. */
    @Test
    fun aYesIsKeptAsItIsGiven() {
        val store = NativeConsentStore(Files.createTempDirectory("native-consent").toFile())
        var kept = false
        val gate =
            NativeConsentGate(store) { _, capability, scope, answer ->
                answer.complete(NativeConsentAnswer.YES)
                kept = store.isConsented("app1", capability, scope)
            }
        gate.decide("app1", "Notes", "alarm", emptyMap())
        assertTrue(kept)
    }

    @Test
    fun aConsentKeepsNoMoreThanItsGrant() {
        val directory = Files.createTempDirectory("native-consent").toFile()
        val store = NativeConsentStore(directory)
        fun allows(access: String) = store.isConsented("app1", "device-http", mapOf("access" to listOf(access)))
        store.record("app1", "device-http", mapOf("access" to listOf("link", "open")))
        val at = store.entries().single().at
        store.narrow("app1", "device-http", mapOf("access" to listOf("link")))
        assertTrue(allows("link"))
        assertFalse(allows("open"))
        assertEquals(at, store.entries().single().at)
        // It adds nothing, neither to it nor for another App.
        store.narrow("app1", "device-http", mapOf("access" to listOf("link", "open")))
        store.narrow("app2", "device-http", mapOf("access" to listOf("link")))
        assertFalse(allows("open"))
        assertEquals(1, store.entries().size)
        java.io.File(directory, NativeConsentStore.FILE_NAME).writeText("{")
        assertFailsWith<NativeConsentStore.Damaged> { store.narrow("app1", "device-http", emptyMap()) }
    }

    @Test
    fun aBrokenPromptIsNoAnswer() {
        val store = NativeConsentStore(Files.createTempDirectory("native-consent").toFile())
        val gate = NativeConsentGate(store) { _, _, _, _ -> error("gone") }
        assertEquals(NativeConsentDecision.NOT_IN_FRONT, gate.decide("app1", "Notes", "alarm", emptyMap()))
        assertEquals(emptyList(), store.entries())
    }
}
