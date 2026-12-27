package dev.hatch.shell

import dev.hatch.app.core.AppDescription
import dev.hatch.app.core.AppAnswer
import dev.hatch.app.core.AppRequest
import dev.hatch.app.core.AppRequestOutcome
import dev.hatch.app.core.GlanceActionRequest
import dev.hatch.app.core.GlanceActionResult
import dev.hatch.app.core.GlanceActionSource
import dev.hatch.app.core.HeadlessOutcome
import dev.hatch.app.core.HeadlessRuns
import dev.hatch.app.core.NativeGrants
import dev.hatch.app.core.PlatformException
import java.io.File
import java.io.IOException
import java.nio.file.Files
import kotlin.coroutines.ContinuationInterceptor
import kotlin.coroutines.CoroutineContext
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.Runnable
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext

/** The lists, the runs and their ends against a played device and Apps (`docs/background-tasks.md`). */
@OptIn(ExperimentalCoroutinesApi::class)
class BackgroundTaskHostTest {
    private val directory: File = Files.createTempDirectory("background-tasks").toFile()
    private val sessions = mutableMapOf(ORIGIN to ("token-1" to HostUser("u1", "Avery", null)))
    private val avery = DeviceAccount(ORIGIN, "u1")

    /** How each App's next run goes; done at once without one. */
    private val runs = mutableMapOf<String, suspend (BackgroundTaskRequest) -> BackgroundTaskResult>()
    private val ran = mutableListOf<String>()
    private val stopped = mutableListOf<String>()
    private val behind = mutableMapOf<String, suspend () -> BackgroundTaskResult?>()
    private val wakes = mutableListOf<Long?>()
    private var obstacle: String? = null
    private val failures = mutableListOf<Exception>()

    /** Called as the host looks up a session. */
    private var asked: () -> Unit = {}

    /** Set back or ahead of the test's own clock. */
    private var clock = 1_800_000_000_000

    @AfterTest
    fun clean() {
        directory.walk().forEach { it.setWritable(true) }
        directory.deleteRecursively()
    }

    private val apps =
        object : BackgroundTaskApps {
            override suspend fun run(account: DeviceAccount, token: String, request: BackgroundTaskRequest): BackgroundTaskResult {
                ran += "${request.appId}.${request.name}"
                try {
                    return runs[request.appId]?.invoke(request) ?: BackgroundTaskResult.DONE
                } finally {
                    // An engine takes a moment to stop.
                    withContext(NonCancellable) { delay(50) }
                    stopped += request.appId
                }
            }

            override suspend fun behindFailure(account: DeviceAccount, token: String, appId: String, millis: Long) = behind[appId]?.invoke()
        }

    /** The one App this app is made for; null in Hatch. */
    private var only: String? = null

    /** Thrown as the device is asked for time. */
    private var unasked: Exception? = null

    private fun TestScope.host(io: CoroutineContext = backgroundScope.coroutineContext[ContinuationInterceptor]!!) =
        BackgroundTaskHost(
            BackgroundTaskFiles(directory),
            backgroundScope,
            { sessions.keys.toList() },
            { origin ->
                asked()
                sessions[origin]
            },
            apps,
            object : BackgroundTaskSystem {
                override suspend fun wake(at: Long?) {
                    unasked?.let { throw it }
                    wakes += at
                }

                override val obstacle: String?
                    get() = this@BackgroundTaskHostTest.obstacle
            },
            { clock + currentTime },
            io,
            failures::add,
            own = { _, app -> only.let { it == null || it == app } },
        )

    private fun tasks(vararg tasks: Pair<String, Int>) =
        mapOf("tasks" to tasks.map { (name, minutes) -> mapOf("name" to name, "triggers" to listOf(mapOf("kind" to "interval", "everyMinutes" to minutes))) })

    private suspend fun BackgroundTaskHost.register(appId: String, vararg tasks: Pair<String, Int>, deployment: String = "d1", origin: String = ORIGIN) =
        set(DeviceAccount(origin, "u1"), sessions[origin]!!.first, appId, deployment, tasks(*tasks))

    private suspend fun BackgroundTaskHost.of(appId: String): Map<String, Any?> =
        (status(avery, "token-1", appId)["tasks"] as List<*>).firstOrNull().let { (it as? Map<*, *>)?.entries?.associate { (key, value) -> key as String to value } ?: emptyMap() }

    @Test
    fun `the app made for one App runs no task of the App an earlier build was for`() = runTest {
        host().register("notes", "outbox" to 60)
        only = "todo"
        val host = host()
        // Nothing of its own yet: the device is asked for no time.
        host.schedule()
        assertEquals(null, wakes.last())
        // Gone for good, also for a later build for the first App: it was not opened since.
        only = null
        assertEquals(emptyMap(), host().of("notes"))
        only = "todo"
        host.register("todo", "sync" to 120)
        assertEquals(clock + currentTime + 2 * HOUR, wakes.last())
        clock += 3 * HOUR
        host.runDue(WINDOW)
        assertEquals(listOf("todo.sync"), ran)
    }

    @Test
    fun `a due task runs once, and the device is asked for time when the next is due`() = runTest {
        val host = host()
        host.register("notes", "outbox" to 60)
        val registered = clock + currentTime
        assertEquals(registered + HOUR, wakes.last())
        host.runDue(WINDOW)
        assertEquals(emptyList(), ran)

        clock += HOUR
        val began = clock + currentTime
        lateinit var request: BackgroundTaskRequest
        runs["notes"] = { request = it; BackgroundTaskResult.DONE }
        host.runDue(WINDOW)
        assertEquals(listOf("notes.outbox"), ran)
        assertEquals(BackgroundTaskRequest("notes", "outbox", began + 25_000, 25_000), request)
        assertEquals(began + HOUR, wakes.last())
        val status = host.of("notes")
        assertEquals(began + HOUR, status["dueAt"])
        assertEquals("done", (status["lastRun"] as Map<*, *>)["outcome"])

        // Registered again, as an App does each time it starts: still due then.
        host.register("notes", "outbox" to 60)
        assertEquals(began + HOUR, host.of("notes")["dueAt"])
        // In a short window a run ends before that does.
        clock += HOUR
        val late = clock + currentTime
        host.runDue(12_000)
        assertEquals(BackgroundTaskRequest("notes", "outbox", late + 10_500, 10_500), request)
        // None left: the device is asked for no more time.
        host.set(avery, "token-1", "notes", "d1", tasks())
        assertEquals(null, wakes.last())
    }

    @Test
    fun `only a failure of the App itself counts`() = runTest {
        val host = host()
        // Due at the same time, they run by name.
        val all = listOf("a-deleted", "b-own", "c-skipped", "d-offline", "e-after")
        for (app in all) host.register(app, "t" to 15)
        clock += HOUR
        for (app in listOf("a-deleted", "b-own", "d-offline")) runs[app] = { BackgroundTaskResult.FAILED }
        runs["c-skipped"] = { BackgroundTaskResult.SKIPPED }
        behind["a-deleted"] = { BackgroundTaskResult.GONE }
        behind["d-offline"] = { BackgroundTaskResult.UNREACHABLE }
        host.runDue(WINDOW)
        // Nothing more of an instance that did not answer.
        assertEquals(all.dropLast(1).map { "$it.t" }, ran)
        assertEquals(emptyMap(), host.of("a-deleted"))
        assertEquals(1, host.of("b-own")["failures"])
        for (app in listOf("c-skipped", "d-offline")) assertEquals(0 to null, host.of(app).let { it["failures"] to it["lastRun"] })
    }

    @Test
    fun `a run that never ends has counted, and is not repeated at once`() = runTest {
        val host = host()
        host.register("notes", "outbox" to 60)
        clock += HOUR
        runs["notes"] = { awaitCancellation() }
        // The process ends with the run.
        val first = launch { host.runDue(WINDOW) }
        runCurrent()
        assertEquals(0, host.of("notes")["failures"], "while it runs it has not failed")
        val left = host()
        assertEquals(1, left.of("notes")["failures"])
        left.runDue(WINDOW)
        assertEquals(1, ran.size)
        first.cancel()
    }

    @Test
    fun `an instance that does not answer costs the others no time`() = runTest {
        sessions[OTHER] = "token-2" to HostUser("u1", "Avery", null)
        val host = host()
        for (app in listOf("a", "b")) host.register(app, "t" to 15)
        host.register("c", "t" to 15, origin = OTHER)
        clock += HOUR
        for (app in listOf("a", "b")) runs[app] = { BackgroundTaskResult.UNREACHABLE }
        host.runDue(WINDOW)
        assertEquals(2, ran.size)
        assertTrue("c.t" in ran)
    }

    @Test
    fun `the end of the device's time skips the run at once`() = runTest {
        val host = host()
        host.register("notes", "outbox" to 60)
        clock += HOUR
        runs["notes"] = { awaitCancellation() }
        val window = launch { host.runDue(WINDOW) }
        advanceTimeBy(1_000)
        window.cancel()
        runCurrent()
        // Before the engine stopped: the process may not live that long.
        assertEquals(emptyList(), stopped)
        val status = host().of("notes")
        assertEquals(0, status["failures"])
        assertEquals(null, status["lastRun"])
        window.join()
        assertEquals(listOf("notes"), stopped)
        // Still due, but not at once.
        assertTrue(status["dueAt"] as Long <= clock + currentTime)
        assertTrue(wakes.last()!! >= clock + currentTime + 14 * 60_000)
    }

    @Test
    fun `the end of the device's time while the start of a run is saved is no failure`() = runTest {
        // Reads and writes on a thread of their own, as in the app.
        val thread = StandardTestDispatcher(testScheduler)
        var written: () -> Unit = {}
        val io =
            object : CoroutineDispatcher() {
                override fun dispatch(context: CoroutineContext, block: Runnable) =
                    thread.dispatch(context) {
                        block.run()
                        if (directory.walk().any { it.isFile && "previous" in it.readText() }) written()
                    }
            }
        val host = host(io)
        host.register("notes", "outbox" to 60)
        clock += HOUR
        val window = launch { host.runDue(WINDOW) }
        written = {
            written = {}
            window.cancel()
        }
        window.join()
        assertEquals(emptyList(), ran)
        assertEquals(0, host.of("notes")["failures"])
    }

    @Test
    fun `a device that cannot be asked for time breaks nothing`() = runTest {
        val host = host()
        unasked = IllegalStateException("The disk is full.")
        host.register("notes", "outbox" to 60)
        assertEquals("outbox", host.of("notes")["name"])
        clock += HOUR
        host.runDue(WINDOW)
        assertEquals(listOf("notes.outbox"), ran)
        assertTrue(failures.isNotEmpty() && failures.all { it === unasked })
        unasked = null
        host.schedule()
        assertEquals(1, wakes.size)
    }

    @Test
    fun `an App the user opens waits until its task's engine stopped, and none of its tasks starts in its place`() = runTest {
        val host = host()
        host.register("notes", "a" to 15, "b" to 15)
        host.register("other", "t" to 15)
        clock += HOUR
        runs["notes"] = { awaitCancellation() }
        val window = launch { host.runDue(WINDOW) }
        advanceTimeBy(1_000)
        assertEquals(listOf("notes.a"), ran)
        host.userOpens(ORIGIN, "other")
        assertEquals(emptyList(), stopped, "another App's run goes on")
        host.userOpens(ORIGIN, "notes")
        assertEquals(listOf("notes"), stopped)
        window.join()
        assertEquals(listOf("notes.a", "other.t"), ran)
        assertEquals(0, host.of("notes")["failures"])
    }

    @Test
    fun `what happens while the start of a run is saved keeps it from starting, and is no failure`() = runTest {
        val host = host()
        fun atStart(happens: () -> Unit) {
            clock += HOUR
            asked = {
                if (directory.walk().any { it.isFile && "previous" in it.readText() }) {
                    asked = {}
                    happens()
                }
            }
        }
        host.register("notes", "outbox" to 60)
        atStart { backgroundScope.launch(start = CoroutineStart.UNDISPATCHED) { host.userOpens(ORIGIN, "notes") } }
        host.runDue(WINDOW)
        assertEquals(emptyList(), ran)
        assertEquals(0, host.of("notes")["failures"])

        // The same user signs in again.
        atStart { sessions[ORIGIN] = "token-2" to sessions[ORIGIN]!!.second }
        host.runDue(WINDOW)
        assertEquals(emptyList(), ran)
        sessions[ORIGIN] = "token-1" to sessions[ORIGIN]!!.second
        assertEquals(0, host.of("notes")["failures"])
    }

    @Test
    fun `an ended session runs nothing, and what its Apps say changes nothing`() = runTest {
        val host = host()
        host.register("notes", "outbox" to 60)
        clock += HOUR
        runs["notes"] = { awaitCancellation() }
        val window = launch { host.runDue(WINDOW) }
        advanceTimeBy(1_000)
        val kept = sessions.remove(ORIGIN)!!
        host.expired(ORIGIN)
        window.join()
        assertEquals(null, wakes.last())
        assertEquals("unauthenticated", assertFailsWith<PlatformException> { host.set(avery, "token-1", "notes", "d1", tasks()) }.code)
        // The account signs in again: its list is there.
        sessions[ORIGIN] = kept
        assertEquals(0, host.of("notes")["failures"])

        // Signed out while a task runs: nothing is written back.
        clock += HOUR
        val last = launch { host.runDue(WINDOW) }
        advanceTimeBy(1_000)
        sessions.remove(ORIGIN)
        host.signedOut(ORIGIN)
        last.join()
        assertEquals(2, stopped.size)
        assertEquals(emptyList(), directory.walk().filter(File::isFile).toList())
    }

    @Test
    fun `an App that may run no tasks any more loses its list`() = runTest {
        val host = host()
        fun app(id: String, archived: Boolean = false, runtime: String = "native", grant: String = "background-task") =
            AppDescription(id, "s", "S", runtime, 1, "d1", emptyMap(), false, archived, NativeGrants.parse(listOf(mapOf("capability" to grant))))
        for (app in listOf("archived", "web", "ungranted", "kept")) host.register(app, "t" to 15)
        host.described(avery, app("archived", archived = true))
        host.described(avery, app("web", runtime = "web"))
        host.described(avery, app("ungranted", grant = "widget"))
        host.described(avery, app("kept"))
        assertEquals(listOf("kept"), listOf("archived", "web", "ungranted", "kept").filter { host.of(it).isNotEmpty() })
    }

    @Test
    fun `a task that clears its App's list goes on, and the device is asked only once the window ends`() = runTest {
        val host = host()
        host.register("notes", "outbox" to 60)
        clock += HOUR
        var asked = 0
        runs["notes"] = {
            host.set(avery, "token-1", "notes", "d1", tasks())
            delay(1_000)
            asked = wakes.count { it == null }
            BackgroundTaskResult.DONE
        }
        host.runDue(WINDOW)
        assertEquals(0, asked, "asking for no more time would end the run")
        assertEquals(null, wakes.last())
        assertEquals(emptyMap(), host.of("notes"))
    }

    @Test
    fun `a run that could not be saved is not made, and set says so`() = runTest {
        val host = host()
        host.register("notes", "outbox" to 60)
        clock += HOUR
        val account = directory.walk().single(File::isFile).parentFile
        account.setWritable(false)
        host.runDue(WINDOW)
        assertEquals(emptyList(), ran)
        assertEquals("internal", assertFailsWith<PlatformException> { host.register("notes", "outbox" to 90) }.code)
        assertTrue(failures.all { it is IOException } && failures.isNotEmpty())
    }

    @Test
    fun `lists that cannot be read now are kept, and damaged ones are none`() = runTest {
        val host = host()
        host.register("mail", "sync" to 60)
        val due = wakes.last()
        val file = directory.walk().single(File::isFile)
        file.setReadable(false)
        assertEquals("internal", assertFailsWith<PlatformException> { host.register("notes", "outbox" to 60) }.code)
        clock += HOUR
        host.runDue(WINDOW)
        assertEquals(emptyList(), ran)
        assertEquals(due, wakes.last(), "the device still wakes the app for them")
        assertTrue(failures.all { it is IOException } && failures.isNotEmpty())
        file.setReadable(true)
        host.runDue(WINDOW)
        assertEquals(listOf("mail.sync"), ran)

        file.writeText("{")
        host.register("notes", "outbox" to 60)
        assertEquals(listOf("notes"), listOf("mail", "notes").filter { host.of(it).isNotEmpty() })
    }

    @Test
    fun `a task registered again during its run is another one, which has not run`() = runTest {
        val host = host()
        for (result in listOf(BackgroundTaskResult.DONE, BackgroundTaskResult.FAILED, BackgroundTaskResult.SKIPPED)) {
            host.set(avery, "token-1", "notes", "d1", tasks())
            host.register("notes", "outbox" to 60)
            clock += HOUR
            var again = 0L
            runs["notes"] = {
                host.set(avery, "token-1", "notes", "d1", tasks())
                delay(1_000)
                again = clock + currentTime
                host.register("notes", "outbox" to 60)
                delay(1_000)
                result
            }
            host.runDue(WINDOW)
            val status = host.of("notes")
            assertEquals(Triple(again + HOUR, 0, null), Triple(status["dueAt"], status["failures"], status["lastRun"]), "$result")
        }
        assertEquals(3, ran.size)
    }

    @Test
    fun `status says why the device gives no time`() = runTest {
        val host = host()
        assertEquals(mapOf("available" to true, "reason" to null, "tasks" to emptyList<Any>()), host.status(avery, "token-1", "notes"))
        obstacle = "low-power"
        assertEquals(mapOf("available" to false, "reason" to "low-power", "tasks" to emptyList<Any>()), host.status(avery, "token-1", "notes"))
    }

    @Test
    fun `what a run in its own engine came to`() {
        fun of(outcome: HeadlessOutcome, refused: Exception? = null) = BackgroundTaskResult.of(outcome, refused)
        fun refused(error: Exception) = of(HeadlessOutcome.Failed("x", ""), error)
        assertEquals(BackgroundTaskResult.DONE, of(HeadlessOutcome.Answered(true)))
        assertEquals(BackgroundTaskResult.FAILED, of(HeadlessOutcome.Answered(false)))
        assertEquals(BackgroundTaskResult.FAILED, of(HeadlessOutcome.Failed(HeadlessRuns.APP_ERROR, "")))
        assertEquals(BackgroundTaskResult.SKIPPED, of(HeadlessOutcome.Failed("unauthenticated", "The session ended.")))
        assertEquals(BackgroundTaskResult.SKIPPED, of(HeadlessOutcome.Failed(AppOpenFailure.UNTRUSTED_PACKAGE, "Its key was revoked as it ran.")))
        assertEquals(BackgroundTaskResult.TIMED_OUT, of(HeadlessOutcome.TimedOut(10_000, accepted = true)))
        assertEquals(BackgroundTaskResult.GONE, of(HeadlessOutcome.TimedOut(10_000, accepted = false)))
        assertEquals(BackgroundTaskResult.SKIPPED, of(HeadlessOutcome.TimedOut(9_999, accepted = true)))
        for (code in listOf("not_found", "permission_denied", "invalid_argument")) {
            assertEquals(BackgroundTaskResult.GONE, refused(PlatformException(code, message = "")))
            assertEquals(BackgroundTaskResult.UNREACHABLE, refused(PlatformException(code, message = "", guessed = true)), "a proxy's $code")
        }
        assertEquals(BackgroundTaskResult.GONE, refused(PlatformException("failed_precondition", "APP_ARCHIVED", "")))
        assertEquals(BackgroundTaskResult.UNREACHABLE, refused(PlatformException("unauthenticated", message = "")))
        assertEquals(BackgroundTaskResult.UNREACHABLE, refused(IOException()))
        for (code in listOf(AppOpenFailure.UNTRUSTED_PACKAGE, AppOpenFailure.NOT_DEPLOYED, AppOpenFailure.UNSUPPORTED_RUNTIME)) {
            assertEquals(BackgroundTaskResult.GONE, refused(AppOpenFailure(code, "")))
        }
        assertEquals(BackgroundTaskResult.GONE, refused(AppOpenFailure(AppOpenFailure.PACKAGE_UNAVAILABLE, "", "APP_PACKAGE_UNAVAILABLE")))
        assertEquals(BackgroundTaskResult.FAILED, refused(AppOpenFailure(AppOpenFailure.INCOMPATIBLE_PACKAGE, "")))
        assertEquals(BackgroundTaskResult.SKIPPED, refused(AppOpenFailure.revokedAsItStarted()))
        assertEquals(BackgroundTaskResult.SKIPPED, refused(AppOpenFailure(AppOpenFailure.PACKAGE_UNAVAILABLE, "")))
    }

    @Test
    fun `an open App runs its task, and only its own answer counts`() = runTest {
        val task = OpenAppTask()
        val request = BackgroundTaskRequest("notes", "outbox", 5, 25_000)
        var id = ""
        fun run() = async { task.run(request) { id = it["requestId"] as String } }
        val first = run()
        runCurrent()
        assertEquals(BackgroundTaskResult.SKIPPED, task.run(request) {}, "one at a time")
        assertFalse(task.started("another"))
        assertTrue(task.started(id))
        advanceTimeBy(10_000)
        assertFalse(task.done("another", ok = false))
        assertTrue(task.done(id, ok = true))
        assertEquals(BackgroundTaskResult.DONE, first.await())
        assertFalse(task.done(id, ok = true))

        // One that does not say that it took the request, that takes too long, or whose session ends.
        val silent = run()
        advanceTimeBy(2_001)
        assertEquals(BackgroundTaskResult.SKIPPED, silent.await())
        val slow = run()
        runCurrent()
        task.started(id)
        advanceTimeBy(25_001)
        assertEquals(BackgroundTaskResult.TIMED_OUT, slow.await())
        val ended = run()
        runCurrent()
        task.started(id)
        task.end()
        assertEquals(BackgroundTaskResult.SKIPPED, ended.await())
        // The App hears "no" from the moment its run is given up: it would run the task beside the next try.
        val givenUp = run()
        runCurrent()
        task.end()
        assertFalse(task.started(id))
        assertEquals(BackgroundTaskResult.SKIPPED, givenUp.await())
        assertFalse(task.running)
    }

    @Test
    fun `no task starts beside its App's tap, and a tap ends only one in an engine of its own`() = runTest {
        val gate = CompletableDeferred<Unit>()
        val order = mutableListOf<String>()
        val apps =
            object : PlayedTapApps() {
                override suspend fun windowless(origin: String, account: String, request: AppRequest): AppRequestOutcome {
                    gate.await()
                    order += "tap"
                    return AppRequestOutcome.Answered(AppAnswer(true), open = false)
                }
            }
        val taps = GlanceTaps(apps, { currentTime })
        suspend fun task(open: Boolean, app: String = "notes", body: suspend () -> Unit = {}) = taps.unlessTapped(ORIGIN, app, open) { body().also { order += "task" } }
        fun tap() = async { taps.tapped(GlanceActionRequest("notes", "add", GlanceActionSource.Widget("w")), currentTime, ORIGIN) }

        val first = tap()
        runCurrent()
        for (open in listOf(true, false)) assertEquals(null, task(open))
        assertNotNull(task(open = false, app = "other"))
        gate.complete(Unit)
        first.await()
        assertEquals(listOf("task", "tap"), order)

        // In an engine of its own the task keeps the tap waiting; in the open App it does not.
        for (open in listOf(false, true)) {
            order.clear()
            val end = CompletableDeferred<Unit>()
            val task = async { task(open) { end.await() } }
            runCurrent()
            assertEquals(!open, taps.waitsForTask(ORIGIN, "notes"))
            assertFalse(taps.waitsForTask(ORIGIN, "other"))
            val tap = tap()
            runCurrent()
            end.complete(Unit)
            task.await()
            tap.await()
            assertEquals(if (open) listOf("tap", "task") else listOf("task", "tap"), order)
            assertFalse(taps.waitsForTask(ORIGIN, "notes"))
        }
    }

    private companion object {
        const val ORIGIN = "https://hatch.example.test"
        const val OTHER = "https://other.example.test"
        const val HOUR = 3_600_000L
        const val WINDOW = 120_000L
    }

    /** The read of the glances that would follow ends a session that is refused, which a task never does. */
    @Test
    fun aCallRefusedForItsSessionHasNoGlancesReadAgain() {
        for (call in listOf("hatch.rpc", "hatch.files.upload")) assertTrue(OpenAppCall.mayHaveActed(call, mapOf("ok" to true)))
        assertTrue(OpenAppCall.mayHaveActed("hatch.files.upload", mapOf("ok" to true, "status" to 500)))
        assertFalse(OpenAppCall.mayHaveActed("hatch.rpc", mapOf("ok" to false, "code" to "unauthenticated")))
        assertFalse(OpenAppCall.mayHaveActed("hatch.files.upload", mapOf("ok" to true, "status" to 401)))
        assertFalse(OpenAppCall.mayHaveActed("hatch.files.save", mapOf("ok" to true)))
    }
}
