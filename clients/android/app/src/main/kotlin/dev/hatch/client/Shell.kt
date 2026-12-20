package dev.hatch.client

import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.browser.customtabs.CustomTabsIntent
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import dev.hatch.app.core.UrlConnectionTransport
import dev.hatch.shell.BlockingHttp
import dev.hatch.shell.CallScope
import dev.hatch.shell.HostCall
import dev.hatch.shell.InstanceClient
import dev.hatch.shell.InstanceHost
import dev.hatch.shell.InstanceHostDelegate
import dev.hatch.shell.InstanceOrigin
import dev.hatch.shell.Role
import dev.hatch.shell.ShellServices
import dev.hatch.shell.SystemClock
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.asExecutor
import kotlinx.coroutines.launch

/**
 * The app's host for the platform UI, one per process: the saved instances
 * and the engine that runs the platform UI, for the instance picker or for
 * one signed-in instance. Switching stops the engine and starts the right
 * one ("One instance per engine"). The engine lives in the activity on
 * screen; without one, the shell remembers which engine to start when one
 * comes back. Everything here runs on the main thread.
 */
class Shell(private val app: HatchApplication) : InstanceHostDelegate, ShellServices {
    val scope = MainScope()
    val client = InstanceClient(BlockingHttp(UrlConnectionTransport(), Dispatchers.IO.asExecutor()))
    val instances =
        InstanceHost(
            KeystoreStorage(File(app.filesDir, "instances")),
            client,
            scope,
            SystemClock,
            // Plain http on loopback in development builds only.
            allowLoopbackHttp = BuildConfig.DEBUG,
        )
    private val localNetwork = LocalNetwork()
    private val main = Handler(Looper.getMainLooper())

    private var screen: ShellActivity? = null
    private var engine: PlatformEngine? = null

    /** The engine the shell runs, or starts once a screen is back. */
    private var role: Role? = null

    /** The role asked for last: a start waits until the call that asked has its answer, and only the newest runs. */
    private var pending: Role? = null

    /** Counts starts: a start that waits (for a permission) runs only if no newer one began meanwhile. */
    private var starts = 0

    init {
        instances.delegate = this
        ProcessLifecycleOwner.get().lifecycle.addObserver(
            object : DefaultLifecycleObserver {
                /** The first start follows the launch, which checks nothing yet. */
                private var launched = false

                override fun onStart(owner: LifecycleOwner) {
                    if (launched) enteredForeground() else launched = true
                }
            }
        )
    }

    // Screens

    /** An activity is on screen: it runs the engine the shell is on (at launch: the last instance, else the picker). */
    fun attach(activity: ShellActivity) {
        screen?.let { detach(it) }
        screen = activity
        localNetwork.attach(activity)
        // A session that ended while no screen was there sends the picker.
        val kept = role?.takeIf { it !is Role.SignedIn || instances.session(it.origin) != null }
        start(pending ?: kept ?: instances.launchRole)
        pending = null
    }

    /** The activity goes away: its engine goes with it; a sign-in under way does not. */
    fun detach(activity: ShellActivity) {
        if (screen !== activity) return
        engine?.stop(keepSignIn = true)
        engine = null
        localNetwork.detach(activity)
        screen = null
    }

    /** The system's back: the platform UI's own first (a dialog, a page), else the app goes to the background. */
    fun back(): Boolean = engine?.view?.handleBack() == true

    // Engines

    /** Stops the engine and starts [role]'s; an instance on the local network once the user allows reaching it. */
    private fun start(role: Role) {
        starts += 1
        val start = starts
        this.role = role
        engine?.stop()
        engine = null
        val screen = screen ?: return
        if (role is Role.SignedIn && localNetwork.mayAsk) {
            scope.launch {
                localNetwork.allow(role.origin)
                if (start == starts && this@Shell.screen === screen) run(role, screen)
            }
        } else {
            run(role, screen)
        }
    }

    private fun run(role: Role, screen: ShellActivity) {
        val next = PlatformEngine(screen, role, this)
        screen.show(next.view)
        engine = next
        try {
            next.load()
            screen.showFailure(null)
        } catch (error: Exception) {
            Log.e(TAG, "cannot start the platform UI", error)
            next.stop()
            engine = null
            if (role is Role.SignedIn) {
                // Nothing here is the instance's doing (the host's storage or grant): the picker, and why.
                instances.couldNotStart(role.origin)
                start(Role.Picker)
                return couldNotOpen(role.origin, error)
            }
            screen.showFailure(screen.getString(R.string.could_not_start))
        }
    }

    /** The app is back in front: the session may have ended meanwhile, and the theme may have changed. */
    private fun enteredForeground() {
        val host = engine?.host ?: return
        host.refreshTheme()
        scope.launch { host.checkSession() }
    }

    fun localNetworkAnswered(granted: Boolean) = localNetwork.answered(granted)

    /** Before the picker reaches an instance: the local network permission, if it lives there. */
    suspend fun beforeCall(call: HostCall, data: Any?) {
        if (call != HostCall.InstancesAdd && call != HostCall.SignInBegin) return
        if (!localNetwork.mayAsk) return
        val origin = ((data as? Map<*, *>)?.get("origin") as? String)?.let(InstanceOrigin::normalize) ?: return
        localNetwork.allow(origin)
    }

    // InstanceHostDelegate

    override fun startEngine(role: Role) {
        // After the call that asked has its answer, and on a later turn, so
        // the engine that asked receives it before it stops.
        pending = role
        CallScope.afterReply {
            main.post {
                val next = pending ?: return@post
                if (screen == null) return@post
                pending = null
                start(next)
            }
        }
    }

    override fun signInEnded(attemptId: String, outcome: String) {
        engine?.host?.signInEnded(attemptId, outcome)
    }

    override suspend fun willSignOut(origin: String, token: String) {
        // Android has no push yet; a push provider drops this device's registration here.
    }

    override fun removed(origin: String) {
        for (directory in BuiltInPlatformUi.directories(app, origin)) directory.deleteRecursively()
    }

    // ShellServices

    override suspend fun open(url: String, inApp: Boolean): Boolean {
        val screen = screen ?: return false
        val uri = Uri.parse(url)
        return try {
            if (inApp) {
                CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(screen, uri)
            } else {
                screen.startActivity(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE))
            }
            true
        } catch (_: ActivityNotFoundException) {
            false
        }
    }

    override fun showLicenses(): Boolean {
        val screen = screen ?: return false
        if (NoticesActivity.load(screen) == null) return false
        screen.startActivity(Intent(screen, NoticesActivity::class.java))
        return true
    }

    override fun languageChanged(language: String?) {
        // The host has no screens of its own to translate yet.
    }

    /** Tells the user, over the picker, why the instance did not open. */
    private fun couldNotOpen(origin: String, error: Exception) {
        val name = InstanceOrigin.displayName(origin)
        // After the picker's own start, on a later turn.
        main.post {
            val screen = screen ?: return@post
            AlertDialog.Builder(screen)
                .setTitle(screen.getString(R.string.could_not_open_title, name))
                .setMessage(screen.getString(R.string.could_not_open_message, error.message ?: error.toString()))
                .setPositiveButton(android.R.string.ok, null)
                .show()
        }
    }

    private companion object {
        const val TAG = "HatchShell"
    }
}
