package dev.hatch.client

import android.annotation.SuppressLint
import android.app.Activity
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityManager
import android.widget.FrameLayout
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat

/**
 * One App in full screen (`docs/app-native-runtime.md`, "Full screen"): its
 * view above everything else in [root], taken out of [origin] and put back
 * there as it ends, and for a moment a note of the host's own that names the
 * App and says how to leave. [ShellRoot] holds it and ends it.
 */
@SuppressLint("ViewConstructor")
class FullscreenLayer(
    private val root: ShellRoot,
    val runner: ShownRunner,
    val origin: AppSurfaceView,
    name: String,
    private val changed: (active: Boolean) -> Unit,
) : FrameLayout(root.context) {
    private val surface = AppSurfaceView(context) {}
    private val note = TextView(context)
    private val hideNote = Runnable { note.animate().alpha(0f).withEndAction { note.visibility = GONE } }

    /** The system hid its bars since the window is in front. */
    private var barsHidden = false

    /** What the views below had before: no touch, key or screen reader reaches them now. */
    private val below = mutableListOf<() -> Unit>()

    /** The surface the App came from went with its page. */
    private val originGone =
        object : OnAttachStateChangeListener {
            override fun onViewAttachedToWindow(view: View) {}

            override fun onViewDetachedFromWindow(view: View) = root.surfacesChanged()
        }

    init {
        // As dark as the theme, by which the activity draws the bars (`ShellActivity.setDark`).
        setBackgroundColor(if (bars()?.isAppearanceLightStatusBars == false) Color.BLACK else Color.WHITE)
        // Nothing falls through to what is below.
        isClickable = true
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        addView(surface, LayoutParams(MATCH, MATCH))
        note.text = HostText.get(context, R.string.fullscreen_note, name)
        note.setTextColor(Color.WHITE)
        note.gravity = Gravity.CENTER
        note.background = GradientDrawable().apply { setColor(0xE6202024.toInt()); cornerRadius = dp(20) }
        note.setPadding(dp(16).toInt(), dp(10).toInt(), dp(16).toInt(), dp(10).toInt())
        // Read out as it appears.
        ViewCompat.setAccessibilityPaneTitle(note, note.text)
        addView(note, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT, Gravity.TOP or Gravity.CENTER_HORIZONTAL))
        ViewCompat.setOnApplyWindowInsetsListener(note) { view, insets ->
            // Clear of the camera, and of the status bar while a swipe shows it.
            val bars = insets.getInsetsIgnoringVisibility(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            // The same on both sides, or the note would not be in the middle.
            val side = maxOf(bars.left, bars.right) + dp(16).toInt()
            view.layoutParams = (view.layoutParams as LayoutParams).apply { setMargins(side, bars.top + dp(8).toInt(), side, 0) }
            insets
        }
        ViewCompat.setOnApplyWindowInsetsListener(this) { _, insets ->
            barsRead(insets.isVisible(WindowInsetsCompat.Type.statusBars()))
            insets
        }
    }

    /**
     * In the system's default way, not the transient one. In both, the first
     * swipe from an edge, a back gesture too, only shows the bars; but in
     * the transient one no app hears of it, and the user would have to go
     * back twice.
     */
    private fun hideBars() {
        bars()?.run {
            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_DEFAULT
            hide(WindowInsetsCompat.Type.systemBars())
        }
    }

    /**
     * The user swiped from an edge, to go back or to have the bars, which
     * the system's own panel calls the way out: either ends it. Not while
     * another window is in front: the bars are its, and the system may say
     * that they show a moment before it says that the window has the focus.
     */
    private fun barsRead(visible: Boolean) {
        if (!hasWindowFocus()) return
        if (!visible) barsHidden = true
        else if (barsHidden) postDelayed({ if (barsHidden) root.exitFullscreen() }, FOCUS_MILLIS)
    }

    fun begin() {
        for (index in 0 until root.childCount) {
            val view = root.getChildAt(index)
            if (view === this) continue
            val (accessible, focusable) = view.importantForAccessibility to (view as? ViewGroup)?.descendantFocusability
            view.importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
            (view as? ViewGroup)?.descendantFocusability = FOCUS_BLOCK_DESCENDANTS
            below += {
                view.importantForAccessibility = accessible
                focusable?.let { (view as ViewGroup).descendantFocusability = it }
            }
        }
        hideKeyboard()
        surface.take(runner)
        runner.view.requestFocus()
        hideBars()
        ViewCompat.requestApplyInsets(this)
        origin.addOnAttachStateChangeListener(originGone)
        readNote(hasWindowFocus())
        changed(true)
        origin.changed()
    }

    /** The App's view goes back to its place, on screen or not. The layer is out of [root] by then. */
    fun end() {
        removeCallbacks(hideNote)
        barsHidden = false
        origin.removeOnAttachStateChangeListener(originGone)
        hideKeyboard()
        origin.take(runner)
        below.forEach { it() }
        bars()?.show(WindowInsetsCompat.Type.systemBars())
        changed(false)
        origin.changed()
    }

    /**
     * The note's time runs only while nothing is over it: the first time an
     * app hides the bars the system explains that in a panel of its own, on
     * top of the note.
     */
    override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
        super.onWindowFocusChanged(hasWindowFocus)
        barsHidden = false
        if (hasWindowFocus) hideBars()
        readNote(hasWindowFocus)
    }

    private fun readNote(readable: Boolean) {
        removeCallbacks(hideNote)
        if (readable && note.visibility == VISIBLE) postDelayed(hideNote, noteMillis())
    }

    /** Whether the page the App came from still shows its surface. */
    val hasOrigin: Boolean
        get() = origin.isAttachedToWindow && origin.isShown

    /** The field the user typed in loses the focus as the App's view moves; the keyboard would stay for nothing. */
    private fun hideKeyboard() {
        bars()?.hide(WindowInsetsCompat.Type.ime())
    }

    private fun bars(): WindowInsetsControllerCompat? =
        (context as? Activity)?.window?.let { WindowCompat.getInsetsController(it, root) }

    /** Longer for a user who asked the system for more time to read. */
    private fun noteMillis(): Long {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return NOTE_MILLIS
        val manager = context.getSystemService(AccessibilityManager::class.java) ?: return NOTE_MILLIS
        return manager.getRecommendedTimeoutMillis(NOTE_MILLIS.toInt(), AccessibilityManager.FLAG_CONTENT_TEXT).toLong()
    }

    private fun dp(value: Int): Float = value * resources.displayMetrics.density

    private companion object {
        const val MATCH = LayoutParams.MATCH_PARENT
        const val NOTE_MILLIS = 4_000L
        const val FOCUS_MILLIS = 150L
    }
}
