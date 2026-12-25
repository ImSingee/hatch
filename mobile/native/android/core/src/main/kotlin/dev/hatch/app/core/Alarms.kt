package dev.hatch.app.core

import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZonedDateTime

/**
 * An alarm as an App sets it (`hatch.native.alarm.set`, `docs/alarms.md`):
 * once at a moment ([at]), or at a [time] of day, once or on [weekdays].
 */
data class Alarm(
    /** The App's own name for it. */
    val id: String,
    val title: String,
    /** Milliseconds since the epoch. */
    val at: Long?,
    /** `HH:MM`, in the zone the device is in then. */
    val time: String?,
    /** 1 (Monday) to 7 (Sunday), sorted; empty: once. */
    val weekdays: List<Int>,
) {
    fun json(): Map<String, Any?> =
        buildMap {
            put("id", id)
            put("title", title)
            at?.let { put("at", it) }
            time?.let { put("time", it) }
            if (weekdays.isNotEmpty()) put("weekdays", weekdays)
        }

    companion object {
        const val MAX_TITLE_LENGTH = 80

        /** The largest whole number JavaScript holds exactly. */
        private const val MAX_SAFE_INTEGER = 9_007_199_254_740_991.0
        private val ID = Regex("^[A-Za-z0-9_-]{1,64}$")
        private val TIME = Regex("^([01][0-9]|2[0-3]):[0-5][0-9]$")

        /** Line breaks and other controls, and marks that turn the direction of the text around them. */
        private val UNPRINTABLE = Regex("[\\p{Cntrl}\\u2028\\u2029\\u202A-\\u202E\\u2066-\\u2069]")

        private fun wrong(message: String): Nothing = throw PlatformException("invalid_argument", message = message)

        /** An id of an alarm, or null. */
        fun id(value: Any?): String? = (value as? String)?.takeIf(ID::matches)

        /** What the App asked for; throws `invalid_argument`. */
        fun read(args: Map<*, *>): Alarm {
            fun given(name: String): Any? = args[name].takeIf { it != org.json.JSONObject.NULL }
            val id = id(given("id")) ?: wrong("An alarm's id is 1 to 64 letters, digits, - or _.")
            val title = (given("title") as? String)?.trim() ?: wrong("An alarm needs a title.")
            if (title.isEmpty() || title.length > MAX_TITLE_LENGTH || UNPRINTABLE.containsMatchIn(title)) {
                wrong("An alarm's title is one line of 1 to $MAX_TITLE_LENGTH characters.")
            }
            val at =
                given("at")?.let { value ->
                    val number = (value as? Number)?.toDouble()
                    if (number == null || number % 1.0 != 0.0 || number !in 0.0..MAX_SAFE_INTEGER) wrong("An alarm's at is a time in Unix milliseconds.")
                    number.toLong()
                }
            val time =
                given("time")?.let { value -> (value as? String)?.takeIf(TIME::matches) ?: wrong("An alarm's time is HH:MM, from 00:00 to 23:59.") }
            val weekdays =
                given("weekdays")?.let { value ->
                    (value as? List<*> ?: wrong("An alarm's weekdays are a list.")).map { day ->
                        (day as? Number)?.toDouble()?.takeIf { it % 1.0 == 0.0 && it in 1.0..7.0 }?.toInt()
                            ?: wrong("An alarm's weekdays are 1 (Monday) to 7 (Sunday).")
                    }.distinct().sorted()
                }.orEmpty()
            if ((at == null) == (time == null)) wrong("An alarm needs either at or time.")
            if (at != null && weekdays.isNotEmpty()) wrong("Only an alarm with a time repeats on weekdays.")
            return Alarm(id, title, at, time, weekdays)
        }
    }
}

/** A set alarm: what the App asked for and when it rings [next]. */
data class AlarmRecord(
    val alarm: Alarm,
    /** Milliseconds since the epoch. */
    val next: Long,
    /** The date (`YYYY-MM-DD`) a time of day without weekdays is for: that date in whatever zone the device is in then. */
    val day: String? = null,
) {
    /** What becomes of an alarm looked at now. */
    data class Settled(
        /** Null: it is over. */
        val keeps: AlarmRecord?,
        /** It is due: it rings now. */
        val rings: Boolean = false,
        /**
         * When it should have rung, if nothing could ring it then: the
         * device was off, or the app was stopped. The first such time of a
         * repeating one, whose latest may still ring.
         */
        val missed: Long? = null,
    )

    /**
     * What becomes of it at [now] with the device in [zone]: as it is due,
     * at the app's start, after a restart of the device, or when its clock
     * or zone changed.
     */
    fun settle(now: Long, zone: ZoneId): Settled {
        // One that came due is judged by when it was set for, not by a zone the device is in only since.
        val due = if (next <= now) next else alarm.time?.takeIf { day != null }?.let { moment(LocalDate.parse(day), it, zone) } ?: next
        if (due > now) {
            return Settled(if (alarm.weekdays.isEmpty()) copy(next = due) else first(alarm, now, zone))
        }
        if (alarm.weekdays.isEmpty()) {
            return if (now - due <= LATE_MILLIS) Settled(null, rings = true) else Settled(null, missed = due)
        }
        // It may have been due again since.
        val latest = maxOf(due, last(alarm, now, zone))
        val rings = now - latest <= LATE_MILLIS
        return Settled(first(alarm, now, zone), rings, missed = due.takeIf { !rings || it < latest })
    }

    fun json(): Map<String, Any?> = mapOf("alarm" to alarm.json(), "next" to next) + (day?.let { mapOf("day" to it) } ?: emptyMap())

    companion object {
        /** How long an alarm rings, and how late it may start to. */
        const val LATE_MILLIS = 10 * 60_000L

        /** When [alarm] rings first after [now]; null for a moment that is past. */
        fun first(alarm: Alarm, now: Long, zone: ZoneId): AlarmRecord? {
            val time = alarm.time ?: return alarm.at!!.takeIf { it > now }?.let { AlarmRecord(alarm, it) }
            val today = Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
            // A day more than a week: today's may be past, and next week's is the same weekday.
            for (day in (0L..8L).map(today::plusDays)) {
                if (alarm.weekdays.isNotEmpty() && day.dayOfWeek.value !in alarm.weekdays) continue
                val next = moment(day, time, zone)
                if (next > now) return AlarmRecord(alarm, next, day.toString().takeIf { alarm.weekdays.isEmpty() })
            }
            return null
        }

        /** When a repeating [alarm] was due last, up to [now]. */
        private fun last(alarm: Alarm, now: Long, zone: ZoneId): Long {
            val today = Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
            return (0L..8L).map(today::minusDays).filter { it.dayOfWeek.value in alarm.weekdays }.map { moment(it, alarm.time!!, zone) }.first { it <= now }
        }

        /** A time the clocks skip that day is as much later; of one they repeat, the first. */
        private fun moment(day: LocalDate, time: String, zone: ZoneId): Long =
            ZonedDateTime.of(day, LocalTime.parse(time), zone).toInstant().toEpochMilli()

        /** As [json] wrote it; null for anything else. */
        fun from(value: Any?): AlarmRecord? =
            runCatching {
                val map = value as Map<*, *>
                val day = map["day"] as String?
                day?.let(LocalDate::parse)
                AlarmRecord(Alarm.read(map["alarm"] as Map<*, *>), (map["next"] as Number).toLong(), day)
            }.getOrNull()
    }
}
