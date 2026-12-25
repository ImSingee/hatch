package dev.hatch.shell

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest

@OptIn(ExperimentalCoroutinesApi::class)
class LatestSettingTest {
    @Test
    fun `the last value set is the one applied, also when it was set during another's turn`() = runTest {
        val applied = mutableListOf<Boolean>()
        var gate = CompletableDeferred(Unit)
        val setting =
            LatestSetting(backgroundScope) {
                gate.await()
                applied += it
            }
        setting.set(true)
        runCurrent()
        gate = CompletableDeferred()
        setting.set(false)
        runCurrent()
        // The value applied last, while the one before it is still being applied.
        setting.set(true)
        gate.complete(Unit)
        runCurrent()
        assertEquals(listOf(true, false, true), applied)
        setting.set(true)
        runCurrent()
        assertEquals(3, applied.size)
    }
}
