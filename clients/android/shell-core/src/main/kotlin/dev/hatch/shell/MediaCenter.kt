package dev.hatch.shell

import dev.hatch.app.core.AppDescription
import dev.hatch.app.core.Media
import dev.hatch.app.core.MediaAddresses
import dev.hatch.app.core.MediaPlayback
import dev.hatch.app.core.MediaQueue
import dev.hatch.app.core.MediaRequest
import dev.hatch.app.core.HttpRequest
import dev.hatch.app.core.PlatformException
import java.io.IOException
import java.lang.ref.WeakReference
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** What an instance says of an App's `media` grant. */
enum class MediaGrant {
    HELD,

    /** Its definite answer: the grant or the App is gone. */
    GONE,

    /** It did not answer, or not as Hatch does. */
    UNKNOWN;

    companion object {
        /** What [describe] says of the App. [refused] runs when the instance refused the session. */
        suspend fun ask(refused: () -> Unit, describe: suspend () -> AppDescription): MediaGrant =
            try {
                val app = describe()
                if (!app.archived && app.nativeGrants.holds(Media.CAPABILITY)) HELD else GONE
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: PlatformException) {
                if (error.code == "unauthenticated") refused()
                // A proxy's answer is no word on the App.
                val gone = error.says("not_found") || error.says("permission_denied") || (!error.guessed && error.publicCode == "APP_ARCHIVED")
                if (gone) GONE else UNKNOWN
            } catch (_: Exception) {
                UNKNOWN
            }
    }
}

/** What the player asks of the app; on the host's thread. */
interface MediaApps {
    /** The session on [origin]: its token and its user. Null once it ended. */
    fun session(origin: String): Pair<String, HostUser>?

    suspend fun grant(account: DeviceAccount, token: String, appId: String): MediaGrant

    /**
     * A file was refused [token] with HTTP 401. The App's own backend may
     * have said so: the app asks the instance whether the session ended.
     */
    fun refused(origin: String, token: String)

    /** Whether the player loads now: the device stays awake until it is done. */
    fun loads(loads: Boolean)
}

/** What the device's player loads. */
data class MediaLoad(
    val request: MediaRequest,
    val addresses: MediaAddresses,
    /** Sent with the requests that may have it, and with no other. */
    val token: String,
    val video: Boolean,
    val seconds: Double,
    val rate: Double,
    val plays: Boolean,
)

/** What the device's player tells of the item it has loaded. */
sealed class MediaReport {
    /** Sound comes, or stands still until more is loaded. */
    data class Moves(val moves: Boolean) : MediaReport()

    /** How long it is became known. */
    data object Measured : MediaReport()

    /** The system paused it (the headphones were unplugged, another app plays). */
    data object Paused : MediaReport()

    /** A call, or another app's short sound, paused it. */
    data object Interrupted : MediaReport()

    data class InterruptionEnded(val resumes: Boolean) : MediaReport()

    data object Ended : MediaReport()

    /** [tokenRefused]: a 401 to a request that had the session's token. */
    data class Failed(val failure: Media.Failure, val tokenRefused: Boolean = false) : MediaReport()
}

/** The device's one player; on the host's thread. */
interface MediaDevice {
    data class Position(val seconds: Double, val duration: Double?)

    var report: (MediaReport) -> Unit

    /** Takes the place of what it had loaded. */
    fun load(load: MediaLoad)

    fun play()

    fun pause()

    fun seek(seconds: Double)

    fun setRate(rate: Double)

    /** Null while it has no item. */
    val position: Position?

    /** Forgets the item; the next is about to be loaded. */
    fun unload()

    /** Forgets the item and gives the sound back to other apps. */
    fun stop()
}

/** What the system's controls show. */
data class MediaShown(
    val itemId: String,
    val title: String,
    val artist: String?,
    val album: String?,
    val artwork: ByteArray?,
    val video: Boolean,
    val status: MediaPlayback.Status,
    val seconds: Double,
    val duration: Double?,
    val rate: Double,
    /** A queue of one item has 15 second skips in place of next and previous. */
    val queue: Boolean,
    val hasNext: Boolean,
)

/** What the user does in the system's controls. */
sealed class MediaCommand {
    data object Play : MediaCommand()

    data object Pause : MediaCommand()

    /** The queue ends, and its place is kept: Hatch was swiped away. */
    data object Stop : MediaCommand()

    data object Next : MediaCommand()

    data object Previous : MediaCommand()

    data class Seek(val seconds: Double) : MediaCommand()

    data class Skip(val seconds: Double) : MediaCommand()
}

/** The notification, the lock screen and the headphones' buttons. */
interface MediaControls {
    var command: (MediaCommand) -> Unit

    fun show(shown: MediaShown?)
}

/** A place for the video's picture, in an engine of its App. */
interface MediaPicture {
    fun show(shows: Boolean)
}

/**
 * The player of the `media` capability (`docs/media.md`): one queue for the
 * whole device, of one App on one instance and account. It outlives the
 * App's engine, and ends with the session, the grant or the user.
 *
 * Not thread-safe: everything runs on [scope]'s single thread (the main
 * thread in the app).
 */
class MediaCenter(
    private val apps: MediaApps,
    private val device: MediaDevice,
    private val controls: MediaControls,
    private val http: Http,
    private val places: MediaPlaces,
    private val scope: CoroutineScope,
    private val now: () -> Long = System::currentTimeMillis,
) {
    /** An App on one instance, for one account. */
    data class Owner(val account: DeviceAccount, val appId: String)

    private class Queue(val owner: Owner, var token: String, val addresses: MediaAddresses, val playback: MediaPlayback) {
        /** Counts its loads; artwork of an older one is dropped. */
        var load = 0

        /** The grant is asked for; the device has nothing yet. */
        var waits = true
        var artwork: ByteArray? = null

        /** What [artwork] was loaded from. */
        var artworkFrom: MediaRequest? = null

        /** When the system paused it, if nothing else did since. */
        var systemPausedAt: Long? = null
        var interrupted = false
    }

    private var queue: Queue? = null
    private val engines = mutableListOf<WeakReference<MediaCalls>>()
    private val pictures = mutableListOf<Pair<Owner, WeakReference<MediaPicture>>>()
    private val plays = mutableMapOf<Owner, List<Long>>()

    /** The sessions of an App whose grant is being asked for. */
    private val asked = mutableSetOf<Pair<Owner, String>>()
    private var artwork: Job? = null
    private var clock: Job? = null

    init {
        device.report = ::reported
        controls.command = ::commanded
    }

    // An App's calls

    /** The App [appId] on [origin] as the session [token] runs it; null once that session ended. */
    internal fun owner(origin: String, token: String, appId: String): Owner? {
        val (current, user) = apps.session(origin) ?: return null
        return if (current == token) Owner(DeviceAccount(origin, user.id), appId) else null
    }

    internal fun add(calls: MediaCalls) {
        engines.removeAll { it.get() == null }
        engines += WeakReference(calls)
    }

    /** Shows the picture in [picture] while the App plays a video. */
    internal fun add(picture: MediaPicture, owner: Owner) {
        pictures.removeAll { it.second.get() == null }
        pictures += owner to WeakReference(picture)
        showPictures()
    }

    internal fun play(owner: Owner, token: String, args: Map<*, *>): MediaPlayback.State? {
        val addresses =
            MediaAddresses.of(owner.account.origin, owner.appId) ?: throw PlatformException("invalid_argument", message = "Not an App of an instance.")
        val next = MediaPlayback(MediaQueue.read(args, addresses))
        val at = now()
        val recent = plays[owner].orEmpty().filter { at - it < 60_000 }
        if (recent.size >= Media.PLAYS_PER_MINUTE) {
            throw PlatformException("too_many", message = "An App may start to play ${Media.PLAYS_PER_MINUTE} times a minute.")
        }
        plays[owner] = recent + at
        queue?.let { if (it.owner != owner) replace(it) }
        queue = Queue(owner, token, addresses, next)
        load()
        changed()
        return state(owner)
    }

    internal fun command(owner: Owner, move: MediaPlayback.() -> MediaPlayback.Effect): MediaPlayback.State? {
        if (queue?.owner != owner) return null
        perform(move)
        return state(owner)
    }

    /** Ends what the App plays, as its user closes it: for one whose engine has no [MediaCalls]. */
    fun closes(origin: String, token: String, appId: String): () -> Unit {
        val owner = owner(origin, token, appId) ?: return {}
        return { stop(owner) }
    }

    /** The App stopped it, or the user closed the App. */
    internal fun stop(owner: Owner) {
        if (queue?.owner != owner) return
        readPosition()
        save()
        clear()
    }

    /** What the App plays now; null when it plays nothing, also while another does. */
    internal fun state(owner: Owner): MediaPlayback.State? {
        val queue = queue?.takeIf { it.owner == owner } ?: return null
        readPosition()
        return queue.playback.state
    }

    /** Where the App's last queue stopped; null while it plays. */
    internal suspend fun last(owner: Owner): MediaPlaces.Place? = if (queue?.owner == owner) null else places.read(owner.account, owner.appId)

    // What ends it

    /**
     * The session on [origin] ended (a sign-out, or the instance said so), or
     * [except] signed in to it: the queue of every other account there stops,
     * and what it left goes. Returns once the files are gone.
     */
    suspend fun signedOut(origin: String, except: String? = null) {
        queue?.owner?.account?.let { if (it.origin == origin && it.user != except) clear() }
        places.forget(origin, except)
    }

    /** Another App plays. */
    private fun replace(queue: Queue) {
        readPosition()
        save()
        queue.playback.replaced()
        tell(queue.owner, queue.playback.state)
        clear()
    }

    /** Nothing plays. The App hears of it. */
    private fun clear() {
        val owner = queue?.owner ?: return
        queue = null
        artwork?.cancel()
        artwork = null
        clock?.cancel()
        clock = null
        device.stop()
        controls.show(null)
        apps.loads(false)
        showPictures()
        tell(owner, null)
    }

    // Playing

    private fun perform(move: MediaPlayback.() -> MediaPlayback.Effect) {
        val queue = queue ?: return
        readPosition()
        val before = queue.playback.state
        val effect = queue.playback.move()
        val interrupted = queue.interrupted
        queue.systemPausedAt = null
        queue.interrupted = false
        apply(queue, effect)
        // The device goes on by itself after a call: not once the user had a say.
        if (interrupted && queue.playback.status == MediaPlayback.Status.PAUSED) device.pause()
        if (queue.playback.state != before || effect != MediaPlayback.Effect.NONE) changed()
    }

    private fun apply(queue: Queue, effect: MediaPlayback.Effect) {
        if (effect == MediaPlayback.Effect.LOAD) return load()
        // Until the grant is confirmed the device has no item: what it then
        // loads is what the queue says by that time.
        if (queue.waits) return
        when (effect) {
            MediaPlayback.Effect.NONE, MediaPlayback.Effect.LOAD -> {}
            MediaPlayback.Effect.PLAY -> device.play()
            MediaPlayback.Effect.PAUSE -> device.pause()
            MediaPlayback.Effect.SEEK -> device.seek(queue.playback.state.seconds)
            MediaPlayback.Effect.RATE -> device.setRate(queue.playback.state.rate)
        }
    }

    /** Loads the queue's item, once the App may still play: its webhook does not know of the grant. */
    private fun load() {
        val queue = queue ?: return
        // Its account may have signed in anew.
        apps.session(queue.owner.account.origin)?.let { (token, user) -> if (user.id == queue.owner.account.user) queue.token = token }
        device.unload()
        queue.load += 1
        queue.waits = true
        // The same picture is not loaded again for each item of an album.
        if (queue.artworkFrom != queue.playback.item.artwork) {
            queue.artwork = null
            queue.artworkFrom = null
        }
        artwork?.cancel()
        artwork = null
        // One question at a time: its answer serves whichever item the queue
        // is at by then, however often the App moved on.
        val question = queue.owner to queue.token
        if (!asked.add(question)) return
        scope.launch {
            val grant =
                try {
                    apps.grant(question.first.account, question.second, question.first.appId)
                } finally {
                    asked -= question
                }
            val current = this@MediaCenter.queue
            if (current == null || current.owner to current.token != question || !current.waits) return@launch
            if (grant == MediaGrant.GONE) return@launch refuse(current.owner)
            current.waits = false
            val playback = current.playback
            device.load(
                MediaLoad(
                    playback.item.source,
                    current.addresses,
                    current.token,
                    playback.item.video,
                    playback.state.seconds,
                    playback.state.rate,
                    playback.status != MediaPlayback.Status.PAUSED,
                )
            )
            if (current.artwork == null) loadArtwork(current)
        }
    }

    /** The grant or the App is gone: so is what it played. */
    private fun refuse(owner: Owner) {
        clear()
        places.write(owner.account, owner.appId, null)
    }

    private fun reported(report: MediaReport) {
        val queue = queue ?: return
        // An interruption is of the device, whatever it has loaded.
        if (queue.waits && report !is MediaReport.Interrupted && report !is MediaReport.InterruptionEnded) return
        val playback = queue.playback
        val before = playback.state
        readPosition()
        when (report) {
            is MediaReport.Moves -> playback.moves(report.moves)
            MediaReport.Measured -> {}
            MediaReport.Paused -> if (playback.pause() != MediaPlayback.Effect.NONE) queue.systemPausedAt = now()
            MediaReport.Interrupted -> {
                val paused = playback.pause() != MediaPlayback.Effect.NONE
                // The player may stop a moment before the system says why. A
                // pause of another cause, such as headphones unplugged
                // earlier, is not the call's to end.
                val justPaused = queue.systemPausedAt?.let { now() - it < 1000 } == true
                queue.interrupted = paused || justPaused
            }
            is MediaReport.InterruptionEnded -> {
                if (!queue.interrupted) return
                queue.interrupted = false
                if (report.resumes) return perform { resume() }
            }
            MediaReport.Ended -> apply(queue, playback.itemEnded())
            is MediaReport.Failed -> {
                playback.itemFailed(report.failure)
                if (report.tokenRefused) apps.refused(queue.owner.account.origin, queue.token)
            }
        }
        if (this.queue === queue && playback.state != before) changed()
    }

    private fun readPosition() {
        val queue = queue?.takeUnless { it.waits } ?: return
        device.position?.let { queue.playback.at(it.seconds, it.duration) }
    }

    private fun commanded(command: MediaCommand) {
        if (command == MediaCommand.Stop) queue?.let { stop(it.owner) } else perform { move(command) }
    }

    private fun MediaPlayback.move(command: MediaCommand): MediaPlayback.Effect =
        when (command) {
            MediaCommand.Play -> resume()
            MediaCommand.Pause -> pause()
            MediaCommand.Stop -> MediaPlayback.Effect.NONE
            MediaCommand.Next -> next()
            MediaCommand.Previous -> previous()
            is MediaCommand.Seek -> seek(command.seconds)
            is MediaCommand.Skip -> seek(state.seconds + command.seconds)
        }

    // Telling of it

    /** The queue changed: its App, the system's controls and the file with its place hear of it. */
    private fun changed() {
        val queue = queue ?: return
        tell(queue.owner, queue.playback.state)
        show(queue)
        // The system may have refused to let it play, and that changed it.
        if (this.queue !== queue) return
        showPictures()
        save()
        apps.loads(queue.playback.status == MediaPlayback.Status.LOADING)
        if (queue.playback.status != MediaPlayback.Status.PLAYING) {
            clock?.cancel()
            clock = null
        } else if (clock == null) {
            clock =
                scope.launch {
                    var seconds = 0
                    while (true) {
                        delay(1000)
                        seconds += 1
                        passed(seconds)
                    }
                }
        }
    }

    /** One more second played. */
    private fun passed(seconds: Int) {
        val queue = queue?.takeIf { it.playback.status == MediaPlayback.Status.PLAYING } ?: return
        readPosition()
        tell(queue.owner, queue.playback.state, onScreen = true)
        if (seconds % SAVE_EVERY == 0) save()
    }

    private fun tell(owner: Owner, state: MediaPlayback.State?, onScreen: Boolean = false) {
        for (engine in engines.toList()) {
            val calls = engine.get()?.takeIf { it.owner == owner && (!onScreen || it.onScreen()) } ?: continue
            calls.send(mapOf("state" to state?.json))
        }
    }

    private fun show(queue: Queue) {
        val playback = queue.playback
        val item = playback.item
        controls.show(
            MediaShown(
                item.id,
                item.title,
                item.artist,
                item.album,
                queue.artwork,
                item.video,
                playback.status,
                playback.state.seconds,
                playback.length,
                playback.state.rate,
                queue = playback.items.size > 1,
                hasNext = playback.hasNext,
            )
        )
    }

    private fun showPictures() {
        for ((owner, picture) in pictures.toList()) picture.get()?.show(queue?.owner == owner && queue?.playback?.item?.video == true)
    }

    // Artwork

    /** Loads the item's artwork beside its sound. One that fails is left out. */
    private fun loadArtwork(queue: Queue) {
        val request = queue.playback.item.artwork ?: return
        val load = queue.load
        artwork =
            scope.launch {
                val picture = fetch(request, queue) ?: return@launch
                if (this@MediaCenter.queue !== queue || queue.load != load) return@launch
                queue.artwork = picture
                queue.artworkFrom = request
                show(queue)
            }
    }

    /** Follows redirects itself: the token goes only where it may. */
    private suspend fun fetch(first: MediaRequest, queue: Queue): ByteArray? {
        var request = first
        while (true) {
            val headers = if (request.token) mapOf("authorization" to "Bearer ${queue.token}") else emptyMap()
            val answer =
                try {
                    http.send(HttpRequest("GET", request.url, headers, maxBodyBytes = Media.ARTWORK_LIMIT))
                } catch (_: IOException) {
                    return null
                }
            if (answer.status !in 300..399) return answer.body.takeIf { answer.status == 200 }
            request = answer.headers["location"]?.let { queue.addresses.redirect(request, it) } ?: return null
        }
    }

    // Where it stopped

    private fun save() {
        val queue = queue ?: return
        places.write(queue.owner.account, queue.owner.appId, MediaPlaces.Place(queue.playback.item.id, queue.playback.state.seconds, now()))
    }

    private companion object {
        /** How often the position is written down while it plays, in seconds: the app may end without a word. */
        const val SAVE_EVERY = 10
    }
}
