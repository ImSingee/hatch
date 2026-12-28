package dev.hatch.app.core

import java.io.File
import java.nio.file.Files
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * The shared cases (`clients/phone-core/fixtures/health`), which every shell's
 * core runs, and the pages of `samples`, whose cursor is this shell's own.
 */
class HealthTest {
    private val fixture = Json.parse(File("../../fixtures/health/health.json").readText()) as Map<*, *>

    private fun cases(name: String): List<Map<*, *>> = (fixture[name] as List<*>).map { it as Map<*, *> }.also { assertTrue(it.size > 3, name) }

    private fun moment(value: Any?): Long = Instant.parse(value as String).toEpochMilli()

    private fun day(type: HealthType, date: String = "2027-03-10", zone: ZoneId = ZoneOffset.UTC): HealthDay =
        Health.days(mapOf("from" to date, "to" to date), type, 0, zone).single()

    private fun sample(id: String, start: Long, end: Long, value: HealthValue, source: String = "Watch", app: String? = null) =
        HealthSample(id, start, end, value, source, app = app)

    private fun assertRefused(name: String, call: () -> Unit) {
        assertEquals("invalid_argument", assertFailsWith<PlatformException>(name) { call() }.code, name)
    }

    /** Numbers as JSON has them: 250 and 250.0 are the same. */
    private fun plain(value: Map<*, *>?): Map<*, *>? = value?.mapValues { (_, it) -> (it as? Number)?.toDouble() ?: it }

    @Test
    fun theTypes() {
        val types = fixture["types"] as Map<*, *>
        assertEquals(types.keys, HealthType.entries.map { it.id }.toSet())
        assertEquals(fixture["activities"], WorkoutActivity.entries.map { it.id })
        for (type in HealthType.entries) {
            assertEquals(types[type.id], mapOf("kind" to type.kind.name.lowercase(), "unit" to type.unit, "writable" to type.isWritable), type.id)
        }
    }

    @Test
    fun theDays() {
        for (case in cases("days")) {
            val name = case["name"] as String
            val days = { Health.days(case["args"] as Map<*, *>, Health.type(case), moment(case["now"]), ZoneId.of(case["zone"] as String)) }
            val expected = case["expected"] as List<*>?
            if (expected == null) {
                assertRefused(name) { days() }
            } else {
                assertEquals(expected.map { it as Map<*, *> }.map { HealthDay(it["day"] as String, moment(it["start"]), moment(it["end"])) }, days(), name)
            }
        }
    }

    @Test
    fun whatAnAppMayWrite() {
        val now = (fixture["entriesNow"] as Number).toLong()
        for (case in cases("entries")) {
            val name = case["name"] as String
            val read = { Health.entries(mapOf("samples" to listOf(case["sample"])), Health.type(case), now) }
            val expected = case["expected"] as Map<*, *>?
            if (expected == null) {
                assertRefused(name) { read() }
            } else {
                val written = read().single()
                assertEquals(plain(expected), plain(written.value.json + mapOf("start" to written.start, "end" to written.end)), name)
            }
        }
    }

    @Test
    fun theMinutesPeriodsCover() {
        for (case in cases("covered")) {
            val samples = (case["periods"] as List<*>).map { it as List<*> }.map { sample("", moment(it[0]), moment(it[1]), HealthValue.Period) }
            val expected = (case["expected"] as Number?)?.let { HealthTotal.Sum(it.toDouble()) }
            assertEquals(listOf(expected), HealthDay.covered(listOf(day(HealthType.MINDFULNESS)), samples), case["name"] as String)
        }
    }

    @Test
    fun theTimeOfAWorkoutWithoutItsPauses() {
        for (case in cases("workouts")) {
            val name = case["name"] as String
            val start = moment(case["start"])
            val end = moment(case["end"])
            val minutes = (case["minutes"] as Number).toDouble()
            val active = (case["active"] as List<*>).map { it as List<*> }.map { HealthSpan(moment(it[0]), moment(it[1])) }
            val record = sample("a", start, end, HealthValue.Workout(WorkoutActivity.CYCLING)).copy(active = active)
            assertEquals(minutes, record.json(HealthType.WORKOUTS, "")["minutes"], name)
            // Another device recorded the first hour, without a pause.
            val other = sample("b", start, start + 3_600_000, HealthValue.Workout(WorkoutActivity.CYCLING))
            val days = listOf(day(HealthType.WORKOUTS))
            assertEquals(listOf<HealthTotal?>(HealthTotal.Sum(minutes)), HealthDay.covered(days, listOf(record)), name)
            val both = if (name.startsWith("a pause")) 105.0 else maxOf(minutes, 60.0)
            assertEquals(listOf<HealthTotal?>(HealthTotal.Sum(both)), HealthDay.covered(days, listOf(record, other)), name)
        }
    }

    /** Android's store names the pauses themselves. */
    @Test
    fun pausesAreTakenOut() {
        fun active(vararg pauses: Pair<Long, Long>) = HealthDay.active(0, 100, pauses.map { HealthSpan(it.first, it.second) }).map { it.start to it.end }
        assertEquals(listOf(0L to 100L), active())
        assertEquals(listOf(0L to 20L, 30L to 60L, 70L to 100L), active(60L to 70L, 20L to 30L))
        assertEquals(listOf(10L to 20L, 40L to 90L), active(-5L to 10L, 20L to 35L, 25L to 40L, 90L to 120L))
        assertEquals(emptyList(), active(0L to 100L))
    }

    @Test
    fun theMinutesOfANight() {
        for (case in cases("sleep")) {
            val name = case["name"] as String
            val day = day(HealthType.SLEEP, case["day"] as String? ?: "2027-03-10", ZoneId.of(case["zone"] as String? ?: "UTC"))
            val samples =
                (case["samples"] as List<*>).map { it as Map<*, *> }.map { record ->
                    val stage = SleepStage.entries.single { it.id == record["stage"] }
                    sample("", moment(record["start"]), moment(record["end"]), HealthValue.Sleep(stage), record["source"] as String)
                }
            // Whatever order the store has them in.
            for (order in listOf(samples, samples.reversed())) {
                val night = SleepTotal.nights(order, listOf(day)).single()
                assertEquals(plain(case["expected"] as Map<*, *>?), plain(night?.json), name)
            }
        }
    }

    @Test
    fun aDayHasNoPartOfAStep() {
        val days = Health.days(mapOf("days" to 2), HealthType.STEPS, 1_800_000_000_000, ZoneOffset.UTC)
        val totals = listOf(HealthTotal.Sum(11.93), null)
        assertEquals(listOf<Any?>(12.0), HealthDay.json(days, totals, HealthType.STEPS).map { it["sum"] })
        assertEquals(listOf<Any?>(11.93), HealthDay.json(days, totals, HealthType.DISTANCE).map { it["sum"] })
    }

    @Test
    fun aDayOfReadingsHasItsAverage() {
        val days = Health.days(mapOf("from" to "2027-03-09", "to" to "2027-03-11"), HealthType.BLOOD_OXYGEN, 0, ZoneOffset.UTC)
        fun averages(kind: HealthType.Kind, vararg samples: Pair<String, HealthValue>) =
            HealthDay.averages(days, samples.map { (at, value) -> sample("", moment(at), moment(at), value) }, kind)
        // The first is of the day before; midnight belongs to the day it begins.
        val readings =
            listOf("2027-03-08T23:59:59Z" to 1.0, "2027-03-11T00:00:00Z" to 90.0, "2027-03-09T00:00:00Z" to 96.0, "2027-03-09T23:59:59Z" to 99.0, "2027-03-12T00:00:00Z" to 1.0)
                .map { (at, value) -> at to HealthValue.Number(value) }.toTypedArray()
        assertEquals(listOf(HealthTotal.Spread(96.0, 99.0, 97.5), null, HealthTotal.Spread(90.0, 90.0, 90.0)), averages(HealthType.Kind.READING, *readings))
        assertEquals(listOf(HealthTotal.Average(97.5), null, HealthTotal.Average(90.0)), averages(HealthType.Kind.LEVEL, *readings))
        val pressures = arrayOf("2027-03-10T08:00:00Z" to HealthValue.Pressure(120.0, 80.0), "2027-03-10T20:00:00Z" to HealthValue.Pressure(110.0, 70.0))
        assertEquals(listOf(null, HealthTotal.Pressure(115.0, 75.0), null), averages(HealthType.Kind.PRESSURE, *pressures))
    }

    @Test
    fun whatIsEatenCountsForTheDayItStartsOn() {
        val days = Health.days(mapOf("from" to "2027-03-09", "to" to "2027-03-11"), HealthType.WATER, 0, ZoneOffset.UTC)
        fun glass(from: String, to: String, value: Double) = sample("", moment(from), moment(to), HealthValue.Number(value))
        val glasses =
            listOf(
                glass("2027-03-08T00:00:00Z", "2027-03-09T00:00:00Z", 2000.0),
                glass("2027-03-09T23:50:00Z", "2027-03-10T00:10:00Z", 250.0),
                glass("2027-03-09T08:00:00Z", "2027-03-09T08:00:00Z", 100.0),
                glass("2027-03-11T08:00:00Z", "2027-03-11T08:00:00Z", 0.0),
            )
        assertEquals(listOf(HealthTotal.Sum(350.0), null, HealthTotal.Sum(0.0)), HealthDay.sums(days, glasses))
    }

    @Test
    fun pagesGiveEveryRecordOnce() {
        val from = 1_800_000_000_000
        // Several start at once, more than a page of them.
        val store = listOf(0, 1, 1, 1, 1, 1, 2, 3).mapIndexed { index, at -> sample("id$index.0", from + at, from + 9, HealthValue.Number(1.0)) }
        var args: Map<String, Any?> = mapOf("from" to from, "to" to from + 10, "limit" to 2)
        val ids = mutableListOf<String>()
        for (turn in 0..9) {
            val page = Health.page(args, from + 60)
            val (samples, next) = page.cut(store.filter { it.start >= page.from && it.start < page.to }.take(page.wants))
            ids += samples.map { it.id }
            args = args + ("cursor" to (next ?: break))
        }
        assertEquals(store.map { it.id }, ids)
    }

    @Test
    fun aPageIsRefusedWhenItMakesNoSense() {
        val from = 1_800_000_000_000
        val nothing = org.json.JSONObject.NULL
        assertEquals(Health.Page(from, from + 5, 100, emptySet()), Health.page(mapOf("from" to from, "to" to nothing, "limit" to null, "cursor" to nothing), from + 5))
        for ((name, args) in
            mapOf(
                "no start" to emptyMap(),
                "backwards" to mapOf("from" to from, "to" to from - 1),
                "too many" to mapOf("from" to from, "limit" to 1001),
                "none" to mapOf("from" to from, "limit" to 0),
                "words for a cursor" to mapOf("from" to from, "cursor" to "next"),
                "a cursor of another time" to mapOf("from" to from, "cursor" to "0/a"),
            )) {
            assertRefused(name) { Health.page(args, from + 100_000) }
        }
    }

    @Test
    fun aRecordAsAnAppReadsIt() {
        val record = sample("a", 5, 5, HealthValue.Number(5.550_01 * 1.000_001), app = "tracker")
        val expected = mapOf("id" to "a", "start" to 5L, "end" to 5L, "value" to 5.55, "source" to "Watch", "own" to true)
        assertEquals(expected, record.json(HealthType.BLOOD_GLUCOSE, "tracker"))
        assertEquals(false, record.json(HealthType.BLOOD_GLUCOSE, "other")["own"])
        // Not to be compared with an iPhone's, which is another formula.
        assertEquals("rmssd", record.json(HealthType.HEART_RATE_VARIABILITY, "other")["measure"])
        assertEquals(mapOf("flow" to "light", "cycleStart" to null), HealthValue.Flow(MenstrualFlow.LIGHT, null).json)
    }

    /** The question names no other type, so a yes must not cover one: a newer client asks about it. */
    @Test
    fun aYesCoversOnlyTheTypesThisClientCanUse() {
        val store = NativeConsentStore(Files.createTempDirectory("health-consent").toFile())
        var asked = 0
        val gate = NativeConsentGate(store) { _, _, _, answer -> answer.complete(NativeConsentAnswer.YES).also { asked += 1 } }
        val some = mapOf("read" to listOf("steps", "aura", "resting-energy"), "write" to listOf("weight", "heart-rate-variability"))
        assertEquals(NativeConsentDecision.ALLOWED, gate.decide("app1", "Garden", "health", some))
        assertEquals(listOf(mapOf("read" to listOf("steps"), "write" to listOf("weight"))), store.entries().map { it.params })
        // There is nothing to ask about.
        assertNull(NativeConsent.scope("health", mapOf("read" to listOf("resting-energy"), "write" to emptyList())))
        assertEquals(1, asked)
    }

    @Test
    fun anAppIsLeftWithTheTypesTheDeviceHas() {
        fun granted(vararg read: String) = NativeGrants(listOf(NativeGrant("media"), NativeGrant("health", mapOf("read" to read.toList(), "write" to listOf("mindfulness")))))
        val has = { type: HealthType -> type != HealthType.MINDFULNESS }
        val expected = NativeGrants(listOf(NativeGrant("media"), NativeGrant("health", mapOf("read" to listOf("steps"), "write" to emptyList()))))
        assertEquals(expected, HealthType.onDevice(granted("mindfulness", "steps", "resting-energy", "aura"), has))
        assertNull(HealthType.onDevice(granted("mindfulness", "resting-energy"), has))
        // Nothing of health was granted at all: that is not the device's doing.
        assertEquals(NativeGrants.NONE, HealthType.onDevice(NativeGrants.NONE, has))
    }
}
