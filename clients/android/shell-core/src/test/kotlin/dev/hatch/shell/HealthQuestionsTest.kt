package dev.hatch.shell

import dev.hatch.app.core.HealthType
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlinx.coroutines.test.runTest

class HealthQuestionsTest {
    /** As Android's: a second refusal is for good, and a sheet with such a permission closes before the user sees it. */
    private class System : HealthSystem {
        val allowed = mutableSetOf<String>()
        val refusals = mutableMapOf<String, Int>()
        val sheets = mutableListOf<List<String>>()
        var settings = 0

        /** What the user allows in a sheet; null: they leave it without an answer. */
        var answer: Set<String>? = emptySet()

        override fun isAllowed(permission: String) = permission in allowed

        override fun isRefusedOnce(permission: String) = permission !in allowed && refusals[permission] == 1

        override suspend fun ask(permissions: List<String>) {
            sheets += permissions
            if (permissions.any { (refusals[it] ?: 0) > 1 }) return
            val yes = answer ?: return
            for (permission in permissions) if (permission in yes) allowed += permission else refusals.merge(permission, 1, Int::plus)
        }

        override suspend fun openSettings() {
            settings += 1
        }
    }

    private class Kept : HealthAnswers {
        override var answered = setOf<String>()
        override var firstAllowed: Long? = null
    }

    private val system = System()
    private val kept = Kept()
    private var time = 1_800_000_000_000
    private val questions = HealthQuestions(system, kept, HealthType.entries.map { it.id }, HISTORY) { time }

    private fun state(type: HealthType) = questions.states(listOf(type), HealthType::id).getValue(type)

    private suspend fun ask(vararg permissions: String) = questions.ask(permissions.toList(), reads = true)

    @Test
    fun `past data refused for good does not keep the user from being asked about a new type`() = runTest {
        system.answer = setOf("steps", "weight")
        ask("steps")
        ask("weight")
        assertEquals(listOf(listOf("steps", HISTORY), listOf("weight", HISTORY)), system.sheets)
        system.answer = setOf("sleep")
        ask("steps", "sleep")
        assertEquals(listOf("sleep"), system.sheets.last())
        assertEquals(HealthAccess.State.ALLOWED, state(HealthType.SLEEP))
        assertEquals(0, system.settings)
    }

    @Test
    fun `a type refused for good is left out while there is another to ask about, then the settings open`() = runTest {
        system.answer = setOf(HISTORY)
        ask("steps")
        assertEquals(HealthAccess.State.REFUSED, state(HealthType.STEPS))
        // Once more.
        ask("steps")
        assertEquals(listOf("steps"), system.sheets.last())
        ask("steps", "sleep")
        assertEquals(listOf("sleep"), system.sheets.last())
        assertEquals(HealthAccess.State.REFUSED, state(HealthType.SLEEP))
        ask("steps")
        assertEquals(1, system.settings)
        assertEquals(3, system.sheets.size)
    }

    @Test
    fun `a sheet left without an answer is shown again`() = runTest {
        system.answer = null
        ask("steps")
        assertEquals(HealthAccess.State.NOT_ASKED, state(HealthType.STEPS))
        ask("steps")
        assertEquals(List(2) { listOf("steps", HISTORY) }, system.sheets)
        // What only writes needs no past.
        questions.ask(listOf("weight"), reads = false)
        assertEquals(listOf("weight"), system.sheets.last())
        assertEquals(0, system.settings)
    }

    @Test
    fun `nothing is asked about what was allowed meanwhile`() = runTest {
        system.allowed += "steps"
        ask("steps")
        assertEquals(emptyList(), system.sheets)
        // Taken back in the settings: that was an answer.
        questions.look()
        system.allowed.clear()
        assertEquals(HealthAccess.State.REFUSED, state(HealthType.STEPS))
    }

    @Test
    fun `reading starts 30 days before the first permission, counted anew once all were taken back`() {
        assertNull(questions.readableFrom)
        system.allowed += "steps"
        questions.look()
        val first = time - HealthQuestions.HISTORY_MILLIS
        time += DAY
        questions.look()
        assertEquals(first, questions.readableFrom)
        system.allowed += HISTORY
        assertNull(questions.readableFrom)
        system.allowed.clear()
        questions.look()
        system.allowed += "sleep"
        questions.look()
        assertEquals(first + DAY, questions.readableFrom)

        // Taken back and given again while Hatch was not there to see it.
        time += DAY
        questions.look(ended = time - 1)
        assertEquals(first + 2 * DAY, questions.readableFrom)
        time += DAY
        questions.look(ended = time - DAY - 1)
        assertEquals(first + 2 * DAY, questions.readableFrom)
    }

    private companion object {
        const val HISTORY = "past"
        const val DAY = 24 * 60 * 60_000L
    }
}
