package dev.hatch.shell

import dev.hatch.app.core.AppScope
import dev.hatch.app.core.Health
import dev.hatch.app.core.HealthDay
import dev.hatch.app.core.HealthEntry
import dev.hatch.app.core.HealthSample
import dev.hatch.app.core.HealthTotal
import dev.hatch.app.core.HealthType
import dev.hatch.app.core.HostBridge
import dev.hatch.app.core.NativeCapabilityHandler
import dev.hatch.app.core.NativeConsent
import dev.hatch.app.core.NativeConsentStore
import dev.hatch.app.core.PlatformException
import dev.hatch.app.core.SleepTotal
import java.time.ZoneId
import kotlin.coroutines.CoroutineContext
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext

/** What the system says of the types an App was granted. */
data class HealthAccess(
    val reading: Map<HealthType, State>,
    val writing: Map<HealthType, State>,
    /** Where the user lets Hatch read only from some moment on, in Unix milliseconds. */
    val readableFrom: Long? = null,
) {
    enum class State(val wire: String) {
        ALLOWED("allowed"),
        REFUSED("refused"),
        NOT_ASKED("not-asked"),
    }

    private val states = reading.values + writing.values

    /** Whether the user answered about every one of the types; the system asks once for the whole client, not per App. */
    val asked: Boolean
        get() = State.NOT_ASKED !in states

    val refused: Boolean
        get() = State.REFUSED in states
}

/**
 * The device's health store, on the main thread. Every call may throw a
 * [PlatformException] with the code the App gets: `not_allowed`,
 * `not_in_front`, `unavailable`, `busy`, `invalid_argument`.
 */
interface HealthStore {
    /** Whether this device's store has records of the type. */
    fun supports(type: HealthType): Boolean

    /** Learns what the user changed in the system's settings, each time Hatch comes to the front. */
    fun look()

    suspend fun access(reading: List<HealthType>, writing: List<HealthType>): HealthAccess

    /**
     * Has the system ask the user about those they did not allow, over the
     * App: its sheet, or its settings once it shows none any more. Returns
     * when the user is done, also when they put it off.
     */
    suspend fun ask(reading: List<HealthType>, writing: List<HealthType>)

    /**
     * What each of [days], which follow one another, comes to for a type with
     * numbers; every moment once, however many devices recorded it.
     */
    suspend fun totals(type: HealthType, days: List<HealthDay>): List<HealthTotal?>

    /** Every record that touches the time between the two. */
    suspend fun touching(type: HealthType, from: Long, to: Long): List<HealthSample>

    /** The first [limit] records that start from [from] up to before [to], in the order of their start. */
    suspend fun starting(type: HealthType, from: Long, to: Long, limit: Int): List<HealthSample>

    suspend fun latest(type: HealthType): HealthSample?

    /** All of them or none; answers their ids, in this order. */
    suspend fun write(type: HealthType, entries: List<HealthEntry>, app: String): List<String>

    /** Removes those of [ids] that [app] wrote and says how many. */
    suspend fun remove(type: HealthType, ids: List<String>, app: String): Int
}

/** Whether the device's user allowed all that the App is granted of health data. Reads a file. */
fun NativeConsentStore.allowsHealth(app: AppScope): Boolean {
    val params = app.nativeGrants.params(Health.CAPABILITY) ?: return false
    val scope = NativeConsent.scope(Health.CAPABILITY, params) ?: return false
    return isConsented(app.appId, Health.CAPABILITY, scope)
}

/**
 * `hatch.native.health.*` for one run of an App (`docs/health.md`). That the
 * device's user consented to the types granted is checked before a call
 * gets here ([HostBridge]).
 */
class HealthCalls(
    private val store: HealthStore,
    private val scope: CoroutineScope,
    /** Whether the device's user consented to what the App is granted. Off the main thread. */
    private val consented: (AppScope) -> Boolean,
    /** Whether the account the App runs for is signed in, with the token the App was started with. */
    private val signedIn: () -> Boolean,
    /** Whether the system's sheet may show: the App has a window, and the user looks at it. */
    private val asking: () -> Boolean,
    /** Whether this run of the App goes on. */
    private val running: () -> Boolean,
    /**
     * Which time in front this is for Hatch, another one after each time it
     * left the screen; null while it is off it.
     */
    private val stay: () -> Int?,
    private val now: () -> Long = System::currentTimeMillis,
    private val io: CoroutineContext = Dispatchers.IO,
) : NativeCapabilityHandler {
    override val methods = setOf("status", "request", "daily", "samples", "latest", "write", "remove")
    override val withoutConsent = setOf("status")

    /** When it was used in the last minute. */
    private val recent = ArrayDeque<Long>()

    /** The system's question, which calls made meanwhile wait for. */
    private var question: Deferred<Unit>? = null

    override fun call(method: String, args: Map<*, *>, scope: AppScope): Map<String, Any?> =
        runBlocking { this@HealthCalls.scope.async { respond(method, args, scope) }.await() }

    /** On the main thread. */
    internal suspend fun respond(method: String, args: Map<*, *>, app: AppScope): Map<String, Any?> =
        try {
            mapOf("ok" to true) + answer(method, args, app)
        } catch (error: PlatformException) {
            HostBridge.refuse(error.code, error.message ?: error.code)
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            // The system may refuse what it documents, as a page of its settings; that ends the call, not Hatch.
            HostBridge.refuse("internal", "The device's health store failed: ${error.message ?: error.javaClass.simpleName}")
        }

    private suspend fun answer(method: String, args: Map<*, *>, app: AppScope): Map<String, Any?> {
        val granted = app.nativeGrants.params(Health.CAPABILITY).orEmpty()
        val reading = HealthType.granted(granted, "read").filter(store::supports)
        val writing = HealthType.granted(granted, "write").filter(store::supports)
        return when (method) {
            "status" -> json(store.access(reading, writing)) + mapOf("available" to true, "consent" to withContext(io) { consented(app) })
            "request" -> settle(reading, writing, again = true).first.let { json(it) + ("answered" to it.asked) }
            else -> use(method, args, app, reading, writing)
        }
    }

    private fun json(access: HealthAccess): Map<String, Any?> =
        buildMap {
            fun wire(states: Map<HealthType, HealthAccess.State>) = states.entries.associate { (type, state) -> type.id to state.wire }
            put("read", wire(access.reading))
            put("write", wire(access.writing))
            access.readableFrom?.let { from -> put("readableFrom", access.reading.keys.associate { it.id to from }) }
        }

    /**
     * Has the system ask the user, when they did not answer about each type;
     * a refusal is an answer too, which only [again] asks about once more.
     * Throws `not_in_front` where it cannot ask. The second: it waited for the
     * user, who may have taken any time.
     */
    private suspend fun settle(reading: List<HealthType>, writing: List<HealthType>, again: Boolean = false): Pair<HealthAccess, Boolean> {
        val access = store.access(reading, writing)
        if (access.asked && !(again && access.refused && (question != null || asking()))) return access to false
        val shown =
            question ?: run {
                if (!asking()) throw PlatformException("not_in_front", message = "The user is asked about health data only while the App is on screen.")
                scope.async { store.ask(reading, writing) }.also { question = it }
            }
        try {
            shown.await()
        } finally {
            if (question === shown) question = null
        }
        return store.access(reading, writing) to true
    }

    /**
     * The bridge checked the consent before the call. Since then the user may
     * have withdrawn it or signed out, or the instance ended the session,
     * which leaves the consent as it is.
     */
    private suspend fun checkStanding(app: AppScope) {
        if (!withContext(io) { consented(app) }) {
            throw PlatformException("not_consented", message = "The user of this device no longer allows health data for this App.")
        }
        if (!signedIn()) throw PlatformException("unavailable", message = "The session ended.")
    }

    private suspend fun use(method: String, args: Map<*, *>, app: AppScope, reading: List<HealthType>, writing: List<HealthType>): Map<String, Any?> {
        val type = Health.type(args)
        if (!type.isOnAndroid || !store.supports(type)) throw PlatformException("type_unsupported", message = "This device has no ${type.id}.")
        val writes = method == "write" || method == "remove"
        val verb = if (writes) "write" else "read"
        if (type !in if (writes) writing else reading) {
            throw PlatformException("type_not_granted", message = "This App was not granted to $verb ${type.id}.")
        }
        val now = now()
        // Before the system asks: what makes no sense never shows its sheet.
        val run = prepare(method, args, type, app.appId, now)
        while (recent.isNotEmpty() && now - recent.first() >= MINUTE_MILLIS) recent.removeFirst()
        if (recent.size >= CALLS_PER_MINUTE) {
            throw PlatformException("busy", message = "An App may use health data $CALLS_PER_MINUTE times a minute.")
        }
        recent.addLast(now)
        val (access, waited) = settle(reading, writing)
        if (!access.asked) throw PlatformException("not_in_front", message = "The user did not answer the system's question.")
        if ((if (writes) access.writing else access.reading)[type] != HealthAccess.State.ALLOWED) {
            throw PlatformException("not_allowed", message = "The user does not let Hatch $verb ${type.id}.")
        }
        checkStanding(app)
        // Without a question a call goes on after the App: the user may have closed it right after they saved in it.
        if (waited && !running()) throw PlatformException("unavailable", message = "The App stopped.")
        if (writes) return run(access)
        // An older store reads behind only what Hatch itself wrote, as if that were all.
        val before = stay() ?: throw behind()
        val answer = run(access)
        if (stay() != before) throw behind()
        checkStanding(app)
        return answer
    }

    private fun behind() = PlatformException("not_in_front", message = "Health data is read only while the App is on screen.")

    /** Reads the arguments, and gives what the call does once it may. */
    private fun prepare(method: String, args: Map<*, *>, type: HealthType, app: String, now: Long): suspend (HealthAccess) -> Map<String, Any?> =
        when (method) {
            "daily" -> {
                val days = Health.days(args, type, now, ZoneId.systemDefault());
                { access ->
                    // The store would add up what Hatch itself wrote before.
                    val readable = days.filter { it.end > (access.readableFrom ?: Long.MIN_VALUE) }
                    mapOf("days" to HealthDay.json(readable, totals(type, readable), type))
                }
            }
            "samples" -> {
                val page = Health.page(args, now);
                {
                    val (samples, next) = page.cut(store.starting(type, page.from, page.to, page.wants))
                    mapOf("samples" to samples.map { it.json(type, app) }, "next" to next)
                }
            }
            "latest" -> { _ -> mapOf("sample" to store.latest(type)?.json(type, app)) }
            "write" -> {
                val entries = Health.entries(args, type, now);
                { mapOf("ids" to store.write(type, entries, app)) }
            }
            else -> {
                val ids = Health.ids(args);
                { mapOf("removed" to store.remove(type, ids, app)) }
            }
        }

    private suspend fun totals(type: HealthType, days: List<HealthDay>): List<HealthTotal?> {
        if (days.isEmpty()) return emptyList()
        return when (type.kind) {
            HealthType.Kind.SLEEP -> SleepTotal.nights(store.touching(type, days.first().start, days.last().end), days)
            HealthType.Kind.PERIOD, HealthType.Kind.WORKOUT -> HealthDay.covered(days, store.touching(type, days.first().start, days.last().end))
            else -> store.totals(type, days)
        }
    }

    companion object {
        internal const val CALLS_PER_MINUTE = 60
        private const val MINUTE_MILLIS = 60_000L
    }
}
