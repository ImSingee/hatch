package dev.hatch.client

import android.content.Context
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.health.connect.HealthPermissions
import android.os.Build
import android.os.ext.SdkExtensions
import androidx.annotation.RequiresApi
import dev.hatch.app.core.HealthType
import dev.hatch.shell.HealthAnswers
import dev.hatch.shell.HealthSystem

/** The system's permissions for health data and its sheet, over the shell's screen. */
@RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
class SystemHealthPermissions(private val app: Context, private val screen: () -> ShellActivity?) : HealthSystem {
    override fun isAllowed(permission: String) = app.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

    override fun isRefusedOnce(permission: String) = screen()?.shouldShowRequestPermissionRationale(permission) == true

    override suspend fun ask(permissions: List<String>) {
        screen()?.askForHealth(permissions)
    }

    override suspend fun openSettings() {
        screen()?.openHealthSettings()
    }
}

class KeptHealthAnswers(app: Context) : HealthAnswers {
    private val kept: SharedPreferences = app.getSharedPreferences("health", Context.MODE_PRIVATE)

    override var answered: Set<String> = kept.getStringSet(ANSWERED, null).orEmpty().toSet()
        set(value) {
            field = value
            kept.edit().putStringSet(ANSWERED, value).apply()
        }

    override var firstAllowed: Long?
        get() = kept.getLong(FIRST, 0).takeIf { it != 0L }
        set(value) = kept.edit().run { if (value == null) remove(FIRST) else putLong(FIRST, value) }.apply()

    private companion object {
        const val ANSWERED = "answered"
        const val FIRST = "firstAllowed"
    }
}

/** What the system calls the permission for each of the types Android has. */
@RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
object HealthPermission {
    private val extension: Int
        get() = SdkExtensions.getExtensionVersion(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)

    /** The one for what is older than 30 days; null where the system has none. */
    val history: String?
        get() = HealthPermissions.READ_HEALTH_DATA_HISTORY.takeIf { Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM || extension >= 13 }

    val hasMindfulness: Boolean
        get() = Build.VERSION.SDK_INT >= Build.VERSION_CODES.BAKLAVA || extension >= 15

    fun of(type: HealthType, writes: Boolean): String = "android.permission.health.${if (writes) "WRITE" else "READ"}_${name(type)}"

    val all: List<String>
        get() = HealthType.entries.filter { it.isOnAndroid }.flatMap { type -> listOf(false, true).filter { !it || type.isWritable }.map { of(type, it) } }.distinct()

    private fun name(type: HealthType) =
        when (type) {
            HealthType.STEPS -> "STEPS"
            HealthType.DISTANCE -> "DISTANCE"
            HealthType.FLOORS -> "FLOORS_CLIMBED"
            HealthType.ACTIVE_ENERGY -> "ACTIVE_CALORIES_BURNED"
            HealthType.WHEELCHAIR_PUSHES -> "WHEELCHAIR_PUSHES"
            HealthType.WORKOUTS -> "EXERCISE"
            HealthType.HEART_RATE -> "HEART_RATE"
            HealthType.RESTING_HEART_RATE -> "RESTING_HEART_RATE"
            HealthType.HEART_RATE_VARIABILITY -> "HEART_RATE_VARIABILITY"
            HealthType.BLOOD_OXYGEN -> "OXYGEN_SATURATION"
            HealthType.RESPIRATORY_RATE -> "RESPIRATORY_RATE"
            HealthType.VO2_MAX -> "VO2_MAX"
            HealthType.BLOOD_PRESSURE -> "BLOOD_PRESSURE"
            HealthType.BLOOD_GLUCOSE -> "BLOOD_GLUCOSE"
            HealthType.BODY_TEMPERATURE -> "BODY_TEMPERATURE"
            HealthType.SLEEP -> "SLEEP"
            HealthType.MINDFULNESS -> "MINDFULNESS"
            HealthType.WEIGHT -> "WEIGHT"
            HealthType.HEIGHT -> "HEIGHT"
            HealthType.BODY_FAT -> "BODY_FAT"
            HealthType.LEAN_BODY_MASS -> "LEAN_BODY_MASS"
            HealthType.WATER -> "HYDRATION"
            HealthType.ENERGY_EATEN, HealthType.CAFFEINE -> "NUTRITION"
            HealthType.MENSTRUATION -> "MENSTRUATION"
            HealthType.CYCLING_DISTANCE, HealthType.RESTING_ENERGY, HealthType.EXERCISE_MINUTES, HealthType.WALKING_HEART_RATE ->
                error("Android has no ${type.id}.")
        }
}
