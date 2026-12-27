package dev.hatch.app.core

import java.time.LocalDate
import java.time.ZoneId

/**
 * A day of `daily`, in Unix milliseconds: from midnight to midnight where the
 * device is, or for sleep from 18:00 the evening before to 18:00, so that a
 * night counts whole for the day it ends on.
 */
data class HealthDay(
    /** `YYYY-MM-DD`. */
    val name: String,
    val start: Long,
    /** Where the next day starts. */
    val end: Long,
) {
    /** The part of a period in this day. */
    internal fun clip(span: HealthSpan): HealthSpan? = HealthSpan(maxOf(span.start, start), minOf(span.end, end)).takeIf { it.start < it.end }

    companion object {
        private const val EVENING = 18

        internal fun of(date: LocalDate, type: HealthType, zone: ZoneId): HealthDay {
            val begin =
                if (type.kind == HealthType.Kind.SLEEP) { day: LocalDate -> day.minusDays(1).atTime(EVENING, 0).atZone(zone) }
                // The first moment of the day, where the clocks skip midnight.
                else { day: LocalDate -> day.atStartOfDay(zone) }
            return HealthDay(date.toString(), begin(date).toInstant().toEpochMilli(), begin(date.plusDays(1)).toInstant().toEpochMilli())
        }

        /**
         * The days that have something; one without is left out, as nobody can
         * tell none from not known.
         */
        fun json(days: List<HealthDay>, totals: List<HealthTotal?>, type: HealthType): List<Map<String, Any?>> =
            days.zip(totals).mapNotNull { (day, total) ->
                // A walk over midnight is divided, and with it a step.
                val whole = if (type.unit == "count" && total is HealthTotal.Sum) HealthTotal.Sum(Math.round(total.sum).toDouble()) else total
                whole?.let { it.json + ("day" to day.name) }
            }

        /**
         * The minutes of each day that [samples] cover, each minute once,
         * however many records name it, and none in which a workout was paused.
         */
        fun covered(days: List<HealthDay>, samples: List<HealthSample>): List<HealthTotal?> =
            days.map { day ->
                val millis = covered(samples.flatMap { it.active }.mapNotNull(day::clip))
                if (millis > 0) HealthTotal.Sum(millis / 60_000.0) else null
            }

        /** What each of [days], which follow one another, comes to of the samples that start in it; null for one with none. */
        private fun <R : Any> each(days: List<HealthDay>, samples: List<HealthSample>, total: (List<HealthValue>) -> R): List<R?> {
            val sorted = samples.sortedBy { it.start }
            var next = 0
            return days.map { day ->
                while (next < sorted.size && sorted[next].start < day.start) next++
                val first = next
                while (next < sorted.size && sorted[next].start < day.end) next++
                if (first == next) null else total(sorted.subList(first, next).map { it.value })
            }
        }

        private fun numbers(values: List<HealthValue>) = values.filterIsInstance<HealthValue.Number>().map { it.value }

        /** The days of a type of single readings whose store adds up none itself. */
        fun averages(days: List<HealthDay>, samples: List<HealthSample>, kind: HealthType.Kind): List<HealthTotal?> =
            each(days, samples) { values ->
                if (kind == HealthType.Kind.PRESSURE) {
                    val pressures = values.filterIsInstance<HealthValue.Pressure>()
                    return@each HealthTotal.Pressure(pressures.map { it.systolic }.average(), pressures.map { it.diastolic }.average())
                }
                val numbers = numbers(values)
                if (kind == HealthType.Kind.READING) HealthTotal.Spread(numbers.min(), numbers.max(), numbers.average()) else HealthTotal.Average(numbers.average())
            }

        /** The days of a type to add up, each sample whole for the day it starts on. */
        fun sums(days: List<HealthDay>, samples: List<HealthSample>): List<HealthTotal?> =
            each(days, samples) { HealthTotal.Sum(numbers(it).sum()) }

        internal fun covered(spans: List<HealthSpan>): Long {
            var millis = 0L
            var reached = Long.MIN_VALUE
            for (span in spans.sortedBy { it.start }) {
                if (span.end <= reached) continue
                millis += span.end - maxOf(reached, span.start)
                reached = span.end
            }
            return millis
        }

        /** The time from [start] to [end] without [pauses], which may overlap and reach beyond it. */
        fun active(start: Long, end: Long, pauses: List<HealthSpan>): List<HealthSpan> {
            val spans = mutableListOf<HealthSpan>()
            var since = start
            for (pause in pauses.sortedBy { it.start }) {
                if (pause.start > since) spans += HealthSpan(since, minOf(pause.start, end))
                since = maxOf(since, pause.end)
                if (since >= end) break
            }
            if (since < end) spans += HealthSpan(since, end)
            return spans
        }
    }
}

/**
 * The minutes of a night. Phone, watch and other apps each record it, in
 * periods that overlap: at any moment the record of the source that knows the
 * night best counts, and others only where it has none.
 */
class SleepTotal private constructor(private val millis: Map<SleepStage, Long>) {
    val json: Map<String, Any?>
        get() {
            fun minutes(vararg stages: SleepStage) = Math.round(stages.sumOf { millis[it] ?: 0L } / 60_000.0).toInt()
            return mapOf(
                "asleep" to minutes(SleepStage.ASLEEP, SleepStage.LIGHT, SleepStage.DEEP, SleepStage.REM),
                "light" to minutes(SleepStage.LIGHT),
                "deep" to minutes(SleepStage.DEEP),
                "rem" to minutes(SleepStage.REM),
                "awake" to minutes(SleepStage.AWAKE),
                "inBed" to minutes(SleepStage.IN_BED),
            )
        }

    override fun equals(other: Any?) = other is SleepTotal && other.millis == millis

    override fun hashCode() = millis.hashCode()

    override fun toString() = millis.toString()

    private class Period(val stage: SleepStage, val span: HealthSpan)

    companion object {
        private val STAGED = setOf(SleepStage.LIGHT, SleepStage.DEEP, SleepStage.REM)
        private val SLEEPING = STAGED + SleepStage.ASLEEP

        /** Of what one source says of the same moment, the first: the most exact. */
        private val PRECEDENCE = listOf(SleepStage.DEEP, SleepStage.REM, SleepStage.LIGHT, SleepStage.AWAKE, SleepStage.ASLEEP)

        /** The night of each of [days], which follow one another. */
        fun nights(samples: List<HealthSample>, days: List<HealthDay>): List<HealthTotal?> {
            // A year has tens of thousands of records: each day only sees its own.
            val sorted = samples.sortedBy { it.start }
            var next = 0
            val open = mutableListOf<HealthSample>()
            return days.map { day ->
                open.removeAll { it.end <= day.start }
                while (next < sorted.size && sorted[next].start < day.end) open += sorted[next++]
                of(open, day)?.let(HealthTotal::Sleep)
            }
        }

        /** Null when nothing was recorded that day. */
        internal fun of(samples: List<HealthSample>, day: HealthDay): SleepTotal? {
            val sources = sortedMapOf<String, MutableList<Period>>()
            for (sample in samples) {
                val stage = (sample.value as? HealthValue.Sleep)?.stage ?: continue
                val span = day.clip(HealthSpan(sample.start, sample.end)) ?: continue
                sources.getOrPut(sample.origin) { mutableListOf() } += Period(stage, span)
            }
            if (sources.isEmpty()) return null
            fun time(periods: List<Period>, stages: Set<SleepStage>) = HealthDay.covered(periods.filter { it.stage in stages }.map { it.span })
            // Whoever tells the stages of most of it knows it best, then
            // whoever saw most of it, then by name: the sort is stable.
            val ranked =
                sources.values
                    .sortedWith(compareByDescending<List<Period>> { time(it, STAGED) }.thenByDescending { time(it, SLEEPING) })
                    .map { periods -> periods.filter { it.stage != SleepStage.IN_BED } }
            val millis = mutableMapOf<SleepStage, Long>()
            val edges = ranked.flatten().flatMap { listOf(it.span.start, it.span.end) }.distinct().sorted()
            for ((from, to) in edges.zipWithNext()) {
                val stages =
                    ranked.firstNotNullOfOrNull { periods ->
                        periods.filter { from >= it.span.start && from < it.span.end }.map { it.stage }.ifEmpty { null }
                    } ?: continue
                val stage = PRECEDENCE.first { it in stages }
                millis[stage] = (millis[stage] ?: 0L) + to - from
            }
            millis[SleepStage.IN_BED] = HealthDay.covered(sources.values.flatten().map { it.span })
            return SleepTotal(millis)
        }
    }
}
