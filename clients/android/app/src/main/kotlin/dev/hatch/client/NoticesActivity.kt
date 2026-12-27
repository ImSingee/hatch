package dev.hatch.client

import android.app.Activity
import android.graphics.Color
import android.graphics.Typeface
import android.os.Bundle
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

/**
 * A page of the app's own text. Edge to edge like the rest of the app (Android
 * 15 and later always draw so), keeping its title and text clear of the system
 * bars.
 */
abstract class TextActivity(private val size: Float) : ComponentActivity() {
    protected abstract fun title(): String

    protected abstract fun text(): String

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT),
        )
        super.onCreate(savedInstanceState)
        // What a screen reader calls the window; the manifest's label cannot name the app.
        setTitle(title())
        val padding = (16 * resources.displayMetrics.density).toInt()
        val title =
            TextView(this).apply {
                text = title()
                textSize = 22f
                typeface = Typeface.DEFAULT_BOLD
                setTextColor(TEXT)
                setPadding(padding, padding, padding, padding / 2)
            }
        val body =
            TextView(this).apply {
                text = text()
                setTextIsSelectable(true)
                setPadding(padding, 0, padding, padding)
                textSize = size
                setTextColor(TEXT)
            }
        val scroll = ScrollView(this).apply { clipToPadding = false; addView(body) }
        val page =
            LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                addView(title)
                addView(scroll, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f))
            }
        ViewCompat.setOnApplyWindowInsetsListener(page) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            view.setPadding(bars.left, bars.top, bars.right, 0)
            // The text scrolls under the navigation bar and ends above it.
            scroll.setPadding(0, 0, 0, bars.bottom)
            WindowInsetsCompat.CONSUMED
        }
        setContentView(page)
    }

    private companion object {
        val TEXT = Color.rgb(0x1F, 0x24, 0x30)
    }
}

/**
 * The open source notices of what the app bundles (`hatch.host.licenses.show`):
 * each text file in the assets' `notices` folder, written by
 * scripts/build.sh prepare.
 */
class NoticesActivity : TextActivity(size = 12f) {
    override fun title() = HostText.get(this, R.string.notices_title)

    override fun text() = load(this).orEmpty()

    companion object {
        /** The notices as one text, or null when the app bundles none. */
        fun load(activity: Activity): String? {
            val names = activity.assets.list("notices")?.filter { it.endsWith(".txt") }?.sorted().orEmpty()
            val sections =
                names.mapNotNull { name ->
                    runCatching { activity.assets.open("notices/$name").use { String(it.readBytes()).trim() } }.getOrNull()
                }
            return sections.takeIf { it.isNotEmpty() }?.joinToString("\n\n\n")
        }
    }
}
