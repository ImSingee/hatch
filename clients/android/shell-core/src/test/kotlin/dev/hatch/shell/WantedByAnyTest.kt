package dev.hatch.shell

import kotlin.test.Test
import kotlin.test.assertEquals

class WantedByAnyTest {
    @Test
    fun `it is off only once every asker said so`() {
        val set = mutableListOf<Boolean>()
        val wanted = WantedByAny(setOf("glances", "alarms"), set::add)
        wanted.say("alarms", false)
        assertEquals(emptyList(), set)
        wanted.say("glances", true)
        wanted.say("alarms", true)
        wanted.say("glances", false)
        wanted.say("alarms", false)
        assertEquals(listOf(true, true, true, false), set)
    }
}
