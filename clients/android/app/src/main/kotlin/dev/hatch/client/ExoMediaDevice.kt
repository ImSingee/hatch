package dev.hatch.client

import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.view.TextureView
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.VideoSize
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.BaseDataSource
import androidx.media3.datasource.DataSourceException
import androidx.media3.datasource.DataSpec
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.exoplayer.source.ProgressiveMediaSource
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy
import androidx.media3.exoplayer.upstream.LoadErrorHandlingPolicy
import androidx.media3.extractor.DefaultExtractorsFactory
import dev.hatch.app.core.Media
import dev.hatch.shell.MediaDevice
import dev.hatch.shell.MediaFile
import dev.hatch.shell.MediaFileException
import dev.hatch.shell.MediaLoad
import dev.hatch.shell.MediaReport
import java.util.concurrent.Executor

/**
 * The device's player on ExoPlayer, on the main thread. It gets its bytes
 * from [MediaFile] and nowhere else: no other data source, and so no other
 * HTTP client, knows an item's address or the session's token.
 */
@OptIn(UnstableApi::class)
class ExoMediaDevice(private val context: Context, private val network: Executor) : MediaDevice {
    /** What shows a video's picture. */
    interface Screen {
        val texture: TextureView

        /** Width by height; 0 while there is no picture. */
        fun shaped(ratio: Float)

        /** Whether the user can watch a video there now: the display stays on. */
        fun watched(watched: Boolean)
    }

    override var report: (MediaReport) -> Unit = {}
    private val main = Handler(Looper.getMainLooper())

    /** There from the first item until nothing is left to play or resume: it holds the device's decoders. */
    var player: ExoPlayer? = null
        private set

    private var load: MediaLoad? = null
    private var file: MediaFile? = null

    /** Asked to play: the player may pause itself. */
    private var plays = false
    private var rate = 1.0

    /** Another app has the sound for a moment. */
    private var interrupted = false

    /** The item could be played, and its length was told. */
    private var ready = false
    private var measured = false

    /** Where the picture may be shown; the last one has it. */
    private val screens = mutableListOf<Screen>()

    override fun load(load: MediaLoad) {
        unload()
        val file = MediaFile(load, network)
        this.load = load
        this.file = file
        plays = load.plays
        rate = load.rate
        val player = player ?: makePlayer().also { player = it }
        player.trackSelectionParameters =
            player.trackSelectionParameters.buildUpon().setTrackTypeDisabled(C.TRACK_TYPE_VIDEO, !load.video).build()
        player.setPlaybackSpeed(load.rate.toFloat())
        player.setMediaSource(source(file), (load.seconds * 1000).toLong())
        player.playWhenReady = load.plays
        player.prepare()
    }

    override fun play() {
        val player = player ?: return
        if (player.playerError != null) return again(player.currentPosition / 1000.0, plays = true)
        plays = true
        player.playWhenReady = true
        // Nothing may change by it, as at the item's end.
        main.post(::tell)
    }

    override fun pause() {
        plays = false
        player?.playWhenReady = false
    }

    override fun seek(seconds: Double) {
        val player = player ?: return
        if (player.playerError != null) return again(seconds, plays)
        player.seekTo((seconds * 1000).toLong())
    }

    /** No more came of the item while it was paused: it loads anew. */
    private fun again(seconds: Double, plays: Boolean) {
        load?.let { load(it.copy(seconds = seconds, rate = rate, plays = plays)) }
    }

    override fun setRate(rate: Double) {
        this.rate = rate
        player?.setPlaybackSpeed(rate.toFloat())
    }

    override val position: MediaDevice.Position?
        get() {
            val player = player?.takeIf { load != null } ?: return null
            return MediaDevice.Position(player.currentPosition / 1000.0, player.duration.takeIf { it != C.TIME_UNSET }?.let { it / 1000.0 })
        }

    override fun unload() {
        load = null
        plays = false
        interrupted = false
        ready = false
        measured = false
        player?.stop()
        player?.clearMediaItems()
        file?.close()
        file = null
        watch()
    }

    override fun stop() {
        unload()
        player?.release()
        player = null
    }

    /** Shows the picture on [screen], and no more where it was. */
    fun show(screen: Screen) {
        if (screens.lastOrNull() === screen) return
        screens.remove(screen)
        screens += screen
        draw()
    }

    fun hide(screen: Screen) {
        if (!screens.remove(screen)) return
        player?.clearVideoTextureView(screen.texture)
        screen.shaped(0f)
        screen.watched(false)
        draw()
    }

    private fun watch() {
        val moves = load?.video == true && player?.run { isPlaying && videoSize != VideoSize.UNKNOWN } == true
        for (screen in screens) screen.watched(moves && screen === screens.last())
    }

    private fun draw() {
        watch()
        val screen = screens.lastOrNull() ?: return
        val player = player ?: return
        player.setVideoTextureView(screen.texture)
        screen.shaped(ratio(player.videoSize))
    }

    private fun ratio(size: VideoSize) = if (size.height == 0) 0f else size.width * size.pixelWidthHeightRatio / size.height

    private fun makePlayer(): ExoPlayer {
        val player = ExoPlayer.Builder(context).setLooper(Looper.getMainLooper()).setWakeMode(C.WAKE_MODE_NETWORK).setHandleAudioBecomingNoisy(true).build()
        player.setAudioAttributes(AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build(), true)
        player.addListener(
            object : Player.Listener {
                override fun onEvents(player: Player, events: Player.Events) {
                    watch()
                    tell()
                }

                override fun onVideoSizeChanged(videoSize: VideoSize) {
                    screens.lastOrNull()?.shaped(ratio(videoSize))
                }
            }
        )
        screens.lastOrNull()?.let { player.setVideoTextureView(it.texture) }
        return player
    }

    /**
     * Tells what the player's state is now, not what changed: several
     * changes come as one, and what is reported may itself change it.
     */
    private fun tell() {
        val player = player ?: return
        val load = load ?: return
        fun here() = this.load === load
        if (player.playbackState == Player.STATE_READY) ready = true
        val failure = player.playerError?.let(::failure) ?: UNSUPPORTED.takeIf { nothingPlays(player) }
        if (failure != null) {
            // Paused on what it has, it is no failure yet: [play] tries again.
            if (ready && !plays && failure !== UNSUPPORTED) return
            plays = false
            // Told while it has the item: where it stopped is read from it.
            report(failure)
            if (here()) unload()
            return
        }
        if (!measured && player.duration != C.TIME_UNSET) {
            measured = true
            report(MediaReport.Measured)
        }
        val held = player.playbackSuppressionReason == Player.PLAYBACK_SUPPRESSION_REASON_TRANSIENT_AUDIO_FOCUS_LOSS
        if (here() && held != interrupted) {
            interrupted = held
            report(if (held) MediaReport.Interrupted else MediaReport.InterruptionEnded(player.playWhenReady))
        }
        if (!here() || !plays) return
        if (!player.playWhenReady) {
            // Headphones unplugged, or another app plays.
            plays = false
            report(MediaReport.Paused)
        } else if (player.playbackState == Player.STATE_ENDED) {
            // A seek from here must not start it.
            pause()
            report(MediaReport.Ended)
        } else if (player.isPlaying) {
            report(MediaReport.Moves(true))
        } else if (player.playbackState == Player.STATE_BUFFERING && !held) {
            report(MediaReport.Moves(false))
        }
    }

    /** The file is one it can read, and it has a decoder for none of its tracks. */
    private fun nothingPlays(player: Player) = player.currentTracks.groups.let { groups -> !groups.isEmpty() && groups.none { it.isSupported } }

    private fun failure(error: PlaybackException): MediaReport.Failed {
        val file = generateSequence<Throwable>(error) { it.cause }.filterIsInstance<MediaFileException>().firstOrNull()
        if (file != null) return MediaReport.Failed(file.failure, file.tokenRefused)
        return when (error.errorCode) {
            PlaybackException.ERROR_CODE_DECODING_RESOURCES_RECLAIMED -> MediaReport.Failed(Media.Failure.FAILED)
            // Of the file (3xxx) and of its decoder (4xxx).
            in 3000..4999 -> UNSUPPORTED
            else -> MediaReport.Failed(Media.Failure.FAILED)
        }
    }

    private fun source(file: MediaFile): MediaSource =
        ProgressiveMediaSource.Factory({ FileDataSource(file) }, DefaultExtractorsFactory().setConstantBitrateSeekingEnabled(true))
            .setLoadErrorHandlingPolicy(NO_RETRIES)
            // Its address says nothing: [file] knows the item's.
            .createMediaSource(MediaItem.fromUri(Uri.fromParts("hatch-media", "item", null)))

    private class FileDataSource(private val file: MediaFile) : BaseDataSource(true) {
        private var spec: DataSpec? = null
        private var reader: MediaFile.Reader? = null
        private var started = false

        override fun open(dataSpec: DataSpec): Long {
            spec = dataSpec
            transferInitializing(dataSpec)
            if (file.length.let { it != null && dataSpec.position > it }) throw DataSourceException(PlaybackException.ERROR_CODE_IO_READ_POSITION_OUT_OF_RANGE)
            val reader = file.open(dataSpec.position, dataSpec.length.takeIf { it != C.LENGTH_UNSET.toLong() })
            this.reader = reader
            started = true
            transferStarted(dataSpec)
            return reader.remaining
        }

        override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
            if (length == 0) return 0
            val count = reader?.read(buffer, offset, length) ?: -1
            if (count < 0) return C.RESULT_END_OF_INPUT
            bytesTransferred(count)
            return count
        }

        override fun getUri(): Uri? = spec?.uri

        override fun close() {
            reader?.close()
            reader = null
            spec = null
            if (started) transferEnded()
            started = false
        }
    }

    private companion object {
        val UNSUPPORTED = MediaReport.Failed(Media.Failure.UNSUPPORTED_SOURCE)

        /** [MediaFile] tries again itself. */
        val NO_RETRIES =
            object : DefaultLoadErrorHandlingPolicy() {
                override fun getRetryDelayMsFor(loadErrorInfo: LoadErrorHandlingPolicy.LoadErrorInfo): Long = C.TIME_UNSET
            }
    }
}
