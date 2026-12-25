package dev.hatch.client

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.work.WorkInfo
import androidx.work.WorkManager
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Test
import org.junit.runner.RunWith

/** The device wakes the app when the first background task is due, as WorkManager keeps it. */
@RunWith(AndroidJUnit4::class)
class BackgroundTaskTest {
    private val app = InstrumentationRegistry.getInstrumentation().targetContext

    @After fun clear() = runBlocking { BackgroundTaskWorker.schedule(app, null) }

    private fun kept(): WorkInfo? = WorkManager.getInstance(app).getWorkInfosForUniqueWork("background-tasks").get().singleOrNull { !it.state.isFinished }

    @Test
    fun itsOneWorkIsMovedToWhenItIsNeededNext() = runBlocking {
        val hour = 3_600_000L
        val now = System.currentTimeMillis()
        BackgroundTaskWorker.schedule(app, now + 5 * hour)
        val first = kept()!!
        assertEquals(now + 5 * hour, first.nextScheduleTimeMillis)
        for (at in listOf(now + 2 * hour, now + 48 * hour)) {
            BackgroundTaskWorker.schedule(app, at)
            assertEquals(first.id to at, kept()!!.let { it.id to it.nextScheduleTimeMillis })
        }
        assertTrue(first.periodicityInfo!!.repeatIntervalMillis == 15 * 60_000L, "the next chance if the app ends before it can ask again")
        BackgroundTaskWorker.schedule(app, null)
        assertEquals(null, kept())
    }
}
