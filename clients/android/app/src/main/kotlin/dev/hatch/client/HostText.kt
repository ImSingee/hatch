package dev.hatch.client

import android.content.Context
import android.content.SharedPreferences
import android.content.res.Configuration
import androidx.annotation.PluralsRes
import androidx.annotation.StringRes
import java.util.Locale
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/** The words the app shows itself, outside the platform UI: its dialogs and the notices' title. */
object HostText {
    private const val LANGUAGE = "language"

    private lateinit var preferences: SharedPreferences

    /** Reads the language kept; before anything shows text. */
    fun start(context: Context) {
        preferences = context.getSharedPreferences("hatch.text", Context.MODE_PRIVATE)
        kept.value = preferences.getString(LANGUAGE, null)
    }

    private val kept = MutableStateFlow<String?>(null)

    /** [language], for what stays up as it changes (a widget). */
    val languages: StateFlow<String?> = kept

    /**
     * The language the user picked, as the platform UI said last
     * (`hatch.host.language.changed`); null goes by the device, as the UI does
     * then. Kept for the next engine and the next launch, which show it
     * before the instance answers (`hello`).
     */
    var language: String?
        get() = kept.value
        set(value) {
            kept.value = value
            preferences.edit().putString(LANGUAGE, value).apply()
        }

    /** The app's own name: Hatch, or the one the app made for one App was given. */
    fun appName(context: Context): String = context.getString(R.string.app_name)

    fun get(context: Context, @StringRes id: Int, vararg arguments: Any): String = speaking(context).getString(id, *arguments)

    /** The text for [count] of something. */
    fun count(context: Context, @PluralsRes id: Int, count: Int): String = speaking(context).resources.getQuantityString(id, count, count)

    /** [context], in the language the user picked. */
    private fun speaking(context: Context): Context {
        val picked = language ?: return context
        val configuration = Configuration(context.resources.configuration)
        configuration.setLocale(Locale.forLanguageTag(picked))
        return context.createConfigurationContext(configuration)
    }
}
