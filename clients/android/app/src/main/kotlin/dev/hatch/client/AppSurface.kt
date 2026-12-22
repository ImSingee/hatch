package dev.hatch.client

import android.content.Context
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
}

/**
 * Attached to a window that is showing, and neither it nor a view above it
 * hidden or see-through: what the user may see.
 */
val View.isOnScreen: Boolean
    get() {
        if (!isAttachedToWindow || windowVisibility != View.VISIBLE || !isShown) return false
        var view: View? = this
        while (view != null) {
            if (view.alpha < 0.01f) return false
            view = view.parent as? View
        }
        return true
    }

/** Takes [view] out of the container it is in, as a view leaving it at once. */
fun release(view: View) {
    val old = view.parent as? ViewGroup ?: return
    old.removeView(view)
    old.endViewTransition(view)
}

/** The view of a `HatchAppSurface`: it tells the sessions whenever what it shows may have appeared or gone. */
class AppSurfaceView(context: Context, private val shownChanged: () -> Unit) : FrameLayout(context) {
    private fun changed() {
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
class AppSurfaceComponent(context: Context, sessions: AppSessions) : NshComponent, AppSurfaceSlot {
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
        val shown = (runner as? ShownRunner)?.view ?: return
        for (index in surface.childCount - 1 downTo 0) {
            surface.getChildAt(index).takeIf { it !== shown }?.let(::release)
        }
        if (shown.parent === surface) return
        release(shown)
        surface.addView(shown, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    }

    companion object {
        const val NAME = "HatchAppSurface"
    }
}
