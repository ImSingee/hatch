package dev.hatch.client

import android.app.Notification
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.BitmapFactory
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import androidx.annotation.OptIn
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.SimpleBasePlayer
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSourceBitmapLoader
import androidx.media3.session.CacheBitmapLoader
import androidx.media3.session.CommandButton
import androidx.media3.session.DefaultMediaNotificationProvider
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import dev.hatch.app.core.MediaPlayback.Status
import dev.hatch.shell.MediaCommand
import dev.hatch.shell.MediaControls
import dev.hatch.shell.MediaShown

/**
 * The notification, the lock screen, the headphones and the car: a session
 * of the system's, over a player that is only a picture of the queue. What
 * the user does there goes to the queue, as what the App asks does.
 */
@OptIn(UnstableApi::class)
class SystemMediaControls(private val context: Context) : MediaControls {
    override var command: (MediaCommand) -> Unit = {}
    private val main = Handler(Looper.getMainLooper())
    private val notifications = NotificationManagerCompat.from(context)
    private var shown: MediaShown? = null
    private var player: Shown? = null

    /** There while something is left to play or resume. */
    var session: MediaSession? = null
        private set

    /** Keeps the process while something plays; not there yet while [starting]. */
    var service: MediaService? = null
        private set

    private var starting = false

    /** The service was asked for its place in the foreground: the app ends if it stops before it had it. */
    private var owes = false

    /** Whether it had to take that place by itself, and may still have it for nothing. */
    private var took = false

    /** Play was pressed, and waits for that place. */
    private var pressed = false

    /** Something plays, or is about to. */
    val sounds: Boolean
        get() = shown?.status?.sounds == true

    init {
        // Of a process that ended without a word: nothing answers its buttons.
        notifications.cancel(NOTIFICATION)
    }

    override fun show(shown: MediaShown?) {
        val before = this.shown
        this.shown = shown
        // Another App's queue may take this one's place at once.
        if (shown == null) {
            pressed = false
            main.post { if (this.shown == null) end() }
            return
        }
        val player = player ?: Shown().also { player = it }
        player.show(shown)
        val buttons = if (shown.queue) emptyList() else skips()
        val session = session ?: makeSession(player).also { session = it }
        if (session.mediaButtonPreferences.size != buttons.size) session.setMediaButtonPreferences(buttons)
        if (shown.status.sounds && service == null && !starting) start()
        if (!shown.status.sounds) leave()
        if (service == null && !starting && (before?.title != shown.title || before.artist != shown.artist || before.artwork !== shown.artwork)) retell(session, player)
    }

    /**
     * The next item of a paused queue, without the service through which
     * Media3 keeps the notification: that one stays, with other words. None
     * comes back that the user swiped away.
     */
    private fun retell(session: MediaSession, player: Shown) {
        val metadata = player.mediaMetadata
        val picture = session.bitmapLoader.loadBitmapFromMetadata(metadata)
        fun tell() {
            // The service, or another item, came meanwhile.
            if (service != null || starting || this.session !== session || player.mediaMetadata != metadata) return
            val old = notifications.activeNotifications.find { it.id == NOTIFICATION }?.notification ?: return
            notifications.notify(
                NOTIFICATION,
                Notification.Builder.recoverBuilder(context, old)
                    .setContentTitle(metadata.title)
                    .setContentText(metadata.artist)
                    .setLargeIcon(picture?.let { runCatching { Futures.getDone(it) }.getOrNull() })
                    .setOnlyAlertOnce(true)
                    .build(),
            )
        }
        if (picture == null) tell() else picture.addListener(::tell, main::post)
    }

    /** It did not come to it: the next app may have the sound for good, the item failed, or another queue took its place. */
    private fun leave() {
        if (!took) return
        took = false
        main.post { service?.triggerNotificationUpdate() }
    }

    private fun makeSession(player: Player): MediaSession {
        val builder =
            MediaSession.Builder(context, player)
                // An App may give any picture.
                .setBitmapLoader(CacheBitmapLoader(DataSourceBitmapLoader.Builder(context).setMaximumOutputDimension(ARTWORK_SIDE).build()))
        // Hatch as it was: it opens no App.
        context.packageManager.getLaunchIntentForPackage(context.packageName)?.let {
            builder.setSessionActivity(PendingIntent.getActivity(context, 0, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
        }
        return builder.build()
    }

    private fun skips(): List<CommandButton> =
        listOf(
            CommandButton.Builder(CommandButton.ICON_SKIP_BACK_15)
                .setPlayerCommand(Player.COMMAND_SEEK_BACK)
                .setDisplayName(HostText.get(context, R.string.media_back))
                .setSlots(CommandButton.SLOT_BACK)
                .build(),
            CommandButton.Builder(CommandButton.ICON_SKIP_FORWARD_15)
                .setPlayerCommand(Player.COMMAND_SEEK_FORWARD)
                .setDisplayName(HostText.get(context, R.string.media_forward))
                .setSlots(CommandButton.SLOT_FORWARD)
                .build(),
        )

    private fun end() {
        pressed = false
        if (!owes) service?.stopSelf()
        session?.release()
        session = null
        player = null
        notifications.cancel(NOTIFICATION)
    }

    // The service

    /** The App is in front when it starts to play, so the service may start; what comes later has to take the foreground [atOnce]. */
    private fun start(atOnce: Boolean = false) {
        val intent = Intent(context, MediaService::class.java)
        starting = service == null
        try {
            if (atOnce || !startsQuietly(intent)) {
                ContextCompat.startForegroundService(context, intent.putExtra(MediaService.AT_ONCE, true))
                owes = true
            }
        } catch (error: IllegalStateException) {
            Log.w(TAG, "the system does not let it play now", error)
            starting = false
            refused()
        }
    }

    private fun startsQuietly(intent: Intent) =
        try {
            context.startService(intent)
            true
        } catch (_: IllegalStateException) {
            false
        }

    /**
     * Play in the controls. After a long pause the service is not in the
     * foreground, or gone, and Android 15 and later give the sound only to
     * an app that is in front or has such a service: that comes first.
     * Media3 does not tell: for it a service that played once is held for good.
     */
    private fun press() {
        if (service?.let { Build.VERSION.SDK_INT < 29 || it.foregroundServiceType != ServiceInfo.FOREGROUND_SERVICE_TYPE_NONE } == true) return command(MediaCommand.Play)
        pressed = true
        if (!owes) start(atOnce = true)
    }

    /** What would play without the service stops at some moment, unsaid: it is paused at once. */
    fun refused() {
        pressed = false
        command(MediaCommand.Pause)
    }

    fun started(service: MediaService) {
        this.service = service
        starting = false
        session?.let(service::addSession)
    }

    /** The service has the place in the foreground it was asked for, or was refused it. */
    fun placed() {
        owes = false
        took = true
        val plays = pressed
        pressed = false
        if (plays) command(MediaCommand.Play)
        if (!sounds) leave()
    }

    /**
     * The session goes on without [service], and to the next one: what listens for the old one would stop that.
     * A queue that began to play while it ended found it still there, and gets the next one now.
     */
    fun ended(service: MediaService) {
        if (this.service === service) this.service = null
        session?.let { if (service.isSessionAdded(it)) service.removeSession(it) }
        if (sounds && this.service == null && !starting && !owes) start()
    }

    /** What the service shows for a moment, where it owes a notification at once: the one that is there, or one that stands for it. */
    fun placeholder(): Notification =
        notifications.activeNotifications.find { it.id == NOTIFICATION }?.notification ?: NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_media)
            .setContentTitle(shown?.title)
            .setSilent(true)
            .build()
            .also {
                notifications.createNotificationChannel(
                    NotificationChannelCompat.Builder(CHANNEL, NotificationManagerCompat.IMPORTANCE_LOW).setName(context.getString(R.string.media)).setShowBadge(false).build()
                )
            }

    private val Status.sounds
        get() = this == Status.PLAYING || this == Status.LOADING

    /** The queue as the system's player: one item, whichever of the queue it is at. */
    private inner class Shown : SimpleBasePlayer(Looper.getMainLooper()) {
        private lateinit var shown: MediaShown

        /** When [shown] was so. */
        private var at = 0L
        private var artwork: ByteArray? = null
        private var picture: ByteArray? = null

        fun show(shown: MediaShown) {
            this.shown = shown
            at = SystemClock.elapsedRealtime()
            if (artwork !== shown.artwork) {
                artwork = shown.artwork
                picture = shown.artwork?.takeIf(::isSmallEnough)
            }
            invalidateState()
        }

        override fun getState(): State {
            val seconds = shown.seconds + if (shown.status == Status.PLAYING) (SystemClock.elapsedRealtime() - at) / 1000.0 * shown.rate else 0.0
            val commands =
                Player.Commands.Builder()
                    .addAll(Player.COMMAND_PLAY_PAUSE, Player.COMMAND_GET_CURRENT_MEDIA_ITEM, Player.COMMAND_GET_TIMELINE, Player.COMMAND_GET_METADATA)
                    .addIf(Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM, shown.duration != null)
                    .addIf(Player.COMMAND_SEEK_TO_PREVIOUS, shown.queue)
                    .addIf(Player.COMMAND_SEEK_TO_NEXT, shown.queue && shown.hasNext)
                    .addIf(Player.COMMAND_SEEK_BACK, !shown.queue)
                    .addIf(Player.COMMAND_SEEK_FORWARD, !shown.queue)
                    .build()
            // Without an artist the system writes "null" below the title.
            val metadata = MediaMetadata.Builder().setTitle(shown.title).setArtist(shown.artist ?: "").setAlbumTitle(shown.album)
            picture?.let { metadata.setArtworkData(it, MediaMetadata.PICTURE_TYPE_FRONT_COVER) }
            val item =
                MediaItemData.Builder(shown.itemId)
                    .setMediaItem(MediaItem.Builder().setMediaId(shown.itemId).setMediaMetadata(metadata.build()).build())
                    .setIsSeekable(shown.duration != null)
                    .setDurationUs(shown.duration?.let { (it * 1_000_000).toLong() } ?: C.TIME_UNSET)
                    .build()
            return State.Builder()
                .setAvailableCommands(commands)
                .setPlaylist(listOf(item))
                .setPlayWhenReady(shown.status.sounds, Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST)
                // What ended or failed can be played again, which an ended player's controls would not say.
                .setPlaybackState(if (shown.status == Status.LOADING) Player.STATE_BUFFERING else Player.STATE_READY)
                .setPlaybackParameters(PlaybackParameters(shown.rate.toFloat()))
                .setContentPositionMs((seconds.coerceAtMost(shown.duration ?: Double.MAX_VALUE) * 1000).toLong())
                .setSeekBackIncrementMs((SKIP * 1000).toLong())
                .setSeekForwardIncrementMs((SKIP * 1000).toLong())
                .setAudioAttributes(AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build())
                .build()
        }

        override fun handleSetPlayWhenReady(playWhenReady: Boolean): ListenableFuture<*> {
            pressed = false
            if (!playWhenReady) return tell(MediaCommand.Pause)
            press()
            return Futures.immediateVoidFuture()
        }

        override fun handleSeek(mediaItemIndex: Int, positionMs: Long, seekCommand: Int): ListenableFuture<*> =
            tell(
                when (seekCommand) {
                    Player.COMMAND_SEEK_TO_NEXT -> MediaCommand.Next
                    Player.COMMAND_SEEK_TO_PREVIOUS -> MediaCommand.Previous
                    Player.COMMAND_SEEK_BACK -> MediaCommand.Skip(-SKIP)
                    Player.COMMAND_SEEK_FORWARD -> MediaCommand.Skip(SKIP)
                    else -> MediaCommand.Seek(positionMs / 1000.0)
                }
            )

        private fun tell(command: MediaCommand): ListenableFuture<*> {
            this@SystemMediaControls.command(command)
            return Futures.immediateVoidFuture()
        }
    }

    companion object {
        private const val TAG = "HatchMedia"
        const val CHANNEL = "media"
        const val NOTIFICATION = 1001

        /** What a skip of a single item moves, in seconds. */
        private const val SKIP = 15.0

        /** The longer side of the artwork that is shown, in pixels, and the most it may have to be read at all. */
        private const val ARTWORK_SIDE = 1024
        private const val ARTWORK_PIXELS = 50_000_000L

        /** A small file may hold a picture that fills the memory. */
        fun isSmallEnough(picture: ByteArray): Boolean {
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(picture, 0, picture.size, bounds)
            return bounds.outWidth > 0 && bounds.outWidth.toLong() * bounds.outHeight <= ARTWORK_PIXELS
        }
    }
}

/**
 * Runs in the foreground while an App's sound or video plays, and for some
 * minutes after a pause, so that the system leaves the process alone. Only
 * this app starts it: the system's controls reach the session itself, and
 * nothing starts to play anew once the process has ended.
 */
@OptIn(UnstableApi::class)
class MediaService : MediaSessionService() {
    private val controls by lazy { (application as HatchApplication).shell.media.controls }
    private var ended = false

    override fun onCreate() {
        super.onCreate()
        setMediaNotificationProvider(
            DefaultMediaNotificationProvider.Builder(this)
                .setNotificationId(SystemMediaControls.NOTIFICATION)
                .setChannelId(SystemMediaControls.CHANNEL)
                .setChannelName(R.string.media)
                .build()
                .apply { setSmallIcon(R.drawable.ic_media) }
        )
        setListener(
            object : Listener {
                override fun onForegroundServiceStartNotAllowedException() = controls.refused()
            }
        )
        controls.started(this)
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? = controls.session

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.getBooleanExtra(AT_ONCE, false) == true) {
            try {
                ServiceCompat.startForeground(this, SystemMediaControls.NOTIFICATION, controls.placeholder(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
            } catch (error: IllegalStateException) {
                controls.refused()
            }
            controls.placed()
        }
        super.onStartCommand(intent, flags, startId)
        // What it was started for ended meanwhile.
        if (controls.session == null) stopSelf()
        return START_NOT_STICKY
    }

    /** A paused queue keeps its notification when the service ends: Media3 would take it away with the session. */
    override fun onUpdateNotificationAsync(session: MediaSession, startInForegroundRequired: Boolean): ListenableFuture<Void?> =
        if (ended) Futures.immediateVoidFuture() else super.onUpdateNotificationAsync(session, startInForegroundRequired)

    /** Hatch was swiped away. Media3 would also end what still loads, and leave a paused queue in the controls. */
    override fun onTaskRemoved(rootIntent: Intent?) {
        if (!controls.sounds) controls.command(MediaCommand.Stop)
    }

    override fun onDestroy() {
        ended = true
        controls.ended(this)
        super.onDestroy()
    }

    companion object {
        /** Started from the background, which owes the system a notification at once. */
        const val AT_ONCE = "atOnce"
    }
}
