package dev.hatch.shell

import dev.hatch.app.core.HttpRequest
import dev.hatch.app.core.Json
import dev.hatch.app.core.ResponseTooLargeException
import java.io.File
import java.io.IOException
import java.util.Base64
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/** Where the app keeps the last answer of the central server. */
interface AnnouncementStore {
    fun load(): String?

    fun save(data: String)
}

/** The record in one file, replaced as a whole. */
class FileAnnouncementStore(private val file: File) : AnnouncementStore {
    override fun load(): String? = runCatching { file.readText() }.getOrNull()

    /** A failure costs only the offline copy: the app asks again at its next launch. */
    override fun save(data: String) {
        runCatching {
            val next = File(file.parentFile, "${file.name}.next")
            next.writeText(data)
            next.renameTo(file)
        }
    }
}

/**
 * The central server's announcements for the whole app
 * (`docs/central-server-protocol.md`): asks for them while the app is in the
 * foreground, keeps the last answer that passed every check, and tells the
 * running engine what to show (`hatch.host.announcements.changed`, contract
 * 1.9) as announcements come, start, end and are withdrawn.
 *
 * Runs on [scope]'s single thread, as [InstanceHost] does.
 */
class AnnouncementFeed(
    private val server: CentralServer,
    private val client: AnnouncementClient,
    private val http: Http,
    private val store: AnnouncementStore,
    private val scope: CoroutineScope,
    private val clock: HostClock = SystemClock,
) {
    /** Sends the running engine the event's payload. */
    var onChange: (Map<String, Any?>) -> Unit = {}

    /** Why an answer was not taken, for the log. */
    var onFailure: (String) -> Unit = {}

    /**
     * What is kept between launches. The address says which server and which
     * version of the app and the system the answer was for.
     */
    private data class Record(
        val server: String,
        val address: String,
        val body: ByteArray,
        val etag: String?,
        val askedAt: Long,
        /** The newest `issued_at` ever accepted from [server]. */
        val newest: Long,
    ) {
        fun write(): String =
            Json.stringify(
                mapOf(
                    "v" to 1,
                    "server" to server,
                    "address" to address,
                    "body" to Base64.getEncoder().encodeToString(body),
                    "etag" to etag,
                    "askedAt" to askedAt,
                    "newest" to newest,
                )
            )

        companion object {
            fun read(data: String): Record? =
                runCatching {
                        val saved = Json.parse(data) as Map<*, *>
                        if ((saved["v"] as Number).toInt() != 1) return null
                        Record(
                            saved["server"] as String,
                            saved["address"] as String,
                            Base64.getDecoder().decode(saved["body"] as String),
                            saved["etag"] as String?,
                            (saved["askedAt"] as Number).toLong(),
                            (saved["newest"] as Number).toLong(),
                        )
                    }
                    .getOrNull()
        }
    }

    private val address = server.announcementsAddress(client)
    private var record: Record? = null
    private var payload: AnnouncementPayload? = null

    /** When the last answer came for this address, if one did. */
    private var answeredAt: Long? = null
    private var failures = 0
    private var failedAt = 0L
    private var active = false
    private var listening = false
    private var shown: List<Announcement> = emptyList()
    private var asking = false
    private var timer: Job? = null

    init {
        restore()
    }

    /** The kept answer, if it passes every check again. */
    private fun restore() {
        val kept = store.load()?.let(Record::read)?.takeIf { it.server == server.url } ?: return
        // Counts even when the answer itself does not: nothing older is
        // taken after it.
        record = kept
        if (kept.address != address) return
        val read =
            try {
                AnnouncementPayload.read(kept.body, client.name, server, clock.now(), kept.newest)
            } catch (_: AnnouncementPayload.Refusal) {
                return
            }
        payload = read
        answeredAt = kept.askedAt
        shown = read.shown(clock.now())
    }

    // The engine

    /** A new engine's UI said `hello`: the payload to send it, null for a UI that predates announcements. */
    fun hello(contractMinor: Int?): Map<String, Any?>? {
        listening = (contractMinor ?: 0) >= CONTRACT_MINOR
        if (!listening) return null
        shown = payload?.shown(clock.now()).orEmpty()
        return event()
    }

    /** The engine stopped: the next one hears nothing until its `hello`. */
    fun engineStopped() {
        listening = false
    }

    private fun event(): Map<String, Any?> = mapOf("announcements" to shown.map { it.entry })

    // The schedule

    /** The app came to the foreground, or left it: it asks only there. */
    fun setActive(active: Boolean) {
        this.active = active
        step()
    }

    /** Shows what is to be shown now, asks if it is time to, and waits for whichever comes next. */
    private fun step() {
        timer?.cancel()
        timer = null
        val now = clock.now()
        val next = payload?.shown(now).orEmpty()
        if (next != shown) {
            shown = next
            if (listening) onChange(event())
        }
        if (!active) return
        val due = dueAt(now)
        if (due <= now && !asking) {
            asking = true
            scope.launch(CallScope.none) {
                try {
                    ask()
                } finally {
                    asking = false
                }
                step()
            }
        }
        // While it asks, only an announcement's own time wakes it.
        val wait = listOfNotNull(due.takeIf { !asking }, payload?.nextChange(now), now + LONGEST_WAIT).min() - now
        timer =
            scope.launch(CallScope.none) {
                clock.sleep(wait.coerceAtLeast(1))
                // The step cancels the timer it was woken by: no longer this one.
                timer = null
                step()
            }
    }

    /**
     * When to ask next; [now] or before it to ask at once. A clock that went
     * back would put that off for as long, so it asks at once too.
     */
    private fun dueAt(now: Long): Long {
        if (failures > 0) {
            return if (failedAt > now) now else failedAt + minOf(FIRST_RETRY shl minOf(failures - 1, 20), LONGEST_RETRY)
        }
        val payload = payload ?: return now
        val answeredAt = answeredAt?.takeIf { it <= now } ?: return now
        return answeredAt + payload.pollAfter * 1000
    }

    private suspend fun ask() {
        try {
            fetch()
            failures = 0
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            failures++
            failedAt = clock.now()
            onFailure((error as? AnnouncementPayload.Refusal)?.reason?.wire ?: error.toString())
        }
    }

    private suspend fun fetch() {
        // Without a payload that still stands, a 304 would leave nothing.
        val etag = record?.etag?.takeIf { payload.let { it != null && clock.now() < it.expiresAt } }
        val headers = mutableMapOf("Accept" to "application/json", "Accept-Language" to "*", "User-Agent" to "Hatch")
        if (etag != null) headers["If-None-Match"] = etag
        val response =
            try {
                http.send(
                    HttpRequest(
                        "GET",
                        address,
                        headers,
                        timeoutMillis = TIMEOUT,
                        maxBodyBytes = AnnouncementPayload.MAX_BODY.toLong(),
                    )
                )
            } catch (_: ResponseTooLargeException) {
                throw AnnouncementPayload.Refusal(AnnouncementPayload.Reason.TooLarge)
            }
        val now = clock.now()
        val kept = record
        if (response.status == 304 && etag != null && kept != null) {
            answeredAt = now
            return keep(kept.copy(askedAt = now))
        }
        if (response.status != 200) throw IOException("HTTP ${response.status}")
        val read = AnnouncementPayload.read(response.body, client.name, server, now, kept?.newest)
        payload = read
        answeredAt = now
        keep(Record(server.url, address, response.body, response.headers["etag"]?.takeIf(::isEtag), now, read.issuedAt))
    }

    private fun keep(record: Record) {
        this.record = record
        store.save(record.write())
    }

    private fun isEtag(value: String): Boolean = value.length in 1..256 && value.all { it.code in 0x20..0x7e }

    companion object {
        /** The first contract minor whose UI reads the event. */
        const val CONTRACT_MINOR = 9
        private const val FIRST_RETRY = 60_000L
        private const val LONGEST_RETRY = 6 * 3_600_000L

        /** The longest wait before the clock is read again: the user may set it. */
        private const val LONGEST_WAIT = 300_000L
        private const val TIMEOUT = 15_000L
    }
}
