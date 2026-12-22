package dev.hatch.client

import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts

/**
 * The app's one screen: the engine the shell runs, edge to edge (the
 * platform UI keeps clear of the system bars itself).
 */
class ShellActivity : ComponentActivity() {
    private val shell: Shell
        get() = (application as HatchApplication).shell

    private lateinit var root: ShellRoot
    private lateinit var failure: TextView

    private val localNetwork =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            shell.localNetworkAnswered(granted)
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
        root = ShellRoot(this).apply { addView(failure, FrameLayout.LayoutParams(MATCH, MATCH)) }
        setContentView(root)
        onBackPressedDispatcher.addCallback(
            this,
            object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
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

    override fun onDestroy() {
        // Before the window lets go of the views: the engine's view leaves its parent here, not inside the
        // parent's own detach.
        shell.detach(this)
        super.onDestroy()
    }

    /** Shows the engine's view under anything else on the screen. */
    fun show(view: View) {
        root.addView(view, 0, FrameLayout.LayoutParams(MATCH, MATCH))
    }

    fun showFailure(message: String?) {
        failure.text = message
        failure.visibility = if (message == null) View.GONE else View.VISIBLE
    }

    fun requestLocalNetwork() {
        localNetwork.launch(LocalNetwork.PERMISSION)
    }

    private companion object {
        const val MATCH = ViewGroup.LayoutParams.MATCH_PARENT
    }
}
