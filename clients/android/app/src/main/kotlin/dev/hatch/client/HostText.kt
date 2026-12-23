package dev.hatch.client

import android.content.Context
import android.content.res.Configuration
import androidx.annotation.StringRes
import java.util.Locale

/** The words the app shows itself, outside the platform UI: its dialogs and the notices' title. */
object HostText {
    /**
     * The language the running platform UI shows
     * (`hatch.host.language.changed`); null goes by the device, as the UI
     * does then.
     */
    @Volatile var language: String? = null

    fun get(context: Context, @StringRes id: Int, vararg arguments: Any): String {
        val picked = language ?: return context.getString(id, *arguments)
        val configuration = Configuration(context.resources.configuration)
        configuration.setLocale(Locale.forLanguageTag(picked))
        return context.createConfigurationContext(configuration).getString(id, *arguments)
    }
}
