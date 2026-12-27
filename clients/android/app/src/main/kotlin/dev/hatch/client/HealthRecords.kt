package dev.hatch.client

import android.health.connect.datatypes.ActiveCaloriesBurnedRecord
import android.health.connect.datatypes.AggregationType
import android.health.connect.datatypes.BloodGlucoseRecord
import android.health.connect.datatypes.BloodPressureRecord
import android.health.connect.datatypes.BodyFatRecord
import android.health.connect.datatypes.BodyTemperatureMeasurementLocation
import android.health.connect.datatypes.BodyTemperatureRecord
import android.health.connect.datatypes.DistanceRecord
import android.health.connect.datatypes.ExerciseSegmentType
import android.health.connect.datatypes.ExerciseSessionRecord
import android.health.connect.datatypes.ExerciseSessionType
import android.health.connect.datatypes.FloorsClimbedRecord
import android.health.connect.datatypes.HeartRateRecord
import android.health.connect.datatypes.HeartRateVariabilityRmssdRecord
import android.health.connect.datatypes.HeightRecord
import android.health.connect.datatypes.HydrationRecord
import android.health.connect.datatypes.LeanBodyMassRecord
import android.health.connect.datatypes.MenstruationFlowRecord
import android.health.connect.datatypes.MenstruationFlowRecord.MenstruationFlowType
import android.health.connect.datatypes.Metadata
import android.health.connect.datatypes.MindfulnessSessionRecord
import android.health.connect.datatypes.NutritionRecord
import android.health.connect.datatypes.OxygenSaturationRecord
import android.health.connect.datatypes.Record
import android.health.connect.datatypes.RespiratoryRateRecord
import android.health.connect.datatypes.RestingHeartRateRecord
import android.health.connect.datatypes.SleepSessionRecord
import android.health.connect.datatypes.SleepSessionRecord.StageType
import android.health.connect.datatypes.StepsRecord
import android.health.connect.datatypes.Vo2MaxRecord
import android.health.connect.datatypes.WeightRecord
import android.health.connect.datatypes.WheelchairPushesRecord
import android.health.connect.datatypes.units.BloodGlucose
import android.health.connect.datatypes.units.Energy
import android.health.connect.datatypes.units.Length
import android.health.connect.datatypes.units.Mass
import android.health.connect.datatypes.units.Percentage
import android.health.connect.datatypes.units.Pressure
import android.health.connect.datatypes.units.Temperature
import android.health.connect.datatypes.units.Volume
import android.os.Build
import androidx.annotation.RequiresApi
import dev.hatch.app.core.Health
import dev.hatch.app.core.HealthEntry
import dev.hatch.app.core.HealthSpan
import dev.hatch.app.core.HealthType
import dev.hatch.app.core.HealthValue
import dev.hatch.app.core.MenstrualFlow
import dev.hatch.app.core.SleepStage
import dev.hatch.app.core.WorkoutActivity
import java.time.Instant

/** The records Health Connect keeps for a type, and how to read and make one (`docs/health.md`, "Android"). */
@RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
class HealthRecords<T : Record>(
    val record: Class<T>,
    /** Whether one record may hold several samples, at other times than its start. */
    val holdsMany: Boolean = false,
    /** What the store adds up itself. */
    val sum: Sum<*>? = null,
    /** With the id Hatch gave the record, if it is Hatch's. */
    val read: (record: T, mark: String?) -> List<Part>,
    /** Throws [IllegalArgumentException] for what the store does not take. */
    val build: (HealthEntry, Metadata) -> T,
) {
    class Sum<V : Any>(val type: AggregationType<V>, val number: (V) -> Double)

    class Part(val start: Instant, val end: Instant, val value: HealthValue, val pauses: List<HealthSpan> = emptyList())

    /** `MindfulnessSessionRecord` is younger than the rest: only the use of this loads it. */
    private object Mindful {
        val records =
            HealthRecords(
                MindfulnessSessionRecord::class.java,
                read = { it, _ -> listOf(Part(it.startTime, it.endTime, HealthValue.Period)) },
                build = { it, meta -> MindfulnessSessionRecord.Builder(meta, it.from, it.until, MindfulnessSessionRecord.MINDFULNESS_SESSION_TYPE_UNKNOWN).build() },
            )
    }

    companion object {
        /** Ends the id of a menstruation record that Hatch wrote for the first day of a cycle: Android's has no field for it. */
        const val CYCLE_START = ":start"

        fun of(type: HealthType): HealthRecords<*> = ALL[type] ?: if (type == HealthType.MINDFULNESS) Mindful.records else error("Android has no ${type.id}.")

        private val HealthEntry.from: Instant
            get() = Instant.ofEpochMilli(start)
        private val HealthEntry.until: Instant
            get() = Instant.ofEpochMilli(end)
        private val HealthEntry.number: Double
            get() = (value as HealthValue.Number).value

        /** Grams and kilograms, litres and millilitres, calories and kilocalories: the store has the one, an App the other. */
        private const val KILO = 1000.0

        private fun at(at: Instant, value: Double) = listOf(Part(at, at, HealthValue.Number(value)))

        private fun over(start: Instant, end: Instant, value: Double?) = listOfNotNull(value?.let { Part(start, end, HealthValue.Number(it)) })

        private val ALL: Map<HealthType, HealthRecords<*>> =
            mapOf(
                HealthType.STEPS to
                    HealthRecords(
                        StepsRecord::class.java,
                        sum = Sum(StepsRecord.STEPS_COUNT_TOTAL, Long::toDouble),
                        read = { it, _ -> over(it.startTime, it.endTime, it.count.toDouble()) },
                        build = { it, meta -> StepsRecord.Builder(meta, it.from, it.until, it.number.toLong()).build() },
                    ),
                HealthType.DISTANCE to
                    HealthRecords(
                        DistanceRecord::class.java,
                        sum = Sum(DistanceRecord.DISTANCE_TOTAL, Length::getInMeters),
                        read = { it, _ -> over(it.startTime, it.endTime, it.distance.inMeters) },
                        build = { it, meta -> DistanceRecord.Builder(meta, it.from, it.until, Length.fromMeters(it.number)).build() },
                    ),
                HealthType.FLOORS to
                    HealthRecords(
                        FloorsClimbedRecord::class.java,
                        sum = Sum(FloorsClimbedRecord.FLOORS_CLIMBED_TOTAL) { it },
                        read = { it, _ -> over(it.startTime, it.endTime, it.floors) },
                        build = { it, meta -> FloorsClimbedRecord.Builder(meta, it.from, it.until, it.number).build() },
                    ),
                HealthType.ACTIVE_ENERGY to
                    HealthRecords(
                        ActiveCaloriesBurnedRecord::class.java,
                        sum = Sum(ActiveCaloriesBurnedRecord.ACTIVE_CALORIES_TOTAL) { it.inCalories / KILO },
                        read = { it, _ -> over(it.startTime, it.endTime, it.energy.inCalories / KILO) },
                        build = { it, meta -> ActiveCaloriesBurnedRecord.Builder(meta, it.from, it.until, Energy.fromCalories(it.number * KILO)).build() },
                    ),
                HealthType.WHEELCHAIR_PUSHES to
                    HealthRecords(
                        WheelchairPushesRecord::class.java,
                        sum = Sum(WheelchairPushesRecord.WHEEL_CHAIR_PUSHES_COUNT_TOTAL, Long::toDouble),
                        read = { it, _ -> over(it.startTime, it.endTime, it.count.toDouble()) },
                        build = { it, meta -> WheelchairPushesRecord.Builder(meta, it.from, it.until, it.number.toLong()).build() },
                    ),
                HealthType.WORKOUTS to
                    HealthRecords(
                        ExerciseSessionRecord::class.java,
                        read = { it, _ ->
                            val pauses = it.segments.filter { part -> part.segmentType == ExerciseSegmentType.EXERCISE_SEGMENT_TYPE_PAUSE }
                            val spans = pauses.map { part -> HealthSpan(part.startTime.toEpochMilli(), part.endTime.toEpochMilli()) }
                            listOf(Part(it.startTime, it.endTime, HealthValue.Workout(activity(it.exerciseType)), spans))
                        },
                        build = { it, meta -> ExerciseSessionRecord.Builder(meta, it.from, it.until, exercise((it.value as HealthValue.Workout).activity)).build() },
                    ),
                HealthType.HEART_RATE to
                    HealthRecords(
                        HeartRateRecord::class.java,
                        holdsMany = true,
                        read = { it, _ -> it.samples.flatMap { beat -> at(beat.time, beat.beatsPerMinute.toDouble()) } },
                        build = { it, meta -> HeartRateRecord.Builder(meta, it.from, it.until, listOf(HeartRateRecord.HeartRateSample(Math.round(it.number), it.from))).build() },
                    ),
                HealthType.RESTING_HEART_RATE to
                    HealthRecords(
                        RestingHeartRateRecord::class.java,
                        read = { it, _ -> at(it.time, it.beatsPerMinute.toDouble()) },
                        build = { it, meta -> RestingHeartRateRecord.Builder(meta, it.from, Math.round(it.number)).build() },
                    ),
                HealthType.HEART_RATE_VARIABILITY to
                    HealthRecords(
                        HeartRateVariabilityRmssdRecord::class.java,
                        read = { it, _ -> at(it.time, it.heartRateVariabilityMillis) },
                        build = { it, meta -> HeartRateVariabilityRmssdRecord.Builder(meta, it.from, it.number).build() },
                    ),
                HealthType.BLOOD_OXYGEN to
                    HealthRecords(
                        OxygenSaturationRecord::class.java,
                        read = { it, _ -> at(it.time, it.percentage.value) },
                        build = { it, meta -> OxygenSaturationRecord.Builder(meta, it.from, Percentage.fromValue(it.number)).build() },
                    ),
                HealthType.RESPIRATORY_RATE to
                    HealthRecords(
                        RespiratoryRateRecord::class.java,
                        read = { it, _ -> at(it.time, it.rate) },
                        build = { it, meta -> RespiratoryRateRecord.Builder(meta, it.from, it.number).build() },
                    ),
                HealthType.VO2_MAX to
                    HealthRecords(
                        Vo2MaxRecord::class.java,
                        read = { it, _ -> at(it.time, it.vo2MillilitersPerMinuteKilogram) },
                        build = { it, meta -> Vo2MaxRecord.Builder(meta, it.from, Vo2MaxRecord.Vo2MaxMeasurementMethod.MEASUREMENT_METHOD_OTHER, it.number).build() },
                    ),
                HealthType.BLOOD_PRESSURE to
                    HealthRecords(
                        BloodPressureRecord::class.java,
                        read = { it, _ -> listOf(Part(it.time, it.time, HealthValue.Pressure(it.systolic.inMillimetersOfMercury, it.diastolic.inMillimetersOfMercury))) },
                        build = { it, meta ->
                            val value = it.value as HealthValue.Pressure
                            val arm = BloodPressureRecord.BloodPressureMeasurementLocation.BLOOD_PRESSURE_MEASUREMENT_LOCATION_UNKNOWN
                            val position = BloodPressureRecord.BodyPosition.BODY_POSITION_UNKNOWN
                            BloodPressureRecord.Builder(meta, it.from, arm, Pressure.fromMillimetersOfMercury(value.systolic), Pressure.fromMillimetersOfMercury(value.diastolic), position).build()
                        },
                    ),
                HealthType.BLOOD_GLUCOSE to
                    HealthRecords(
                        BloodGlucoseRecord::class.java,
                        read = { it, _ -> at(it.time, it.level.inMillimolesPerLiter) },
                        // Of what, and when before or after which meal: not known.
                        build = { it, meta -> BloodGlucoseRecord.Builder(meta, it.from, 0, BloodGlucose.fromMillimolesPerLiter(it.number), 0, 0).build() },
                    ),
                HealthType.BODY_TEMPERATURE to
                    HealthRecords(
                        BodyTemperatureRecord::class.java,
                        read = { it, _ -> at(it.time, it.temperature.inCelsius) },
                        build = { it, meta ->
                            BodyTemperatureRecord.Builder(meta, it.from, BodyTemperatureMeasurementLocation.MEASUREMENT_LOCATION_UNKNOWN, Temperature.fromCelsius(it.number)).build()
                        },
                    ),
                HealthType.SLEEP to
                    HealthRecords(
                        SleepSessionRecord::class.java,
                        holdsMany = true,
                        read = { it, _ ->
                            if (it.stages.isEmpty()) listOf(Part(it.startTime, it.endTime, HealthValue.Sleep(SleepStage.ASLEEP)))
                            else it.stages.map { part -> Part(part.startTime, part.endTime, HealthValue.Sleep(stage(part.type))) }
                        },
                        build = { it, meta ->
                            val stage = SleepSessionRecord.Stage(it.from, it.until, stage((it.value as HealthValue.Sleep).stage))
                            SleepSessionRecord.Builder(meta, it.from, it.until).setStages(listOf(stage)).build()
                        },
                    ),
                HealthType.WEIGHT to
                    HealthRecords(
                        WeightRecord::class.java,
                        read = { it, _ -> at(it.time, it.weight.inGrams / KILO) },
                        build = { it, meta -> WeightRecord.Builder(meta, it.from, Mass.fromGrams(it.number * KILO)).build() },
                    ),
                HealthType.HEIGHT to
                    HealthRecords(
                        HeightRecord::class.java,
                        read = { it, _ -> at(it.time, it.height.inMeters) },
                        build = { it, meta -> HeightRecord.Builder(meta, it.from, Length.fromMeters(it.number)).build() },
                    ),
                HealthType.BODY_FAT to
                    HealthRecords(
                        BodyFatRecord::class.java,
                        read = { it, _ -> at(it.time, it.percentage.value) },
                        build = { it, meta -> BodyFatRecord.Builder(meta, it.from, Percentage.fromValue(it.number)).build() },
                    ),
                HealthType.LEAN_BODY_MASS to
                    HealthRecords(
                        LeanBodyMassRecord::class.java,
                        read = { it, _ -> at(it.time, it.mass.inGrams / KILO) },
                        build = { it, meta -> LeanBodyMassRecord.Builder(meta, it.from, Mass.fromGrams(it.number * KILO)).build() },
                    ),
                HealthType.WATER to
                    HealthRecords(
                        HydrationRecord::class.java,
                        sum = Sum(HydrationRecord.VOLUME_TOTAL) { it.inLiters * KILO },
                        read = { it, _ -> over(it.startTime, it.endTime, it.volume.inLiters * KILO) },
                        build = { it, meta -> HydrationRecord.Builder(meta, it.from, it.until, Volume.fromLiters(it.number / KILO)).build() },
                    ),
                HealthType.ENERGY_EATEN to
                    HealthRecords(
                        NutritionRecord::class.java,
                        sum = Sum(NutritionRecord.ENERGY_TOTAL) { it.inCalories / KILO },
                        read = { it, _ -> over(it.startTime, it.endTime, it.energy?.inCalories?.div(KILO)) },
                        build = { it, meta -> NutritionRecord.Builder(meta, it.from, it.until).setEnergy(Energy.fromCalories(it.number * KILO)).build() },
                    ),
                HealthType.CAFFEINE to
                    HealthRecords(
                        NutritionRecord::class.java,
                        sum = Sum(NutritionRecord.CAFFEINE_TOTAL) { it.inGrams * KILO },
                        read = { it, _ -> over(it.startTime, it.endTime, it.caffeine?.inGrams?.times(KILO)) },
                        build = { it, meta -> NutritionRecord.Builder(meta, it.from, it.until).setCaffeine(Mass.fromGrams(it.number / KILO)).build() },
                    ),
                HealthType.MENSTRUATION to
                    HealthRecords(
                        MenstruationFlowRecord::class.java,
                        read = { it, mark -> listOf(Part(it.time, it.time, HealthValue.Flow(flow(it.flow), mark?.endsWith(CYCLE_START)))) },
                        build = { it, meta -> MenstruationFlowRecord.Builder(meta, it.from, flow((it.value as HealthValue.Flow).flow)).build() },
                    ),
            )

        private fun flow(flow: Int) =
            when (flow) {
                MenstruationFlowType.FLOW_LIGHT -> MenstrualFlow.LIGHT
                MenstruationFlowType.FLOW_MEDIUM -> MenstrualFlow.MEDIUM
                MenstruationFlowType.FLOW_HEAVY -> MenstrualFlow.HEAVY
                else -> MenstrualFlow.UNSPECIFIED
            }

        private fun flow(flow: MenstrualFlow) =
            when (flow) {
                MenstrualFlow.LIGHT -> MenstruationFlowType.FLOW_LIGHT
                MenstrualFlow.MEDIUM -> MenstruationFlowType.FLOW_MEDIUM
                MenstrualFlow.HEAVY -> MenstruationFlowType.FLOW_HEAVY
                MenstrualFlow.UNSPECIFIED -> MenstruationFlowType.FLOW_UNKNOWN
                MenstrualFlow.NONE -> throw Health.wrong("This device has no record of a day without a flow.")
            }

        private fun stage(stage: Int) =
            when (stage) {
                StageType.STAGE_TYPE_SLEEPING -> SleepStage.ASLEEP
                StageType.STAGE_TYPE_SLEEPING_LIGHT -> SleepStage.LIGHT
                StageType.STAGE_TYPE_SLEEPING_DEEP -> SleepStage.DEEP
                StageType.STAGE_TYPE_SLEEPING_REM -> SleepStage.REM
                StageType.STAGE_TYPE_AWAKE, StageType.STAGE_TYPE_AWAKE_IN_BED, StageType.STAGE_TYPE_AWAKE_OUT_OF_BED -> SleepStage.AWAKE
                else -> SleepStage.IN_BED
            }

        private fun stage(stage: SleepStage) =
            when (stage) {
                SleepStage.IN_BED -> StageType.STAGE_TYPE_UNKNOWN
                SleepStage.ASLEEP -> StageType.STAGE_TYPE_SLEEPING
                SleepStage.AWAKE -> StageType.STAGE_TYPE_AWAKE
                SleepStage.LIGHT -> StageType.STAGE_TYPE_SLEEPING_LIGHT
                SleepStage.DEEP -> StageType.STAGE_TYPE_SLEEPING_DEEP
                SleepStage.REM -> StageType.STAGE_TYPE_SLEEPING_REM
            }

        private fun activity(type: Int) =
            when (type) {
                ExerciseSessionType.EXERCISE_SESSION_TYPE_WALKING -> WorkoutActivity.WALKING
                ExerciseSessionType.EXERCISE_SESSION_TYPE_RUNNING, ExerciseSessionType.EXERCISE_SESSION_TYPE_RUNNING_TREADMILL -> WorkoutActivity.RUNNING
                ExerciseSessionType.EXERCISE_SESSION_TYPE_BIKING, ExerciseSessionType.EXERCISE_SESSION_TYPE_BIKING_STATIONARY -> WorkoutActivity.CYCLING
                ExerciseSessionType.EXERCISE_SESSION_TYPE_HIKING -> WorkoutActivity.HIKING
                ExerciseSessionType.EXERCISE_SESSION_TYPE_SWIMMING_POOL, ExerciseSessionType.EXERCISE_SESSION_TYPE_SWIMMING_OPEN_WATER -> WorkoutActivity.SWIMMING
                ExerciseSessionType.EXERCISE_SESSION_TYPE_ROWING, ExerciseSessionType.EXERCISE_SESSION_TYPE_ROWING_MACHINE -> WorkoutActivity.ROWING
                ExerciseSessionType.EXERCISE_SESSION_TYPE_ELLIPTICAL -> WorkoutActivity.ELLIPTICAL
                ExerciseSessionType.EXERCISE_SESSION_TYPE_STAIR_CLIMBING, ExerciseSessionType.EXERCISE_SESSION_TYPE_STAIR_CLIMBING_MACHINE -> WorkoutActivity.STAIRS
                ExerciseSessionType.EXERCISE_SESSION_TYPE_STRENGTH_TRAINING, ExerciseSessionType.EXERCISE_SESSION_TYPE_WEIGHTLIFTING -> WorkoutActivity.STRENGTH
                ExerciseSessionType.EXERCISE_SESSION_TYPE_YOGA -> WorkoutActivity.YOGA
                ExerciseSessionType.EXERCISE_SESSION_TYPE_PILATES -> WorkoutActivity.PILATES
                ExerciseSessionType.EXERCISE_SESSION_TYPE_HIGH_INTENSITY_INTERVAL_TRAINING -> WorkoutActivity.HIIT
                ExerciseSessionType.EXERCISE_SESSION_TYPE_DANCING -> WorkoutActivity.DANCE
                else -> WorkoutActivity.OTHER
            }

        private fun exercise(activity: WorkoutActivity) =
            when (activity) {
                WorkoutActivity.WALKING -> ExerciseSessionType.EXERCISE_SESSION_TYPE_WALKING
                WorkoutActivity.RUNNING -> ExerciseSessionType.EXERCISE_SESSION_TYPE_RUNNING
                WorkoutActivity.CYCLING -> ExerciseSessionType.EXERCISE_SESSION_TYPE_BIKING
                WorkoutActivity.HIKING -> ExerciseSessionType.EXERCISE_SESSION_TYPE_HIKING
                WorkoutActivity.SWIMMING -> ExerciseSessionType.EXERCISE_SESSION_TYPE_SWIMMING_POOL
                WorkoutActivity.ROWING -> ExerciseSessionType.EXERCISE_SESSION_TYPE_ROWING
                WorkoutActivity.ELLIPTICAL -> ExerciseSessionType.EXERCISE_SESSION_TYPE_ELLIPTICAL
                WorkoutActivity.STAIRS -> ExerciseSessionType.EXERCISE_SESSION_TYPE_STAIR_CLIMBING
                WorkoutActivity.STRENGTH -> ExerciseSessionType.EXERCISE_SESSION_TYPE_STRENGTH_TRAINING
                WorkoutActivity.YOGA -> ExerciseSessionType.EXERCISE_SESSION_TYPE_YOGA
                WorkoutActivity.PILATES -> ExerciseSessionType.EXERCISE_SESSION_TYPE_PILATES
                WorkoutActivity.HIIT -> ExerciseSessionType.EXERCISE_SESSION_TYPE_HIGH_INTENSITY_INTERVAL_TRAINING
                WorkoutActivity.DANCE -> ExerciseSessionType.EXERCISE_SESSION_TYPE_DANCING
                WorkoutActivity.OTHER -> ExerciseSessionType.EXERCISE_SESSION_TYPE_OTHER_WORKOUT
            }
    }
}
