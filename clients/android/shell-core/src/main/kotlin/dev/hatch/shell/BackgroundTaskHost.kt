package dev.hatch.shell

import dev.hatch.app.core.AppDescription
import dev.hatch.app.core.AppScope
import dev.hatch.app.core.AppStorage
import dev.hatch.app.core.BackgroundSchedule
import dev.hatch.app.core.BackgroundTaskDeclaration
import dev.hatch.app.core.BackgroundTaskOutcome
import dev.hatch.app.core.BackgroundTaskRecord
import dev.hatch.app.core.BackgroundTasks
import dev.hatch.app.core.HostBridge
import dev.hatch.app.core.Json
import dev.hatch.app.core.NativeCapabilityHandler
import dev.hatch.app.core.PlatformException
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.NoSuchFileException
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/** An App's background tasks, and the deployment that registered them. */
data class RegisteredTasks(val deploymentId: String, val tasks: List<BackgroundTaskRecord>)

/**
 * Where an account's background tasks are kept: `background-tasks.json` in
 * the directory of what its Apps save (`AppStorage`), under [apps], every
 * instance's. Blocks.
 */
class BackgroundTaskFiles(private val apps: File) {
    private fun accounts(origin: String) = File(File(apps, InstanceKeys.of(origin)), "accounts")

    private fun file(account: DeviceAccount) =
        File(AppStorage.accountDirectory(File(apps, InstanceKeys.of(account.origin)), AppStorage.accountKey(account.user)), FILE)

    /**
     * By App id. Throws an [IOException] when the lists are there and cannot
     * be read now. Damaged ones never read again and count as none: their
     * Apps register again when they next start.
     */
    fun read(account: DeviceAccount): Map<String, RegisteredTasks> {
        val text =
            try {
                Files.readAllBytes(file(account).toPath()).decodeToString()
            } catch (_: NoSuchFileException) {
                return emptyMap()
            }
        return runCatching {
            (Json.parse(text) as Map<*, *>).entries.associate { (appId, value) ->
                val app = value as Map<*, *>
                (appId as String) to RegisteredTasks(app["deploymentId"] as String, (app["tasks"] as List<*>).map { BackgroundTaskRecord.from(it)!! })
            }
        }.getOrDefault(emptyMap())
    }

    fun write(account: DeviceAccount, lists: Map<String, RegisteredTasks>) {
        val file = file(account)
        if (lists.isEmpty()) {
            if (file.exists() && !file.delete()) throw IOException("Could not delete the account's background tasks.")
            return
        }
        val parent = file.parentFile!!
        if (!parent.isDirectory && !parent.mkdirs()) throw IOException("Could not make the account's directory.")
        val partial = File(parent, "$FILE.partial")
        partial.writeText(Json.stringify(lists.mapValues { (_, app) -> mapOf("deploymentId" to app.deploymentId, "tasks" to app.tasks.map { it.json() }) }))
        if (!partial.renameTo(file)) throw IOException("Could not keep the account's background tasks.")
    }

    /** Every account's of [origin]. */
    fun delete(origin: String) {
        for (account in accounts(origin).listFiles(File::isDirectory).orEmpty()) {
            val file = File(account, FILE)
            if (file.exists() && !file.delete()) throw IOException("Could not delete an account's background tasks.")
        }
    }

    private companion object {
        const val FILE = "background-tasks.json"
    }
}

/** The device's side: when it wakes the app for tasks. */
interface BackgroundTaskSystem {
    /** Has the system call [BackgroundTaskHost.runDue] no sooner than [at] (Unix milliseconds); null: no more. */
    suspend fun wake(at: Long?)

    /** Why the device runs none now (`status`'s `reason`), or null. */
    val obstacle: String?
}

/** The Apps' side: what runs an App. */
interface BackgroundTaskApps {
    /** Runs the task with the session [token] until it ends; also when it is cancelled, returns once the App's engine is stopped. */
    suspend fun run(account: DeviceAccount, token: String, request: BackgroundTaskRequest): BackgroundTaskResult

    /** What was behind a failed run of the App, asked of its instance, which has [millis] to answer: null when it is the App's own failure. */
    suspend fun behindFailure(account: DeviceAccount, token: String, appId: String, millis: Long): BackgroundTaskResult?
}

/**
 * The background tasks Apps registered on this device
 * (`docs/background-tasks.md`): keeps their lists per instance and account,
 * runs those that are due while the system gives time, one at a time, and
 * tells the system when it needs time next.
 *
 * Everything runs on [scope]'s single thread (the main thread in the app).
 */
class BackgroundTaskHost(
    private val files: BackgroundTaskFiles,
    private val scope: CoroutineScope,
    private val origins: () -> List<String>,
    private val session: (origin: String) -> Pair<String, HostUser>?,
    private val apps: BackgroundTaskApps,
    private val system: BackgroundTaskSystem,
    private val now: () -> Long = System::currentTimeMillis,
    private val io: CoroutineContext = Dispatchers.IO,
    private val failed: (Exception) -> Unit = {},
    /** What became of a run or a list. */
    private val noted: (String) -> Unit = {},
    /** Whether this app is for the App at all: the one made for one App may hold what an earlier build, for another, left. */
    private val own: (origin: String, appId: String) -> Boolean = { _, _ -> true },
) {
    private class Run(val account: DeviceAccount, val key: BackgroundSchedule.Key, val work: Deferred<BackgroundTaskResult>) {
        /** Its engine is stopped, and how it ended is written down. */
        val over = CompletableDeferred<Unit>()
    }

    private var run: Run? = null

    /** The task saved as started: from just before its run until how that ended is written down. */
    private var current: BackgroundSchedule.Key? = null

    /** One change of the lists at a time, with its read and write. */
    private val turn = Mutex()

    /** One stretch of the system's time at a time. */
    private val window = Mutex()
    private val scheduling = Mutex()

    /** The accounts that hold no more lists of Apps this app is not for. */
    private val cleared = mutableSetOf<DeviceAccount>()

    /** Apps whose run the user ended in this window by opening them: none of their other tasks takes its place. */
    private val opened = mutableSetOf<Pair<String, String>>()

    // What an App asks for

    /**
     * `set`: [args] hold the App's whole list. [token] is the session its
     * engine runs with: one that ended changes nothing. Throws
     * [PlatformException] with a code of `docs/background-tasks.md`.
     */
    suspend fun set(account: DeviceAccount, token: String, appId: String, deploymentId: String, args: Map<*, *>) {
        val declared = BackgroundTaskDeclaration.read(args)
        val saved =
            edit(account, { signedIn(account, token) }) { lists ->
                val old = lists[appId]
                val tasks = BackgroundTaskRecord.merge(old?.tasks.orEmpty(), declared, old?.deploymentId != deploymentId, now())
                if (tasks.isEmpty()) lists - appId else lists + (appId to RegisteredTasks(deploymentId, tasks))
            }
        if (!saved) throw PlatformException("internal", message = "The tasks could not be saved.")
        schedule()
    }

    /** `status`'s answer. */
    suspend fun status(account: DeviceAccount, token: String, appId: String): Map<String, Any?> {
        val at = now()
        val lists = turn.withLock { signedIn(account, token).let { read(account) } }
        val obstacle = system.obstacle
        val tasks =
            lists[appId]?.tasks.orEmpty().map { task ->
                // A run under way is saved as a failure, and has not failed.
                val before = task.previous?.takeIf { current == BackgroundSchedule.Entry(account.origin, appId, task).key }
                mapOf(
                    "name" to task.name,
                    "everyMinutes" to task.everyMinutes,
                    "dueAt" to BackgroundSchedule.due(before?.let { task.copy(failures = it.failures) } ?: task, at),
                    "failures" to (before ?: BackgroundTaskRecord.Previous(null, task.failures)).failures,
                    "lastRun" to task.lastRun?.json(),
                )
            }
        return mapOf("available" to (obstacle == null), "reason" to obstacle, "tasks" to tasks)
    }

    private fun signedIn(account: DeviceAccount, token: String) {
        val current = session(account.origin)
        if (current?.first != token || current.second.id != account.user) {
            throw PlatformException("unauthenticated", message = "Sign in to this instance again.")
        }
    }

    // The system's time

    /**
     * Tells the system when the first task is due, or that there is none.
     * Not while it gives time, which it might take back for that: the end of
     * the window tells it.
     */
    suspend fun schedule() {
        if (!window.isLocked) wake()
    }

    private suspend fun wake() =
        scheduling.withLock {
            try {
                dropOthers()
                // Lists that cannot be read now may hold the next: what was asked for before stands.
                system.wake(BackgroundSchedule.wake(entries(::load), now()))
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                // A full disk, say. Asked for again the next time.
                failed(error)
            }
        }

    /**
     * The system gives [millis]: runs what is due, until nothing more fits.
     * Cancelled when it takes the time back: the run under way is then
     * written down as skipped.
     */
    suspend fun runDue(millis: Long) {
        try {
            window.withLock {
                val end = now() + millis
                opened.clear()
                // Asked for again first: the app may end before this does.
                wake()
                val tried = mutableSetOf<BackgroundSchedule.Key>()
                val skipping = mutableSetOf<String>()
                while (true) {
                    val entries = entries().filterNot { it.instance to it.appId in opened }
                    val next = BackgroundSchedule.next(entries, now(), end - now(), tried, skipping) ?: break
                    tried += next.key
                    current = next.key
                    val answers =
                        try {
                            runTask(next, end)
                        } finally {
                            current = null
                        }
                    if (!answers) skipping += next.instance
                }
            }
        } finally {
            withContext(NonCancellable) { schedule() }
        }
    }

    /** False when the task's instance did not answer. */
    private suspend fun runTask(next: BackgroundSchedule.Entry, end: Long): Boolean {
        val (token, user) = session(next.instance) ?: return true
        val account = DeviceAccount(next.instance, user.id)
        val at = now()
        // Saved before the App starts. A run that cannot be is not made: it would be made again and again.
        // Once saved it is a failure until it is concluded: the end of the window does not come between.
        if (!withContext(NonCancellable) { update(account, next.key) { it.started(at) } }) return true
        val limit = minOf(BackgroundSchedule.RUN_LIMIT, end - at - SPARE_MILLIS)
        val request = BackgroundTaskRequest(next.appId, next.task.name, at + limit, limit)
        val run =
            Run(
                account,
                next.key,
                scope.async {
                    // As it was saved, the session ended, the App took the task back, or the user opened the App.
                    val kept = read(account)[next.appId]?.tasks?.any { it.name == next.task.name } == true
                    if (!kept || session(next.instance)?.first != token || next.instance to next.appId in opened) return@async BackgroundTaskResult.SKIPPED
                    val result = apps.run(account, token, request)
                    if (result != BackgroundTaskResult.FAILED && result != BackgroundTaskResult.TIMED_OUT) return@async result
                    // Without its instance an App can hardly do better.
                    apps.behindFailure(account, token, next.appId, (end - now()).coerceIn(1_000, BackgroundSchedule.ANSWER_LIMIT)) ?: result
                },
            )
        this.run = run
        val result =
            try {
                run.work.await()
            } catch (_: CancellationException) {
                // The user opens the App, the session ends, or the system takes its time back.
                BackgroundTaskResult.SKIPPED
            } catch (error: Exception) {
                failed(error)
                BackgroundTaskResult.SKIPPED
            }
        withContext(NonCancellable) {
            // Written before the engine's end is waited for: the system leaves a moment only.
            run.work.cancel()
            conclude(run, result, at)
            run.work.join()
            this@BackgroundTaskHost.run = null
            run.over.complete(Unit)
        }
        currentCoroutineContext().ensureActive()
        return result != BackgroundTaskResult.UNREACHABLE
    }

    /** Writes down how a run that began at [started] ended; where the sign-out took the list along, nothing. */
    private suspend fun conclude(run: Run, result: BackgroundTaskResult, started: Long) {
        noted("the task ${run.key.name} of App ${run.key.appId}: $result")
        val outcome =
            when (result) {
                BackgroundTaskResult.DONE -> BackgroundTaskOutcome.DONE
                BackgroundTaskResult.FAILED -> BackgroundTaskOutcome.FAILED
                BackgroundTaskResult.TIMED_OUT -> BackgroundTaskOutcome.TIMED_OUT
                BackgroundTaskResult.SKIPPED, BackgroundTaskResult.UNREACHABLE -> BackgroundTaskOutcome.SKIPPED
                BackgroundTaskResult.GONE -> return drop(run.account, run.key.appId)
            }
        val ended = now()
        update(run.account, run.key) {
            // One the App took back and registered again meanwhile is another task, which has not run.
            if (it.previous != null && it.startedAt == started) it.finished(outcome, started, ended) else it
        }
    }

    // What ends them

    /** The user opens the App, or taps a button of it that would wait: returns once no engine of its own runs a task. */
    suspend fun userOpens(origin: String, appId: String) {
        if (current?.let { it.instance == origin && it.appId == appId } != true) return
        opened += origin to appId
        // None: it is only being saved, and does not start any more.
        run?.let { end(it) }
    }

    private suspend fun end(run: Run) {
        run.work.cancel()
        run.over.await()
    }

    /** The instance's session ended; its account's tasks wait for the next sign-in. */
    suspend fun expired(origin: String) {
        run?.takeIf { it.key.instance == origin }?.let { end(it) }
        schedule()
    }

    /** The account signed out: its tasks go, and nothing writes them back. */
    suspend fun signedOut(origin: String) {
        run?.takeIf { it.key.instance == origin }?.let { end(it) }
        turn.withLock {
            try {
                withContext(io) { files.delete(origin) }
            } catch (error: IOException) {
                failed(error)
            }
        }
        schedule()
    }

    /** The instance described the App: one that may run no tasks any more loses its list. */
    suspend fun described(account: DeviceAccount, app: AppDescription) {
        val gone =
            try {
                GlanceTaps.check(app, app.appId, BackgroundTasks.CAPABILITY)
                false
            } catch (error: Exception) {
                BackgroundTaskResult.refused(error) == BackgroundTaskResult.GONE
            }
        if (gone && app.appId in read(account)) {
            drop(account, app.appId)
            schedule()
        }
    }

    private suspend fun drop(account: DeviceAccount, appId: String) {
        noted("App $appId has no background tasks any more")
        edit(account) { it - appId }
    }

    // The lists

    /** Those of the accounts that are signed in. */
    private suspend fun entries(read: suspend (DeviceAccount) -> Map<String, RegisteredTasks> = ::read): List<BackgroundSchedule.Entry> =
        origins().flatMap { origin ->
            val user = session(origin)?.second ?: return@flatMap emptyList()
            read(DeviceAccount(origin, user.id)).flatMap { (appId, app) -> app.tasks.map { BackgroundSchedule.Entry(origin, appId, it) } }
        }

    private suspend fun load(account: DeviceAccount) = withContext(io) { files.read(account) }.ownOf(account)

    private fun Map<String, RegisteredTasks>.ownOf(account: DeviceAccount) = filterKeys { own(account.origin, it) }

    /** Takes the lists of Apps this app is not for off the device, once for each account. */
    private suspend fun dropOthers() {
        for (origin in origins()) {
            val account = DeviceAccount(origin, session(origin)?.second?.id ?: continue)
            if (account !in cleared && edit(account) { it }) cleared += account
        }
    }

    /** None where they cannot be read now. */
    private suspend fun read(account: DeviceAccount): Map<String, RegisteredTasks> =
        try {
            load(account)
        } catch (error: IOException) {
            failed(error)
            emptyMap()
        }

    /** Whether [change] was saved. [allowed] throws if it may not be made as its turn comes. */
    private suspend fun edit(
        account: DeviceAccount,
        allowed: () -> Unit = {},
        change: (Map<String, RegisteredTasks>) -> Map<String, RegisteredTasks>,
    ): Boolean =
        turn.withLock {
            try {
                // Not what `read` makes of a failure: other Apps' tasks would go.
                val kept = withContext(io) { files.read(account) }
                allowed()
                val after = change(kept.ownOf(account))
                if (after == kept) return true
                withContext(io) { files.write(account, after) }
                true
            } catch (error: IOException) {
                failed(error)
                false
            }
        }

    /** Changes one task's record; one its App took back stays gone. */
    private suspend fun update(account: DeviceAccount, key: BackgroundSchedule.Key, change: (BackgroundTaskRecord) -> BackgroundTaskRecord): Boolean =
        edit(account) { lists ->
            val app = lists[key.appId] ?: return@edit lists
            lists + (key.appId to app.copy(tasks = app.tasks.map { if (it.name == key.name) change(it) else it }))
        }

    companion object {
        /** What is left of the system's time for saving how a run ended. */
        const val SPARE_MILLIS = 1_500L
    }
}

/**
 * `hatch.native.background-task.*` in an engine that runs an App of
 * [account] with the session [token]: the list and its status, and in an App
 * that is open ([open]) the answers to the runs it was handed. In a task's
 * own engine those are its run's. Its calls block, off the host's thread.
 */
class BackgroundTaskCalls(
    private val host: BackgroundTaskHost,
    private val scope: CoroutineScope,
    private val account: DeviceAccount,
    private val token: String,
    private val open: OpenAppTask? = null,
) : NativeCapabilityHandler {
    override val methods =
        setOf(BackgroundTasks.SET, BackgroundTasks.STATUS) + if (open == null) emptySet() else setOf(BackgroundTasks.STARTED, BackgroundTasks.DONE)

    override fun call(method: String, args: Map<*, *>, scope: AppScope): Map<String, Any?> =
        try {
            val answer =
                when (method) {
                    BackgroundTasks.SET -> on { set(account, token, scope.appId, scope.deploymentId, args) }.let { emptyMap() }
                    BackgroundTasks.STATUS -> on { status(account, token, scope.appId) }
                    else -> answered(method, args).let { emptyMap() }
                }
            mapOf("ok" to true) + answer
        } catch (error: PlatformException) {
            HostBridge.refuse(error.code, error.message ?: error.code)
        }

    private fun answered(method: String, args: Map<*, *>) {
        val id = args["requestId"] as? String
        val ok = args["ok"] as? Boolean
        val starts = method == BackgroundTasks.STARTED
        if (id == null || (!starts && ok == null)) {
            throw PlatformException("invalid_argument", message = "${BackgroundTasks.hostCall(method)} needs { requestId${if (starts) "" else ", ok"} }.")
        }
        val waits = if (starts) open?.started(id) else open?.done(id, ok!!)
        if (waits != true) throw PlatformException("not_found", message = "No request $id is waiting.")
    }

    /** Runs [body] on the host's thread. */
    private fun <T> on(body: suspend BackgroundTaskHost.() -> T): T = runBlocking { scope.async { runCatching { host.body() } }.await().getOrThrow() }
}
