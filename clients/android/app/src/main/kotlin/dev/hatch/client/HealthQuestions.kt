package dev.hatch.client

import android.content.Context
import android.content.pm.PackageManager
import android.health.connect.HealthPermissions
import android.os.Build
import android.os.ext.SdkExtensions
import androidx.annotation.RequiresApi
import dev.hatch.app.core.HealthType
import dev.hatch.shell.HealthAccess
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * What the device's user lets Hatch do with their health data
 * (`docs/health.md`, "Android"), and the system's sheet that asks them: once
 * for the whole client, not per App. On the main thread.
 *
 * The system does not tell never asked from refused for good. So this keeps
 * which permissions were once allowed or refused.
 */
@RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
class HealthQuestions(private val app: Context, private val screen: () -> ShellActivity?) {
    private val kept = app.getSharedPreferences("health", Context.MODE_PRIVATE)
    private val answered = kept.getStringSet(ANSWERED, null).orEmpty().toMutableSet()

    /** One sheet at a time, whichever App has it shown. */
    private val sheet = Mutex()

    fun isAllowed(permission: String) = app.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

    /** Whether the system says that they refused it, and shows its sheet once more. */
    private fun refusedOnce(permission: String) = screen()?.shouldShowRequestPermissionRationale(permission) == true

    /** Learns what the user answered since, in the sheet or in the system's settings. */
    private fun look(permissions: List<String>) {
        val before = answered.size
        answered += permissions.filter { it !in answered && (isAllowed(it) || refusedOnce(it)) }
        if (answered.size != before) kept.edit().putStringSet(ANSWERED, answered.toSet()).apply()
        val first = kept.getLong(FIRST, 0)
        val any = ALL.any(::isAllowed)
        if (any && first == 0L) kept.edit().putLong(FIRST, System.currentTimeMillis()).apply()
        // The system counts anew after all were taken back.
        if (!any && first != 0L) kept.edit().remove(FIRST).apply()
    }

    fun states(types: List<HealthType>, writes: Boolean): Map<HealthType, HealthAccess.State> {
        look(types.map { permission(it, writes) })
        return types.associateWith {
            val permission = permission(it, writes)
            when {
                isAllowed(permission) -> HealthAccess.State.ALLOWED
                permission in answered -> HealthAccess.State.REFUSED
                else -> HealthAccess.State.NOT_ASKED
            }
        }
    }

    /**
     * Where reading starts without the permission for the whole history: 30
     * days before the first permission. The system does not say when that
     * was, so it is when this saw it first: if anything, days are held back,
     * and none is wrongly called empty.
     */
    val readableFrom: Long?
        get() = kept.getLong(FIRST, 0).takeIf { it != 0L && !isAllowed(HISTORY) }?.let { it - HISTORY_MILLIS }

    /** Asks about those the user did not allow; returns when they are done. */
    suspend fun ask(permissions: List<String>, reads: Boolean) =
        sheet.withLock {
            // Another App's question may have been about them, too.
            val open = permissions.filterNot(::isAllowed)
            val screen = screen()
            if (open.isEmpty() || screen == null) return@withLock
            look(open)
            if (open.any { it !in answered || refusedOnce(it) }) {
                screen.askForHealth(open + listOf(HISTORY).filter { reads && hasHistory && !isAllowed(it) })
            } else {
                // Refused for good: the sheet would not show.
                screen.openHealthSettings()
            }
            look(open)
        }

    companion object {
        private const val ANSWERED = "answered"
        private const val FIRST = "firstAllowed"
        private const val HISTORY_MILLIS = 30 * 24 * 60 * 60_000L
        const val HISTORY = HealthPermissions.READ_HEALTH_DATA_HISTORY

        private val extension: Int
            get() = SdkExtensions.getExtensionVersion(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)

        private val hasHistory: Boolean
            get() = Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM || extension >= 13

        val hasMindfulness: Boolean
            get() = Build.VERSION.SDK_INT >= Build.VERSION_CODES.BAKLAVA || extension >= 15

        /** The system's permission for one of the types Android has. */
        fun permission(type: HealthType, writes: Boolean): String = "android.permission.health.${if (writes) "WRITE" else "READ"}_${name(type)}"

        private val ALL =
            HealthType.entries.filter { it.isOnAndroid }.flatMap { type -> listOf(false, true).filter { !it || type.isWritable }.map { permission(type, it) } }.distinct()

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
}
