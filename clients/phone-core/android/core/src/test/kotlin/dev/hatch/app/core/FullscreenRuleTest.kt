package dev.hatch.app.core

import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** The shared cases (`clients/phone-core/fixtures/fullscreen`), which every shell's core runs. */
class FullscreenRuleTest {
    @Test
    fun whenAnAppMayEnter() {
        val fixture = Json.parse(File("../../fixtures/fullscreen/enter.json").readText()) as Map<*, *>
        val cases = (fixture["cases"] as List<*>).map { it as Map<*, *> }
        assertTrue(cases.size > 5)
        for (case in cases) {
            var now = 0L
            val rule = FullscreenRule { now }
            for (step in (case["steps"] as List<*>).map { it as Map<*, *> }) {
                now = (step["at"] as Number).toLong()
                when {
                    step["touched"] == true -> rule.touched()
                    step["left"] == true -> rule.left()
                    step["enter"] == true -> assertEquals(step["expected"], rule.mayEnter(screenReader = step["screenReader"] == true), "${case["name"]} at $now")
                    else -> error("unknown step in ${case["name"]}")
                }
            }
        }
    }
}
