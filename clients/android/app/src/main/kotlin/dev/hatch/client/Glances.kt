package dev.hatch.client

import android.app.KeyguardManager
import android.app.NotificationManager
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import androidx.glance.appwidget.GlanceAppWidgetManager
import androidx.lifecycle.Lifecycle
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import dev.hatch.app.core.AppRequest
import dev.hatch.app.core.AppRequestOutcome
import dev.hatch.app.core.GlanceActionRequest
import dev.hatch.app.core.GlanceActionResult
import dev.hatch.app.glance.GlanceActionCenter
import dev.hatch.shell.GlanceCapability
import dev.hatch.shell.GlanceFiles
import dev.hatch.shell.GlanceHost
import dev.hatch.shell.GlanceNotification
import dev.hatch.shell.GlanceSurface
import dev.hatch.shell.GlanceSync
import dev.hatch.shell.GlanceSystem
import dev.hatch.shell.GlanceTapApps
import dev.hatch.shell.GlanceTaps
import dev.hatch.shell.InstanceAppSource
import dev.hatch.shell.InstanceGlanceSource
import dev.hatch.shell.LatestSetting
import dev.hatch.shell.NotificationAsk
import dev.hatch.shell.StandaloneGlanceSource
import dev.hatch.shell.WantedByAny
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * The Apps' home-screen widgets ([HatchWidget]) and Live Activities
 * ([GlanceNotifications]) on this device: when they are read again
 * (`docs/glance.md`, "Android"). Android gets no push, so that is while the
 * app is in front, after an App called its backend, after a tap, and every
 * 15 minutes at best while the app is closed ([GlanceRefreshWorker]).
 * On the main thread, but for [appCalled].
 */
class Glances(private val app: HatchApplication, private val shell: Shell) : GlanceSystem, GlanceTapApps {
    private val notifications = GlanceNotifications(app)
    val headless = HeadlessApps(app, shell)
    val taps = GlanceTaps(this, own = shell.own)

    val host =
        GlanceHost(
            GlanceFiles(BuiltInPlatformUi.glances(app)),
            shell.scope,
            shell.instances::session,
            { origin, token ->
                val source = InstanceGlanceSource(origin, token, shell.transport, shell.network)
                shell.standalone?.let { StandaloneGlanceSource(source, it.links) } ?: source
            },
            this,
            shell::sessionRefused,
            failed = { _, error -> Log.i(TAG, "a glance refresh did not finish: $error") },
            own = shell.own,
        )

    private var polling: Job? = null
    private val called = mutableMapOf<String, Job>()

    init {
        // Glance follows a widget only for a while after it drew it: the host's words on it are drawn anew.
        shell.scope.launch { HostText.languages.drop(1).collect { widgetsChanged(widgets()) } }
        GlanceActionCenter.handler = { context, glanceId, request, owner ->
            val id = GlanceAppWidgetManager(context).getAppWidgetId(glanceId)
            withContext(Dispatchers.Main) {
                host.loaded()
                host.tapped(id, request, owner)?.let { (origin, account) -> GlanceTapWorker.enqueue(context, origin, account, request) }
            }
        }
    }

    // When it is read

    /** The app came to the front, or left it. */
    fun setForeground(active: Boolean) {
        polling?.cancel()
        polling =
            if (!active) null
            else
                shell.scope.launch {
                    while (true) {
                        syncAll()
                        // Without a widget or an App with activities, only a new grant or deployment would change anything.
                        delay(if (host.refreshNeeded) POLL_MILLIS else IDLE_POLL_MILLIS)
                    }
                }
    }

    /** Reads every instance signed in to, now; to [retry], only those not read whole yet. */
    suspend fun syncAll(retry: Boolean = false): GlanceSync {
        host.loaded()
        return shell.instances.origins.filter { !retry || host.unfinished(it) }.map { sync(it) }.firstOrNull { it == GlanceSync.Incomplete } ?: GlanceSync.Done
    }

    private suspend fun sync(origin: String): GlanceSync =
        try {
            host.sync(origin)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            Log.e(TAG, "a glance refresh failed", error)
            GlanceSync.Incomplete
        }

    fun syncSoon() {
        shell.scope.launch { syncAll() }
    }

    /** An App on [origin] called its backend, which may have sent a new layout; a burst of calls is read once. */
    fun appCalled(origin: String) {
        shell.scope.launch {
            called.remove(origin)?.cancel()
            called[origin] =
                shell.scope.launch {
                    delay(SETTLE_MILLIS)
                    called.remove(origin)
                    sync(origin)
                }
        }
    }

    /** A button of a glance of [origin] that [account] was shown was tapped at [tappedAt]: runs its App, then reads what that changed. */
    suspend fun tapped(origin: String, account: String, request: GlanceActionRequest, tappedAt: Long): GlanceActionResult {
        host.loaded()
        val outcome = run(origin, account, request.appRequest, tappedAt)
        sync(origin)
        return GlanceActionResult.of(request, outcome)
    }

    /** Runs what the user has the App do, a tap or an action, from [at] on. */
    suspend fun run(origin: String, account: String, request: AppRequest, at: Long): AppRequestOutcome {
        // The user goes first: the App's task ends where it would keep this waiting.
        if (taps.waitsForTask(origin, request.appId)) shell.tasks.host.userOpens(origin, request.appId)
        return taps.run(origin, account, request, at)
    }

    fun expired(origin: String) {
        headless.stop(origin)
        host.expired(origin)
    }

    // GlanceTapApps

    override fun session(origin: String) = shell.instances.session(origin)

    override fun engine(origin: String, appId: String) = shell.appEngine(origin, appId)

    override suspend fun started(origin: String, appId: String) = shell.appStarted(origin, appId)

    override suspend fun describe(origin: String, token: String, appId: String) =
        InstanceAppSource(origin, token, shell.transport, shell.network).describe(appId)

    override fun refused(origin: String, token: String) = shell.sessionRefused(origin, token)

    override fun locked() = locked(app)

    override suspend fun windowless(origin: String, account: String, request: AppRequest) = headless.act(origin, account, request)

    // GlanceSystem

    override fun widgets(): Set<Int> =
        AppWidgetManager.getInstance(app)?.getAppWidgetIds(ComponentName(app, HatchWidgetReceiver::class.java))?.toSet().orEmpty()

    override fun widgetsChanged(ids: Set<Int>) {
        shell.scope.launch(Dispatchers.Default) {
            val manager = GlanceAppWidgetManager(app)
            for (id in ids) {
                try {
                    HatchWidget().update(app, manager.getGlanceIdBy(id))
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (error: Exception) {
                    // Taken off the home screen meanwhile.
                    Log.i(TAG, "widget $id was not drawn: $error")
                }
            }
        }
    }

    override fun show(origin: String, notification: GlanceNotification, surface: GlanceSurface?, alert: Boolean) {
        if (notifications.show(origin, notification, surface, alert)) ask.settled(origin, notification.activity.id)
        else ask.missed(origin, notification.activity.id)
    }

    override fun cancel(origin: String, activityId: String) {
        ask.settled(origin, activityId)
        notifications.cancel(origin, activityId)
    }

    override fun shown(origin: String): Set<String> = notifications.shown(origin)

    /** Whether the periodic work is there. */
    private val scheduled = LatestSetting(shell.scope) { withContext(Dispatchers.Default) { GlanceRefreshWorker.schedule(app, it) } }

    /** Neither says no for the other, which may still be reading what it keeps. */
    private val refresh = WantedByAny(setOf(GLANCES, ALARMS), scheduled::set)

    override fun refreshNeeded(needed: Boolean) = refresh.say(GLANCES, needed)

    /** The same work learns whether the Apps with alarms may still have them. */
    fun refreshForAlarms(needed: Boolean) = refresh.say(ALARMS, needed)

    // The notification permission

    private val device =
        object : NotificationAsk.Device {
            private val kept = app.getSharedPreferences("glances", Context.MODE_PRIVATE)

            override val settled: Boolean
                get() = Build.VERSION.SDK_INT < 33 || app.checkSelfPermission(NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

            override var asked: Boolean
                get() = kept.getBoolean(ASKED, false)
                set(value) = kept.edit().putBoolean(ASKED, value).apply()

            override fun ask(): Boolean {
                // Not one stopped behind another app: the question would be over nothing the user sees.
                val screen = shell.shownScreen?.takeIf { it.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) } ?: return false
                screen.requestNotifications()
                return true
            }
        }

    val ask = NotificationAsk(device)

    /** Whether the user answered the question for notifications once. */
    val askedForNotifications: Boolean
        get() = device.asked

    companion object {
        private const val GLANCES = "glances"
        private const val ALARMS = "alarms"
        const val NOTIFICATIONS = "android.permission.POST_NOTIFICATIONS"
        private const val ASKED = "asked-for-notifications"
        private const val TAG = "HatchGlances"
        private const val POLL_MILLIS = 30_000L
        private const val IDLE_POLL_MILLIS = 5 * 60_000L

        /** After a call, for a layout the backend sends just after it answered. */
        private const val SETTLE_MILLIS = 1_000L

        /** The glance capabilities this device offers Apps: widgets only where a home screen takes them. */
        fun offered(context: Context): Set<String> =
            setOfNotNull(
                GlanceCapability.WIDGET.takeIf { context.packageManager.hasSystemFeature(PackageManager.FEATURE_APP_WIDGETS) },
                GlanceCapability.LIVE_ACTIVITY.takeIf { context.getSystemService(NotificationManager::class.java) != null },
            )

        /** Whether a tap must run nothing; a device whose lock cannot be read counts as locked. */
        fun locked(context: Context): Boolean = context.getSystemService(KeyguardManager::class.java)?.isDeviceLocked ?: true
    }
}

/** Reads the widgets and activities again while the app is closed, and whether the Apps with alarms still may have them. */
class GlanceRefreshWorker(context: Context, parameters: WorkerParameters) : CoroutineWorker(context, parameters) {
    override suspend fun doWork(): Result {
        val shell = (applicationContext as HatchApplication).shell
        val done =
            withContext(Dispatchers.Main) {
                shell.alarms.check()
                shell.glances.syncAll(retry = runAttemptCount > 0)
            }
        return if (done == GlanceSync.Incomplete && runAttemptCount < RETRIES) Result.retry() else Result.success()
    }

    companion object {
        private const val PERIODIC = "glance-refresh"
        private const val ONCE = "glance-refresh-once"

        /** Then the next period reads it. */
        private const val RETRIES = 2
        private val ONLINE = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()

        /** Every 15 minutes, the shortest period Android gives, and later while the device sleeps; or no more. */
        fun schedule(context: Context, needed: Boolean) {
            val work = WorkManager.getInstance(context)
            if (!needed) {
                work.cancelUniqueWork(PERIODIC)
                return
            }
            val request = PeriodicWorkRequestBuilder<GlanceRefreshWorker>(15, TimeUnit.MINUTES).setConstraints(ONLINE).build()
            work.enqueueUniquePeriodicWork(PERIODIC, ExistingPeriodicWorkPolicy.KEEP, request)
        }

        /** Once, as soon as there is a network. */
        fun now(context: Context) {
            val request = OneTimeWorkRequestBuilder<GlanceRefreshWorker>().setConstraints(ONLINE).build()
            WorkManager.getInstance(context).enqueueUniqueWork(ONCE, ExistingWorkPolicy.KEEP, request)
        }
    }
}
