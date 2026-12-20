package dev.hatch.client

import android.app.Activity
import android.os.Bundle
import android.widget.ScrollView
import android.widget.TextView

/**
 * The open source notices of what the app bundles (`hatch.host.licenses.show`):
 * each text file in the assets' `notices` folder, written by
 * scripts/build.sh prepare.
 */
class NoticesActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val padding = (16 * resources.displayMetrics.density).toInt()
        val text =
            TextView(this).apply {
                text = load(this@NoticesActivity) ?: ""
                setTextIsSelectable(true)
                setPadding(padding, padding, padding, padding)
                textSize = 12f
            }
        setContentView(ScrollView(this).apply { addView(text) })
    }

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
