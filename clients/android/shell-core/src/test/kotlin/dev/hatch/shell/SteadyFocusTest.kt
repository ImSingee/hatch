package dev.hatch.shell

import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class SteadyFocusTest {
    @Test
    fun `an answer counts a second after the question came to the front, from anew each time`() {
        var time = 5_000L
        val focus = SteadyFocus { time }
        assertFalse(focus.steady)
        focus.changed(true)
        time += 999
        // Said again: it had it all along.
        focus.changed(true)
        assertFalse(focus.steady)
        time += 1
        assertTrue(focus.steady)
        focus.changed(false)
        assertFalse(focus.steady)
        time += 60_000
        focus.changed(true)
        assertFalse(focus.steady)
        time += 1_000
        assertTrue(focus.steady)
    }
}
