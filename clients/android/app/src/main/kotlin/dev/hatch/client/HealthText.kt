package dev.hatch.client

import android.content.Context
import android.icu.text.ListFormatter
import androidx.annotation.StringRes
import dev.hatch.app.core.HealthType
import java.util.Locale

/** What the types of health data are called, and what an App asks to do with them. */
object HealthText {
    /** The `params` of a consent, in a sentence for each way to use them. */
    fun scope(context: Context, scope: Map<String, List<String>>): String =
        listOf("read" to R.string.consent_health_read, "write" to R.string.consent_health_write)
            .mapNotNull { (param, sentence) ->
                val types = HealthType.named(scope[param].orEmpty()).mapNotNull(::name).map { HostText.get(context, it) }
                if (types.isEmpty()) null else HostText.get(context, sentence, list(context, types))
            }
            .joinToString("\n\n")

    private fun list(context: Context, names: List<String>): String {
        val locale = HostText.language?.let(Locale::forLanguageTag) ?: context.resources.configuration.locales[0]
        return ListFormatter.getInstance(locale).format(names)
    }

    @StringRes
    private fun name(type: HealthType): Int? =
        when (type) {
            HealthType.STEPS -> R.string.health_steps
            HealthType.DISTANCE -> R.string.health_distance
            HealthType.FLOORS -> R.string.health_floors
            HealthType.ACTIVE_ENERGY -> R.string.health_active_energy
            HealthType.WHEELCHAIR_PUSHES -> R.string.health_wheelchair_pushes
            HealthType.WORKOUTS -> R.string.health_workouts
            HealthType.HEART_RATE -> R.string.health_heart_rate
            HealthType.RESTING_HEART_RATE -> R.string.health_resting_heart_rate
            HealthType.HEART_RATE_VARIABILITY -> R.string.health_heart_rate_variability
            HealthType.BLOOD_OXYGEN -> R.string.health_blood_oxygen
            HealthType.RESPIRATORY_RATE -> R.string.health_respiratory_rate
            HealthType.VO2_MAX -> R.string.health_vo2_max
            HealthType.BLOOD_PRESSURE -> R.string.health_blood_pressure
            HealthType.BLOOD_GLUCOSE -> R.string.health_blood_glucose
            HealthType.BODY_TEMPERATURE -> R.string.health_body_temperature
            HealthType.SLEEP -> R.string.health_sleep
            HealthType.MINDFULNESS -> R.string.health_mindfulness
            HealthType.WEIGHT -> R.string.health_weight
            HealthType.HEIGHT -> R.string.health_height
            HealthType.BODY_FAT -> R.string.health_body_fat
            HealthType.LEAN_BODY_MASS -> R.string.health_lean_body_mass
            HealthType.WATER -> R.string.health_water
            HealthType.ENERGY_EATEN -> R.string.health_energy_eaten
            HealthType.CAFFEINE -> R.string.health_caffeine
            HealthType.MENSTRUATION -> R.string.health_menstruation
            HealthType.CYCLING_DISTANCE, HealthType.RESTING_ENERGY, HealthType.EXERCISE_MINUTES, HealthType.WALKING_HEART_RATE -> null
        }
}

/** What the system opens from its questions about health data: what Hatch does with it. */
class HealthUseActivity : TextActivity(size = 16f) {
    override fun title() = HostText.get(this, R.string.health_use_title, HostText.appName(this))

    override fun text() = HostText.get(this, R.string.health_use, HostText.appName(this))
}
