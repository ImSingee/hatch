package dev.hatch.app.core

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The shared cases (`clients/phone-core/fixtures/app-actions`), which every client's core runs. */
class AppActionTest {
    private fun fixture(name: String): Map<*, *> {
        val folder = generateSequence(File("").absoluteFile) { it.parentFile }.map { File(it, "fixtures/app-actions") }.first { it.isDirectory }
        return Json.parse(File(folder, "$name.json").readText()) as Map<*, *>
    }

    /** Whole numbers and others are the same to an App. */
    private fun plain(values: Map<*, *>) = values.mapValues { (_, value) -> (value as? Number)?.toDouble() ?: value }

    @Test
    fun `inputs are filled`() {
        val file = fixture("values")
        val actions =
            (file["actions"] as Map<*, *>).mapValues { (name, inputs) ->
                // The file writes `default` for the list's `defaultValue`.
                AppAction.read(mapOf("name" to name, "title" to name, "inputs" to (inputs as List<*>).map { (it as Map<*, *>) + ("defaultValue" to it["default"]) }))!!
            }
        val cases = (file["cases"] as List<*>).map { it as Map<*, *> }
        assertTrue(cases.size > 10)
        for (case in cases) {
            val name = case["name"] as String
            val given = case["given"] as Map<*, *>
            val expected = case["expected"] as Map<*, *>
            val fields = AppAction.Fields(given["text"] as? String, (given["number"] as? Number)?.toDouble(), given["date"] as? String, given["choice"] as? String)
            val filled = actions.getValue(case["action"]).fill(fields, file["now"] as String)
            assertEquals(name, plain(expected["values"] as Map<*, *>), filled.values)
            assertEquals(name, expected["ask"], filled.ask.map { it.name })
            assertEquals(name, expected["unused"], filled.unused.map { it.wire })
        }
    }

    @Test
    fun `answers are read`() {
        // `{ repeat: { of, times } }` stands for a long text.
        fun text(value: Any?): Any? {
            val repeat = (value as? Map<*, *>)?.get("repeat") as? Map<*, *> ?: return value
            return (repeat["of"] as String).repeat((repeat["times"] as Number).toInt())
        }
        fun words(failure: AppActionFailure) =
            when (failure) {
                is AppActionFailure.Said -> failure.message
                AppActionFailure.CouldNot -> "Garden could not do this."
                AppActionFailure.TooMuch -> "Garden returned too much."
                AppActionFailure.Reopen -> "Reopen Garden to use this action."
                else -> "$failure"
            }
        val cases = (fixture("answers")["cases"] as List<*>).map { it as Map<*, *> }
        assertTrue(cases.size > 10)
        for (case in cases) {
            val name = case["name"] as String
            val done = (case["done"] as Map<*, *>).mapValues { (_, value) -> text(value) }
            val error = (done["error"] as? Map<*, *>)?.mapValues { (_, value) -> text(value) }
            val expected = (case["expected"] as Map<*, *>).mapValues { (_, value) -> text(value) }
            when (val result = AppActionResult.of(AppAnswer(done["ok"] == true, done + ("error" to error)), case["open"] as Boolean)) {
                is AppActionResult.Done -> assertEquals(name, expected, mapOf("say" to result.say, "value" to result.value))
                is AppActionResult.Failed -> assertEquals(name, expected, mapOf("error" to words(result.failure)))
            }
        }
    }

    /** An answer with no `ok` ends an action's run at once, and is none to a tap's. */
    @Test
    fun `an action takes any answer to its request`() {
        fun outcome(request: AppRequest): HeadlessOutcome? {
            var outcome: HeadlessOutcome? = null
            HeadlessRuns({ spec, runApp, _ ->
                runApp {
                    val sent = spec.params[request.param] as Map<*, *>
                    spec.handlers.getValue(AppRequest.doneCall(request.capability)).call(mapOf("requestId" to sent["requestId"], "say" to "Logged."))
                }
                HeadlessEngine {}
            }).dispatch(request.run, 60_000) { outcome = it }
            return outcome
        }
        val action = AppAction("log", "Log").request("app1", mapOf("amount" to 250.0))
        assertEquals(mapOf("requestId" to "r1", "name" to "log", "values" to mapOf("amount" to 250.0), "source" to "launcher"), action.payload("r1"))
        val answered = outcome(action) as HeadlessOutcome.Answered
        assertFalse(answered.ok)
        assertEquals("Logged.", answered.fields["say"])
        assertNull(outcome(GlanceActionRequest("app1", "log", GlanceActionSource.Widget("water")).appRequest))
    }

    /** What is kept is read again as it was. */
    @Test
    fun `a list is kept as it is`() {
        val inputs =
            listOf(
                AppAction.Input("amount", AppAction.Kind.NUMBER, "Amount", "How much?", fallback = 250.0),
                AppAction.Input("drink", AppAction.Kind.CHOICE, "Drink", options = listOf("Water", "Tea"), fallback = "Water"),
            )
        val app = AppActions("app1", "garden", "Garden", "/icons/1", listOf(AppAction("log", "Log", "droplet", inputs), AppAction("next", "Next")))
        assertEquals(app, AppActions.read(Json.parse(Json.stringify(app.json))))
    }

    /** It could not fill an input of a type it does not know. */
    @Test
    fun `an action of a newer platform is left out`() {
        val known = mapOf("name" to "next", "title" to "Next")
        val newer = mapOf("name" to "photo", "title" to "Photo", "inputs" to listOf(mapOf("name" to "file", "type" to "file", "title" to "File")))
        val app = AppActions.read(mapOf("appId" to "app1", "slug" to "garden", "name" to "Garden", "actions" to listOf(newer, known)))
        assertEquals(listOf("next"), app?.actions?.map { it.name })
    }
}
