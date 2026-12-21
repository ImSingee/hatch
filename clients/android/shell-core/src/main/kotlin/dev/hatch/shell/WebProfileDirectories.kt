package dev.hatch.shell

import java.io.File
import java.io.IOException

/**
 * The directories of web App sessions' WebView profiles (`app_webview/Profile N`),
 * cleared at launch before the first session's profile is made.
 *
 * WebView records a profile in its list some seconds after it made the
 * profile's directory, and names the next profile's directory after the
 * last one it recorded. So a session the app stopped within seconds of
 * opening leaves a directory in no list, and WebView would hand it to the
 * next session with what the stopped one kept. The app makes no profiles
 * but web App sessions', and none runs at launch, so every profile
 * directory goes; WebView's own data (`Default` and its files) stays.
 */
object WebProfileDirectories {
    /** Deletes them; true if there were any. Throws [IOException] if one stays. */
    fun clear(webViewData: File): Boolean {
        val profiles = webViewData.listFiles { file -> file.isDirectory && file.name.startsWith("Profile ") } ?: return false
        for (profile in profiles) {
            if (!profile.deleteRecursively()) throw IOException("${profile.name} could not be deleted.")
        }
        return profiles.isNotEmpty()
    }
}
