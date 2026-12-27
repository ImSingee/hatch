package dev.hatch.client

import android.accessibilityservice.AccessibilityService
import android.content.Intent
import android.health.connect.HealthConnectException
import android.health.connect.HealthConnectManager
import android.health.connect.InsertRecordsResponse
import android.health.connect.TimeInstantRangeFilter
import android.health.connect.datatypes.ExerciseSegment
import android.health.connect.datatypes.ExerciseSegmentType
import android.health.connect.datatypes.ExerciseSessionRecord
import android.health.connect.datatypes.ExerciseSessionType
import android.health.connect.datatypes.HeartRateRecord
import android.health.connect.datatypes.Metadata
import android.health.connect.datatypes.Record
import android.health.connect.datatypes.SleepSessionRecord
import android.health.connect.datatypes.SleepSessionRecord.StageType
import android.os.OutcomeReceiver
import android.view.accessibility.AccessibilityNodeInfo
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.SdkSuppress
import androidx.test.platform.app.InstrumentationRegistry
import dev.hatch.app.core.Health
import dev.hatch.app.core.HealthDay
import dev.hatch.app.core.HealthEntry
import dev.hatch.app.core.HealthTotal
import dev.hatch.app.core.HealthType
import dev.hatch.app.core.HealthValue
import dev.hatch.app.core.MenstrualFlow
import dev.hatch.app.core.PlatformException
import dev.hatch.app.core.SleepStage
import dev.hatch.app.core.SleepTotal
import dev.hatch.app.core.WorkoutActivity
import dev.hatch.shell.HealthAccess
import dev.hatch.shell.HealthStore
import java.time.Instant
import java.time.ZoneId
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/**
 * What the Apps get of the device's own Health Connect. Its records outlive
 * the app that wrote them, so each test works on days of the past and clears
 * what Hatch has there. The permissions come from the system's sheet: totals
 * stay empty for one given in any other way.
 */
@RunWith(AndroidJUnit4::class)
@SdkSuppress(minSdkVersion = 34)
class HealthTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val app = instrumentation.targetContext.applicationContext as HatchApplication
    private val manager = app.getSystemService(HealthConnectManager::class.java)
    private lateinit var activity: ShellActivity
    private lateinit var store: HealthStore
    private lateinit var types: List<HealthType>

    /** Three days, the middle one of 23 hours. */
    private val berlin = ZoneId.of("Europe/Berlin")
    private val start = moment("2026-03-28T00:00:00+01:00")

    private fun moment(at: String) = java.time.OffsetDateTime.parse(at).toInstant().toEpochMilli()

    private fun days(type: HealthType): List<HealthDay> =
        Health.days(mapOf("from" to "2026-03-28", "to" to "2026-03-30"), type, moment("2026-04-01T00:00:00Z"), berlin)

    @Before
    fun open() {
        activity = instrumentation.startActivitySync(Intent(app, ShellActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as ShellActivity
        store = assertNotNull(app.shell.health)
        types = HealthType.entries.filter(store::supports)
        allow()
        clear()
    }

    @After
    fun close() {
        clear()
        instrumentation.runOnMainSync(activity::finish)
    }

    private fun <T> call(block: suspend () -> T): T = runBlocking(Dispatchers.Main) { withTimeout(60_000) { block() } }

    /** Answers the system's sheet with yes to everything, if it was not yet. */
    private fun allow() {
        val writing = types.filter { it.isWritable }
        val asking = app.shell.scope.async { store.ask(types, writing) }
        val end = System.nanoTime() + TimeUnit.SECONDS.toNanos(60)
        while (!asking.isCompleted) {
            check(System.nanoTime() < end) { "the sheet did not go" }
            val root: AccessibilityNodeInfo? = instrumentation.uiAutomation.rootInActiveWindow
            if (root != null && root.packageName != app.packageName) {
                val all = root.nodes().find { it.isCheckable && !it.isChecked && it.isClickable } ?: root.nodes().find { it.text?.toString() == "Allow all" }?.clickable()?.takeIf { row -> row.nodes().any { it.isCheckable && !it.isChecked } }
                val yes = root.nodes().find { it.text?.toString() == "Allow" }?.clickable()?.takeIf { it.isEnabled }
                (all ?: yes)?.performAction(AccessibilityNodeInfo.ACTION_CLICK)
            }
            Thread.sleep(300)
        }
        val access = call { store.access(types, writing) }
        assertEquals(setOf(HealthAccess.State.ALLOWED), (access.reading.values + access.writing.values).toSet())
        assertEquals(null, access.readableFrom)
    }

    private fun AccessibilityNodeInfo.nodes(): Sequence<AccessibilityNodeInfo> = sequence {
        yield(this@nodes)
        for (index in 0 until childCount) getChild(index)?.let { yieldAll(it.nodes()) }
    }

    private fun AccessibilityNodeInfo.clickable(): AccessibilityNodeInfo? = generateSequence(this) { it.parent }.find { it.isClickable }

    private suspend fun <R> system(call: (OutcomeReceiver<R, HealthConnectException>) -> Unit): R = suspendCancellableCoroutine { waiting ->
        call(
            object : OutcomeReceiver<R, HealthConnectException> {
                override fun onResult(result: R) = waiting.resume(result)

                override fun onError(error: HealthConnectException) = waiting.resumeWithException(error)
            }
        )
    }

    /** Hatch's own records of the days here. */
    private fun clear() = call {
        val range = TimeInstantRangeFilter.Builder().setStartTime(Instant.ofEpochMilli(start - 10 * DAY)).setEndTime(Instant.ofEpochMilli(start + 5 * DAY)).build()
        for (type in types.filter { it.isWritable }) system<Void?> { manager.deleteRecords(HealthRecords.of(type).record, range, Runnable::run, it) }
    }

    private fun insert(vararg records: Record) = call { system<InsertRecordsResponse> { manager.insertRecords(records.toList(), Runnable::run, it) } }

    private fun mark() = Metadata.Builder().build()

    private fun value(type: HealthType): HealthValue =
        when (type.kind) {
            HealthType.Kind.PRESSURE -> HealthValue.Pressure(121.0, 79.0)
            HealthType.Kind.SLEEP -> HealthValue.Sleep(SleepStage.DEEP)
            HealthType.Kind.WORKOUT -> HealthValue.Workout(WorkoutActivity.ROWING)
            HealthType.Kind.FLOW -> HealthValue.Flow(MenstrualFlow.MEDIUM, cycleStart = true)
            HealthType.Kind.PERIOD -> HealthValue.Period
            else ->
                HealthValue.Number(
                    when (type) {
                        HealthType.HEIGHT -> 1.74
                        HealthType.BODY_TEMPERATURE -> 36.6
                        HealthType.BLOOD_GLUCOSE -> 5.4
                        HealthType.WEIGHT, HealthType.LEAN_BODY_MASS -> 61.5
                        else -> 42.0
                    }
                )
        }

    private val HealthType.isPeriod
        get() = kind in setOf(HealthType.Kind.AMOUNT, HealthType.Kind.PERIOD, HealthType.Kind.WORKOUT, HealthType.Kind.SLEEP)

    private fun number(value: Double) = HealthValue.Number(value)

    @Test
    fun whereTheSystemAsksNoMoreItsSettingsOpenUntilTheUserIsBack() {
        val opened = app.shell.scope.async { activity.openHealthSettings() }
        fun front() = instrumentation.uiAutomation.rootInActiveWindow?.packageName?.toString()
        val end = System.nanoTime() + TimeUnit.SECONDS.toNanos(20)
        while (front()?.contains("healthconnect") != true) {
            check(System.nanoTime() < end) { "Health Connect did not open, but ${front()}" }
            Thread.sleep(200)
        }
        assertFalse(opened.isCompleted)
        instrumentation.uiAutomation.performGlobalAction(AccessibilityService.GLOBAL_ACTION_BACK)
        call { opened.await() }
    }

    @Test
    fun everyTypeComesBackAsItWasWrittenAndIsRemovedByItsAppAlone() {
        for (type in types.filter { it.isWritable }) {
            val at = start + 9 * HOUR
            val end = if (type.isPeriod) at + HOUR else at
            val ids = call { store.write(type, listOf(HealthEntry(at, end, value(type))), "garden") }
            val read = call { store.starting(type, at, at + 1, 10) }.single()
            assertEquals(ids, listOf(read.id), type.id)
            assertEquals(listOf(at, end), listOf(read.start, read.end), type.id)
            // As an App gets it: conversions between units leave digits.
            assertEquals(value(type).json, read.value.json, type.id)
            assertEquals("garden", read.app, type.id)
            assertEquals(HostText.appName(app), read.source, type.id)
            when (type.kind) {
                HealthType.Kind.AMOUNT, HealthType.Kind.INTAKE -> assertEquals(listOf(value(type).json["value"], null, null), call { store.totals(type, days(type)) }.map { it?.json?.get("sum") }, type.id)
                HealthType.Kind.READING, HealthType.Kind.LEVEL -> assertEquals(listOf(value(type).json["value"], null, null), call { store.totals(type, days(type)) }.map { it?.json?.get("average") }, type.id)
                else -> Unit
            }

            assertEquals(0, call { store.remove(type, ids + "no-id", "kitchen") }, type.id)
            assertEquals(1, call { store.remove(type, ids + "no-id", "garden") }, type.id)
            assertEquals(emptyList(), call { store.starting(type, at, at + 1, 10) }, type.id)
        }
    }

    @Test
    fun aDayHasItsOwnPartOfWhatCrossesMidnightAlsoAsTheClocksChange() {
        val (_, short, last) = days(HealthType.STEPS)
        assertEquals(23 * HOUR, short.end - short.start)
        // A quarter before midnight, three after; and at both ends of the short day.
        for ((midnight, steps) in listOf(short.start to 400.0, last.start to 800.0)) {
            call { store.write(HealthType.STEPS, listOf(HealthEntry(midnight - HOUR / 4, midnight + 3 * HOUR / 4, number(steps))), "garden") }
        }
        assertEquals(listOf(100.0, 500.0, 600.0), call { store.totals(HealthType.STEPS, days(HealthType.STEPS)) }.map { (it as HealthTotal.Sum).sum })
        // Of the same moments, once.
        call { store.write(HealthType.STEPS, listOf(HealthEntry(short.start - HOUR / 4, short.start + 3 * HOUR / 4, number(400.0))), "garden") }
        assertEquals(100.0, (call { store.totals(HealthType.STEPS, days(HealthType.STEPS)) }.first() as HealthTotal.Sum).sum)
    }

    @Test
    fun aSeriesIsItsReadings() {
        val midnight = days(HealthType.HEART_RATE)[1].start
        val beats = List(60) { Instant.ofEpochMilli(midnight + (it - 30) * 60_000L) to 60L + it }
        val record = HeartRateRecord.Builder(mark(), beats.first().first, beats.last().first.plusSeconds(1), beats.map { (at, bpm) -> HeartRateRecord.HeartRateSample(bpm, at) }).build()
        insert(record)
        // The record began the day before.
        val read = call { store.starting(HealthType.HEART_RATE, midnight, midnight + HOUR, 5) }
        assertEquals(List(5) { midnight + it * 60_000L to number(90.0 + it) }, read.map { it.start to it.value })
        assertEquals(5, read.map { it.id }.toSet().size)
        assertEquals(null, read.first().app)
        assertEquals(listOf(HealthTotal.Spread(60.0, 89.0, 74.0), HealthTotal.Spread(90.0, 119.0, 104.0), null), call { store.totals(HealthType.HEART_RATE, days(HealthType.HEART_RATE)) })
    }

    @Test
    fun moreThanOnePageOfTheStoreIsReadToItsEnd() {
        val levels = List(2_500) { HealthEntry(start + it * 30_000L, start + it * 30_000L, number(if (it < 2_000) 96.0 else 99.0)) }
        levels.chunked(Health.MAX_ENTRIES).forEach { part -> call { store.write(HealthType.BLOOD_OXYGEN, part, "garden") } }
        assertEquals(listOf(HealthTotal.Spread(96.0, 99.0, 96.6), null, null), call { store.totals(HealthType.BLOOD_OXYGEN, days(HealthType.BLOOD_OXYGEN)) })
        assertEquals(levels.map { it.start }.take(1_001), call { store.starting(HealthType.BLOOD_OXYGEN, start, start + DAY, 1_001) }.map { it.start })
    }

    @Test
    fun aNightHasItsStagesAndTheTimeInBed() {
        val begin = start - HOUR
        val parts = listOf(StageType.STAGE_TYPE_AWAKE_IN_BED, StageType.STAGE_TYPE_SLEEPING_LIGHT, StageType.STAGE_TYPE_SLEEPING_DEEP, StageType.STAGE_TYPE_SLEEPING_REM)
        val stages = parts.mapIndexed { index, stage -> SleepSessionRecord.Stage(Instant.ofEpochMilli(begin + index * HOUR), Instant.ofEpochMilli(begin + (index + 1) * HOUR), stage) }
        // An hour more in bed than it names stages for.
        insert(SleepSessionRecord.Builder(mark(), Instant.ofEpochMilli(begin), Instant.ofEpochMilli(begin + 5 * HOUR)).setStages(stages).build())
        val days = days(HealthType.SLEEP)
        val night = SleepTotal.nights(call { store.touching(HealthType.SLEEP, days.first().start, days.last().end) }, days).map { it?.json }
        assertEquals(listOf(mapOf("asleep" to 180, "light" to 60, "deep" to 60, "rem" to 60, "awake" to 60, "inBed" to 300), null, null), night)
        assertEquals(listOf(SleepStage.AWAKE, SleepStage.LIGHT, SleepStage.DEEP, SleepStage.REM), call { store.starting(HealthType.SLEEP, begin, start + DAY, 10) }.map { (it.value as HealthValue.Sleep).stage })
    }

    @Test
    fun aWorkoutIsWithoutItsPauses() {
        val at = Instant.ofEpochMilli(start + 9 * HOUR)
        val pause = ExerciseSegment.Builder(at.plusSeconds(600), at.plusSeconds(1_500), ExerciseSegmentType.EXERCISE_SEGMENT_TYPE_PAUSE).build()
        val other = ExerciseSegment.Builder(at.plusSeconds(1_500), at.plusSeconds(3_600), ExerciseSegmentType.EXERCISE_SEGMENT_TYPE_RUNNING_TREADMILL).build()
        insert(ExerciseSessionRecord.Builder(mark(), at, at.plusSeconds(3_600), ExerciseSessionType.EXERCISE_SESSION_TYPE_RUNNING_TREADMILL).setSegments(listOf(pause, other)).build())
        val read = call { store.starting(HealthType.WORKOUTS, start, start + DAY, 10) }.single().json(HealthType.WORKOUTS, "garden")
        assertEquals(listOf<Any?>("running", 45.0, false), listOf(read["activity"], read["minutes"], read["own"]))
    }

    @Test
    fun whatTheStoreDoesNotTakeWritesNothing() {
        val at = start + 9 * HOUR
        val wrong = listOf(HealthEntry(at, at, number(60.0)), HealthEntry(at, at, number(400.0)))
        val failure = assertFailsWith<PlatformException> { call { store.write(HealthType.HEART_RATE, wrong, "garden") } }
        assertEquals("invalid_argument", failure.code)
        assertEquals(emptyList(), call { store.starting(HealthType.HEART_RATE, start, start + DAY, 10) })
        val none = HealthEntry(at, at, HealthValue.Flow(MenstrualFlow.NONE, cycleStart = false))
        assertEquals("invalid_argument", assertFailsWith<PlatformException> { call { store.write(HealthType.MENSTRUATION, listOf(none), "garden") } }.code)
    }

    private companion object {
        const val HOUR = 60 * 60_000L
        const val DAY = 24 * HOUR
    }
}
