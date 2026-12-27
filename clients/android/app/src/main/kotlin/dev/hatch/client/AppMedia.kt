package dev.hatch.client

import android.content.Context
import android.os.PowerManager
import android.util.Log
import android.view.TextureView
import android.view.View
import android.widget.FrameLayout
import com.longbridge.nsh.NshComponent
import dev.hatch.shell.BlockingHttp
import dev.hatch.shell.DeviceAccount
import dev.hatch.shell.HostUser
import dev.hatch.shell.InstanceAppSource
import dev.hatch.shell.MediaApps
import dev.hatch.shell.MediaCalls
import dev.hatch.shell.MediaCenter
import dev.hatch.shell.MediaGrant
import dev.hatch.shell.MediaPicture
import dev.hatch.shell.MediaPlaces
import java.io.File
import kotlin.math.roundToInt

/** The app's one player for the sound and video of its Apps, with the system's controls (`docs/media.md`). */
class AppMedia(app: HatchApplication, private val shell: Shell) : MediaApps {
    val device = ExoMediaDevice(app, shell.network)
    val controls = SystemMediaControls(app)
    private val places = MediaPlaces(File(app.filesDir, "apps"), shell.scope) { Log.e("HatchMedia", "where an App's sound stopped is not saved, or not gone", it) }
    val center = MediaCenter(this, device, controls, BlockingHttp(shell.transport, shell.network), places, shell.scope)
    private val awake = app.getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "hatch:media").apply { setReferenceCounted(false) }

    /** What answers `hatch.native.media.*` in an engine of the App [appId]. [onScreen]: its view is. */
    fun calls(
        origin: String,
        token: String,
        appId: String,
        surface: MediaCalls.Surface,
        send: (Map<String, Any?>) -> Unit,
        onScreen: () -> Boolean = { false },
    ) = MediaCalls(center, shell.scope, origin, token, appId, surface, send) { shell.inForeground && onScreen() }

    // MediaApps

    override fun session(origin: String): Pair<String, HostUser>? = shell.instances.session(origin)

    /** Short: the next item waits for it. */
    override suspend fun grant(account: DeviceAccount, token: String, appId: String): MediaGrant =
        MediaGrant.ask({ refused(account.origin, token) }) {
            InstanceAppSource(account.origin, token, shell.transport, shell.network, answerMillis = GRANT_MILLIS).describe(appId)
        }

    override fun refused(origin: String, token: String) = shell.appsUnauthorized(origin, token)

    /** From one item to the next nothing sounds, and the device may sleep. */
    override fun loads(loads: Boolean) {
        if (loads) awake.acquire(LOAD_MILLIS) else if (awake.isHeld) awake.release()
    }

    private companion object {
        const val GRANT_MILLIS = 5_000L

        /** The longest a load keeps the device awake by itself; the player does while it loads. */
        const val LOAD_MILLIS = 60_000L
    }
}

/** `HatchMediaView`: the picture of the App's video, whole and centred. Empty while the App plays none. */
class MediaPictureComponent(context: Context, private val device: ExoMediaDevice, calls: MediaCalls) : NshComponent, MediaPicture, ExoMediaDevice.Screen {
    override val texture = TextureView(context).apply { isOpaque = false }
    private var ratio = 0f
    private var shows = false

    /** It is one of the places the player may draw on. */
    private var placed = false

    private val frame =
        object : FrameLayout(context) {
            override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) = place()

            override fun onAttachedToWindow() {
                super.onAttachedToWindow()
                draw()
            }

            override fun onDetachedFromWindow() {
                super.onDetachedFromWindow()
                // Until this returns it still counts as attached.
                draw(attached = false)
            }

            override fun onVisibilityAggregated(isVisible: Boolean) {
                super.onVisibilityAggregated(isVisible)
                draw()
            }
        }

    init {
        calls.add(this)
    }

    override fun view(): View = frame

    override fun setProp(name: String, value: Any?) {}

    override fun show(shows: Boolean) {
        this.shows = shows
        draw()
    }

    /**
     * The texture is there only while it is needed: one that is hidden gives the player nothing to draw on, and one that
     * stays keeps the last frame of the video before. It takes the picture as it comes into view and never again: another
     * place may have it by then, and to take it is itself a change that every place is told of.
     */
    private fun draw(attached: Boolean = frame.isAttachedToWindow) {
        val places = shows && attached && isSeen()
        if (places == placed) return
        placed = places
        if (places) {
            frame.addView(texture)
            device.show(this)
        } else {
            device.hide(this)
            frame.removeView(texture)
        }
    }

    /** Neither it nor what it is in is hidden. The window does not count: a video goes on behind another app. */
    private fun isSeen() = generateSequence<View>(frame) { it.parent as? View }.takeWhile { it !== frame.rootView }.all { it.visibility == View.VISIBLE }

    override fun shaped(ratio: Float) {
        this.ratio = ratio
        place()
    }

    override fun watched(watched: Boolean) {
        frame.keepScreenOn = watched
    }

    /** By hand: NSH lays its own views out, and asks no one for a size. */
    private fun place() {
        val (across, down) = frame.width to frame.height
        val width = if (ratio > 0) minOf(across, (down * ratio).roundToInt()) else across
        val height = if (ratio > 0) minOf(down, (across / ratio).roundToInt()) else down
        texture.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY))
        val (left, top) = (across - width) / 2 to (down - height) / 2
        texture.layout(left, top, left + width, top + height)
    }
}
