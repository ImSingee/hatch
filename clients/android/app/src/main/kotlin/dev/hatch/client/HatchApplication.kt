package dev.hatch.client

import android.app.Application
import android.content.res.Configuration

/**
 * The process: the shell lives here, not in the activity, so the saved
 * instances and a sign-in under way outlive an activity the system destroys
 * (while the user approves a sign-in in the browser, say).
 */
class HatchApplication : Application() {
    lateinit var shell: Shell
        private set

    override fun onCreate() {
        super.onCreate()
        HostText.start(this)
        shell = Shell(this)
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        // The device's language may have changed.
        shell.standalone?.offerShortcuts()
    }
}
