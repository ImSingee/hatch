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
import android.media.AudioAttributes
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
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
import dev.hatch.shell.GlanceHost
import dev.hatch.shell.InstanceAppSource
import dev.hatch.shell.InstanceKeys
import dev.hatch.shell.InstanceOrigin
import dev.hatch.shell.KeptAlarm
import dev.hatch.shell.NativeStanding
import java.io.File
import java.util.Date
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * The Apps' alarms on this device (`docs/alarms.md`, "Android"): set with
 * `AlarmManager.setAlarmClock`, rung by a notification that repeats the
 * device's alarm sound until it is stopped, with [AlarmActivity] over the
 * lock screen. The system plays the sound, so no process of ours has to
 * stay. Also what the device's user lets the Apps use ([standing]), which
 * alarms are the first of. On the main thread, but for [consented] and
 * [calls]' handler.
 */
class Alarms(private val app: HatchApplication, private val shell: Shell) : AlarmSystem {
    /** An alarm that rings, or was missed, as its notification keeps it. */
    data class Shown(val key: AlarmKey, val alarm: KeptAlarm, val at: Long)

    private val apps = File(app.filesDir, "apps")
    private val manager = NotificationManagerCompat.from(app)
    private val notifications = app.getSystemService(NotificationManager::class.java)
    private val clock = app.getSystemService(AlarmManager::class.java)
    private val kept = app.getSharedPreferences("alarms", Context.MODE_PRIVATE)
    private val stores = ConcurrentHashMap<DeviceAccount, NativeConsentStore>()

    /** Those that ring; a process started since finds them in their notifications. */
    private val mutableRinging = MutableStateFlow(up(RINGING))
    val ringing: StateFlow<List<Shown>> = mutableRinging.asStateFlow()

    val host: AlarmHost =
        AlarmHost(
            AlarmFiles(apps),
            shell.scope,
            shell.instances::session,
            ::consented,
            this,
            failed = { Log.e(TAG, "what the device keeps of the alarms is not up to date", it) },
            anyChanged = { shell.glances.schedule() },
        )

    val standing: NativeStanding =
        NativeStanding(
            ::consents,
            shell.instances::session,
            { origin, token, appId -> InstanceAppSource(origin, token, shell.transport, shell.network).describe(appId) },
            { account ->
                host.loaded()
                host.apps(account)
            },
            { account, appId, capability -> if (capability == AlarmHost.CAPABILITY) host.withdrawn(account, appId) },
            { account, described -> host.renamed(account, described.appId, described.name, described.slug) },
            shell::sessionRefused,
            setOf(AlarmHost.CAPABILITY),
            failed = { Log.i(TAG, "whether the Apps may still ring was not read: $it") },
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
        val channel = manager.getNotificationChannelCompat(RINGING)
        val importance = channel?.importance ?: NotificationManagerCompat.IMPORTANCE_NONE
        val denied =
            listOfNotNull(
                // Below this a channel makes no sound.
                "notifications-off".takeIf { !manager.areNotificationsEnabled() || importance < NotificationManagerCompat.IMPORTANCE_DEFAULT },
                "exact-alarms-off".takeIf { !mayBeExact() },
            )
        if (denied.isNotEmpty()) {
            val unasked = mayAsk && denied == listOf("notifications-off") && !kept.getBoolean(ASKED, false) && !shell.glances.askedForNotifications
            return if (unasked) AlarmReadiness(AlarmReadiness.State.UNASKED) else AlarmReadiness(AlarmReadiness.State.DENIED, denied)
        }
        val limited =
            listOfNotNull(
                "no-full-screen".takeIf {
                    importance < NotificationManagerCompat.IMPORTANCE_HIGH ||
                        (Build.VERSION.SDK_INT >= 34 && notifications?.canUseFullScreenIntent() == false)
                },
                "no-sound".takeIf { channel?.sound == null || app.getSystemService(AudioManager::class.java)?.getStreamVolume(AudioManager.STREAM_ALARM) == 0 },
                "do-not-disturb".takeIf { notifications?.currentInterruptionFilter == NotificationManager.INTERRUPTION_FILTER_NONE },
            )
        return AlarmReadiness(if (limited.isEmpty()) AlarmReadiness.State.READY else AlarmReadiness.State.LIMITED, limited)
    }

    private fun channels() {
        manager.createNotificationChannel(
            NotificationChannelCompat.Builder(RINGING, NotificationManagerCompat.IMPORTANCE_HIGH)
                .setName(app.getString(R.string.alarms))
                .setSound(
                    // The sound the user chose for alarms.
                    Settings.System.DEFAULT_ALARM_ALERT_URI,
                    AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build(),
                )
                .setVibrationEnabled(true)
                .setVibrationPattern(longArrayOf(0, 600, 600))
                .setShowBadge(false)
                .build()
        )
        manager.createNotificationChannel(
            NotificationChannelCompat.Builder(MISSED, NotificationManagerCompat.IMPORTANCE_LOW).setName(app.getString(R.string.alarms_missed)).build()
        )
    }

    override fun ring(key: AlarmKey, alarm: KeptAlarm) {
        channels()
        val shown = Shown(key, alarm, System.currentTimeMillis())
        val screen = PendingIntent.getActivity(app, 0, AlarmActivity.intent(app), PendingIntent.FLAG_IMMUTABLE)
        val builder =
            builder(RINGING, shown)
                .setContentTitle(alarm.record.alarm.title)
                .setContentText(from(shown))
                .setCategory(NotificationCompat.CATEGORY_ALARM)
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setOngoing(true)
                .setTimeoutAfter(AlarmRecord.LATE_MILLIS)
                .setContentIntent(screen)
                .setFullScreenIntent(screen, true)
                .setDeleteIntent(AlarmReceiver.gone(app, shown))
                .addAction(0, app.getString(R.string.alarm_stop), AlarmReceiver.over(app, key, AlarmReceiver.STOPPED))
        AlarmOpenActivity.pending(app, shown)?.let { builder.addAction(0, app.getString(R.string.alarm_open), it) }
        val notification = builder.build()
        // The sound repeats until the notification goes.
        notification.flags = notification.flags or Notification.FLAG_INSISTENT
        // Late rather than twice: the one that said it was missed goes.
        manager.cancel(tag(key), ID_MISSED)
        if (notify(key, ID_RINGING, notification)) mutableRinging.value = ringing.value.filterNot { it.key == key } + shown
    }

    override fun missed(key: AlarmKey, alarm: KeptAlarm, at: Long) {
        channels()
        val shown = Shown(key, alarm, at)
        val builder =
            builder(MISSED, shown)
                .setContentTitle(app.getString(R.string.alarm_missed, alarm.record.alarm.title))
                .setContentText("${from(shown)} · ${DateFormat.getTimeFormat(app).format(Date(at))}")
                .setCategory(NotificationCompat.CATEGORY_REMINDER)
                .setWhen(at)
                .setShowWhen(true)
                .setSilent(true)
                .setAutoCancel(true)
        AlarmOpenActivity.pending(app, shown)?.let(builder::setContentIntent)
        notify(key, ID_MISSED, builder.build())
    }

    private fun builder(channel: String, shown: Shown) =
        NotificationCompat.Builder(app, channel)
            .setSmallIcon(R.drawable.ic_alarm)
            // The ring screen shows the same over the lock.
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .addExtras(Bundle().apply { putString(EXTRA, encode(shown)) })

    private fun notify(key: AlarmKey, id: Int, notification: Notification): Boolean =
        try {
            manager.notify(tag(key), id, notification)
            manager.areNotificationsEnabled()
        } catch (error: SecurityException) {
            Log.w(TAG, "an alarm could not be shown", error)
            false
        }

    /** What says whose alarm it is: the App, and its instance where there are several. */
    fun from(shown: Shown): String =
        if (shell.instances.origins.size > 1) "${shown.alarm.appName} · ${InstanceOrigin.displayName(shown.key.account.origin)}" else shown.alarm.appName

    override fun shown(): Set<AlarmKey> = (ringing.value + up(RINGING) + up(MISSED)).map { it.key }.toSet()

    override fun silence(key: AlarmKey) {
        manager.cancel(tag(key), ID_RINGING)
        manager.cancel(tag(key), ID_MISSED)
        mutableRinging.value = ringing.value.filterNot { it.key == key }
    }

    /** The system took the notification of [shown] away: the user did, or its time was up. This process may have started for it. */
    fun gone(shown: Shown) {
        mutableRinging.value = ringing.value.filterNot { it.key == shown.key }
        if (System.currentTimeMillis() - shown.at >= AlarmRecord.LATE_MILLIS - TIMEOUT_SLACK) missed(shown.key, shown.alarm, shown.at)
    }

    private fun up(channel: String): List<Shown> {
        val id = if (channel == RINGING) ID_RINGING else ID_MISSED
        return manager.activeNotifications.filter { it.id == id && it.tag?.startsWith(TAG_PREFIX) == true }
            .mapNotNull { it.notification.extras.getString(EXTRA)?.let(::decode) }
    }

    // Telling the user

    /** Alarms are set and nothing would ring them: the user is told once, until they could ring again. */
    private suspend fun warn() {
        val denied = host.ready().takeIf { it.state == AlarmReadiness.State.DENIED }
        if (denied == null || !host.any) return kept.edit().putBoolean(TOLD, false).apply()
        val screen = shell.shownScreen?.takeIf { it.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED) } ?: return
        if (kept.getBoolean(TOLD, false)) return
        kept.edit().putBoolean(TOLD, true).apply()
        AlertDialog.Builder(screen)
            .setTitle(HostText.get(screen, R.string.alarms_silent_title))
            .setMessage(HostText.get(screen, R.string.alarms_silent))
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
        private const val ID_RINGING = 1
        private const val ID_MISSED = 2
        private const val EXTRA = "dev.hatch.client.alarm"
        private const val TAG_PREFIX = "alarm/"
        private const val ASKED = "asked-for-notifications"
        private const val TOLD = "told-they-are-silent"

        /** The system's timer and ours are not the same. */
        private const val TIMEOUT_SLACK = 5_000L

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
        fun path(shown: Shown): String? = GlanceHost.appPath(shown.alarm.slug, null)
    }
}

/**
 * An alarm is due, or its notification went; and, from the system, what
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
            STOPPED -> key(intent)?.let(alarms::silence)
            GONE -> intent.getStringExtra(SHOWN)?.let(Alarms::decode)?.let(alarms::gone)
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
        private const val GONE = "dev.hatch.client.ALARM_GONE"
        private const val SHOWN = "shown"
        private const val ORIGIN = "origin"
        private const val USER = "user"
        private const val APP = "app"
        private const val ID = "id"

        fun due(context: Context, key: AlarmKey): PendingIntent = over(context, key, DUE)

        fun gone(context: Context, shown: Alarms.Shown): PendingIntent = over(context, shown.key, GONE) { putExtra(SHOWN, Alarms.encode(shown)) }

        fun over(context: Context, key: AlarmKey, action: String, more: Intent.() -> Unit = {}): PendingIntent {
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
                    .apply(more)
            return PendingIntent.getBroadcast(context, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        }
    }
}
