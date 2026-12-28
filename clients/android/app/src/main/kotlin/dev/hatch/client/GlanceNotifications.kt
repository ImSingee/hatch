package dev.hatch.client

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.graphics.drawable.IconCompat
import dev.hatch.app.core.GlanceActionRequest
import dev.hatch.app.core.GlanceActionSource
import dev.hatch.app.core.glance.GlanceTheme
import dev.hatch.app.glance.GlanceBitmaps
import dev.hatch.shell.GlanceHost
import dev.hatch.shell.GlanceNotice
import dev.hatch.shell.GlanceNotification
import dev.hatch.shell.GlanceSurface
import dev.hatch.shell.GlanceTaps
import dev.hatch.shell.InstanceKeys
import java.io.IOException
import kotlin.math.roundToInt
import kotlinx.coroutines.launch

/** The theme a glance is drawn in: the user's, or the built-in light one. */
fun GlanceSurface?.theme(): GlanceTheme = if (this == null) GlanceTheme.LIGHT else GlanceTheme.of(colors, dark)

/**
 * Live Activities as ongoing notifications: Android 16 and later promote
 * them (the status bar's chip, the top of the lock screen) where the user
 * and the device allow it, with a progress style; earlier ones show a plain
 * ongoing notification with a progress bar.
 */
class GlanceNotifications(private val context: Context) {
    private val manager = NotificationManagerCompat.from(context)

    private fun prefix(origin: String) = "glance/${InstanceKeys.of(origin)}/"

    /** The activities of [origin] with a notification up. */
    fun shown(origin: String): Set<String> {
        val prefix = prefix(origin)
        return manager.activeNotifications.mapNotNull { it.tag }.filter { it.startsWith(prefix) }.map { it.removePrefix(prefix) }.toSet()
    }

    fun cancel(origin: String, activityId: String) = manager.cancel(prefix(origin) + activityId, ID)

    /** Shows or updates the activity. False when the app may not show notifications. */
    fun show(origin: String, notification: GlanceNotification, surface: GlanceSurface?, alert: Boolean): Boolean {
        if (!manager.areNotificationsEnabled()) return false
        val activity = notification.activity
        val notice = GlanceHost.document(activity.document)?.let { GlanceNotice.of(it, notification.appName) }
        val left = GlanceHost.endsAt(activity) - System.currentTimeMillis()
        // Nothing of it this app can draw, or over already.
        if (notice == null || left <= 0) {
            cancel(origin, activity.id)
            return true
        }
        manager.createNotificationChannel(
            NotificationChannelCompat.Builder(CHANNEL, NotificationManagerCompat.IMPORTANCE_DEFAULT)
                .setName(HostText.get(context, R.string.live_activities))
                .setShowBadge(false)
                .build()
        )
        val builder =
            NotificationCompat.Builder(context, CHANNEL)
                .setContentTitle(notice.title)
                .setContentText(notice.text)
                .setSubText(if (notification.stale) HostText.get(context, R.string.activity_stale, notification.appName) else notification.appName)
                .setSmallIcon(icon(notice))
                .setColor(surface.theme().argb(notice.color))
                .setCategory(NotificationCompat.CATEGORY_PROGRESS)
                .setWhen(activity.updatedAt)
                .setShowWhen(true)
                // It sounds when the activity starts, not for its changes, nor when it comes back after a restart.
                .setOnlyAlertOnce(true)
                .setSilent(!alert)
                .setOngoing(activity.active)
                .setRequestPromotedOngoing(activity.active)
                .setShortCriticalText(notice.short)
                // Gone when its time is up, also with the app closed.
                .setTimeoutAfter(left)
                .setDeleteIntent(GlanceNotificationReceiver.dismissed(context, origin, activity.id))
        GlanceHost.appPath(notification.appId, notification.slug, notice.route)?.let {
            builder.setContentIntent(GlanceOpenActivity.pending(context, origin, it, "activity/${activity.id}"))
        }
        val progress = notice.progress?.let { (it * SCALE).roundToInt() }
        when {
            // Drawn from Android 16 on only.
            progress != null && Build.VERSION.SDK_INT >= 36 ->
                builder.setStyle(
                    NotificationCompat.ProgressStyle()
                        .setProgressSegments(listOf(NotificationCompat.ProgressStyle.Segment(SCALE)))
                        .setProgress(progress)
                )
            progress != null -> builder.setProgress(SCALE, progress, false)
            else -> builder.setStyle(NotificationCompat.BigTextStyle().bigText(notice.text))
        }
        for (button in notice.buttons) {
            val request = GlanceActionRequest.of(notification.appId, button.action, GlanceActionSource.KIND_ACTIVITY, activity.id) ?: continue
            builder.addAction(
                NotificationCompat.Action.Builder(null, button.label, GlanceNotificationReceiver.tapped(context, origin, request))
                    // On the lock screen the device asks to unlock first.
                    .setAuthenticationRequired(true)
                    .build()
            )
        }
        return try {
            manager.notify(prefix(origin) + activity.id, ID, builder.build())
            true
        } catch (_: SecurityException) {
            false
        }
    }

    private fun icon(notice: GlanceNotice): IconCompat =
        notice.icon?.let { GlanceBitmaps.iconBitmap(it, GlanceTheme.WHITE, ICON_DP) }?.let(IconCompat::createWithBitmap)
            ?: IconCompat.createWithResource(context, R.drawable.ic_activity)

    private companion object {
        const val CHANNEL = "live-activities"
        const val ID = 1
        const val ICON_DP = 24
        const val SCALE = 1000
    }
}

/** A button of an activity's notification was tapped, or the notification swiped away. */
class GlanceNotificationReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val origin = intent.getStringExtra(ORIGIN) ?: return
        val activity = intent.getStringExtra(ACTIVITY) ?: return
        when (intent.action) {
            TAPPED -> {
                val request =
                    GlanceActionRequest.of(
                        intent.getStringExtra(APP) ?: return,
                        intent.getStringExtra(ACTION) ?: return,
                        GlanceActionSource.KIND_ACTIVITY,
                        activity,
                    ) ?: return
                // From Android 12 on the lock screen asked to unlock before it sent the tap; earlier ones do not ask.
                val asked = Build.VERSION.SDK_INT >= 31
                during(context) {
                    it.glances.host.loaded()
                    // Read before the wait: whose activity was tapped, not whose is shown after it.
                    val account = it.glances.host.account(origin, activity) ?: return@during
                    if (GlanceTaps.unlocked(asked) { Glances.locked(context) }) GlanceTapWorker.enqueue(context, origin, account, request)
                }
            }
            DISMISSED ->
                during(context) {
                    try {
                        it.glances.host.dismissed(origin, activity)
                    } catch (_: IOException) {
                        // Kept for as long as the process runs.
                    }
                }
        }
    }

    /** Keeps the broadcast, and with it the process, going until [work] is done. */
    private fun during(context: Context, work: suspend (Shell) -> Unit) {
        val shell = (context.applicationContext as HatchApplication).shell
        val pending = goAsync()
        shell.scope.launch {
            try {
                work(shell)
            } finally {
                pending.finish()
            }
        }
    }

    companion object {
        private const val TAPPED = "dev.hatch.client.GLANCE_TAPPED"
        private const val DISMISSED = "dev.hatch.client.GLANCE_DISMISSED"
        private const val ORIGIN = "origin"
        private const val ACTIVITY = "activity"
        private const val APP = "app"
        private const val ACTION = "action"

        fun tapped(context: Context, origin: String, request: GlanceActionRequest): PendingIntent =
            pending(context, TAPPED, origin, request.source.id, request.actionId) {
                putExtra(APP, request.appId)
                putExtra(ACTION, request.actionId)
            }

        fun dismissed(context: Context, origin: String, activityId: String): PendingIntent = pending(context, DISMISSED, origin, activityId, "")

        private fun pending(context: Context, action: String, origin: String, activity: String, part: String, extras: Intent.() -> Unit = {}): PendingIntent {
            val intent =
                Intent(context, GlanceNotificationReceiver::class.java)
                    .setAction(action)
                    // The extras do not tell two pending intents apart; the address does.
                    .setData(Uri.fromParts("glance", "${InstanceKeys.of(origin)}/$activity/$part", null))
                    .putExtra(ORIGIN, origin)
                    .putExtra(ACTIVITY, activity)
                    .apply(extras)
            return PendingIntent.getBroadcast(context, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        }
    }
}
