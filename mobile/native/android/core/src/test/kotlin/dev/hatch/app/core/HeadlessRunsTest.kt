package dev.hatch.app.core

import kotlin.test.Test
import kotlin.test.assertEquals

/** What a background task needs beyond a glance tap (`GlanceActionTest`): that the App took the request, and how long it ran. */
class HeadlessRunsTest {
    private var nanos = 0L
    private var timeout: Runnable? = null
    private lateinit var spec: HeadlessEngineSpec
    private lateinit var runApp: (() -> Unit) -> Boolean
    private var outcome: HeadlessOutcome? = null

    private fun dispatch() {
        outcome = null
        HeadlessRuns(
                { spec, runApp, _ ->
                    this.spec = spec
                    this.runApp = runApp
                    HeadlessEngine {}
                },
                { _, task ->
                    timeout = task
                    return@HeadlessRuns {}
                },
                { "r1" },
                { it.run() },
                { nanos },
            )
            .dispatch(HeadlessRun("notes", "background-task", "done", { mapOf("id" to it) }, "started"), 25_000) { outcome = it }
    }

    private fun started(id: String) = spec.handlers.getValue("started").call(mapOf("requestId" to id))

    @Test
    fun aTimeoutSaysHowLongTheAppRanAndWhetherItTookTheRequest() {
        dispatch()
        nanos += 7_000_000_000
        timeout!!.run()
        assertEquals(HeadlessOutcome.TimedOut(0, accepted = false), outcome)
        assertEquals("not_found", started("r1")["code"], "one that ended waits no more")

        dispatch()
        nanos += 7_000_000_000
        runApp {}
        assertEquals("not_found", started("r2")["code"])
        assertEquals(true, started("r1")["ok"])
        nanos += 18_000_000_000
        timeout!!.run()
        assertEquals(HeadlessOutcome.TimedOut(18_000, accepted = true), outcome)
    }
}
