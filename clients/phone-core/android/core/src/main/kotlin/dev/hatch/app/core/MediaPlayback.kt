package dev.hatch.app.core

/** The `media` capability's player (`docs/media.md`). */
object Media {
    /** The capability's id in the platform's catalog. */
    const val CAPABILITY = "media"

    /** Tells the App's own engines what it plays (`{ state }`). */
    const val EVENT = "hatch.native.media.changed"

    /** The native component that shows the video's picture. */
    const val VIEW = "HatchMediaView"

    /** The most `play`s of one App in a minute. */
    const val PLAYS_PER_MINUTE = 30

    /** The largest artwork, in bytes. */
    const val ARTWORK_LIMIT = 2L * 1024 * 1024

    /** Why an item failed, or its App plays no more (`state.error`). */
    enum class Failure(val wire: String) {
        NETWORK("network"),
        UNAVAILABLE("unavailable"),
        UNAUTHORIZED("unauthorized"),
        NOT_ALLOWED("not_allowed"),
        NOT_FOUND("not_found"),
        UNSUPPORTED_SOURCE("unsupported_source"),
        FAILED("failed"),
        REPLACED("replaced");

        companion object {
            /** For the status a file was answered with. */
            fun of(status: Int): Failure =
                when (status) {
                    401 -> UNAUTHORIZED
                    403 -> NOT_ALLOWED
                    404, 410 -> NOT_FOUND
                    else -> if (status >= 500) UNAVAILABLE else FAILED
                }
        }
    }
}

/** One item of a queue, its addresses checked. */
data class MediaItem(
    val id: String,
    val title: String,
    val artist: String?,
    val album: String?,
    val video: Boolean,
    /** How long the App says it is. */
    val seconds: Double?,
    val source: MediaRequest,
    val artwork: MediaRequest?,
)

/** The arguments of `play`, checked. */
data class MediaQueue(val items: List<MediaItem>, val index: Int, val seconds: Double, val rate: Double) {
    companion object {
        private const val LIMIT = 100
        private val RATES = 0.5..2.0

        /** The longest `id` and `title`, in Unicode code points. */
        private const val TEXT_LIMIT = 200

        /** Throws a [PlatformException] with the code the App gets. */
        fun read(args: Map<*, *>, addresses: MediaAddresses): MediaQueue {
            val list = (args["items"] as? List<*>)?.takeIf { it.size in 1..LIMIT } ?: throw invalid("play needs { items }, a list of 1 to $LIMIT.")
            val items = list.mapIndexed { index, entry -> item(entry, "items[$index]", addresses) }
            val ids = mutableSetOf<String>()
            items.forEachIndexed { index, item -> if (!ids.add(item.id)) throw invalid("The id of items[$index] is there twice.") }
            var index = 0
            var seconds = 0.0
            args["start"]?.let { value ->
                val start = value as? Map<*, *> ?: throw invalid("start must be { id?, seconds? }.")
                if ("id" in start) {
                    index = items.indexOfFirst { it.id == start["id"] }
                    if (index < 0) throw invalid("start.id names no item of the queue.")
                }
                if ("seconds" in start) seconds = positive(start["seconds"]) ?: throw invalid("start.seconds must be 0 or more.")
            }
            return MediaQueue(items, index, seconds, if ("rate" in args) rate(args["rate"]) else 1.0)
        }

        /** The argument of `seek`. */
        fun seconds(value: Any?): Double = positive(value) ?: throw invalid("seek needs { seconds }, 0 or more.")

        /** A rate, as `play` and `setRate` take it. */
        fun rate(value: Any?): Double = positive(value)?.takeIf { it in RATES } ?: throw invalid("rate must be 0.5 to 2.")

        private fun item(value: Any?, name: String, addresses: MediaAddresses): MediaItem {
            val item = value as? Map<*, *> ?: throw invalid("$name must be an object.")
            fun text(key: String): String =
                (item[key] as? String)?.takeIf { it.codePointCount(0, it.length) in 1..TEXT_LIMIT }
                    ?: throw invalid("$name.$key must have 1 to $TEXT_LIMIT characters.")
            fun checked(key: String, use: MediaAddresses.Use): MediaRequest? {
                if (key !in item) return null
                return (item[key] as? String)?.let { addresses.request(it, use) } ?: throw invalid("$name.$key is no address the player may use.")
            }
            val id = text("id")
            val title = text("title")
            val kind = if ("kind" in item) item["kind"] else "audio"
            if (kind != "audio" && kind != "video") throw invalid("$name.kind must be audio or video.")
            val seconds = if ("seconds" in item) positive(item["seconds"]) ?: throw invalid("$name.seconds must be 0 or more.") else null
            val artwork = checked("artwork", MediaAddresses.Use.ARTWORK)
            if (("path" in item) == ("url" in item)) throw invalid("$name needs either path or url.")
            val source = checked("path", MediaAddresses.Use.PATH) ?: checked("url", MediaAddresses.Use.URL)!!
            if (source.path.lowercase().endsWith(".m3u8")) {
                throw PlatformException(Media.Failure.UNSUPPORTED_SOURCE.wire, message = "$name: HLS does not play here.")
            }
            return MediaItem(id, title, item["artist"] as? String, item["album"] as? String, kind == "video", seconds, source, artwork)
        }

        private fun positive(value: Any?): Double? = (value as? Number)?.toDouble()?.takeIf { it.isFinite() && it >= 0 }

        private fun invalid(message: String) = PlatformException("invalid_argument", message = message)
    }
}

/**
 * A queue under way: what the App and the system's controls ask for, and what
 * the device's player reports, decided here
 * (`clients/phone-core/fixtures/media/player.json`, `moves`).
 */
class MediaPlayback(queue: MediaQueue) {
    enum class Status(val wire: String) {
        LOADING("loading"),
        PLAYING("playing"),
        PAUSED("paused"),
        ENDED("ended"),
        FAILED("failed"),
    }

    /** What the device's player has to do for a move. */
    enum class Effect {
        NONE,

        /** Load the item at `index`, from `seconds`; play it unless paused. */
        LOAD,
        PLAY,
        PAUSE,
        SEEK,
        RATE,
    }

    /** `MediaState` of `@hatch/app/native/media`. */
    data class State(
        val status: Status,
        val itemId: String,
        val index: Int,
        val seconds: Double,
        /** Null until the device knows. */
        val duration: Double?,
        val rate: Double,
        val error: Media.Failure?,
    ) {
        val json: Map<String, Any?>
            get() =
                mapOf(
                    "status" to status.wire,
                    "itemId" to itemId,
                    "index" to index,
                    "seconds" to seconds,
                    "duration" to duration,
                    "rate" to rate,
                    "error" to error?.wire,
                )
    }

    val items = queue.items
    var state = State(Status.LOADING, items[queue.index].id, queue.index, queue.seconds, null, queue.rate, null)
        private set

    val status: Status
        get() = state.status

    val item: MediaItem
        get() = items[state.index]

    val hasNext: Boolean
        get() = state.index < items.lastIndex

    /** The device's, or what the App said until then. */
    val length: Double?
        get() = state.duration ?: item.seconds

    // Asked for

    fun pause(): Effect {
        if (status != Status.PLAYING && status != Status.LOADING) return Effect.NONE
        state = state.copy(status = Status.PAUSED)
        return Effect.PAUSE
    }

    fun resume(): Effect =
        when (status) {
            Status.PLAYING, Status.LOADING -> Effect.NONE
            Status.ENDED -> load(0)
            Status.FAILED -> load(state.index, state.seconds)
            Status.PAUSED -> {
                state = state.copy(status = Status.LOADING)
                Effect.PLAY
            }
        }

    fun next(): Effect = if (hasNext) load(state.index + 1) else Effect.NONE

    fun previous(): Effect =
        when (status) {
            Status.ENDED -> load(state.index)
            Status.FAILED -> load(maxOf(0, state.index - 1))
            else -> if (state.seconds <= START && state.index > 0) load(state.index - 1) else seek(0.0)
        }

    fun seek(target: Double): Effect {
        state = state.copy(seconds = target.coerceIn(0.0, length ?: Double.MAX_VALUE))
        // A failed item has nothing loaded: this is where it tries again.
        if (status == Status.FAILED) return Effect.NONE
        if (status == Status.ENDED) state = state.copy(status = Status.PAUSED)
        return Effect.SEEK
    }

    fun setRate(rate: Double): Effect {
        state = state.copy(rate = rate)
        return Effect.RATE
    }

    // Reported by the device's player

    /** Sound comes, or stands still until more is loaded. */
    fun moves(moves: Boolean) {
        if (status != Status.LOADING && status != Status.PLAYING) return
        state = state.copy(status = if (moves) Status.PLAYING else Status.LOADING)
    }

    fun at(seconds: Double, duration: Double?) {
        if (duration != null && duration.isFinite() && duration > 0) state = state.copy(duration = duration)
        if (status == Status.ENDED || status == Status.FAILED || !seconds.isFinite()) return
        state = state.copy(seconds = seconds.coerceIn(0.0, state.duration ?: Double.MAX_VALUE))
    }

    fun itemEnded(): Effect {
        if (status == Status.ENDED || status == Status.FAILED) return Effect.NONE
        if (hasNext) return load(state.index + 1)
        state = state.copy(status = Status.ENDED, seconds = length ?: state.seconds)
        return Effect.NONE
    }

    fun itemFailed(failure: Media.Failure) {
        if (status == Status.ENDED) return
        state = state.copy(status = Status.FAILED, error = failure)
    }

    /** Another App plays now: what this one hears last. */
    fun replaced() {
        state = state.copy(status = Status.PAUSED, error = Media.Failure.REPLACED)
    }

    private fun load(index: Int, seconds: Double = 0.0): Effect {
        state =
            state.copy(
                status = if (status == Status.PAUSED) Status.PAUSED else Status.LOADING,
                itemId = items[index].id,
                index = index,
                seconds = seconds,
                duration = if (index == state.index) state.duration else null,
                error = null,
            )
        return Effect.LOAD
    }

    private companion object {
        /** `previous` within this much of an item goes to the one before. */
        const val START = 3.0
    }
}
