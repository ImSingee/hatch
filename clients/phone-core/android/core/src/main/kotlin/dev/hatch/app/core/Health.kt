package dev.hatch.app.core

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.temporal.ChronoUnit

/**
 * A kind of health data (`docs/health.md`): the platform's catalog
 * (`HEALTH_DATA_TYPES`), which the shared cases keep equal. Each has one
 * unit on every device, null for one without a number.
 */
enum class HealthType(
    val id: String,
    val kind: Kind,
    val unit: String? = null,
    /** False for what only the device computes. */
    val isWritable: Boolean = true,
    /** Whether Android's store has records of it. The others are never asked about here. */
    val isOnAndroid: Boolean = true,
) {
    STEPS("steps", Kind.AMOUNT, "count"),
    /** On Android all of it, cycling too. */
    DISTANCE("distance", Kind.AMOUNT, "m"),
    CYCLING_DISTANCE("cycling-distance", Kind.AMOUNT, "m", isOnAndroid = false),
    FLOORS("floors", Kind.AMOUNT, "count"),
    ACTIVE_ENERGY("active-energy", Kind.AMOUNT, "kcal"),
    /** Android's store makes an estimate up from one rate. */
    RESTING_ENERGY("resting-energy", Kind.AMOUNT, "kcal", isOnAndroid = false),
    EXERCISE_MINUTES("exercise-minutes", Kind.AMOUNT, "min", isWritable = false, isOnAndroid = false),
    WHEELCHAIR_PUSHES("wheelchair-pushes", Kind.AMOUNT, "count"),
    WORKOUTS("workouts", Kind.WORKOUT),
    HEART_RATE("heart-rate", Kind.READING, "bpm"),
    RESTING_HEART_RATE("resting-heart-rate", Kind.LEVEL, "bpm"),
    WALKING_HEART_RATE("walking-heart-rate", Kind.LEVEL, "bpm", isWritable = false, isOnAndroid = false),
    HEART_RATE_VARIABILITY("heart-rate-variability", Kind.LEVEL, "ms", isWritable = false),
    BLOOD_OXYGEN("blood-oxygen", Kind.READING, "%"),
    RESPIRATORY_RATE("respiratory-rate", Kind.READING, "/min"),
    VO2_MAX("vo2-max", Kind.LEVEL, "ml/(kg·min)"),
    BLOOD_PRESSURE("blood-pressure", Kind.PRESSURE, "mmHg"),
    BLOOD_GLUCOSE("blood-glucose", Kind.READING, "mmol/L"),
    BODY_TEMPERATURE("body-temperature", Kind.READING, "°C"),
    SLEEP("sleep", Kind.SLEEP),
    MINDFULNESS("mindfulness", Kind.PERIOD),
    WEIGHT("weight", Kind.LEVEL, "kg"),
    HEIGHT("height", Kind.LEVEL, "m"),
    BODY_FAT("body-fat", Kind.LEVEL, "%"),
    LEAN_BODY_MASS("lean-body-mass", Kind.LEVEL, "kg"),
    WATER("water", Kind.INTAKE, "ml"),
    ENERGY_EATEN("energy-eaten", Kind.INTAKE, "kcal"),
    CAFFEINE("caffeine", Kind.INTAKE, "mg"),
    MENSTRUATION("menstruation", Kind.FLOW);

    /** What one record of it is, and what a day of it comes to. */
    enum class Kind {
        /** A number over a period; a day is their sum. */
        AMOUNT,

        /** A number at a moment; a day is their sum. */
        INTAKE,

        /** A number at a moment; a day has a lowest, highest and average one. */
        READING,

        /** A number at a moment; a day has an average. */
        LEVEL,

        /** Two numbers at a moment; a day has the average of each. */
        PRESSURE,

        /** A period; a day is the minutes covered. */
        PERIOD,

        /** A period with an activity; a day is the minutes covered. */
        WORKOUT,

        /** A period with a stage; a day has the minutes of each. */
        SLEEP,

        /** A period with a flow; nothing to sum up. */
        FLOW,
    }

    companion object {
        fun of(id: String): HealthType? = entries.find { it.id == id }

        /** Those of [ids] this device's store may have, in the catalog's order. */
        fun named(ids: List<String>): List<HealthType> = entries.filter { it.isOnAndroid && it.id in ids }

        /** Of the grant's param [name] (`read` or `write`), the types this client can use it for. */
        fun granted(params: Map<String, List<String>>, name: String): List<HealthType> =
            named(params[name].orEmpty()).filter { name != "write" || it.isWritable }

        /**
         * [grants] with only the types of health data that this device's
         * store [has], so that its user is asked about, and consents to, no
         * other. Null when it has none of those granted.
         */
        fun onDevice(grants: NativeGrants, has: (HealthType) -> Boolean): NativeGrants? {
            val params = grants.params(Health.CAPABILITY) ?: return grants
            val types = params.mapValues { (name, _) -> granted(params, name).filter(has).map { it.id } }
            if (types.values.all { it.isEmpty() }) return null
            return NativeGrants(grants.grants.map { if (it.capability == Health.CAPABILITY) it.copy(params = types) else it })
        }
    }
}

enum class SleepStage(val id: String) {
    /** In bed, asleep or not. */
    IN_BED("in-bed"),

    /** Asleep, in no known stage. */
    ASLEEP("asleep"),
    AWAKE("awake"),
    LIGHT("light"),
    DEEP("deep"),
    REM("rem"),
}

enum class MenstrualFlow(val id: String) {
    UNSPECIFIED("unspecified"),
    LIGHT("light"),
    MEDIUM("medium"),
    HEAVY("heavy"),
    NONE("none"),
}

/**
 * What a workout was, as far as both phone systems know it by one name; any
 * other is `other`, never an error.
 */
enum class WorkoutActivity(val id: String) {
    WALKING("walking"),
    RUNNING("running"),
    CYCLING("cycling"),
    HIKING("hiking"),
    SWIMMING("swimming"),
    ROWING("rowing"),
    ELLIPTICAL("elliptical"),
    STAIRS("stairs"),
    STRENGTH("strength"),
    YOGA("yoga"),
    PILATES("pilates"),
    HIIT("hiit"),
    DANCE("dance"),
    OTHER("other"),
}

/** What a record holds besides its time. */
sealed interface HealthValue {
    val json: Map<String, Any?>

    /** In the unit of its type. */
    data class Number(val value: Double) : HealthValue {
        override val json
            get() = mapOf("value" to Health.rounded(value))
    }

    data class Pressure(val systolic: Double, val diastolic: Double) : HealthValue {
        override val json
            get() = mapOf("systolic" to Health.rounded(systolic), "diastolic" to Health.rounded(diastolic))
    }

    data class Sleep(val stage: SleepStage) : HealthValue {
        override val json
            get() = mapOf("stage" to stage.id)
    }

    /** [cycleStart] is null where the store does not say. */
    data class Flow(val flow: MenstrualFlow, val cycleStart: Boolean?) : HealthValue {
        override val json
            get() = mapOf("flow" to flow.id, "cycleStart" to cycleStart)
    }

    data class Workout(val activity: WorkoutActivity) : HealthValue {
        override val json
            get() = mapOf("activity" to activity.id)
    }

    /** The period alone. */
    data object Period : HealthValue {
        override val json
            get() = emptyMap<String, Any?>()
    }
}

/** A time from [start] up to before [end], in Unix milliseconds. */
data class HealthSpan(val start: Long, val end: Long)

/** A record to write (`hatch.native.health.write`), in Unix milliseconds; [end] is [start] for what has a moment. */
data class HealthEntry(val start: Long, val end: Long, val value: HealthValue)

/** A record of the device's store, in Unix milliseconds. */
data class HealthSample(
    val id: String,
    val start: Long,
    val end: Long,
    val value: HealthValue,
    /** The app or device it comes from, in words. */
    val source: String,
    /** What tells that source from every other. */
    val origin: String = source,
    /** The App that wrote it through this client. */
    val app: String? = null,
    /** Its time without the pauses of a workout, in order. */
    val active: List<HealthSpan> = if (start < end) listOf(HealthSpan(start, end)) else emptyList(),
) {
    /** As the App [appId] reads it. */
    fun json(type: HealthType, appId: String): Map<String, Any?> =
        buildMap {
            putAll(value.json)
            put("id", id)
            put("start", start)
            put("end", end)
            put("source", source)
            put("own", app == appId)
            // Phones measure it by formulas whose numbers must not be compared.
            if (type == HealthType.HEART_RATE_VARIABILITY) put("measure", "rmssd")
            if (type.kind == HealthType.Kind.WORKOUT) put("minutes", Health.rounded(HealthDay.covered(active) / 60_000.0))
        }
}

/** What a day of a type comes to; which one its `kind` says. */
sealed interface HealthTotal {
    val json: Map<String, Any?>

    data class Sum(val sum: Double) : HealthTotal {
        override val json
            get() = mapOf("sum" to Health.rounded(sum))
    }

    data class Spread(val min: Double, val max: Double, val average: Double) : HealthTotal {
        override val json
            get() = mapOf("min" to Health.rounded(min), "max" to Health.rounded(max), "average" to Health.rounded(average))
    }

    data class Average(val average: Double) : HealthTotal {
        override val json
            get() = mapOf("average" to Health.rounded(average))
    }

    data class Pressure(val systolic: Double, val diastolic: Double) : HealthTotal {
        override val json
            get() = HealthValue.Pressure(systolic, diastolic).json
    }

    data class Sleep(val total: SleepTotal) : HealthTotal {
        override val json
            get() = total.json
    }
}

/** What an App asks of `hatch.native.health.*`; what makes no sense throws `invalid_argument`. */
object Health {
    const val CAPABILITY = "health"
    const val MAX_DAYS = 366
    const val MAX_PAGE = 1000
    private const val DEFAULT_PAGE = 100
    const val MAX_ENTRIES = 500

    /** The longest period one record may have. */
    private const val LONGEST_MILLIS = 24 * 60 * 60_000L

    /** How far the App's clock may be ahead. */
    private const val AHEAD_MILLIS = 60_000L

    /** The largest whole number JavaScript holds exactly. */
    private const val MAX_SAFE_INTEGER = 9_007_199_254_740_991.0

    /** Conversions between units leave digits nobody measured. */
    internal fun rounded(value: Double): Double = Math.round(value * 10_000) / 10_000.0

    fun wrong(message: String) = PlatformException("invalid_argument", message = message)

    private fun given(args: Map<*, *>, name: String): Any? = args[name].takeIf { it != org.json.JSONObject.NULL }

    private fun number(value: Any?): Double? = (value as? Number)?.toDouble()?.takeIf(Double::isFinite)

    private fun whole(value: Any?, within: IntRange): Int? =
        number(value)?.takeIf { it % 1.0 == 0.0 && it >= within.first && it <= within.last }?.toInt()

    private fun moment(args: Map<*, *>, name: String): Long =
        number(given(args, name))?.takeIf { it % 1.0 == 0.0 && it in 0.0..MAX_SAFE_INTEGER }?.toLong()
            ?: throw wrong("$name is a time in Unix milliseconds.")

    /** The type a call names. */
    fun type(args: Map<*, *>): HealthType =
        (given(args, "type") as? String)?.let(HealthType::of)
            ?: throw PlatformException("type_unsupported", message = "This app does not know that type of health data.")

    private val DATE = Regex("^[0-9]{4}-[0-9]{2}-[0-9]{2}$")

    /** Null for what is no date. */
    private fun date(value: Any?): LocalDate? =
        (value as? String)?.takeIf(DATE::matches)?.let { runCatching { LocalDate.parse(it) }.getOrNull() }?.takeIf { it.year in 1900..2999 }

    /**
     * The days `daily` asks for: the last `days`, today included, or those
     * `from` to `to`, both included.
     */
    fun days(args: Map<*, *>, type: HealthType, now: Long, zone: ZoneId): List<HealthDay> {
        if (type.kind == HealthType.Kind.FLOW) throw wrong("${type.id} has no daily value: read its samples.")
        val from = given(args, "from")
        val to = given(args, "to")
        given(args, "days")?.let { value ->
            val count = whole(value, 1..MAX_DAYS)
            if (count == null || from != null || to != null) throw wrong("daily takes days, 1 to $MAX_DAYS, or from and to.")
            val today = Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
            return (count - 1L downTo 0).map { HealthDay.of(today.minusDays(it), type, zone) }
        }
        val first = date(from)
        val last = date(to)
        if (first == null || last == null || first > last || ChronoUnit.DAYS.between(first, last) >= MAX_DAYS) {
            throw wrong("daily takes from and to as YYYY-MM-DD, at most $MAX_DAYS days.")
        }
        return (0..ChronoUnit.DAYS.between(first, last)).map { HealthDay.of(first.plusDays(it), type, zone) }
    }

    /**
     * What `samples` asks for: the records that start from [from] up to
     * [to], [to] itself not included.
     */
    data class Page(
        val from: Long,
        val to: Long,
        val limit: Int,
        /** Those that start at [from] and were in an earlier page. */
        val seen: Set<String>,
    ) {
        /** How many records from [from] on [cut] needs, to tell whether there is a next page. */
        val wants: Int
            get() = limit + seen.size + 1

        /**
         * The page of [found], which has the first [wants] records from
         * [from] in the order of their start, and where the next one begins.
         */
        fun cut(found: List<HealthSample>): Pair<List<HealthSample>, String?> {
            val fresh = found.filter { it.id !in seen }
            val page = fresh.take(limit)
            if (fresh.size <= limit) return page to null
            val last = page.last().start
            val same = page.filter { it.start == last }.map { it.id } + if (last == from) seen else emptySet()
            return page to "$last/${same.sorted().joinToString(",")}"
        }
    }

    private val CURSOR = Regex("^([0-9]{1,16})/([^/]+)$")

    fun page(args: Map<*, *>, now: Long): Page {
        val from = moment(args, "from")
        val to = if (given(args, "to") == null) now else moment(args, "to")
        if (from > to) throw wrong("from is after to.")
        val limit = given(args, "limit")?.let { whole(it, 1..MAX_PAGE) ?: throw wrong("limit is 1 to $MAX_PAGE.") } ?: DEFAULT_PAGE
        val cursor = given(args, "cursor") ?: return Page(from, to, limit, emptySet())
        val (at, seen) = (cursor as? String)?.let(CURSOR::matchEntire)?.destructured ?: throw wrong("That is no cursor samples answered with.")
        if (at.toLong() !in from..to) throw wrong("The cursor belongs to another from and to.")
        return Page(at.toLong(), to, limit, seen.split(",").toSet())
    }

    /** The ids `remove` names. */
    fun ids(args: Map<*, *>): List<String> {
        val ids = given(args, "ids") as? List<*>
        if (ids == null || ids.size !in 1..MAX_ENTRIES || !ids.all { it is String }) throw wrong("remove takes 1 to $MAX_ENTRIES ids.")
        return ids.map { it as String }
    }

    /** The records `write` is given. */
    fun entries(args: Map<*, *>, type: HealthType, now: Long): List<HealthEntry> {
        val list = given(args, "samples") as? List<*>
        if (list == null || list.size !in 1..MAX_ENTRIES || !list.all { it is Map<*, *> }) throw wrong("write takes 1 to $MAX_ENTRIES samples.")
        return list.map { entry(it as Map<*, *>, type, now) }
    }

    private fun entry(args: Map<*, *>, type: HealthType, now: Long): HealthEntry {
        val start: Long
        val end: Long
        when (type.kind) {
            HealthType.Kind.INTAKE, HealthType.Kind.READING, HealthType.Kind.LEVEL, HealthType.Kind.PRESSURE -> {
                start = moment(args, "at")
                end = start
            }
            HealthType.Kind.AMOUNT, HealthType.Kind.PERIOD, HealthType.Kind.WORKOUT, HealthType.Kind.SLEEP, HealthType.Kind.FLOW -> {
                start = moment(args, "start")
                end = moment(args, "end")
                if (start >= end || end - start > LONGEST_MILLIS) throw wrong("A sample of ${type.id} ends after it starts, at most 24 hours later.")
            }
        }
        if (end > now + AHEAD_MILLIS) throw wrong("A sample cannot be in the future.")
        return HealthEntry(start, end, value(args, type))
    }

    private fun value(args: Map<*, *>, type: HealthType): HealthValue {
        fun amount(name: String): Double =
            number(given(args, name))?.takeIf { it >= 0 && (type.unit != "%" || it <= 100) && (type.unit != "count" || it % 1.0 == 0.0) }
                ?: throw wrong("$name is a number of ${type.id} in ${type.unit}.")

        fun <T> one(name: String, all: List<T>, id: (T) -> String): T =
            all.find { id(it) == given(args, name) } ?: throw wrong("$name is one of: ${all.joinToString { id(it) }}.")

        return when (type.kind) {
            HealthType.Kind.AMOUNT, HealthType.Kind.INTAKE, HealthType.Kind.READING, HealthType.Kind.LEVEL -> HealthValue.Number(amount("value"))
            HealthType.Kind.PRESSURE -> HealthValue.Pressure(amount("systolic"), amount("diastolic"))
            HealthType.Kind.PERIOD -> HealthValue.Period
            HealthType.Kind.WORKOUT -> {
                val activity = given(args, "activity") ?: return HealthValue.Workout(WorkoutActivity.OTHER)
                if (activity !is String) throw wrong("activity is the name of one.")
                HealthValue.Workout(WorkoutActivity.entries.find { it.id == activity } ?: WorkoutActivity.OTHER)
            }
            HealthType.Kind.SLEEP -> HealthValue.Sleep(one("stage", SleepStage.entries, SleepStage::id))
            HealthType.Kind.FLOW -> {
                val cycleStart = given(args, "cycleStart") as? Boolean ?: throw wrong("cycleStart is true or false.")
                HealthValue.Flow(one("flow", MenstrualFlow.entries, MenstrualFlow::id), cycleStart)
            }
        }
    }
}
