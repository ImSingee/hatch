package dev.hatch.client

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.os.Build
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.inspector.WindowInspector

/**
 * What one App's engine is made with. NSH draws an App's dialogs and the
 * system's menus in windows of their own, made with the same context: it
 * tells them from every other window. Not the system's alert (`AlertDialog`),
 * which NSH makes with the activity, as the platform UI's.
 */
class AppContext(activity: Activity) : ContextWrapper(activity)

/**
 * The windows of the App whose engine has [context] and shows in [view]:
 * [touched] hears each press in one, which its surface does not see. Before
 * Android 10 no app can list its windows, and nothing is heard. Main thread.
 */
class AppWindows(private val context: AppContext, private val view: View, private val touched: () -> Unit) {
    private val again = Runnable(::look)

    /**
     * The window of [view] lost the focus: to one of the App's, maybe, and
     * nothing says when another opens over that one. So this looks until
     * the focus is back.
     */
    fun look() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return
        for (window in WindowInspector.getGlobalWindowViews()) {
            if (window !is ViewGroup) continue
            val children = (0 until window.childCount).map(window::getChildAt)
            // The root of a dialog has a context of the system's; what is in it has the dialog's.
            if (children.any { it is Listener } || (children + window).none { isApps(it.context) }) continue
            window.addView(Listener(window.context), ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        }
        view.removeCallbacks(again)
        if (view.isOnScreen && !view.hasWindowFocus()) view.postDelayed(again, LOOK_MILLIS)
    }

    private fun isApps(context: Context?): Boolean =
        generateSequence(context) { (it as? ContextWrapper)?.baseContext }.any { it === this.context }

    /** Lies over all in its window, sees where a finger goes down, and takes nothing. */
    private inner class Listener(context: Context) : View(context) {
        init {
            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
            // Touches go to the highest first, and a menu's content is raised.
            translationZ = ABOVE_ALL
        }

        /** Never makes its window larger. */
        override fun onMeasure(width: Int, height: Int) = setMeasuredDimension(exactly(width), exactly(height))

        private fun exactly(spec: Int) = if (MeasureSpec.getMode(spec) == MeasureSpec.EXACTLY) MeasureSpec.getSize(spec) else 0

        @SuppressLint("ClickableViewAccessibility")
        override fun onTouchEvent(event: MotionEvent): Boolean {
            if (event.actionMasked == MotionEvent.ACTION_DOWN) touched()
            return false
        }
    }

    private companion object {
        const val LOOK_MILLIS = 200L
        const val ABOVE_ALL = 100_000f
    }
}
