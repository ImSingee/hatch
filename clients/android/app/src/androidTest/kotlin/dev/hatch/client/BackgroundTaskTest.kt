package dev.hatch.client

import android.database.sqlite.SQLiteDatabase
import android.widget.FrameLayout
import androidx.core.content.ContextCompat
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.work.WorkInfo
import androidx.work.WorkManager
import com.longbridge.nsh.NshView
import dev.hatch.app.core.AppDescription
import dev.hatch.app.core.BackgroundTasks
import dev.hatch.app.core.HeadlessEngine
import dev.hatch.app.core.HeadlessEngineLauncher
import dev.hatch.app.core.HeadlessOutcome
import dev.hatch.app.core.HeadlessRuns
import dev.hatch.app.core.HttpRequest
import dev.hatch.app.core.HttpResponse
import dev.hatch.app.core.HttpTransport
import dev.hatch.app.core.NativeConsentStore
import dev.hatch.app.core.NativeGrants
import dev.hatch.app.core.OpenAppResult
import dev.hatch.shell.BackgroundTaskCalls
import dev.hatch.shell.BackgroundTaskRequest
import dev.hatch.shell.DeviceAccount
import dev.hatch.shell.RunningPackage
import dev.hatch.shell.await
import dev.hatch.shell.headless
import java.io.File
import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlinx.coroutines.Dispatchers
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
        val outcome = runBlocking { HeadlessRuns(launcher).await(task.headless(), task.limitMillis) }
        assertTrue((outcome as? HeadlessOutcome.Answered)?.ok == true, "$outcome")
    }

    /** Answers every request with 401, the first one only when told to. */
    private class Refusing : HttpTransport {
        val asked = AtomicInteger()
        val answer = CountDownLatch(1)

        override fun send(request: HttpRequest): HttpResponse {
            if (asked.incrementAndGet() == 1) answer.await()
            return HttpResponse(401, emptyMap(), """{"code":"unauthenticated"}""".toByteArray())
        }

        override fun lines(request: HttpRequest, deadlineMillis: Long, line: (String) -> Boolean) = throw IOException("offline")
    }

    /** A background run ends no session, also when the instance's 401 comes after the run's time is over; the App's next call does. */
    @Test
    fun aRefusalThatComesAfterTheRunsTimeEndsNoSession() = withFixture("task-probe") { pkg ->
        val instance = Refusing()
        // How many requests were made when a session ended.
        val ended = LinkedBlockingQueue<Int>()
        val ready = CountDownLatch(1)
        val task = BackgroundTaskRequest("01kxwz1tcme5j71fbqz3jq63mk", "ask", System.currentTimeMillis() + 3_000, 3_000)
        val described =
            AppDescription(
                task.appId, "task-probe", "Task probe", "native", pkg.build.toInt(), "d1",
                mapOf("probe.v1.ProbeService" to setOf("Ask")), false, false, NativeGrants.parse(listOf(mapOf("capability" to BackgroundTasks.CAPABILITY))),
            )
        val shell = (app.applicationContext as HatchApplication).shell
        val account = DeviceAccount("https://hatch.example.test", "nobody")
        var runner: NativeAppRunner? = null
        ActivityScenario.launch(EngineTestActivity::class.java).use { scenario ->
            scenario.onActivity { activity ->
                val device =
                    NativeAppRunner.Device(
                        emptySet(),
                        { onScreen -> shell.questions.Run(account.origin, onScreen) },
                        NativeConsentStore(File(app.cacheDir, "task-probe")),
                        { emptyMap() },
                        { open -> BackgroundTaskCalls(shell.tasks.host, shell.scope, account, "test", open) },
                        shell.media,
                    )
                val calls = NativeAppRunner.Shell({ null }, { ended += instance.asked.get() }, { null }, { _, _ -> OpenAppResult.Unavailable }, {}, {}, device)
                val started = NativeAppRunner(activity, pkg, RunningPackage(task.appId, pkg.build.toInt(), "test"), described, "", null, account.origin, "test", instance, File(app.cacheDir, "task-probe"), app.cacheDir, calls, shell.downloads, { _, _ -> false })
                runner = started
                (started.view as NshView).handle("hatch.nav.setTitle") { _, reply -> reply.resolve(mapOf("ok" to true)).also { ready.countDown() } }
                activity.setContentView(FrameLayout(activity).apply { addView(started.view) })
            }
            try {
                assertTrue(ready.await(30, TimeUnit.SECONDS), "the App listens")
                runBlocking(Dispatchers.Main) { runner!!.backgroundTask(task) }
                assertEquals(1, instance.asked.get(), "its request is still open")
                instance.answer.countDown()
                assertEquals(2, ended.poll(30, TimeUnit.SECONDS), "by the App's own call after it")
            } finally {
                instance.answer.countDown()
                scenario.onActivity { runner?.stop() }
            }
        }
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
