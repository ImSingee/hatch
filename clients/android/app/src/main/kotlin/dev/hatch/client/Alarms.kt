package dev.hatch.client

import android.app.AlarmManager
import android.app.AlertDialog
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.ActivityNotFoundException
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.os.SystemClock
import android.provider.Settings
import android.text.format.DateFormat
import android.util.Log
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.lifecycle.Lifecycle
import dev.hatch.app.core.AlarmRecord
import dev.hatch.app.core.AppScope
import dev.hatch.app.core.AppStorage
import dev.hatch.app.core.Json
import dev.hatch.app.core.NativeCapabilityHandler
import dev.hatch.app.core.NativeConsentStore
import dev.hatch.shell.AlarmCalls
import dev.hatch.shell.AlarmFiles
import dev.hatch.shell.AlarmHost
import dev.hatch.shell.AlarmKey
import dev.hatch.shell.AlarmReadiness
import dev.hatch.shell.AlarmSystem
import dev.hatch.shell.DeviceAccount
import dev.hatch.shell.DeviceHttp
import dev.hatch.shell.GlanceHost
import dev.hatch.shell.InstanceAppSource
import dev.hatch.shell.InstanceKeys
import dev.hatch.shell.InstanceOrigin
import dev.hatch.shell.KeptAlarm
import dev.hatch.shell.NativeStanding
import java.io.File
import java.io.IOException
import java.util.Date
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * The Apps' alarms on this device (`docs/alarms.md`, "Android"): set with
 * `AlarmManager.setAlarmClock`, rung by [sound] while [AlarmService] keeps
 * the process, and shown by a notification that makes no sound itself, with
 * [AlarmActivity] over the lock screen. Also what the device's user lets the
 * Apps use ([standing]), which alarms are the first of. On the main thread,
 * but for [consented] and [calls]' handler.
 */
class Alarms(private val app: HatchApplication, private val shell: Shell) : AlarmSystem {
    /** An alarm that rings since [at], or was missed then. */
    data class Shown(val key: AlarmKey, val alarm: KeptAlarm, val at: Long)

    private val apps = File(app.filesDir, "apps")
    private val manager = NotificationManagerCompat.from(app)
    private val notifications = app.getSystemService(NotificationManager::class.java)
    private val clock = app.getSystemService(AlarmManager::class.java)
    private val kept = app.getSharedPreferences("alarms", Context.MODE_PRIVATE)
    private val rung = File(app.noBackupFilesDir, RINGING_FILE)
    private val stores = ConcurrentHashMap<DeviceAccount, NativeConsentStore>()

    /** Those that ring, the newest last. Kept, so that they go on in a process started since, and are missed rather than forgotten. */
    private val mutableRinging = MutableStateFlow(keptRinging())
    val ringing: StateFlow<List<Shown>> = mutableRinging.asStateFlow()

    /**
     * The id of the one notification that shows what rings: the newest, then the one before it, as [AlarmActivity]
     * does. The system would fold two into a group, whose tap opens the client and which hides how to stop them.
     * Another id each time one starts to ring, since only a new notification lights the screen.
     */
    var notice = NOTICES.first()
        private set

    /** Whether [rung] says what rings. */
    private var written = true

    /** When each of them stops by itself, as `SystemClock.elapsedRealtime`. */
    private val ends = mutableMapOf<AlarmKey, Long>()
    private var watching: Job? = null
    private val awake =
        app.getSystemService(PowerManager::class.java)?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "$TAG:ringing")?.apply { setReferenceCounted(false) }

    val sound = AlarmSound(app, shell.scope)

    /** Something rings, and may: it can be seen, and so stopped. */
    var sounding = false
        private set

    val host: AlarmHost =
        AlarmHost(
            AlarmFiles(apps),
            shell.scope,
            shell.instances::session,
            { account, appId -> consents(account).stands(appId, AlarmHost.CAPABILITY, emptyMap()) },
            this,
            signingOut = { it in shell.instances.interruptedSignOuts },
            failed = { Log.e(TAG, "what the device keeps of the alarms is not up to date", it) },
            anyChanged = shell.glances::refreshForAlarms,
            own = shell.own,
        )

    init {
        shell.scope.launch {
            host.loaded()
            if (ringing.value.isNotEmpty()) goOn()
        }
    }

    val standing: NativeStanding =
        NativeStanding(
            ::consents,
            shell.instances::session,
            { origin, token, appId -> InstanceAppSource(origin, token, shell.transport, shell.network).describe(appId) },
            { account ->
                host.loaded()
                host.apps(account) + shell.servers.host.apps(account)
            },
            { account, appId, capability ->
                if (capability == AlarmHost.CAPABILITY) host.withdrawn(account, appId)
                if (capability == DeviceHttp.CAPABILITY) shell.servers.host.withdrawn(account, appId)
            },
            { account, described ->
                host.renamed(account, described.appId, described.name, described.slug)
                shell.servers.host.described(account, described)
            },
            shell::sessionRefused,
            setOf(AlarmHost.CAPABILITY, DeviceHttp.CAPABILITY),
            failed = { Log.i(TAG, "whether the Apps may still ring was not read: $it") },
            own = shell.own,
            ending = { account, appId, capability, granted -> if (capability == DeviceHttp.CAPABILITY) shell.servers.host.ends(account, appId, granted) },
        )

    /** The one store of the account: two would lose each other's changes. */
    fun consents(account: DeviceAccount): NativeConsentStore =
        stores.computeIfAbsent(account) {
            NativeConsentStore(AppStorage.accountDirectory(BuiltInPlatformUi.apps(app, it.origin), AppStorage.accountKey(it.user)))
        }

    private fun consented(account: DeviceAccount, appId: String) = consents(account).isConsented(appId, AlarmHost.CAPABILITY, emptyMap())

    /** What answers `hatch.native.alarm.*` in one run of the App at [slug]; [onScreen]: the user looks at it. */
    fun calls(account: DeviceAccount, slug: String, onScreen: () -> Boolean): NativeCapabilityHandler =
        AlarmCalls(host, shell.scope, account, slug, onScreen, ::consented)

    /** Asks the instances whether the Apps with alarms may still have them. */
    suspend fun check() {
        for (origin in shell.instances.origins) standing.check(origin)
    }

    /** The app came to the front. */
    fun inFront() {
        shell.scope.launch {
            host.loaded()
            // Those the system did not take, as its settings were then.
            host.settle()
            warn()
            check()
        }
    }

    // AlarmSystem

    override fun set(key: AlarmKey, at: Long): AlarmSystem.Outcome {
        if (!mayBeExact()) return AlarmSystem.Outcome.DENIED
        // What the system opens from its own list of the next alarm.
        val show = PendingIntent.getActivity(app, 0, Intent(app, ShellActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE)
        return try {
            clock?.setAlarmClock(AlarmManager.AlarmClockInfo(at, show), AlarmReceiver.due(app, key)) ?: return AlarmSystem.Outcome.DENIED
            AlarmSystem.Outcome.SET
        } catch (_: SecurityException) {
            AlarmSystem.Outcome.DENIED
        } catch (_: IllegalStateException) {
            AlarmSystem.Outcome.FULL
        }
    }

    override fun cancel(key: AlarmKey) {
        clock?.cancel(AlarmReceiver.due(app, key))
    }

    /** Android 12 lets the user take this back (`SCHEDULE_EXACT_ALARM`); from 13 on it comes with the app (`USE_EXACT_ALARM`), and before 12 nothing is needed. */
    private fun mayBeExact() = Build.VERSION.SDK_INT < 31 || clock?.canScheduleExactAlarms() == true

    override suspend fun ready(asking: Boolean): AlarmReadiness {
        val mayAsk = Build.VERSION.SDK_INT >= 33 && app.checkSelfPermission(Glances.NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        if (mayAsk && asking) {
            // Answers at once where the user refused for good.
            shell.shownScreen?.askForNotifications()
            kept.edit().putBoolean(ASKED, true).apply()
        }
        channels()
        val denied =
            listOfNotNull(
                "notifications-off".takeIf { !mayShow() },
                "exact-alarms-off".takeIf { !mayBeExact() },
            )
        if (denied.isNotEmpty()) {
            val unasked = mayAsk && denied == listOf("notifications-off") && !kept.getBoolean(ASKED, false) && !shell.glances.askedForNotifications
            return if (unasked) AlarmReadiness(AlarmReadiness.State.UNASKED) else AlarmReadiness(AlarmReadiness.State.DENIED, denied)
        }
        val limited =
            listOfNotNull(
                "no-full-screen".takeIf {
                    importance() < NotificationManagerCompat.IMPORTANCE_HIGH ||
                        (Build.VERSION.SDK_INT >= 34 && notifications?.canUseFullScreenIntent() == false)
                },
                "no-sound".takeIf { app.getSystemService(AudioManager::class.java)?.getStreamVolume(AudioManager.STREAM_ALARM) == 0 },
                "do-not-disturb".takeIf { disturbsNobody() },
            )
        return AlarmReadiness(if (limited.isEmpty()) AlarmReadiness.State.READY else AlarmReadiness.State.LIMITED, limited)
    }

    /** Do Not Disturb is on, and lets no alarm through: total silence, or the user's own choice of what may sound. */
    private fun disturbsNobody(): Boolean =
        when (notifications?.currentInterruptionFilter) {
            NotificationManager.INTERRUPTION_FILTER_NONE -> true
            NotificationManager.INTERRUPTION_FILTER_PRIORITY ->
                Build.VERSION.SDK_INT >= 30 &&
                    notifications.consolidatedNotificationPolicy.priorityCategories and NotificationManager.Policy.PRIORITY_CATEGORY_ALARMS == 0
            else -> false
        }

    /** What the user lets the alarms' own channel do. */
    private fun importance() = manager.getNotificationChannelCompat(RINGING)?.importance ?: NotificationManagerCompat.IMPORTANCE_NONE

    /** Whether one that rings would be seen, and so could be stopped. */
    private fun mayShow() = manager.areNotificationsEnabled() && importance() != NotificationManagerCompat.IMPORTANCE_NONE

    private fun channels() {
        manager.createNotificationChannel(
            NotificationChannelCompat.Builder(RINGING, NotificationManagerCompat.IMPORTANCE_HIGH)
                .setName(app.getString(R.string.alarms))
                // [sound] does it.
                .setSound(null, null)
                .setVibrationEnabled(false)
                .setShowBadge(false)
                .build()
        )
        manager.createNotificationChannel(
            NotificationChannelCompat.Builder(MISSED, NotificationManagerCompat.IMPORTANCE_LOW).setName(app.getString(R.string.alarms_missed)).build()
        )
    }

    override fun ring(key: AlarmKey, alarm: KeptAlarm) {
        channels()
        val now = System.currentTimeMillis()
        // It rang in the process before, which could not write that it need not again: its time goes on.
        val since = ringing.value.find { it.key == key && it.alarm.record == alarm.record }?.at ?: now
        // Nobody could stop it, or tell what sounds.
        if (!mayShow()) {
            missed(key, alarm, since)
            return
        }
        // Late rather than twice: the one that said it was missed goes.
        manager.cancel(tag(key), ID_MISSED)
        val before = notice
        notice = NOTICES.first { it != before }
        rings(ringing.value.filterNot { it.key == key } + Shown(key, alarm, since))
        ends[key] = end(since)
        show()
        // Where it is the service's, that lets go of it.
        manager.cancel(before)
        sounds()
    }

    /** When one that rings since [at] stops by itself, for [ends]. */
    private fun end(at: Long) = SystemClock.elapsedRealtime() + AlarmRecord.LATE_MILLIS - (System.currentTimeMillis() - at).coerceIn(0, AlarmRecord.LATE_MILLIS)

    override fun remembers(account: DeviceAccount): Boolean = written || ringing.value.none { it.key.account == account } || keepRinging()

    /** What rang as the process ended goes on, for what is left of its time. */
    private fun goOn() {
        channels()
        for (shown in ringing.value) {
            if (shown.key in ends) continue
            ends[shown.key] = end(shown.at)
        }
        // What the process before showed.
        NOTICES.filter { it != notice }.forEach(manager::cancel)
        // The user turned the notifications off since: as for one that would start to ring.
        if (!mayShow()) {
            for (shown in ringing.value) {
                end(shown.key)
                missed(shown.key, shown.alarm, shown.at)
            }
            return
        }
        show()
        expire()
        if (ringing.value.isNotEmpty()) sounds()
    }

    private fun show() {
        val newest = ringing.value.lastOrNull()
        if (newest == null) NOTICES.forEach(manager::cancel) else notify(null, notice, notification(newest))
    }

    /** Sounds until none rings any more. */
    private fun sounds() {
        sounding = true
        // Longer than any rings.
        awake?.acquire(AlarmRecord.LATE_MILLIS + LEEWAY)
        // It starts the sound itself: Android hears an app in the background only with its service.
        if (!AlarmService.start(app)) sound.start()
        watch()
    }

    /** Ends each when its time is up, and writes what could not be written: one that was stopped would ring again in a process started later. */
    private fun watch() {
        // It may be waiting for the longer time.
        watching?.cancel()
        watching =
            shell.scope.launch {
                while (true) {
                    delay(if (ringing.value.isEmpty()) RETRY_MILLIS else CHECK_MILLIS)
                    expire()
                    val caughtUp = (written || keepRinging()) && host.catchUp()
                    if (caughtUp && ringing.value.isEmpty()) break
                }
            }
    }

    private fun expire() {
        for (shown in ringing.value) if (over(shown.key)) stop(shown.key)
    }

    private fun over(key: AlarmKey) = ends[key]?.let { SystemClock.elapsedRealtime() >= it } == true

    private fun rings(all: List<Shown>) {
        mutableRinging.value = all
        ends.keys.retainAll(all.map { it.key }.toSet())
        if (!keepRinging()) watch()
        if (all.isEmpty()) {
            sounding = false
            sound.stop()
            awake?.release()
        }
    }

    /** At once: the host's own record lets go of one that rings right after. With none left the file goes, for which a full disk has room. */
    private fun keepRinging(): Boolean {
        val all = ringing.value
        try {
            if (all.isNotEmpty()) AlarmFiles.replace(rung, Json.stringify(all.map(::encode))) else if (rung.exists() && !rung.delete()) throw IOException("Could not delete $rung.")
            written = true
        } catch (error: IOException) {
            Log.e(TAG, "a process started later would not know what rings", error)
            written = false
        }
        return written
    }

    private fun keptRinging(): List<Shown> =
        runCatching { (Json.parse(rung.readText()) as List<*>).mapNotNull { decode(it as String) } }.getOrDefault(emptyList())

    /** That of an alarm that rings; for null, what the system wants to see where none does any more. */
    fun notification(shown: Shown?): Notification {
        val builder = NotificationCompat.Builder(app, if (shown == null) MISSED else RINGING).setSmallIcon(R.drawable.ic_alarm)
        if (shown == null) return builder.build()
        val screen = PendingIntent.getActivity(app, 0, AlarmActivity.intent(app), PendingIntent.FLAG_IMMUTABLE)
        // Also as the user swipes it away.
        val stop = AlarmReceiver.over(app, shown.key, AlarmReceiver.STOPPED)
        builder
            // The ring screen shows the same over the lock.
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setContentTitle(shown.alarm.record.alarm.title)
            .setContentText(from(shown))
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setOngoing(true)
            // The service shows it anew as its own.
            .setOnlyAlertOnce(true)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            // Should the process end, and nothing start it again.
            .setTimeoutAfter(AlarmRecord.LATE_MILLIS + LEEWAY)
            .setContentIntent(screen)
            .setFullScreenIntent(screen, true)
            .setDeleteIntent(stop)
            .addAction(0, app.getString(R.string.alarm_stop), stop)
        AlarmOpenActivity.pending(app, shown)?.let { builder.addAction(0, app.getString(R.string.alarm_open), it) }
        return builder.build()
    }

    override fun missed(key: AlarmKey, alarm: KeptAlarm, at: Long) {
        channels()
        val shown = Shown(key, alarm, at)
        val builder =
            NotificationCompat.Builder(app, MISSED)
                .setSmallIcon(R.drawable.ic_alarm)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .addExtras(Bundle().apply { putString(EXTRA, encode(shown)) })
                .setContentTitle(app.getString(R.string.alarm_missed, alarm.record.alarm.title))
                .setContentText("${from(shown)} · ${DateFormat.getTimeFormat(app).format(Date(at))}")
                .setCategory(NotificationCompat.CATEGORY_REMINDER)
                .setWhen(at)
                .setShowWhen(true)
                .setSilent(true)
                .setAutoCancel(true)
        AlarmOpenActivity.pending(app, shown)?.let(builder::setContentIntent)
        notify(tag(key), ID_MISSED, builder.build())
    }

    private fun notify(tag: String?, id: Int, notification: Notification) {
        try {
            manager.notify(tag, id, notification)
        } catch (error: SecurityException) {
            Log.w(TAG, "an alarm could not be shown", error)
        }
    }

    /** What says whose alarm it is: the App, and its instance where there are several. */
    fun from(shown: Shown): String =
        if (shell.instances.origins.size > 1) "${shown.alarm.appName} · ${InstanceOrigin.displayName(shown.key.account.origin)}" else shown.alarm.appName

    override fun shown(): Set<AlarmKey> = (ringing.value.map { it.key } + saidToBeMissed()).toSet()

    override fun silence(key: AlarmKey) {
        end(key)
        manager.cancel(tag(key), ID_MISSED)
    }

    /** The user stopped it, or its time was up. */
    fun stop(key: AlarmKey) {
        val missed = over(key)
        val shown = end(key) ?: return
        if (missed) missed(key, shown.alarm, shown.at)
    }

    private fun end(key: AlarmKey): Shown? {
        val shown = ringing.value.find { it.key == key } ?: return null
        rings(ringing.value - shown)
        show()
        return shown
    }

    private fun saidToBeMissed(): List<AlarmKey> =
        manager.activeNotifications.filter { it.id == ID_MISSED && it.tag?.startsWith(TAG_PREFIX) == true }
            .mapNotNull { it.notification.extras.getString(EXTRA)?.let(::decode)?.key }

    // Telling the user

    /** Alarms are set and nothing would ring them: the user is told once, until they could ring again. */
    private suspend fun warn() {
        val denied = host.ready().takeIf { it.state == AlarmReadiness.State.DENIED }
        if (denied == null || !host.any) return kept.edit().putBoolean(TOLD, false).apply()
        val screen = shell.shownScreen?.takeIf { it.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED) } ?: return
        if (kept.getBoolean(TOLD, false)) return
        kept.edit().putBoolean(TOLD, true).apply()
        screen.exitFullscreen()
        AlertDialog.Builder(screen)
            .setTitle(HostText.get(screen, R.string.alarms_silent_title))
            .setMessage(HostText.get(screen, R.string.alarms_silent, HostText.appName(screen)))
            .setNegativeButton(HostText.get(screen, R.string.not_now), null)
            .setPositiveButton(HostText.get(screen, R.string.settings)) { _, _ -> openSettings(screen, exact = "exact-alarms-off" in denied.reasons) }
            .show()
    }

    private fun openSettings(screen: ShellActivity, exact: Boolean) {
        val intent =
            when {
                exact && Build.VERSION.SDK_INT >= 31 -> Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.fromParts("package", app.packageName, null))
                // The app's notifications are on: it is the alarms' own switch.
                manager.areNotificationsEnabled() ->
                    Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, app.packageName).putExtra(Settings.EXTRA_CHANNEL_ID, RINGING)
                else -> Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, app.packageName)
            }
        try {
            screen.startActivity(intent)
        } catch (error: ActivityNotFoundException) {
            Log.w(TAG, "the device has no such settings", error)
        }
    }

    companion object {
        private const val TAG = "HatchAlarms"
        private const val RINGING = "alarms"
        private const val MISSED = "alarms-missed"
        private const val ID_MISSED = 2

        /** Without a tag, as a service shows them: nothing else of the app's may use these ids without one. */
        private val NOTICES = listOf(1_000, 1_001)
        const val NO_NOTICE = 999
        private const val EXTRA = "dev.hatch.client.alarm"
        private const val TAG_PREFIX = "alarm/"
        private const val ASKED = "asked-for-notifications"
        private const val TOLD = "told-they-are-silent"
        /** What rings, in [Context.getNoBackupFilesDir]. */
        const val RINGING_FILE = "ringing.json"
        private const val CHECK_MILLIS = 1_000L

        /** With nothing left to ring. */
        private const val RETRY_MILLIS = 30_000L
        private const val LEEWAY = 60_000L

        /** The sensitive capabilities this device offers Apps. */
        fun offered(context: Context): Set<String> =
            setOfNotNull(
                AlarmHost.CAPABILITY.takeIf {
                    context.getSystemService(AlarmManager::class.java) != null && context.getSystemService(NotificationManager::class.java) != null
                }
            )

        /** Tells one alarm from every other on the device: extras do not tell two pending intents apart. */
        fun tag(key: AlarmKey) = "$TAG_PREFIX${InstanceKeys.of(key.account.origin)}/${AppStorage.accountKey(key.account.user)}/${key.appId}/${key.id}"

        fun encode(shown: Shown): String =
            Json.stringify(
                mapOf(
                    "origin" to shown.key.account.origin,
                    "user" to shown.key.account.user,
                    "app" to shown.alarm.appId,
                    "appName" to shown.alarm.appName,
                    "slug" to shown.alarm.slug,
                    "record" to shown.alarm.record.json(),
                    "at" to shown.at,
                )
            )

        fun decode(text: String): Shown? =
            runCatching {
                val map = Json.parse(text) as Map<*, *>
                val app = (map["app"] as String).also { check(AppScope.isAppId(it)) }
                val record = AlarmRecord.from(map["record"])!!
                Shown(
                    AlarmKey(DeviceAccount(map["origin"] as String, map["user"] as String), app, record.alarm.id),
                    KeptAlarm(app, map["appName"] as String, map["slug"] as String, record),
                    (map["at"] as Number).toLong(),
                )
            }.getOrNull()

        /** The App's page on its instance. */
        fun path(shown: Shown): String? = GlanceHost.appPath(shown.alarm.appId, shown.alarm.slug, null)
    }
}

/**
 * An alarm is due, or the user stops it; and, from the system, what
 * makes every alarm to be set again: it forgets them as it restarts, and
 * "07:00" is another moment in another zone.
 */
class AlarmReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val shell = (context.applicationContext as HatchApplication).shell
        val pending = goAsync()
        // Keeps the device awake, and the process running, until it rings.
        shell.scope.launch {
            try {
                handle(shell.alarms, intent)
            } finally {
                pending.finish()
            }
        }
    }

    private suspend fun handle(alarms: Alarms, intent: Intent) {
        when (intent.action) {
            DUE -> key(intent)?.let { alarms.host.fired(it) }
            STOPPED -> key(intent)?.let(alarms::stop)
            Intent.ACTION_BOOT_COMPLETED,
            Intent.ACTION_MY_PACKAGE_REPLACED,
            Intent.ACTION_TIME_CHANGED,
            Intent.ACTION_TIMEZONE_CHANGED,
            AlarmManager.ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED -> alarms.host.settle()
        }
    }

    private fun key(intent: Intent): AlarmKey? {
        val account = DeviceAccount(intent.getStringExtra(ORIGIN) ?: return null, intent.getStringExtra(USER) ?: return null)
        return AlarmKey(account, intent.getStringExtra(APP) ?: return null, intent.getStringExtra(ID) ?: return null)
    }

    companion object {
        private const val DUE = "dev.hatch.client.ALARM_DUE"
        const val STOPPED = "dev.hatch.client.ALARM_STOPPED"
        private const val ORIGIN = "origin"
        private const val USER = "user"
        private const val APP = "app"
        private const val ID = "id"

        fun due(context: Context, key: AlarmKey): PendingIntent = over(context, key, DUE)

        fun over(context: Context, key: AlarmKey, action: String): PendingIntent {
            val intent =
                Intent(context, AlarmReceiver::class.java)
                    .setAction(action)
                    .setData(Uri.fromParts("alarm", Alarms.tag(key), null))
                    // Not behind what the system does in the background.
                    .addFlags(Intent.FLAG_RECEIVER_FOREGROUND)
                    .putExtra(ORIGIN, key.account.origin)
                    .putExtra(USER, key.account.user)
                    .putExtra(APP, key.appId)
                    .putExtra(ID, key.id)
            return PendingIntent.getBroadcast(context, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        }
    }
}
