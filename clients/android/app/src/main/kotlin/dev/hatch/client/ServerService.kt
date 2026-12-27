package dev.hatch.client

import android.app.Notification
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.content.res.Configuration
import android.os.IBinder
import android.util.Log
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import dev.hatch.shell.AppName
import dev.hatch.shell.DeviceHttpServed
import dev.hatch.shell.DeviceHttpState.Reason

/**
 * Runs in the foreground while an App has a server that goes on off screen,
 * also one that waits, so that the system leaves the process and its network
 * alone; its notification says which App, and ends it. Started only while
 * the user looks at the App, as Android asks.
 */
class ServerService : Service() {
    private val servers by lazy { (application as HatchApplication).shell.servers }

    /** It ends: another one starts for the next server. */
    private var leaving = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        running = this
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == STOP) servers.host.stopHeld()
        val held = servers.held
        if (held.isEmpty()) {
            leave()
            return START_NOT_STICKY
        }
        try {
            ServiceCompat.startForeground(this, ServiceNotice.SERVERS.id, notification(held), ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
        } catch (error: RuntimeException) {
            // The user left as it started, and the system lets it no more.
            Log.w(TAG, "a server cannot go on off screen", error)
            servers.host.stopHeld()
        }
        return START_NOT_STICKY
    }

    private fun leave() {
        leaving = true
        stopSelf()
    }

    /** What its servers are changed. */
    fun show() {
        val held = servers.held
        if (held.isEmpty()) return
        try {
            NotificationManagerCompat.from(this).notify(ServiceNotice.SERVERS.id, notification(held))
        } catch (error: SecurityException) {
            Log.w(TAG, "a server could not be shown", error)
        }
    }

    /** The device's language may be another. */
    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        show()
    }

    /** Hatch was swiped away, and its Apps go with its screen. Not with another one, such as that of an alarm that rings. */
    override fun onTaskRemoved(rootIntent: Intent?) {
        if (rootIntent?.component?.className == ShellActivity::class.java.name) servers.host.stopHeld()
    }

    override fun onDestroy() {
        if (running === this) running = null
        // One of [show] that the service never took for its own.
        if (running == null) NotificationManagerCompat.from(this).cancel(ServiceNotice.SERVERS.id)
        super.onDestroy()
    }

    private fun notification(held: List<DeviceHttpServed>): Notification {
        NotificationManagerCompat.from(this).createNotificationChannel(
            NotificationChannelCompat.Builder(CHANNEL, NotificationManagerCompat.IMPORTANCE_LOW).setName(HostText.get(this, R.string.servers)).setShowBadge(false).build()
        )
        val one = held.singleOrNull()
        val title =
            when {
                one == null -> HostText.count(this, R.plurals.servers_title, held.size)
                one.isReachable -> HostText.get(this, R.string.server_title, name(one))
                else -> HostText.get(this, R.string.server_waits_title, name(one))
            }
        val text = one?.let(::says) ?: held.joinToString("\n") { "${name(it)}: ${says(it)}" }
        val open = Intent(this, ShellActivity::class.java).setAction(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_server)
            .setContentTitle(title)
            .setContentText(one?.let { text } ?: held.joinToString { name(it) })
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setOngoing(true)
            .setSilent(true)
            .setShowWhen(false)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE))
            .addAction(
                0,
                HostText.get(this, R.string.server_stop),
                PendingIntent.getService(this, 0, Intent(this, ServerService::class.java).setAction(STOP), PendingIntent.FLAG_IMMUTABLE),
            )
            .build()
    }

    private fun name(served: DeviceHttpServed) = AppName.plain(served.name).ifEmpty { HostText.get(this, R.string.this_app) }

    /** Where it is, or why nowhere. Never the link: its key is for whom the App gives it. */
    private fun says(served: DeviceHttpServed): String =
        served.state.addresses.firstOrNull()?.let { HostText.get(this, R.string.server_at, it.substringAfter("://")) }
            ?: when (served.state.reason) {
                Reason.NO_NETWORK -> HostText.get(this, R.string.server_no_network)
                Reason.NETWORK_CHANGED, Reason.NO_PORT -> HostText.get(this, R.string.server_unseen)
                else -> HostText.get(this, R.string.server_paused, HostText.appName(this))
            }

    companion object {
        private const val TAG = "HatchServers"
        private const val CHANNEL = "servers"
        private const val STOP = "stop"

        var running: ServerService? = null
            private set

        /** It runs while [needed]. [refused]: the system does not let it. */
        fun follow(context: Context, needed: Boolean, refused: () -> Unit) {
            val running = running?.takeUnless { it.leaving }
            when {
                running != null && needed -> running.show()
                running != null -> running.leave()
                needed ->
                    try {
                        // The user looks at the App, so it need not owe the system the foreground at once.
                        context.startService(Intent(context, ServerService::class.java))
                    } catch (error: IllegalStateException) {
                        Log.w(TAG, "a server cannot go on off screen", error)
                        refused()
                    }
            }
        }
    }
}
