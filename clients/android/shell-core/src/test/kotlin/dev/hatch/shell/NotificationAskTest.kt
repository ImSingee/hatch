package dev.hatch.shell

import kotlin.test.Test
import kotlin.test.assertEquals

class NotificationAskTest {
    private class Device : NotificationAsk.Device {
        override var settled = false
        override var asked = false
        var front = false
        var questions = 0

        /** What the system does within the call. */
        var atOnce: () -> Unit = {}

        override fun ask(): Boolean {
            if (front) questions += 1
            if (front) atOnce()
            return front
        }
    }

    private val device = Device()
    private val ask = NotificationAsk(device)

    @Test
    fun `an activity that starts while the app is not in front is asked about when it is`() {
        ask.missed("o", "01A")
        assertEquals(0, device.questions)
        assertEquals(false, device.asked)
        device.front = true
        ask.inFront()
        assertEquals(1, device.questions)
        // One question at a time, and none after the answer.
        ask.missed("o", "01B")
        ask.inFront()
        assertEquals(1, device.questions)
        ask.answered(seen = true)
        ask.inFront()
        NotificationAsk(device).missed("o", "01A")
        assertEquals(1, device.questions)
    }

    @Test
    fun `a question the system dropped before the user answered is asked again`() {
        device.front = true
        ask.missed("o", "01A")
        ask.answered(seen = false)
        assertEquals(false, device.asked)
        ask.inFront()
        assertEquals(2, device.questions)
    }

    @Test
    fun `without an activity to show, or with the permission, nothing is asked`() {
        device.front = true
        ask.inFront()
        device.front = false
        ask.missed("o", "01A")
        ask.settled("o", "01A")
        device.front = true
        ask.inFront()
        device.settled = true
        ask.missed("o", "01B")
        assertEquals(0, device.questions)
    }

    @Test
    fun `a question the system drops at once, over another one, is asked again`() {
        device.front = true
        device.atOnce = { ask.answered(seen = false) }
        ask.missed("o", "01A")
        device.atOnce = {}
        ask.inFront()
        assertEquals(2, device.questions)
    }
}
