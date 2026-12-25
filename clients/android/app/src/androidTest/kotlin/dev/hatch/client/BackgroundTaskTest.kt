package dev.hatch.client

import android.database.sqlite.SQLiteDatabase
import androidx.core.content.ContextCompat
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.work.WorkInfo
import androidx.work.WorkManager
import com.longbridge.nsh.NshView
import dev.hatch.app.core.HeadlessEngine
import dev.hatch.app.core.HeadlessEngineLauncher
import dev.hatch.app.core.HeadlessOutcome
import dev.hatch.app.core.HeadlessRuns
import dev.hatch.shell.BackgroundTaskRequest
import dev.hatch.shell.await
import dev.hatch.shell.headless
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Test
import org.junit.runner.RunWith

/** What the background tasks take from the system: an engine with no window, and WorkManager's time. */
@RunWith(AndroidJUnit4::class)
class BackgroundTaskTest {
    private val app = InstrumentationRegistry.getInstrumentation().targetContext

    @After fun clear() = runBlocking { BackgroundTaskWorker.schedule(app, null) }

    /** With no activity at all, under the grant of a task: its own calls and nothing of another capability. */
    @Test
    fun anAppRunsItsTaskWithoutAWindow() = withFixture("background-task") { pkg ->
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        var engine: NshView? = null
        val launcher = HeadlessEngineLauncher { spec, runApp, failed ->
            instrumentation.runOnMainSync {
                val view = NshView(app)
                engine = view
                assertTrue(view.setGrantedCapabilities(spec.grant(listOf(SET))))
                view.setParams(spec.params)
                view.setErrorListener { failed("app_error", it) }
                view.handle(SET) { _, reply -> reply.resolve(mapOf("ok" to true)) }
                for ((name, handler) in spec.handlers) view.handle(name) { data, reply -> reply.resolve(handler.call(data)) }
                assertTrue(view.runWindowless(pkg, runApp))
            }
            HeadlessEngine { ContextCompat.getMainExecutor(app).execute { engine?.destroy() } }
        }
        val task = BackgroundTaskRequest("01kxwz1tcme5j71fbqz3jq63mk", "outbox", System.currentTimeMillis() + 25_000, 25_000)
        assertEquals(HeadlessOutcome.Answered(true), runBlocking { HeadlessRuns(launcher).await(task.headless(), task.limitMillis) })
    }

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

    /** WorkManager keeps when it last ran the work, by the clock of that time. */
    @Test
    fun aClockSetBackDoesNotHoldItUp() = runBlocking {
        val now = System.currentTimeMillis()
        val at = now + 2 * 3_600_000L
        BackgroundTaskWorker.schedule(app, at)
        fun ran(last: Long) =
            SQLiteDatabase.openDatabase("${app.noBackupFilesDir}/androidx.work.workdb", null, SQLiteDatabase.OPEN_READWRITE).use {
                it.execSQL("UPDATE WorkSpec SET last_enqueue_time = ?, period_count = period_count + 1 WHERE id = ?", arrayOf(last, kept()!!.id.toString()))
            }

        ran(now)
        val first = kept()!!
        BackgroundTaskWorker.schedule(app, at)
        assertEquals(first.id to at, kept()!!.let { it.id to it.nextScheduleTimeMillis })

        ran(now + 10 * 24 * 3_600_000L)
        BackgroundTaskWorker.schedule(app, at)
        assertEquals(at, kept()!!.nextScheduleTimeMillis)
    }

    private companion object {
        const val SET = "hatch.native.background-task.set"
    }
}
