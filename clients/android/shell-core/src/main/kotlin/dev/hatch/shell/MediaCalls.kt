package dev.hatch.shell

import dev.hatch.app.core.AppScope
import dev.hatch.app.core.HostBridge
import dev.hatch.app.core.Media
import dev.hatch.app.core.MediaPlayback
import dev.hatch.app.core.MediaQueue
import dev.hatch.app.core.NativeCapabilityHandler
import dev.hatch.app.core.PlatformException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking

/**
 * Answers `hatch.native.media.*` in one engine of the session [token] on
 * [origin], and tells it what its App plays. Made, [end]ed and told on the
 * host's thread; its calls block, off it.
 */
class MediaCalls(
    private val center: MediaCenter,
    private val scope: CoroutineScope,
    private val origin: String,
    private val token: String,
    private val appId: String,
    private val surface: Surface,
    /** Sends [Media.EVENT] to the engine. */
    internal val send: (Map<String, Any?>) -> Unit,
    /**
     * The engine is on screen: it hears of each second. Asked each time, as
     * a section the user goes back to inside the platform UI tells no one.
     */
    internal val onScreen: () -> Boolean = { false },
) : NativeCapabilityHandler {
    /** What the engine runs, which decides what it may do. */
    sealed class Surface {
        /** The App. [inFront]: the user sees it now. */
        class App(val inFront: () -> Boolean) : Surface()

        /** One of its Desk widgets. */
        data object Widget : Surface()

        /** No window: a glance's button, or a background task. */
        data object Headless : Surface()
    }

    /** Null once the engine's session ended. */
    internal var owner: MediaCenter.Owner? = center.owner(origin, token, appId)
        private set

    init {
        center.add(this)
    }

    /** The engine ended: what it plays goes on. */
    fun end() {
        owner = null
    }

    /** Ends what the App plays, as the user closes it: also once this engine ended. */
    val userCloses: () -> Unit
        get() {
            val owner = owner?.takeIf { surface is Surface.App } ?: return {}
            val center = center
            return { center.stop(owner) }
        }

    /** Shows the App's video in [picture]. */
    fun add(picture: MediaPicture) {
        owner?.let { center.add(picture, it) }
    }

    override val methods = setOf("play", "pause", "resume", "stop", "next", "previous", "seek", "setRate", "status")

    override fun call(method: String, args: Map<*, *>, scope: AppScope): Map<String, Any?> =
        try {
            runBlocking { this@MediaCalls.scope.async { runCatching { answer(method, args) } }.await().getOrThrow() }
        } catch (error: PlatformException) {
            HostBridge.refuse(error.code, error.message ?: error.code)
        }

    /** On the host's thread. Throws a [PlatformException] with the code the App gets. */
    internal suspend fun answer(method: String, args: Map<*, *> = emptyMap<String, Any?>()): Map<String, Any?> {
        val owner =
            owner?.takeIf { it == center.owner(origin, token, appId) } ?: throw PlatformException("unauthenticated", message = "Sign in to this instance again.")
        if (method == "status") return mapOf("ok" to true, "playback" to center.state(owner)?.json, "last" to center.last(owner)?.json)
        if (!may(method)) {
            throw PlatformException("not_in_front", message = if (method == "play") "Only the App on screen starts to play." else "Only the App itself may do that.")
        }
        return mapOf("ok" to true, "state" to perform(method, args, owner)?.json)
    }

    private fun may(method: String): Boolean =
        when (surface) {
            is Surface.App -> method != "play" || surface.inFront()
            Surface.Widget -> method == "pause" || method == "resume"
            Surface.Headless -> false
        }

    private fun perform(method: String, args: Map<*, *>, owner: MediaCenter.Owner): MediaPlayback.State? =
        when (method) {
            "play" -> center.play(owner, token, args)
            "pause" -> center.command(owner) { pause() }
            "resume" -> center.command(owner) { resume() }
            "next" -> center.command(owner) { next() }
            "previous" -> center.command(owner) { previous() }
            "seek" -> {
                val seconds = MediaQueue.seconds(args["seconds"])
                center.command(owner) { seek(seconds) }
            }
            "setRate" -> {
                val rate = MediaQueue.rate(args["rate"])
                center.command(owner) { setRate(rate) }
            }
            else -> {
                center.stop(owner)
                null
            }
        }
}
