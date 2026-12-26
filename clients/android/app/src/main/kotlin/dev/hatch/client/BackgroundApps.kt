package dev.hatch.client

import android.app.ActivityManager
import android.content.Context
import android.os.Build
import android.os.PowerManager
import android.util.Log
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.await
import dev.hatch.app.core.BackgroundTasks
import dev.hatch.shell.BackgroundTaskApps
import dev.hatch.shell.BackgroundTaskCalls
import dev.hatch.shell.BackgroundTaskFiles
import dev.hatch.shell.BackgroundTaskHost
import dev.hatch.shell.BackgroundTaskRequest
import dev.hatch.shell.BackgroundTaskResult
import dev.hatch.shell.BackgroundTaskSystem
import dev.hatch.shell.DeviceAccount
import dev.hatch.shell.GlanceTaps
import dev.hatch.shell.InstanceAppSource
import dev.hatch.shell.OpenAppTask
import dev.hatch.shell.TaskEngine
import java.io.File
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * The Apps' background tasks on this device (`docs/background-tasks.md`,
 * "The Android client"): WorkManager gives the time ([BackgroundTaskWorker]),
 * and each runs in the App's open engine or in one with no window
 * ([HeadlessApps]). On the main thread.
 */
class BackgroundApps(private val app: HatchApplication, private val shell: Shell) : BackgroundTaskApps, BackgroundTaskSystem {
    val host =
        BackgroundTaskHost(
            BackgroundTaskFiles(File(app.filesDir, "apps")),
            shell.scope,
            { shell.instances.origins },
            shell.instances::session,
            this,
            this,
            failed = { Log.e(TAG, "what the device keeps of the background tasks is not up to date", it) },
            noted = { Log.i(TAG, it) },
            own = shell.own,
        )

    /** Answers `hatch.native.background-task.*` in an App of [account] that runs with the session [token]; [open]: in an engine that stays. */
    fun calls(account: DeviceAccount, token: String, open: OpenAppTask? = null) = BackgroundTaskCalls(host, shell.scope, account, token, open)

    /** Asks for time again as the app comes to the front (nothing else does after the user force-stopped it, say) or an account signs in. */
    fun scheduleSoon() {
        shell.scope.launch { host.schedule() }
    }

    // BackgroundTaskApps

    override suspend fun run(account: DeviceAccount, token: String, request: BackgroundTaskRequest): BackgroundTaskResult {
        val engine = shell.taskEngine(account.origin, request.appId)
        return shell.glances.taps.unlessTapped(account.origin, request.appId, open = engine is TaskEngine.Open) {
            when (engine) {
                is TaskEngine.Open -> engine.runner.backgroundTask(request)
                TaskEngine.Busy -> BackgroundTaskResult.SKIPPED
                TaskEngine.Own -> shell.glances.headless.run(account, token, request)
            }
        } ?: BackgroundTaskResult.SKIPPED
    }

    override suspend fun behindFailure(account: DeviceAccount, token: String, appId: String, millis: Long): BackgroundTaskResult? =
        try {
            val described = InstanceAppSource(account.origin, token, shell.transport, shell.network, answerMillis = millis).describe(appId)
            GlanceTaps.check(described, appId, BackgroundTasks.CAPABILITY)
            null
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            BackgroundTaskResult.refused(error)
        }

    // BackgroundTaskSystem

    override suspend fun wake(at: Long?) = withContext(Dispatchers.Default) { BackgroundTaskWorker.schedule(app, at) }

    override val obstacle: String?
        get() {
            val power = app.getSystemService(PowerManager::class.java)
            return when {
                // The user restricted the app's background use: Android starts no work of it.
                Build.VERSION.SDK_INT >= 28 && app.getSystemService(ActivityManager::class.java)?.isBackgroundRestricted == true -> "refresh-off"
                // Battery Saver holds work back, but not of an app the user left out of it.
                power?.isPowerSaveMode == true && !power.isIgnoringBatteryOptimizations(app.packageName) -> "low-power"
                else -> null
            }
        }

    companion object {
        const val TAG = "HatchTasks"
    }
}

/** Runs the background tasks that are due. */
class BackgroundTaskWorker(context: Context, parameters: WorkerParameters) : CoroutineWorker(context, parameters) {
    override suspend fun doWork(): Result {
        val shell = (applicationContext as HatchApplication).shell
        withContext(Dispatchers.Main) { shell.tasks.host.runDue(WINDOW_MILLIS) }
        return Result.success()
    }

    companion object {
        private const val NAME = "background-tasks"

        /** The shortest period WorkManager has. */
        private const val PERIOD_MINUTES = 15L

        /** Android lets work run for 10 minutes; a few tasks fit in this without keeping the device awake for long. */
        private const val WINDOW_MILLIS = 2 * 60_000L
        private val ONLINE = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()

        /**
         * At [at] (Unix milliseconds) or later, as soon as there is a
         * network; null: no more. Periodic work whose next run is moved:
         * unlike work of its own for each time, it can be moved while it
         * runs, and is there still if the app ended before it could.
         */
        suspend fun schedule(context: Context, at: Long?) {
            val work = WorkManager.getInstance(context)
            if (at == null) {
                work.cancelUniqueWork(NAME).await()
                return
            }
            val request =
                PeriodicWorkRequestBuilder<BackgroundTaskWorker>(PERIOD_MINUTES, TimeUnit.MINUTES).setConstraints(ONLINE).setNextScheduleTimeOverride(at).build()
            work.enqueueUniquePeriodicWork(NAME, ExistingPeriodicWorkPolicy.UPDATE, request).await()
            // It runs no sooner than a period after its last time. That lies ahead when the
            // clock did and was set back: new work, which has none, takes its place. Work
            // that runs now says no next time, and is left alone.
            val latest = maxOf(at, System.currentTimeMillis()) + TimeUnit.MINUTES.toMillis(PERIOD_MINUTES)
            val stuck = work.getWorkInfosForUniqueWorkFlow(NAME).first().any { it.state == WorkInfo.State.ENQUEUED && it.nextScheduleTimeMillis > latest }
            if (stuck) {
                work.cancelUniqueWork(NAME).await()
                work.enqueueUniquePeriodicWork(NAME, ExistingPeriodicWorkPolicy.UPDATE, request).await()
            }
        }
    }
}
