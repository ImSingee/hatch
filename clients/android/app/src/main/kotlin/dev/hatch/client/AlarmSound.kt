package dev.hatch.client

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.util.Log
import java.io.IOException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * What an alarm sounds and feels like: one sound for all that ring at once,
 * the user's own alarm sound, over and over. The app plays it itself: the
 * system has one player for the sounds of every notification, so another
 * notification would end an alarm's, and a call would keep it from
 * starting. On the main thread.
 */
class AlarmSound(private val context: Context, private val scope: CoroutineScope) {
    private val audio = context.getSystemService(AudioManager::class.java)
    private val vibrator: Vibrator? =
        if (Build.VERSION.SDK_INT >= 31) {
            context.getSystemService(VibratorManager::class.java)?.defaultVibrator
        } else {
            @Suppress("DEPRECATION")
            context.getSystemService(Vibrator::class.java)
        }

    /** Alarms sound with the ringer off, and have a volume of their own. */
    private val attributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()
    private var playing: Job? = null
    private var player: Player? = null

    fun start() {
        if (playing?.isActive == true) return
        playing = scope.launch { play() }
    }

    fun stop() {
        playing?.cancel()
        playing = null
        player?.end()
        player = null
        vibrator?.cancel()
    }

    private suspend fun play() {
        // Pauses what plays. An app that lets nobody else have the focus, or a call, does not keep an alarm quiet.
        // Its listener, one of its own, names the request: without, one that ends late would give up the next one's focus.
        val listener = object : AudioManager.OnAudioFocusChangeListener { override fun onAudioFocusChange(change: Int) {} }
        val focus =
            AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT).setAudioAttributes(attributes).setOnAudioFocusChangeListener(listener).build()
        val player = Player()
        this.player = player
        val mine = currentCoroutineContext().job
        try {
            vibrate()
            audio?.requestAudioFocus(focus)
            withContext(Dispatchers.IO) { player.open() }
            while (true) {
                if (player.broken) withContext(Dispatchers.IO) { player.openBuiltIn() }
                player.volume(volume())
                delay(CHECK_MILLIS)
            }
        } finally {
            player.close()
            // One stopped while its sound was still opening gets here late: the next may vibrate by then.
            if (playing === mine) vibrator?.cancel()
            audio?.abandonAudioFocusRequest(focus)
        }
    }

    /** The phone may be at the user's ear. */
    private fun volume() = if (audio == null || audio.mode == AudioManager.MODE_NORMAL) 1f else IN_CALL_VOLUME

    private fun vibrate() {
        val pattern = VibrationEffect.createWaveform(longArrayOf(0, 600, 600), 0)
        if (Build.VERSION.SDK_INT >= 33) {
            vibrator?.vibrate(pattern, VibrationAttributes.createForUsage(VibrationAttributes.USAGE_ALARM))
        } else {
            @Suppress("DEPRECATION")
            vibrator?.vibrate(pattern, attributes)
        }
    }

    /** One sound, repeated. [open] and [openBuiltIn] block, and cannot be interrupted: they start nothing after [end]. */
    private inner class Player {
        private var player: MediaPlayer? = null
        private val starting = Any()
        private var ended = false

        @Volatile
        var broken = false
            private set

        /** The sound the user chose for alarms; ours where they chose none, or it cannot be played. */
        fun open() {
            val chosen: Uri? = RingtoneManager.getActualDefaultRingtoneUri(context, RingtoneManager.TYPE_ALARM)
            if (chosen == null || !start { setDataSource(context, RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)) }) openBuiltIn()
        }

        fun openBuiltIn() {
            start { context.resources.openRawResourceFd(R.raw.alarm).use { setDataSource(it.fileDescriptor, it.startOffset, it.length) } }
        }

        private fun start(source: MediaPlayer.() -> Unit): Boolean {
            close()
            broken = false
            val next = MediaPlayer()
            player = next
            return try {
                next.setAudioAttributes(attributes)
                next.setOnErrorListener { _, what, extra ->
                    Log.w(TAG, "the alarm sound ended: $what, $extra")
                    broken = true
                    true
                }
                next.source()
                next.isLooping = true
                next.prepare()
                next.setVolume(volume(), volume())
                synchronized(starting) { if (!ended) next.start() }
                true
            } catch (error: IOException) {
                failed(error)
            } catch (error: RuntimeException) {
                // What a player says of a file it cannot read, and a provider of one that is gone.
                failed(error)
            }
        }

        private fun failed(error: Exception): Boolean {
            Log.w(TAG, "an alarm sound cannot be played", error)
            return false
        }

        fun end() = synchronized(starting) { ended = true }

        fun volume(value: Float) {
            player?.setVolume(value, value)
        }

        fun close() {
            player?.release()
            player = null
        }
    }

    private companion object {
        const val TAG = "HatchAlarms"

        /** As the system's own clock does it. */
        const val IN_CALL_VOLUME = 0.125f

        /** How soon it is quieter in a call, and loud again after. */
        const val CHECK_MILLIS = 1_000L
    }
}
