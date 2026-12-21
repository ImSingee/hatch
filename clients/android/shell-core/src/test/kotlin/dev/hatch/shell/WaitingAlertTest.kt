package dev.hatch.shell

import kotlin.test.Test
import kotlin.test.assertEquals

/** A dialog asked for while no screen is there (a link's "Open on …?") shows on the next screen, not never. */
class WaitingAlertTest {
    @Test
    fun aDialogWithNoScreenWaitsForTheNextOneAndTheLatestWins() {
        val shown = mutableListOf<String>()
        val alert = WaitingAlert<String>()
        alert.show("screen 1") { shown += "first on $it" }
        alert.show(null) { shown += "second on $it" }
        alert.show(null) { shown += "third on $it" }
        alert.attached("screen 2")
        alert.attached("screen 3")
        assertEquals(listOf("first on screen 1", "third on screen 2"), shown)
    }

    /** One shown at once replaces the one still waiting: the older never comes after it. */
    @Test
    fun aDialogShownAtOnceReplacesTheWaitingOne() {
        val shown = mutableListOf<String>()
        val alert = WaitingAlert<String>()
        alert.show(null) { shown += "older on $it" }
        alert.show("screen") { shown += "newer on $it" }
        alert.attached("screen")
        assertEquals(listOf("newer on screen"), shown)
    }
}
