package dev.hatch.client

import android.app.AlertDialog
import android.app.PendingIntent
import android.content.Context
import android.text.format.DateUtils
import androidx.activity.ComponentActivity
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import dev.hatch.app.core.AppStorage
import dev.hatch.shell.ActionEnd
import dev.hatch.shell.ActionEnds
import dev.hatch.shell.InstanceKeys
import java.util.UUID
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch

/**
 * What came of an action whose card the user left: a notification, or where
 * the app may show none, a dialog the next time one of its screens is in
 * front ([showKept]). The permission is not asked for this alone. No toast:
 * Android shows none either without the permission, and cuts long ones.
 */
class ActionNotices(private val context: Context) {
    private val manager = NotificationManagerCompat.from(context)

    private fun prefix(origin: String) = "action/${InstanceKeys.of(origin)}/"

    private fun prefix(origin: String, user: String) = "${prefix(origin)}${AppStorage.accountKey(user)}/"

    /** False when the app may not show notifications, or not these. */
    fun show(end: ActionEnd): Boolean {
        manager.createNotificationChannel(
            NotificationChannelCompat.Builder(CHANNEL, NotificationManagerCompat.IMPORTANCE_DEFAULT).setName(HostText.get(context, R.string.actions)).build()
        )
        if (!manager.areNotificationsEnabled() || manager.getNotificationChannelCompat(CHANNEL)?.importance == NotificationManagerCompat.IMPORTANCE_NONE) return false
        val notification =
            NotificationCompat.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_activity)
                .setContentTitle(end.name.ifEmpty { HostText.appName(context) })
                .setContentText(end.text)
                .setStyle(NotificationCompat.BigTextStyle().bigText(end.text))
                .setWhen(end.at)
                .setShowWhen(true)
                .setAutoCancel(true)
                // Hatch as it was.
                .setContentIntent(
                    context.packageManager.getLaunchIntentForPackage(context.packageName)?.let { PendingIntent.getActivity(context, 0, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT) }
                )
                .build()
        return try {
            manager.notify((end.user?.let { prefix(end.origin, it) } ?: prefix(end.origin)) + UUID.randomUUID(), ID, notification)
            true
        } catch (_: SecurityException) {
            false
        }
    }

    /** Those of every account on [origin] but [except] go. */
    fun signedOut(origin: String, except: String?) {
        val kept = except?.let { prefix(origin, it) }
        for (tag in manager.activeNotifications.mapNotNull { it.tag }) if (tag.startsWith(prefix(origin)) && (kept == null || !tag.startsWith(kept))) manager.cancel(tag, ID)
    }

    companion object {
        private const val CHANNEL = "actions"
        private const val ID = 1

        /** While [activity] is in front, shows the kept [ends] one after the other, each until the user closes it; [clear] makes room for one. */
        fun showKept(activity: ComponentActivity, ends: ActionEnds, clear: () -> Unit = {}) {
            activity.lifecycleScope.launch {
                activity.repeatOnLifecycle(Lifecycle.State.RESUMED) {
                    ends.kept.map { it.firstOrNull() }.distinctUntilChanged().collectLatest { end ->
                        if (end == null) return@collectLatest
                        clear()
                        val time = DateUtils.formatDateTime(activity, end.at, DateUtils.FORMAT_SHOW_TIME or if (DateUtils.isToday(end.at)) 0 else DateUtils.FORMAT_SHOW_DATE)
                        val dialog =
                            AlertDialog.Builder(activity)
                                .setTitle(end.name.ifEmpty { HostText.appName(activity) })
                                .setMessage("${end.text}\n\n$time")
                                .setPositiveButton(HostText.get(activity, R.string.ok), null)
                                .create()
                        dialog.setCanceledOnTouchOutside(false)
                        // The user's own way out, not the end of this screen.
                        dialog.setOnDismissListener { activity.lifecycleScope.launch { ends.seen(end) } }
                        try {
                            dialog.show()
                            awaitCancellation()
                        } finally {
                            dialog.setOnDismissListener(null)
                            dialog.dismiss()
                        }
                    }
                }
            }
        }
    }
}
