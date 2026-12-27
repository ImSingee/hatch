package dev.hatch.shell

import dev.hatch.app.core.AppScope
import dev.hatch.app.core.HealthDay
import dev.hatch.app.core.HealthEntry
import dev.hatch.app.core.HealthSample
import dev.hatch.app.core.HealthTotal
import dev.hatch.app.core.HealthType
import dev.hatch.app.core.HealthValue
import dev.hatch.app.core.NativeGrant
import dev.hatch.app.core.NativeGrants
import dev.hatch.app.core.PlatformException
import dev.hatch.app.core.SleepStage
import java.time.Instant
import java.time.ZoneId
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest

/** As `HealthHostTests` of the iOS client, but for what Android tells of reading. */
@OptIn(ExperimentalCoroutinesApi::class)
class HealthHostTest {
    private class Store : HealthStore {
        /** What the user said; a type without an answer was not asked about. */
        val read = mutableMapOf<HealthType, HealthAccess.State>()
        val write = mutableMapOf<HealthType, HealthAccess.State>()
        var readableFrom: Long? = null

        /** What the user does once asked. */
        var sheet: suspend Store.() -> Unit = { allow() }
        var whileReading: () -> Unit = {}
        var failure: PlatformException? = null
        var missing: HealthType? = null
        val questions = mutableListOf<Pair<List<HealthType>, List<HealthType>>>()
        var samples = listOf<HealthSample>()
        val written = mutableListOf<Pair<String, List<HealthEntry>>>()

        fun allow(state: HealthAccess.State = HealthAccess.State.ALLOWED) {
            for (type in questions.lastOrNull()?.first ?: HealthType.entries) read[type] = state
            for (type in questions.lastOrNull()?.second ?: HealthType.entries) write[type] = state
        }

        override fun supports(type: HealthType) = type != missing

        override fun look() = Unit

        override suspend fun access(reading: List<HealthType>, writing: List<HealthType>) =
            HealthAccess(
                reading.associateWith { read[it] ?: HealthAccess.State.NOT_ASKED },
                writing.associateWith { write[it] ?: HealthAccess.State.NOT_ASKED },
                readableFrom,
            )

        override suspend fun ask(reading: List<HealthType>, writing: List<HealthType>) {
            questions += reading to writing
            sheet()
        }

        override suspend fun totals(type: HealthType, days: List<HealthDay>) =
            days.indices.map { if (it == 0) null else HealthTotal.Sum(it.toDouble()) }

        override suspend fun touching(type: HealthType, from: Long, to: Long) = samples.filter { it.end > from && it.start < to }

        override suspend fun starting(type: HealthType, from: Long, to: Long, limit: Int) = samples.filter { it.start in from until to }.take(limit)

        override suspend fun latest(type: HealthType): HealthSample? {
            failure?.let { throw it }
            return samples.lastOrNull().also { whileReading() }
        }

        override suspend fun write(type: HealthType, entries: List<HealthEntry>, app: String): List<String> {
            written += app to entries
            return entries.indices.map { "new$it" }
        }

        override suspend fun remove(type: HealthType, ids: List<String>, app: String) = ids.size
    }

    private val store = Store()
    private var inFront = true
    private var running = true
    private var stay: Int? = 0
    private var consented = true
    private var signedIn = true
    private var time = 1_800_000_000_000
    private val weight = mapOf("type" to "weight", "samples" to listOf(mapOf("at" to 1_799_999_000_000, "value" to 71.5)))
    private val steps = mapOf("type" to "steps")

    private fun TestScope.calls() =
        HealthCalls(
            store,
            // As the client's: what fails in it ends nothing else.
            CoroutineScope(backgroundScope.coroutineContext + SupervisorJob(backgroundScope.coroutineContext[Job])),
            { consented && it.appId == "garden" },
            { signedIn },
            { inFront },
            { running },
            { stay },
            { time },
            StandardTestDispatcher(testScheduler),
        )

    private fun app(params: Map<String, List<String>> = mapOf("read" to listOf("steps", "sleep"), "write" to listOf("weight"))) =
        AppScope.of("garden", "dep1", emptyMap(), false, NativeGrants(listOf(NativeGrant("health", params))), "Garden")!!

    private suspend fun HealthCalls.code(method: String, args: Map<*, *>, app: AppScope = app()) = respond(method, args, app)["code"]

    @Test
    fun `only what is granted is used and asked for`() = runTest {
        val calls = calls()
        for ((method, type) in listOf("daily" to "weight", "latest" to "heart-rate", "samples" to "weight", "write" to "steps", "remove" to "sleep")) {
            assertEquals("type_not_granted", calls.code(method, mapOf("type" to type)), method)
        }
        assertEquals(emptyList(), store.questions)
        assertEquals(true, calls.respond("latest", steps, app())["ok"])
        assertEquals(listOf(listOf(HealthType.STEPS, HealthType.SLEEP) to listOf(HealthType.WEIGHT)), store.questions)
        // The system asks once.
        calls.respond("latest", steps, app())
        assertEquals(1, store.questions.size)
    }

    @Test
    fun `a type Android has no records of is never asked about, though it is granted`() = runTest {
        store.missing = HealthType.MINDFULNESS
        val app = app(mapOf("read" to listOf("steps", "resting-energy", "mindfulness", "aura"), "write" to listOf("weight", "exercise-minutes")))
        for (type in listOf("resting-energy", "mindfulness", "aura")) assertEquals("type_unsupported", calls().code("latest", mapOf("type" to type), app), type)
        val answer = calls().respond("request", emptyMap<String, Any>(), app)
        assertEquals(listOf(listOf(HealthType.STEPS) to listOf(HealthType.WEIGHT)), store.questions)
        assertEquals(mapOf("ok" to true, "answered" to true, "read" to mapOf("steps" to "allowed"), "write" to mapOf("weight" to "allowed")), answer)
    }

    @Test
    fun `what the system refuses to open is a failure of the call alone`() = runTest {
        val calls = calls()
        store.sheet = { throw SecurityException("requires a permission") }
        assertEquals("internal", calls.code("latest", steps))
        assertEquals("internal", calls.code("request", emptyMap<String, Any>()))
        // The next call asks again.
        store.sheet = { allow() }
        assertEquals(true, calls.respond("latest", steps, app())["ok"])
        assertEquals(3, store.questions.size)
    }

    @Test
    fun `calls made while the user is asked wait for the answer`() = runTest {
        val calls = calls()
        val answer = CompletableDeferred<Unit>()
        store.sheet = {
            // The system's screen covers the App.
            inFront = false
            answer.await()
            allow()
            inFront = true
        }
        val waiting = listOf(async { calls.code("latest", steps) }, async { calls.code("daily", steps + ("days" to 2)) }, async { calls.code("request", steps) })
        runCurrent()
        val late = async { calls.code("latest", steps) }
        runCurrent()
        answer.complete(Unit)
        assertEquals(listOf(null, null, null, null), (waiting + late).map { it.await() })
        assertEquals(1, store.questions.size)
    }

    /** The user takes as long as they like: meanwhile they withdraw the consent on the web, or the App ends. */
    @Test
    fun `what ended while the user was asked is not used`() = runTest {
        for ((end, expected) in listOf<Pair<() -> Unit, String>>({ consented = false } to "not_consented", { running = false } to "unavailable", { signedIn = false } to "unavailable")) {
            for ((method, args) in listOf("latest" to steps, "write" to weight)) {
                store.read.clear()
                store.write.clear()
                consented = true
                running = true
                signedIn = true
                store.sheet = {
                    end()
                    allow()
                }
                assertEquals(expected, calls().code(method, args), method)
            }
        }
        assertEquals(0, store.written.size)
    }

    @Test
    fun `an answer is held back when the consent ends while it is read`() = runTest {
        store.allow()
        store.samples = listOf(HealthSample("a", time, time, HealthValue.Number(71.0), "Scale"))
        store.whileReading = { consented = false }
        val answer = calls().respond("latest", steps, app())
        assertEquals("not_consented", answer["code"])
        assertNull(answer["sample"])
    }

    /** A store may answer there with less than all, and not say so. */
    @Test
    fun `nothing is read while Hatch is off the screen, not even for a moment`() = runTest {
        store.allow()
        store.samples = listOf(HealthSample("a", time, time, HealthValue.Number(71.0), "Scale"))
        stay = null
        val reads = mapOf("daily" to mapOf("from" to "2027-01-10", "to" to "2027-01-12"), "samples" to mapOf("from" to time - 1000, "to" to time), "latest" to emptyMap())
        for ((method, args) in reads) assertEquals("not_in_front", calls().code(method, steps + args), method)
        stay = 1
        store.whileReading = { stay = null }
        assertEquals("not_in_front", calls().code("latest", steps))
        // They were back before the answer.
        stay = 1
        store.whileReading = { stay = 2 }
        assertEquals("not_in_front", calls().code("latest", steps))
        store.whileReading = {}
        for ((method, args) in reads) assertNull(calls().code(method, steps + args), method)
    }

    /** The user closed the App right after they saved in it. */
    @Test
    fun `what needed no question is written after the App ended, but not after the session`() = runTest {
        store.allow()
        running = false
        inFront = false
        stay = null
        assertNull(calls().code("write", weight))
        assertEquals(1, store.written.size)
        assertNull(calls().code("remove", mapOf("type" to "weight", "ids" to listOf("a"))))
        stay = 1
        signedIn = false
        for ((method, args) in listOf("write" to weight, "remove" to mapOf("type" to "weight", "ids" to listOf("a")), "latest" to steps)) {
            assertEquals("unavailable", calls().code(method, args), method)
        }
        assertEquals(1, store.written.size)
    }

    @Test
    fun `a sheet put off is no answer`() = runTest {
        store.sheet = {}
        val request = calls().respond("request", emptyMap<String, Any>(), app())
        assertEquals(true, request["ok"])
        assertEquals(false, request["answered"])
        assertEquals("not_in_front", calls().code("latest", steps))
    }

    @Test
    fun `nobody is asked away from the App`() = runTest {
        inFront = false
        for (method in listOf("request", "latest")) assertEquals("not_in_front", calls().code(method, steps), method)
        assertEquals(emptyList(), store.questions)
        // Hatch may still be on screen, with another App.
        store.allow()
        assertNull(calls().code("latest", steps))
        // Nor asked again: the answer is what they said.
        store.allow(HealthAccess.State.REFUSED)
        assertEquals(true, calls().respond("request", steps, app())["answered"])
        assertEquals(emptyList(), store.questions)
    }

    @Test
    fun `only request asks about a refusal once more`() = runTest {
        store.sheet = { allow(HealthAccess.State.REFUSED) }
        assertEquals("not_allowed", calls().code("latest", steps))
        for ((method, args) in listOf("latest" to steps, "write" to weight, "remove" to mapOf("type" to "weight", "ids" to listOf("a")))) {
            assertEquals("not_allowed", calls().code(method, args), method)
        }
        assertEquals(1, store.questions.size)
        assertEquals(mapOf("steps" to "refused", "sleep" to "refused"), calls().respond("status", steps, app())["read"])
        store.sheet = { allow() }
        assertEquals(mapOf("steps" to "allowed", "sleep" to "allowed"), calls().respond("request", steps, app())["read"])
        assertEquals(2, store.questions.size)
        assertEquals(0, store.written.size)
    }

    @Test
    fun `a mistake is told before the user is asked`() = runTest {
        assertEquals("invalid_argument", calls().code("daily", steps + ("days" to 0)))
        assertEquals(emptyList(), store.questions)
    }

    @Test
    fun `status never asks`() = runTest {
        consented = false
        val expected = mapOf("ok" to true, "available" to true, "consent" to false, "read" to mapOf("steps" to "not-asked", "sleep" to "not-asked"), "write" to mapOf("weight" to "not-asked"))
        assertEquals(expected, calls().respond("status", emptyMap<String, Any>(), app()))
        assertEquals(emptyList(), store.questions)
    }

    @Test
    fun `days without data are left out, and those before the user lets Hatch read`() = runTest {
        store.allow()
        val days = { answer: Map<String, Any?> -> (answer["days"] as List<*>).map { (it as Map<*, *>)["sum"] } }
        assertEquals(listOf<Any?>(1.0, 2.0), days(calls().respond("daily", steps + ("days" to 3), app())))
        // From noon yesterday: that day has a part.
        val midnight = Instant.ofEpochMilli(time).atZone(ZoneId.systemDefault()).toLocalDate().atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli()
        store.readableFrom = midnight - 12 * 3_600_000
        assertEquals(listOf<Any?>(1.0), days(calls().respond("daily", steps + ("days" to 3), app())))
        store.readableFrom = midnight + 48 * 3_600_000
        assertEquals(emptyList(), days(calls().respond("daily", steps + ("days" to 3), app())))
        assertEquals(mapOf("steps" to store.readableFrom, "sleep" to store.readableFrom), calls().respond("status", steps, app())["readableFrom"])
    }

    @Test
    fun `nights come from the records of sleep`() = runTest {
        store.allow()
        val midnight = Instant.ofEpochMilli(time).atZone(ZoneId.systemDefault()).toLocalDate().atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli()
        fun sleep(from: Int, to: Int, stage: SleepStage) = HealthSample("$from", midnight + from * 3_600_000L, midnight + to * 3_600_000L, HealthValue.Sleep(stage), "Watch")
        store.samples = listOf(sleep(-22, -20, SleepStage.DEEP), sleep(-1, 6, SleepStage.ASLEEP))
        val days = calls().respond("daily", mapOf("type" to "sleep", "days" to 2), app())["days"] as List<*>
        assertEquals(listOf<Any?>(120, 420), days.map { (it as Map<*, *>)["asleep"] })
    }

    @Test
    fun `an App writes in its own name`() = runTest {
        store.allow()
        val sample = (weight["samples"] as List<*>).single()
        assertEquals(listOf("new0", "new1"), calls().respond("write", mapOf("type" to "weight", "samples" to listOf(sample, sample)), app())["ids"])
        val entry = HealthEntry(1_799_999_000_000, 1_799_999_000_000, HealthValue.Number(71.5))
        assertEquals(listOf("garden" to listOf(entry, entry)), store.written)
    }

    @Test
    fun `an App that asks without end is held back`() = runTest {
        store.allow()
        val calls = calls()
        repeat(HealthCalls.CALLS_PER_MINUTE) { assertNull(calls.code("latest", steps)) }
        assertEquals("busy", calls.code("latest", steps))
        time += 60_000
        assertNull(calls.code("latest", steps))
    }

    @Test
    fun `the store's own refusal reaches the App`() = runTest {
        store.allow()
        store.failure = PlatformException("not_in_front", message = "")
        assertEquals("not_in_front", calls().code("latest", steps))
    }
}
