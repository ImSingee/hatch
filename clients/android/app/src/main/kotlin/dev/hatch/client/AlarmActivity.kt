package dev.hatch.client

import android.app.Activity
import android.app.KeyguardManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.Gravity
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Space
import android.widget.TextClock
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import dev.hatch.shell.HostOpen
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

private val Activity.shell: Shell
    get() = (application as HatchApplication).shell

/**
 * The alarms that ring, over the lock screen: the newest, then the one
 * before it, until none does. It draws no App's own content but the
 * alarm's title, and leaves the lock alone unless the user opens the App.
 */
class AlarmActivity : ComponentActivity() {
    private val scope = MainScope()
    private var watching: Job? = null
    private lateinit var content: LinearLayout

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge(SystemBarStyle.dark(Color.TRANSPARENT), SystemBarStyle.dark(Color.TRANSPARENT))
        super.onCreate(savedInstanceState)
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        } else {
            @Suppress("DEPRECATION")
            window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON)
        }
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        content =
            LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                gravity = Gravity.CENTER_HORIZONTAL
                setPadding(dp(24), dp(48), dp(24), dp(32))
            }
        setContentView(
            ScrollView(this).apply {
                fitsSystemWindows = true
                isFillViewport = true
                addView(content, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            }
        )
        watching = scope.launch { shell.alarms.ringing.collect { all -> all.lastOrNull()?.let(::show) ?: finish() } }
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    private fun show(shown: Alarms.Shown) {
        content.removeAllViews()
        content.addView(TextClock(this).apply { style(56f, android.R.attr.textColorPrimary) })
        content.addView(TextView(this).apply {
            text = shell.alarms.from(shown)
            style(16f, android.R.attr.textColorSecondary)
        }, spaced(24))
        content.addView(TextView(this).apply {
            text = shown.alarm.record.alarm.title
            style(28f, android.R.attr.textColorPrimary)
            typeface = Typeface.DEFAULT_BOLD
            ViewCompat.setAccessibilityHeading(this, true)
        }, spaced(8))
        content.addView(Space(this), LinearLayout.LayoutParams(0, 0, 1f))
        content.addView(stop(shown), spaced(32))
        if (Alarms.path(shown) != null) content.addView(button(R.string.alarm_open, android.R.attr.borderlessButtonStyle) { open(shown) }, spaced(8))
    }

    private fun open(shown: Alarms.Shown) {
        // The screen outlives the alarm that stops: the system asks to unlock over it.
        watching?.cancel()
        shell.alarms.silence(shown.key)
        val keyguard = getSystemService(KeyguardManager::class.java)
        if (keyguard?.isKeyguardLocked != true) return opened(shown)
        keyguard.requestDismissKeyguard(
            this,
            object : KeyguardManager.KeyguardDismissCallback() {
                override fun onDismissSucceeded() = opened(shown)

                override fun onDismissCancelled() = finish()

                override fun onDismissError() = finish()
            },
        )
    }

    private fun opened(shown: Alarms.Shown) {
        startActivity(AlarmOpenActivity.intent(this, shown))
        finish()
    }

    private fun stop(shown: Alarms.Shown) =
        button(R.string.alarm_stop) { shell.alarms.silence(shown.key) }.apply {
            backgroundTintList = ColorStateList.valueOf(Color.WHITE)
            setTextColor(Color.BLACK)
        }

    private fun button(label: Int, style: Int = android.R.attr.buttonStyle, action: () -> Unit) =
        Button(this, null, style).apply {
            setText(label)
            textSize = 20f
            minHeight = dp(64)
            setOnClickListener { action() }
        }

    private fun TextView.style(size: Float, color: Int) {
        textSize = size
        gravity = Gravity.CENTER
        val value = android.util.TypedValue().also { theme.resolveAttribute(color, it, true) }
        setTextColor(getColorStateList(value.resourceId))
    }

    private fun spaced(top: Int) =
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(top) }

    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()

    companion object {
        fun intent(context: Context): Intent = Intent(context, AlarmActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_USER_ACTION)
    }
}

/** Opens the App of an alarm, which then rings no more. On a locked device the system asks to unlock first. */
class AlarmOpenActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        intent.getStringExtra(ALARM)?.let(Alarms::decode)?.let { shown ->
            shell.alarms.silence(shown.key)
            // Asked for by the user on that App's own alarm.
            Alarms.path(shown)?.let { shell.open(HostOpen.Link(it), shown.key.account.origin, trusted = true) }
        }
        startActivity(Intent(this, ShellActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        finish()
    }

    companion object {
        private const val ALARM = "alarm"

        fun intent(context: Context, shown: Alarms.Shown): Intent =
            Intent(context, AlarmOpenActivity::class.java)
                .setData(Uri.fromParts("alarm", Alarms.tag(shown.key), null))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(ALARM, Alarms.encode(shown))

        /** Null for an App with no page. */
        fun pending(context: Context, shown: Alarms.Shown): PendingIntent? {
            if (Alarms.path(shown) == null) return null
            return PendingIntent.getActivity(context, 0, intent(context, shown), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        }
    }
}
