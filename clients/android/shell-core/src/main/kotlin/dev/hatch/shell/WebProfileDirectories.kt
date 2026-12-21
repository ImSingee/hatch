package dev.hatch.shell

import java.io.File

/**
 * The directories of web App sessions' WebView profiles (`Profile N` in
 * `app_webview` and, with their HTTP cache, in `cache/WebView`), cleared at
 * launch before the first session's profile is made.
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
    /** Whether there were profile directories, and the names of those that are still there. */
    data class Cleared(val found: Boolean, val left: List<String>)

    /** Deletes them under each of [roots]; one that stays (or a root it cannot read) does not keep the others. */
    fun clear(vararg roots: File): Cleared {
        var found = false
        val left = mutableListOf<String>()
        for (root in roots) {
            val profiles = root.listFiles { file -> file.isDirectory && file.name.startsWith("Profile ") }
            if (profiles == null) {
                // There and not to be read: it may hold a profile, so it is not clean.
                if (root.exists()) left += root.name
                continue
            }
            for (profile in profiles) {
                found = true
                if (!profile.deleteRecursively()) left += profile.name
            }
        }
        return Cleared(found, left)
    }
}
