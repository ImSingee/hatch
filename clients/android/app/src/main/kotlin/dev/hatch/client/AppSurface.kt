package dev.hatch.client

import android.content.Context
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import com.longbridge.nsh.NshComponent
import dev.hatch.shell.AppSessionRunner
import dev.hatch.shell.AppSessions
import dev.hatch.shell.AppSurfaceSlot
import java.lang.ref.WeakReference

/** A running App session the host can show in a `HatchAppSurface`. */
interface ShownRunner : AppSessionRunner {
    val view: View

    /** The user touched it, or pressed a key in it. */
    fun touched() {}

    /** The window it is in lost the focus, to one of its own maybe. */
    fun focusLeft() {}
}

/**
 * Attached to a window that is showing, and neither it nor a view above it
 * hidden or see-through, nor under an App in full screen: what the user may
 * see.
 */
val View.isOnScreen: Boolean
    get() {
        if (!isAttachedToWindow || windowVisibility != View.VISIBLE || !isShown) return false
        var view: View? = this
        while (view != null) {
            val parent = view.parent
            if (view.alpha < 0.01f || (parent as? ShellRoot)?.covers(view) == true) return false
            view = parent as? View
        }
        return true
    }

/** Takes [view] out of the container it is in, as a view leaving it at once. */
fun release(view: View) {
    val old = view.parent as? ViewGroup ?: return
    old.removeView(view)
    old.endViewTransition(view)
}

/**
 * The view of a `HatchAppSurface`: it tells the sessions whenever what it
 * shows may have appeared or gone, and the session it shows that the user
 * acts in it.
 */
class AppSurfaceView(context: Context, private val shownChanged: () -> Unit) : FrameLayout(context) {
    private var runner: ShownRunner? = null

    /** The keys pressed here and not released yet. */
    private val keysDown = mutableSetOf<Int>()

    /** A finger went down here and is not up yet. */
    private var fingerDown = false

    /** Shows [runner] alone, out of any surface it is in. */
    fun take(runner: ShownRunner) {
        if (this.runner !== runner) {
            // What is down went down in the App before.
            keysDown.clear()
            fingerDown = false
        }
        this.runner = runner
        val shown = runner.view
        for (index in childCount - 1 downTo 0) getChildAt(index).takeIf { it !== shown }?.let(::release)
        if (shown.parent === this) return
        release(shown)
        addView(shown, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
    }

    private fun touched() {
        // Another surface may show it by now.
        runner?.takeIf { it.view.parent === this }?.touched()
    }

    /** The system sends a finger's release where its press went, so one that slid in from elsewhere never comes here. */
    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                fingerDown = true
                touched()
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                if (fingerDown && event.actionMasked == MotionEvent.ACTION_UP) touched()
                fingerDown = false
            }
        }
        return super.dispatchTouchEvent(event)
    }

    /** A key counts for whoever had the focus as it went down: held or released, it may be the one that opened the App. */
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        val pressed =
            when (event.action) {
                KeyEvent.ACTION_DOWN -> event.repeatCount == 0 && !event.isSystem && keysDown.add(event.keyCode)
                else -> keysDown.remove(event.keyCode)
            }
        if (pressed) touched()
        return super.dispatchKeyEvent(event)
    }

    override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
        super.onWindowFocusChanged(hasWindowFocus)
        if (!hasWindowFocus) runner?.takeIf { it.view.parent === this }?.focusLeft()
    }

    /** What is on screen here, or anywhere else, may have changed: the sessions look at all of theirs. */
    fun changed() {
        generateSequence(parent) { it.parent }.filterIsInstance<ShellRoot>().firstOrNull()?.surfacesChanged()
        shownChanged()
    }

    override fun onVisibilityAggregated(isVisible: Boolean) {
        super.onVisibilityAggregated(isVisible)
        changed()
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        changed()
    }

    override fun onDetachedFromWindow() {
        super.onDetachedFromWindow()
        changed()
    }
}

/**
 * `HatchAppSurface` (`APP_SURFACE_COMPONENT`), the native component the
 * platform UI renders for `apps.attach`, with its one prop `viewId`. A
 * session's view moves into it and stays there until another surface takes
 * it or the session ends: the host never takes it out when the surface goes
 * away or hides, so a section shown again shows the App with no new attach.
 */
class AppSurfaceComponent(
    context: Context,
    sessions: AppSessions,
    /** The platform UI is about to show a session in this surface (`ShellRoot.attaching`). */
    private val attaching: (ShownRunner, AppSurfaceView) -> Unit = { _, _ -> },
) : NshComponent, AppSurfaceSlot {
    private val sessions = WeakReference(sessions)
    private val surface = AppSurfaceView(context) { this.sessions.get()?.refreshVisibility() }
    private var viewId: String? = null

    override fun view(): View = surface

    override fun setProp(name: String, value: Any?) {
        val viewId = value as? String ?: return
        if (name != "viewId" || viewId.isEmpty() || viewId.toByteArray().size > 256 || viewId == this.viewId) return
        this.viewId = viewId
        sessions.get()?.register(this, viewId)
    }

    /**
     * Shows [runner] alone: the session shown here before leaves the surface
     * (and so the screen) but keeps running, for another attach to show.
     */
    override fun show(runner: AppSessionRunner) {
        if (runner !is ShownRunner) return
        attaching(runner, surface)
        surface.take(runner)
    }

    companion object {
        const val NAME = "HatchAppSurface"
    }
}
