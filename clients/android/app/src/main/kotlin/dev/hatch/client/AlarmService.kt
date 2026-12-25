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
 * its sound alone. It shows the notification of one of those that ring as
 * its own, and takes another's as that one stops. Android lets it start in
 * the background for an exact alarm, and gives an app that may set those the
 * type `systemExempted`.
 */
class AlarmService : Service() {
    private val scope = MainScope()
    private val alarms by lazy { (application as HatchApplication).shell.alarms }
    private var watching: Job? = null
    private var last = 0

    /** The id of the notification that is the service's own. */
    private var shown: Int? = null

    override fun onBind(intent: Intent?): IBinder? = null

    /** Also after the system ended the process, with no [intent]. */
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        last = startId
        // Each start owes the system a notification at once, also where all stopped meanwhile. It takes the
        // one shown before away, unless that is shown again.
        val one = held(alarms.ringing.value)
        show(one?.notice ?: Alarms.NO_NOTICE, one)
        shown = one?.notice
        hold(alarms.ringing.value)
        if (watching == null) watching = scope.launch { alarms.ringing.collect(::hold) }
        return START_STICKY
    }

    private fun held(ringing: List<Alarms.Shown>) = ringing.find { it.notice == shown } ?: ringing.lastOrNull()

    private fun hold(ringing: List<Alarms.Shown>) {
        val one = held(ringing)
        if (one == null) {
            shown = null
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
            // Not if another alarm started it since.
            stopSelfResult(last)
            return
        }
        if (one.notice != shown) show(one.notice, one)
        shown = one.notice
        alarms.sound.start()
    }

    private fun show(id: Int, alarm: Alarms.Shown?) {
        try {
            ServiceCompat.startForeground(this, id, alarms.notification(alarm), ServiceInfo.FOREGROUND_SERVICE_TYPE_SYSTEM_EXEMPTED)
        } catch (error: IllegalStateException) {
            // The system started it anew and no longer lets it: it sounds as long as the process stays.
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
