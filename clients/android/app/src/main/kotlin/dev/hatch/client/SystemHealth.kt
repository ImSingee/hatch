package dev.hatch.client

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.content.pm.PackageManager
import android.health.connect.AggregateRecordsGroupedByDurationResponse
import android.health.connect.AggregateRecordsRequest
import android.health.connect.AggregateRecordsResponse
import android.health.connect.HealthConnectException
import android.health.connect.HealthConnectManager
import android.health.connect.InsertRecordsResponse
import android.health.connect.ReadRecordsRequestUsingFilters
import android.health.connect.ReadRecordsRequestUsingIds
import android.health.connect.ReadRecordsResponse
import android.health.connect.RecordIdFilter
import android.health.connect.TimeInstantRangeFilter
import android.health.connect.datatypes.AggregationType
import android.health.connect.datatypes.HeartRateRecord
import android.health.connect.datatypes.InstantRecord
import android.health.connect.datatypes.IntervalRecord
import android.health.connect.datatypes.Metadata
import android.health.connect.datatypes.Record
import android.health.connect.datatypes.SleepSessionRecord
import android.os.Build
import android.os.OutcomeReceiver
import android.os.UserManager
import androidx.annotation.RequiresApi
import dev.hatch.app.core.Health
import dev.hatch.app.core.HealthDay
import dev.hatch.app.core.HealthEntry
import dev.hatch.app.core.HealthSample
import dev.hatch.app.core.HealthTotal
import dev.hatch.app.core.HealthType
import dev.hatch.app.core.HealthValue
import dev.hatch.app.core.PlatformException
import dev.hatch.app.core.SleepStage
import dev.hatch.shell.HealthAccess
import dev.hatch.shell.HealthQuestions
import dev.hatch.shell.HealthStore
import dev.hatch.shell.HealthSystem
import java.time.Duration
import java.time.Instant
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executor
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext

/**
 * The health data of who holds the device, in Health Connect
 * (`docs/health.md`, "Android"). To it all Apps are one app, Hatch: which App
 * wrote a record is in the id Hatch gives it (`<App id>:<uuid>`).
 */
@RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
class SystemHealth(private val app: Context, private val manager: HealthConnectManager, private val permissions: HealthSystem) : HealthStore {
    private val questions = HealthQuestions(permissions, KeptHealthAnswers(app), HealthPermission.all, HealthPermission.history)

    init {
        questions.look(ended = permissionTaken())
    }

    /** When Hatch last ended because the user took a permission back, any of its own; the system ends an app then. */
    private fun permissionTaken(): Long? =
        app.getSystemService(ActivityManager::class.java).getHistoricalProcessExitReasons(null, 0, 0).filter { it.reason == ApplicationExitInfo.REASON_PERMISSION_CHANGE }.maxOfOrNull { it.timestamp }

    /** The names of the apps records come from. */
    private val labels = ConcurrentHashMap<String, String>()

    override fun supports(type: HealthType) = type.isOnAndroid && (type != HealthType.MINDFULNESS || HealthPermission.hasMindfulness)

    override fun look() = questions.look()

    override suspend fun access(reading: List<HealthType>, writing: List<HealthType>) =
        HealthAccess(
            questions.states(reading) { HealthPermission.of(it, writes = false) },
            questions.states(writing) { HealthPermission.of(it, writes = true) },
            questions.readableFrom,
        )

    override suspend fun ask(reading: List<HealthType>, writing: List<HealthType>) =
        questions.ask(
            (reading.map { HealthPermission.of(it, writes = false) } + writing.map { HealthPermission.of(it, writes = true) }).distinct(),
            reads = reading.isNotEmpty(),
        )

    // Reading

    override suspend fun starting(type: HealthType, from: Long, to: Long, limit: Int): List<HealthSample> =
        withContext(Dispatchers.IO) { starting(type, HealthRecords.of(type), from, to, limit) }

    private suspend fun <T : Record> starting(type: HealthType, records: HealthRecords<T>, from: Long, to: Long, limit: Int): List<HealthSample> {
        val found = mutableListOf<HealthSample>()
        // The store finds a record by its start: one that holds several may have begun before.
        val since = if (records.holdsMany) from - LEAD_MILLIS else from
        pages(type, records, since, to, ascending = true, first = limit) { page ->
            page.flatMapTo(found) { record -> samples(records, record).filter { it.start in from until to } }
            // What a record not read yet holds comes after this.
            val sure = start(page.last())
            found.count { it.start <= sure } < limit
        }
        return found.sortedBy { it.start }.take(limit)
    }

    override suspend fun latest(type: HealthType): HealthSample? = withContext(Dispatchers.IO) { latest(type, HealthRecords.of(type)) }

    private suspend fun <T : Record> latest(type: HealthType, records: HealthRecords<T>): HealthSample? {
        val end = System.currentTimeMillis() + DAY_MILLIS
        var newest: HealthSample? = null
        pages(type, records, 0, end, ascending = false, first = 10) { page ->
            // A record may hold nothing of this type: a meal without caffeine.
            newest = page.flatMap { samples(records, it) }.maxByOrNull { it.start }
            newest == null
        }
        val found = newest ?: return null
        // A longer record that began before may reach beyond.
        return if (records.holdsMany) starting(type, records, found.start, end, Int.MAX_VALUE).lastOrNull() else found
    }

    override suspend fun touching(type: HealthType, from: Long, to: Long): List<HealthSample> =
        withContext(Dispatchers.IO) { touching(type, HealthRecords.of(type), from, to) }

    private suspend fun <T : Record> touching(type: HealthType, records: HealthRecords<T>, from: Long, to: Long): List<HealthSample> {
        val found = mutableListOf<HealthSample>()
        pages(type, records, from - LONGEST_MILLIS, to, ascending = true, first = Health.MAX_PAGE) { page ->
            for (record in page) {
                val samples = samples(records, record)
                found += samples
                // The time in bed is all of the night, also where it names no stage.
                if (record is SleepSessionRecord) found += samples.first().copy(start = millis(record.startTime), end = millis(record.endTime), value = HealthValue.Sleep(SleepStage.IN_BED))
            }
            true
        }
        return found.filter { it.end > from && it.start < to }
    }

    override suspend fun totals(type: HealthType, days: List<HealthDay>): List<HealthTotal?> =
        withContext(Dispatchers.IO) {
            if (type == HealthType.HEART_RATE) {
                // So many that the store has to do it; it cuts the average to a whole number.
                val types = listOf(HeartRateRecord.BPM_MIN, HeartRateRecord.BPM_MAX, HeartRateRecord.BPM_AVG)
                return@withContext aggregates(type, types, days).map { day ->
                    val (min, max, average) = types.map { day[it]?.toDouble() }
                    if (min == null || max == null || average == null) null else HealthTotal.Spread(min, max, average)
                }
            }
            HealthRecords.of(type).sum?.let { return@withContext sums(type, it, days) }
            val samples = starting(type, days.first().start, days.last().end, Int.MAX_VALUE)
            // Of these the store makes 0 for a day of meals without caffeine, and counts what began the day before.
            if (type.kind == HealthType.Kind.INTAKE) HealthDay.sums(days, samples) else HealthDay.averages(days, samples, type.kind)
        }

    private suspend fun <V : Any> sums(type: HealthType, sum: HealthRecords.Sum<V>, days: List<HealthDay>) =
        aggregates(type, listOf(sum.type), days).map { day -> day[sum.type]?.let { HealthTotal.Sum(sum.number(it)) } }

    /**
     * The store's own totals, by the moments the days begin and end: its
     * grouping by days goes by the time zone each record was made in.
     */
    private suspend fun <V : Any> aggregates(type: HealthType, types: List<AggregationType<V>>, days: List<HealthDay>): List<Map<AggregationType<V>, V>> {
        fun request(from: Long, to: Long) = AggregateRecordsRequest.Builder<V>(range(from, to)).apply { types.forEach(::addAggregationType) }.build()
        val found = mutableMapOf<Long, Map<AggregationType<V>, V>>()
        // Days of 24 hours are asked for in one call, one the clocks changed on by itself.
        val runs = mutableListOf<MutableList<HealthDay>>()
        for (day in days) {
            val whole = day.end - day.start == DAY_MILLIS
            val run = runs.lastOrNull()?.takeIf { whole && it.last().end - it.last().start == DAY_MILLIS }
            if (run != null) run += day else runs += mutableListOf(day)
        }
        for (run in runs) {
            val first = run.first()
            if (run.size == 1) {
                val answer: AggregateRecordsResponse<V> = call(type, writes = false) { manager.aggregate(request(first.start, first.end), DIRECT, it) }
                found[first.start] = types.mapNotNull { key -> answer.get(key)?.let { key to it } }.toMap()
            } else {
                val answer: List<AggregateRecordsGroupedByDurationResponse<V>> =
                    call(type, writes = false) { manager.aggregateGroupByDuration(request(first.start, run.last().end), Duration.ofDays(1), DIRECT, it) }
                for (day in answer) found[millis(day.startTime)] = types.mapNotNull { key -> day.get(key)?.let { key to it } }.toMap()
            }
        }
        return days.map { found[it.start].orEmpty() }
    }

    /**
     * Gives [each] one page after another, never an empty one, until it
     * answers false or there is no more. The [first] page has as many records
     * as may do, any other as many as the store gives: every page is a call,
     * and those are counted for all Apps together.
     */
    private suspend fun <T : Record> pages(
        type: HealthType, records: HealthRecords<T>, from: Long, to: Long, ascending: Boolean, first: Int, each: (List<T>) -> Boolean,
    ) {
        if (from >= to) return
        var token = NO_PAGE
        var size = first.coerceAtMost(Health.MAX_PAGE)
        do {
            val request = ReadRecordsRequestUsingFilters.Builder(records.record).setTimeRangeFilter(range(from, to)).setPageSize(size)
            // A token has the order of the first page.
            if (token == NO_PAGE) request.setAscending(ascending) else request.setPageToken(token)
            val answer: ReadRecordsResponse<T> = call(type, writes = false) { manager.readRecords(request.build(), DIRECT, it) }
            token = answer.nextPageToken
            size = Health.MAX_PAGE
        } while ((answer.records.isEmpty() || each(answer.records)) && token != NO_PAGE)
    }

    /** What the record holds: more than one for a series, none where it has nothing of the type. */
    private fun <T : Record> samples(records: HealthRecords<T>, record: T): List<HealthSample> {
        val id = record.metadata.id
        val origin = record.metadata.dataOrigin.packageName.orEmpty()
        // Another app may give its records any id.
        val mark = record.metadata.clientRecordId?.takeIf { origin == app.packageName }
        val parts = records.read(record, mark)
        return parts.mapIndexed { index, part ->
            val source = labels.getOrPut(origin) { label(origin) }
            // Of its own only a record with one part is ever removed, by its id.
            val name = if (parts.size == 1) id else "$id.$index"
            val sample = HealthSample(name, millis(part.start), millis(part.end), part.value, source, origin, mark?.substringBefore(':'))
            if (part.pauses.isEmpty()) sample else sample.copy(active = HealthDay.active(sample.start, sample.end, part.pauses))
        }
    }

    private fun label(origin: String): String =
        try {
            app.packageManager.getApplicationInfo(origin, 0).loadLabel(app.packageManager).toString()
        } catch (_: PackageManager.NameNotFoundException) {
            // Removed since, or hidden from Hatch.
            origin
        }

    // Writing

    override suspend fun write(type: HealthType, entries: List<HealthEntry>, app: String): List<String> =
        withContext(Dispatchers.IO) {
            val build = HealthRecords.of(type).build
            // The App's clock may be ahead of this one a little; the store takes nothing that is.
            val now = System.currentTimeMillis()
            val records =
                try {
                    entries.map { it.copy(start = minOf(it.start, now), end = minOf(it.end, now)) }.map { entry ->
                        val start = if ((entry.value as? HealthValue.Flow)?.cycleStart == true) HealthRecords.CYCLE_START else ""
                        val metadata = Metadata.Builder().setClientRecordId("$app:${UUID.randomUUID()}$start").build()
                        build(entry, metadata)
                    }
                } catch (error: IllegalArgumentException) {
                    throw Health.wrong("The device's health store does not take that as ${type.id}: ${error.message}")
                }
            val answer: InsertRecordsResponse = call(type, writes = true) { manager.insertRecords(records, DIRECT, it) }
            answer.records.map { it.metadata.id }
        }

    override suspend fun remove(type: HealthType, ids: List<String>, app: String): Int =
        withContext(Dispatchers.IO) { remove(type, HealthRecords.of(type), ids, app) }

    private suspend fun <T : Record> remove(type: HealthType, records: HealthRecords<T>, ids: List<String>, app: String): Int {
        // The store refuses the whole call for one that is no id of a record.
        val known = ids.filter { runCatching { UUID.fromString(it) }.isSuccess }.distinct()
        if (known.isEmpty()) return 0
        val request = ReadRecordsRequestUsingIds.Builder(records.record).apply { known.forEach(::addId) }.build()
        val answer: ReadRecordsResponse<T> = call(type, writes = true) { manager.readRecords(request, DIRECT, it) }
        val own = answer.records.flatMap { samples(records, it) }.filter { it.app == app }.map { it.id }
        if (own.isEmpty()) return 0
        call<Void?>(type, writes = true) { manager.deleteRecords(own.map { id -> RecordIdFilter.fromId(records.record, id) }, DIRECT, it) }
        return own.size
    }

    /** One call of the store; its failure as the App hears it. */
    private suspend fun <R> call(type: HealthType, writes: Boolean, call: (OutcomeReceiver<R, HealthConnectException>) -> Unit): R =
        try {
            suspendCancellableCoroutine { waiting ->
                call(
                    object : OutcomeReceiver<R, HealthConnectException> {
                        override fun onResult(result: R) = waiting.resume(result)

                        override fun onError(error: HealthConnectException) = waiting.resumeWithException(error)
                    }
                )
            }
        } catch (error: HealthConnectException) {
            throw when (error.errorCode) {
                // The same words, whether the user took the permission back or Hatch is not in front.
                HealthConnectException.ERROR_SECURITY ->
                    if (permissions.isAllowed(HealthPermission.of(type, writes))) {
                        PlatformException("not_in_front", message = "Health data is read only while the App is on screen.")
                    } else {
                        PlatformException("not_allowed", message = "The user does not let Hatch ${if (writes) "write" else "read"} ${type.id}.")
                    }
                HealthConnectException.ERROR_RATE_LIMIT_EXCEEDED -> PlatformException("busy", message = "The device's health store takes no more calls now.")
                HealthConnectException.ERROR_INVALID_ARGUMENT -> Health.wrong("The device's health store does not take that: ${error.message}")
                HealthConnectException.ERROR_IO, HealthConnectException.ERROR_REMOTE, HealthConnectException.ERROR_DATA_SYNC_IN_PROGRESS ->
                    PlatformException("unavailable", message = "The device's health store does not answer now.")
                else -> PlatformException("internal", message = "The device's health store failed: ${error.message}")
            }
        }

    companion object {
        /** Null where the device or this profile has no Health Connect of its own, and in the app of an App that does not use it. */
        fun of(app: Context, screen: () -> ShellActivity?): SystemHealth? {
            // In a work or private profile the system has a store, but never asks the user.
            if (!isDeclared(app) || app.getSystemService(UserManager::class.java).isProfile) return null
            return app.getSystemService(HealthConnectManager::class.java)?.let { SystemHealth(app, it, SystemHealthPermissions(app, screen)) }
        }

        private fun isDeclared(app: Context): Boolean =
            app.packageManager.getPackageInfo(app.packageName, PackageManager.GET_PERMISSIONS).requestedPermissions.orEmpty().any {
                it.startsWith("android.permission.health.")
            }

        private val DIRECT = Executor(Runnable::run)
        private const val NO_PAGE = -1L
        private const val DAY_MILLIS = 24 * 60 * 60_000L

        /** How long before its last sample a series may have begun. */
        private const val LEAD_MILLIS = DAY_MILLIS

        /** How long a night, a workout or a mindful time that began before a day may be to count for it. */
        private const val LONGEST_MILLIS = 7 * DAY_MILLIS

        private fun range(from: Long, to: Long) =
            TimeInstantRangeFilter.Builder().setStartTime(Instant.ofEpochMilli(maxOf(from, 0))).setEndTime(Instant.ofEpochMilli(to)).build()

        private fun millis(at: Instant) = at.toEpochMilli()

        private fun start(record: Record): Long = millis(if (record is IntervalRecord) record.startTime else (record as InstantRecord).time)
    }
}
