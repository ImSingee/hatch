package dev.hatch.client

import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.view.WindowCompat
import androidx.lifecycle.Lifecycle
import dev.hatch.shell.ThemeGround
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch

/**
 * The app's one screen: the engine the shell runs, edge to edge (the
 * platform UI keeps clear of the system bars itself).
 */
class ShellActivity : ComponentActivity(), Downloads.Screen {
    private val shell: Shell
        get() = (application as HatchApplication).shell

    private lateinit var root: ShellRoot
    private lateinit var failure: TextView

    /** Its answer is empty when the system closed the question unanswered, as when the app is opened by its icon again. */
    private val localNetwork =
        registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { answer ->
            shell.localNetworkAnswered(answer[LocalNetwork.PERMISSION])
        }

    /**
     * Android 13's notification permission, asked once a Live Activity is
     * there to show (`Glances`). Its answer is empty when the system closed
     * the question unanswered, as when the app is opened by its icon again.
     */
    private val notifications =
        registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { answer ->
            shell.glances.ask.answered(seen = answer.isNotEmpty())
            if (answer[Glances.NOTIFICATIONS] == true) shell.glances.syncSoon()
        }

    fun requestNotifications() {
        exitFullscreen()
        notifications.launch(arrayOf(Glances.NOTIFICATIONS))
    }

    /** Who waits for the answer to the same question, asked as an App sets an alarm. */
    private var asking: CompletableDeferred<Unit>? = null
    private val alarmNotifications =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            asking?.complete(Unit)
            asking = null
            if (granted) shell.glances.syncSoon()
        }

    /** Asks for the notification permission, and returns once the question is gone, answered or not. */
    suspend fun askForNotifications() {
        val answer = asking ?: CompletableDeferred<Unit>().also {
            asking = it
            exitFullscreen()
            alarmNotifications.launch(Glances.NOTIFICATIONS)
        }
        answer.await()
    }

    /** Who waits for the user to be done with the system's sheet about health data, or with its settings. `HealthQuestions` asks one thing at a time. */
    private var askingHealth: CompletableDeferred<Unit>? = null
    private val health = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { askedHealth() }
    private val healthSettings = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { askedHealth() }

    private fun askedHealth() {
        askingHealth?.complete(Unit)
        askingHealth = null
    }

    /** Has the system ask for the health [permissions], and returns once its sheet is gone, answered or not. */
    suspend fun askForHealth(permissions: List<String>) = askHealth { health.launch(permissions.toTypedArray()) }

    /**
     * Health Connect, which lists Hatch with what it may do; returns once the
     * user left it. The page of Hatch alone (`MANAGE_HEALTH_PERMISSIONS`)
     * opens only for the system.
     */
    suspend fun openHealthSettings() = askHealth { healthSettings.launch(Intent("android.health.connect.action.HEALTH_HOME_SETTINGS")) }

    private suspend fun askHealth(launch: () -> Unit) {
        val answer = CompletableDeferred<Unit>()
        askingHealth = answer
        exitFullscreen()
        try {
            launch()
        } catch (_: RuntimeException) {
            // The device has none, or one this app may not start.
            askedHealth()
        }
        answer.await()
    }

    /** Who waits for the files of the system's picker. */
    private var picking: ((List<Uri>?) -> Unit)? = null
    private val picker =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            val answer = picking ?: return@registerForActivityResult
            picking = null
            answer(result.data?.takeIf { result.resultCode == RESULT_OK }?.let(::pickedFiles))
        }

    private val saver =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            shell.downloads.picked(result.data?.data?.takeIf { result.resultCode == RESULT_OK })
        }

    override val activity
        get() = this

    override val canShow: Boolean
        get() = lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)

    /** Leaves full screen for what [Downloads] shows. */
    override fun clear() = exitFullscreen()

    override fun saveFile(name: String, type: String): Boolean =
        try {
            saver.launch(
                Intent(Intent.ACTION_CREATE_DOCUMENT)
                    .addCategory(Intent.CATEGORY_OPENABLE)
                    .setType(type)
                    .putExtra(Intent.EXTRA_TITLE, name)
            )
            true
        } catch (_: RuntimeException) {
            // The device has none, or one this app may not start.
            false
        }

    override fun onPostResume() {
        super.onPostResume()
        // Resumed by then, and the picker's answer is in.
        window.decorView.post { shell.downloads.resumed() }
    }

    /**
     * Shows the system's picker for [intent] and answers the files the user
     * picked, null for none. False, with no answer, when one shows already or
     * the device has none.
     */
    fun pickFiles(intent: Intent, answer: (List<Uri>?) -> Unit): Boolean {
        if (picking != null) return false
        picking = answer
        return try {
            picker.launch(intent)
            true
        } catch (_: RuntimeException) {
            // None, or one this app may not start.
            picking = null
            false
        }
    }

    /**
     * The picked files, as another app serves them: an address into this
     * app's own files, which a picker could name too, is none the user
     * picked.
     */
    private fun pickedFiles(data: Intent): List<Uri>? {
        val clip = data.clipData
        val files = if (clip != null) (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).uri } else listOfNotNull(data.data)
        return files.filter { it.isAnotherApps(this) }.ifEmpty { null }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT),
        )
        super.onCreate(savedInstanceState)
        val padding = (24 * resources.displayMetrics.density).toInt()
        failure =
            TextView(this).apply {
                gravity = Gravity.CENTER
                visibility = View.GONE
                setPadding(padding, padding, padding, padding)
            }
        root =
            ShellRoot(this).apply {
                addView(failure, FrameLayout.LayoutParams(MATCH, MATCH))
                onCovered = shell::covered
            }
        setContentView(root)
        ActionNotices.showKept(this, shell.actions.ends, ::exitFullscreen)
        onBackPressedDispatcher.addCallback(
            this,
            object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    if (root.exitFullscreen()) return
                    // The engines' own back first (an App's page, a dialog; see `ShellRoot`), else the app leaves the screen.
                    if (!shell.back()) moveTaskToBack(true)
                }
            },
        )
        shell.attach(this)
        // A link that launched the app; not again when the system rebuilds the screen.
        if (savedInstanceState == null) intent?.let(::openLink)
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        shell.configurationChanged()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        openLink(intent)
    }

    private fun openLink(intent: Intent) {
        // Reopened from recent apps, the intent is the one that first launched it: its link opened then.
        if (intent.action != Intent.ACTION_VIEW || intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return
        intent.dataString?.let(shell::openUrl)
    }

    override fun onResume() {
        super.onResume()
        // On a later turn: the screen counts as resumed then.
        shell.scope.launch { shell.glances.ask.inFront() }
    }

    override fun onStop() {
        super.onStop()
        exitFullscreen()
    }

    /** An App in full screen goes back to its place: before anything of the host's own shows over it, too. */
    fun exitFullscreen() {
        root.exitFullscreen()
    }

    /** The platform UI is about to show [runner] in [surface]. */
    fun attaching(runner: ShownRunner, surface: AppSurfaceView) = root.attaching(runner, surface)

    override fun onDestroy() {
        // Before the window lets go of the views: the engine's view leaves its parent here, not inside the
        // parent's own detach.
        shell.detach(this)
        asking?.complete(Unit)
        askingHealth?.complete(Unit)
        super.onDestroy()
    }

    /** Shows the engine's view under anything else on the screen. */
    fun show(view: View) {
        root.addView(view, 0, FrameLayout.LayoutParams(MATCH, MATCH))
    }

    /**
     * The system's bars lie on what the app draws, so they go by its theme,
     * not by the device's appearance: the status bar on [ground], an App's
     * own when it has the screen, the navigation bar on [below]. [ground]
     * shows until something is drawn.
     */
    fun show(ground: ThemeGround, below: ThemeGround) {
        root.setBackgroundColor(ground.argb)
        WindowCompat.getInsetsController(window, root).apply {
            isAppearanceLightStatusBars = !ground.isDark
            isAppearanceLightNavigationBars = !below.isDark
        }
    }

    fun showFailure(message: String?) {
        failure.text = message
        failure.visibility = if (message == null) View.GONE else View.VISIBLE
    }

    fun requestLocalNetwork() {
        exitFullscreen()
        localNetwork.launch(arrayOf(LocalNetwork.PERMISSION))
    }

    /** The device does not lock itself while the user looks at this: an App answers others only on screen. */
    fun staysOn(stays: Boolean) {
        if (stays) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }

    private companion object {
        const val MATCH = ViewGroup.LayoutParams.MATCH_PARENT
    }
}
