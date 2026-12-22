package dev.hatch.client

import android.content.Context
import android.os.Build
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher
import androidx.annotation.RequiresApi

/**
 * The screen's root, which orders who takes the system's back: an App on
 * screen before the platform UI around it, and an App out of sight never.
 * Each engine asks for back by itself, so without this the one that asked
 * last would take it, on screen or not.
 */
class ShellRoot(context: Context) : FrameLayout(context) {
    /** A `BackOrder`, from Android 13. */
    private var order: Any? = null

    @RequiresApi(Build.VERSION_CODES.TIRAMISU)
    override fun findOnBackInvokedDispatcherForChild(child: View, requester: View): OnBackInvokedDispatcher? {
        val window = super.findOnBackInvokedDispatcherForChild(child, requester) ?: return null
        val order = order as? BackOrder ?: BackOrder(window).also { order = it }
        return if (requester === child) order.platform else order.app(requester)
    }

    /** What an App's surface shows may have appeared or gone. */
    fun surfacesChanged() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) (order as? BackOrder)?.refresh()
    }

    /** Before Android 13 back is a key, which the platform UI's view would see first. */
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU && event.keyCode == KeyEvent.KEYCODE_BACK) {
            if (appsOnScreen(this).any { it.dispatchKeyEvent(event) }) return true
        }
        return super.dispatchKeyEvent(event)
    }

    private fun appsOnScreen(view: ViewGroup): Sequence<View> =
        (0 until view.childCount).asSequence().map(view::getChildAt).flatMap { child ->
            when {
                view is AppSurfaceView -> if (child.isOnScreen) sequenceOf(child) else emptySequence()
                child is ViewGroup -> appsOnScreen(child)
                else -> emptySequence()
            }
        }
}

/**
 * The engines' back callbacks in the order the window should ask them. All
 * keep the priority they asked for: the newest of one priority goes first,
 * and a higher one would go before the keyboard's.
 */
@RequiresApi(Build.VERSION_CODES.TIRAMISU)
private class BackOrder(private val window: OnBackInvokedDispatcher) {
    private val apps = mutableListOf<App>()

    val platform =
        object : OnBackInvokedDispatcher {
            override fun registerOnBackInvokedCallback(priority: Int, callback: OnBackInvokedCallback) {
                window.registerOnBackInvokedCallback(priority, callback)
                // The Apps on screen go first again.
                for (app in apps) {
                    app.withdraw()
                    app.refresh()
                }
            }

            override fun unregisterOnBackInvokedCallback(callback: OnBackInvokedCallback) =
                window.unregisterOnBackInvokedCallback(callback)
        }

    fun app(view: View): OnBackInvokedDispatcher = App(view)

    fun refresh() = apps.forEach(App::refresh)

    /** The callbacks of one App's view, in the window only while the view is on screen. */
    private inner class App(private val view: View) : OnBackInvokedDispatcher {
        private val callbacks = LinkedHashMap<OnBackInvokedCallback, Int>()
        private var registered = false

        override fun registerOnBackInvokedCallback(priority: Int, callback: OnBackInvokedCallback) {
            withdraw()
            callbacks.remove(callback)
            callbacks[callback] = priority
            if (this !in apps) apps += this
            refresh()
        }

        override fun unregisterOnBackInvokedCallback(callback: OnBackInvokedCallback) {
            if (callbacks.remove(callback) == null) return
            if (registered) window.unregisterOnBackInvokedCallback(callback)
            if (callbacks.isEmpty()) {
                registered = false
                apps -= this
            }
        }

        fun refresh() {
            if (!view.isOnScreen) return withdraw()
            if (registered) return
            registered = true
            for ((callback, priority) in callbacks) window.registerOnBackInvokedCallback(priority, callback)
        }

        fun withdraw() {
            if (!registered) return
            registered = false
            callbacks.keys.forEach(window::unregisterOnBackInvokedCallback)
        }
    }
}
