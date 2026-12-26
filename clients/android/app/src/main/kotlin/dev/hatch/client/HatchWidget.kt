package dev.hatch.client

import android.app.Activity
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.Log
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.view.ViewCompat
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.LocalContext
import androidx.glance.LocalSize
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetManager
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.appWidgetBackground
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.provideContent
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.padding
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextAlign
import androidx.glance.text.TextStyle
import androidx.glance.unit.ColorProvider
import dev.hatch.app.core.GlanceActionSource
import dev.hatch.app.core.glance.GlanceColor
import dev.hatch.app.core.glance.GlanceDocument
import dev.hatch.app.core.glance.GlanceTheme
import dev.hatch.app.core.glance.GlanceWidgetFamily
import dev.hatch.app.glance.GlanceContent
import dev.hatch.shell.GlanceChoice
import dev.hatch.shell.GlanceChoices
import dev.hatch.shell.GlanceHost
import dev.hatch.shell.GlanceSurface
import dev.hatch.shell.GlanceWidgetView
import dev.hatch.shell.HostOpen
import dev.hatch.shell.InstanceKeys
import dev.hatch.shell.InstanceOrigin
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private val Context.shell: Shell
    get() = (applicationContext as HatchApplication).shell

/**
 * The one home-screen widget: each placed one shows the App's widget the
 * user chose for it ([GlanceConfigActivity]), from what the device keeps
 * ([GlanceHost.views]), so drawing it asks nobody.
 */
class HatchWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Exact

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val host = context.shell.glances.host
        val widget = GlanceAppWidgetManager(context).getAppWidgetId(id)
        host.loaded()
        provideContent {
            // Followed, not read once: Glance keeps a widget's composition for a while after it drew it.
            val views by host.views.collectAsState()
            // The host's own words follow the language the user picks, also while the widget is up.
            val language by HostText.languages.collectAsState()
            key(language) { Widget(widget, views[widget]) }
        }
    }

    /** Taken off the home screen. Glance holds its receiver open until this returns. */
    override suspend fun onDelete(context: Context, glanceId: GlanceId) {
        val id = GlanceAppWidgetManager(context).getAppWidgetId(glanceId)
        try {
            withContext(Dispatchers.Main) { context.shell.glances.host.remove(setOf(id)) }
        } catch (error: IOException) {
            Log.w("HatchGlances", "a removed widget is still on the device", error)
        }
    }
}

@Composable
private fun Widget(id: Int, view: GlanceWidgetView?) {
    val context = LocalContext.current
    when (view) {
        null -> Message(HostText.get(context, R.string.widget_choose), null, GlanceConfigActivity.intent(context, id))
        GlanceWidgetView.Refused -> Message(HostText.get(context, R.string.widget_refused), null, GlanceConfigActivity.intent(context, id))
        is GlanceWidgetView.SignedOut ->
            Message(HostText.get(context, R.string.widget_signed_out, InstanceOrigin.displayName(view.origin)), null, GlanceOpenActivity.intent(context, view.origin, null, "sign-in"))
        is GlanceWidgetView.Empty ->
            Message(HostText.get(context, R.string.widget_empty), view.name, open(context, id, view.origin, view.appId, view.slug, null))
        is GlanceWidgetView.Shown -> {
            val document = remember(view.document) { GlanceHost.document(view.document) }
            val size = LocalSize.current
            val family = GlanceWidgetFamily.forSize(size.width.value, size.height.value)
            val source = GlanceActionSource.of(GlanceActionSource.KIND_WIDGET, view.widgetId)
            val intent = open(context, id, view.origin, view.appId, view.slug, document?.route)
            if (document?.widgetLayout(family) == null || source == null) {
                Message(HostText.get(context, R.string.widget_empty), view.name, intent)
            } else {
                Surface(view.surface, intent) { GlanceContent(document, family.family, view.surface.theme(), view.appId, source, owner = view.owner) }
            }
        }
    }
}

private fun open(context: Context, id: Int, origin: String, appId: String, slug: String, route: String?): Intent =
    GlanceOpenActivity.intent(context, origin, GlanceHost.appPath(appId, slug, route), "widget/$id")

/** The card behind a widget, in the theme its colors are checked on; a tap on it that no button takes runs [intent]. */
@Composable
private fun Surface(surface: GlanceSurface?, intent: Intent, content: @Composable () -> Unit) {
    val card = GlanceTheme.parseHex(surface?.card ?: GlanceSurface.BUILT_IN_CARD) ?: GlanceTheme.WHITE
    var modifier = GlanceModifier.fillMaxSize().appWidgetBackground().background(Color(card)).clickable(actionStartActivity(intent))
    if (Build.VERSION.SDK_INT >= 31) modifier = modifier.cornerRadius(android.R.dimen.system_app_widget_background_radius)
    Box(modifier.padding(PADDING.dp)) { content() }
}

/** A widget with nothing of an App's to draw, in the built-in theme: why, and what a tap does about it. */
@Composable
private fun Message(text: String, title: String?, intent: Intent) {
    val theme = GlanceTheme.LIGHT
    Surface(null, intent) {
        Column(GlanceModifier.fillMaxSize(), Alignment.CenterVertically, Alignment.CenterHorizontally) {
            if (!title.isNullOrEmpty()) {
                val style = TextStyle(ColorProvider(Color(theme.argb(GlanceColor.FOREGROUND))), 14.sp, FontWeight.Medium, textAlign = TextAlign.Center)
                Text(title, style = style, maxLines = 1)
            }
            Text(text, style = TextStyle(ColorProvider(Color(theme.argb(GlanceColor.MUTED))), 13.sp, textAlign = TextAlign.Center), maxLines = 4)
        }
    }
}

private const val PADDING = 12

class HatchWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = HatchWidget()

    /** Placed, or the device or the app started anew (no period is set): what it shows may be old. */
    override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
        super.onUpdate(context, appWidgetManager, appWidgetIds)
        GlanceRefreshWorker.now(context)
    }
}

/**
 * Opens an App from its widget or notification: hands the address to the
 * shell and brings the app's screen up. Of its own, so that the screen,
 * which any app may start, takes no address in an intent as trusted.
 */
class GlanceOpenActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val origin = intent.getStringExtra(ORIGIN)
        val path = intent.getStringExtra(PATH)
        // Asked for by the user on that App's own widget: no question before it leaves the instance shown.
        if (origin != null && path != null) shell.open(HostOpen.Link(path), origin, trusted = true)
        else if (origin != null) shell.signIn(origin)
        startActivity(Intent(this, ShellActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        finish()
    }

    companion object {
        private const val ORIGIN = "origin"
        private const val PATH = "path"

        /**
         * Opens [path] on [origin]; with no path, [origin] itself, to sign in to
         * it; with neither, the app. [from] tells the intents of two widgets
         * or activities apart.
         */
        fun intent(context: Context, origin: String?, path: String?, from: String): Intent =
            Intent(context, GlanceOpenActivity::class.java)
                .setData(Uri.fromParts("glance", "${origin?.let(InstanceKeys::of)}/$from", null))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(ORIGIN, origin)
                .putExtra(PATH, path)

        fun pending(context: Context, origin: String, path: String, from: String): PendingIntent =
            PendingIntent.getActivity(
                context,
                0,
                intent(context, origin, path, from),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
    }
}

/** Where the user chooses the App and its widget a placed widget shows; the launcher opens it as one is placed or edited. */
class GlanceConfigActivity : ComponentActivity() {
    private val scope = MainScope()
    private var widget = AppWidgetManager.INVALID_APPWIDGET_ID
    private lateinit var list: LinearLayout
    private var loading: Job? = null

    /** Whether a widget was chosen already, and did not hold. */
    private var chosen = false

    override fun onCreate(savedInstanceState: Bundle?) {
        // The bars' icons follow the device's appearance, like the theme.
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        widget = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
        // Left without a choice, the launcher places nothing.
        setResult(RESULT_CANCELED, result())
        if (AppWidgetManager.getInstance(this).getAppWidgetInfo(widget)?.provider?.className != HatchWidgetReceiver::class.java.name) return finish()
        list = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(0, dp(8), 0, dp(24))
        }
        setContentView(
            ScrollView(this).apply {
                fitsSystemWindows = true
                addView(list, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
            }
        )
        load()
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    private fun result() = Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widget)

    private fun load() {
        loading?.cancel()
        loading =
            scope.launch {
                heading()
                list.addView(ProgressBar(this@GlanceConfigActivity), LinearLayout.LayoutParams(WRAP, WRAP).apply { gravity = Gravity.CENTER_HORIZONTAL; topMargin = dp(24) })
                val found = shell.glances.host.choices(shell.instances.origins)
                // The app made for one App asks only between two widgets. Once: a choice that did not hold shows the list.
                val only = found.flatMap { it.choices }.singleOrNull()?.takeIf { shell.standalone != null && !chosen }
                if (only != null) choose(only) else show(found)
            }
    }

    private fun heading() {
        list.removeAllViews()
        list.addView(text(HostText.get(this, R.string.widget_choose), 22f, android.R.attr.textColorPrimary).also { ViewCompat.setAccessibilityHeading(it, true) })
    }

    private fun show(instances: List<GlanceChoices>) {
        heading()
        if (instances.isEmpty()) {
            note(HostText.get(this, R.string.widget_config_signed_out, HostText.appName(this)))
            button(HostText.get(this, R.string.widget_open_app, HostText.appName(this))) {
                startActivity(GlanceOpenActivity.intent(this, null, null, "sign-in"))
                finish()
            }
            return
        }
        for (instance in instances) {
            // One instance needs no name.
            if (instances.size > 1 || instance.failed) {
                val name = text(InstanceOrigin.displayName(instance.origin), 14f, android.R.attr.textColorSecondary)
                ViewCompat.setAccessibilityHeading(name, true)
                list.addView(name)
            }
            when {
                instance.failed -> note(HostText.get(this, R.string.widget_config_failed))
                instance.choices.isEmpty() -> note(HostText.get(this, R.string.widget_config_none))
            }
            for (choice in instance.choices) row(choice, instance.detail(choice))
        }
        if (instances.any { it.failed }) button(HostText.get(this, R.string.retry), ::load)
    }

    private fun row(choice: GlanceChoice, detail: String) {
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            minimumHeight = dp(64)
            gravity = Gravity.CENTER_VERTICAL
            isFocusable = true
            setBackgroundResource(resolve(android.R.attr.selectableItemBackground).resourceId)
            addView(text(choice.app.name, 17f, android.R.attr.textColorPrimary, 4))
            addView(text(detail, 14f, android.R.attr.textColorSecondary, 4))
            setOnClickListener { choose(choice) }
        }
        list.addView(row, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, WRAP))
    }

    private fun choose(choice: GlanceChoice) {
        chosen = true
        scope.launch {
            val placed =
                try {
                    shell.glances.host.place(widget, choice)
                } catch (error: IOException) {
                    Log.w("HatchGlances", "the chosen widget was not kept", error)
                    false
                }
            // Its session ended while the user chose.
            if (!placed) return@launch load()
            setResult(RESULT_OK, result())
            finish()
        }
    }

    private fun note(message: String) = list.addView(text(message, 15f, android.R.attr.textColorSecondary))

    private fun button(label: String, action: () -> Unit) {
        val button = Button(this).apply {
            text = label
            setOnClickListener { action() }
        }
        list.addView(button, LinearLayout.LayoutParams(WRAP, WRAP).apply { marginStart = dp(16); topMargin = dp(8) })
    }

    private fun text(value: String, size: Float, color: Int, vertical: Int = 12) =
        TextView(this).apply {
            text = value
            textSize = size
            setTextColor(getColorStateList(resolve(color).resourceId))
            setPadding(dp(20), dp(vertical), dp(20), dp(vertical))
        }

    private fun resolve(attribute: Int) = android.util.TypedValue().also { theme.resolveAttribute(attribute, it, true) }

    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()

    companion object {
        private const val WRAP = ViewGroup.LayoutParams.WRAP_CONTENT

        fun intent(context: Context, widget: Int): Intent =
            Intent(context, GlanceConfigActivity::class.java)
                .setData(Uri.fromParts("glance", "configure/$widget", null))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widget)
    }
}
