package dev.hatch.client

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.IBinder
import android.util.Log
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/**
 * Runs as long as an alarm rings, so that the system leaves the process and
 * its sound alone. The notification of what rings is its own. Android lets it start in
 * the background for an exact alarm, and gives an app that may set those the
 * type `systemExempted`.
 */
class AlarmService : Service() {
    private val scope = MainScope()
    private val alarms by lazy { (application as HatchApplication).shell.alarms }
    private var watching: Job? = null
    private var last = 0

    /** The id of the notification it shows as its own. */
    private var shown: Int? = null

    override fun onBind(intent: Intent?): IBinder? = null

    /** Also after the system ended the process, with no [intent]. */
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        last = startId
        // Each start owes the system a notification at once, also where all stopped meanwhile.
        show(alarms.ringing.value.lastOrNull())
        hold(alarms.ringing.value)
        if (watching == null) watching = scope.launch { alarms.ringing.collect(::hold) }
        return START_STICKY
    }

    private fun hold(ringing: List<Alarms.Shown>) {
        val newest = ringing.lastOrNull()
        if (newest == null) {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
            // Not if another alarm started it since.
            stopSelfResult(last)
            return
        }
        // Takes the one before away; [Alarms] itself changes what one says.
        if (shown != alarms.notice) show(newest)
        // Started anew by the system, before [Alarms] saw whether it may still ring: it starts this again then.
        if (alarms.sounding) alarms.sound.start()
    }

    private fun show(alarm: Alarms.Shown?) {
        val id = if (alarm == null) ServiceNotice.ALARM_OVER.id else alarms.notice
        shown = id
        try {
            ServiceCompat.startForeground(this, id, alarms.notification(alarm), ServiceInfo.FOREGROUND_SERVICE_TYPE_SYSTEM_EXEMPTED)
        } catch (error: RuntimeException) {
            // The system started it anew and no longer lets it, or took the exact alarms away, which its type is for:
            // it sounds as long as the process stays, which would end here at each start.
            Log.w(TAG, "an alarm rings without its service", error)
        }
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    companion object {
        private const val TAG = "HatchAlarms"

        /** False where the system does not let it start now. */
        fun start(context: Context): Boolean =
            try {
                ContextCompat.startForegroundService(context, Intent(context, AlarmService::class.java))
                true
            } catch (error: IllegalStateException) {
                Log.w(TAG, "an alarm rings without its service", error)
                false
            }
    }
}
