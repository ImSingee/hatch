package dev.hatch.client

import android.content.Context
import android.os.Build
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.window.BackEvent
import android.window.OnBackAnimationCallback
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
 *
 * The order stays as it is while a back gesture runs: its preview shows the
 * page below, perhaps with an App, and the system drops a gesture whose
 * callback is no longer the first.
 */
@RequiresApi(Build.VERSION_CODES.TIRAMISU)
private class BackOrder(private val window: OnBackInvokedDispatcher) {
    private val apps = mutableListOf<App>()

    /** What the window has for each engine's callback. */
    private val entered = HashMap<OnBackInvokedCallback, OnBackInvokedCallback>()

    /** The callback whose gesture runs. */
    private var going: OnBackInvokedCallback? = null

    /** The platform UI asked for back anew, so it is before the Apps. */
    private var outOfOrder = false

    val platform =
        object : OnBackInvokedDispatcher {
            override fun registerOnBackInvokedCallback(priority: Int, callback: OnBackInvokedCallback) {
                enter(priority, callback)
                outOfOrder = true
                refresh()
            }

            override fun unregisterOnBackInvokedCallback(callback: OnBackInvokedCallback) = leave(callback)
        }

    fun app(view: View): OnBackInvokedDispatcher = App(view)

    /** The Apps on screen, and only they, go before the platform UI. */
    fun refresh() {
        if (going != null) return
        if (outOfOrder) apps.forEach(App::withdraw)
        outOfOrder = false
        apps.forEach(App::refresh)
    }

    private fun enter(priority: Int, callback: OnBackInvokedCallback) {
        leave(callback)
        val own =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE && callback is OnBackAnimationCallback) Watched(callback)
            else callback
        entered[callback] = own
        window.registerOnBackInvokedCallback(priority, own)
    }

    private fun leave(callback: OnBackInvokedCallback) {
        entered.remove(callback)?.let(window::unregisterOnBackInvokedCallback)
        ended(callback)
    }

    private fun ended(callback: OnBackInvokedCallback) {
        if (going !== callback) return
        going = null
        refresh()
    }

    /** [engine]'s callback, saying when its gesture runs. */
    @RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
    private inner class Watched(private val engine: OnBackAnimationCallback) : OnBackAnimationCallback {
        override fun onBackStarted(backEvent: BackEvent) {
            going = engine
            engine.onBackStarted(backEvent)
        }

        override fun onBackProgressed(backEvent: BackEvent) = engine.onBackProgressed(backEvent)

        override fun onBackCancelled() {
            engine.onBackCancelled()
            ended(engine)
        }

        override fun onBackInvoked() {
            engine.onBackInvoked()
            ended(engine)
        }
    }

    /** The callbacks of one App's view, in the window only while the view is on screen. */
    private inner class App(private val view: View) : OnBackInvokedDispatcher {
        private val callbacks = LinkedHashMap<OnBackInvokedCallback, Int>()

        override fun registerOnBackInvokedCallback(priority: Int, callback: OnBackInvokedCallback) {
            callbacks[callback] = priority
            if (this !in apps) apps += this
            this@BackOrder.refresh()
        }

        override fun unregisterOnBackInvokedCallback(callback: OnBackInvokedCallback) {
            callbacks -= callback
            if (callbacks.isEmpty()) apps -= this
            leave(callback)
        }

        fun refresh() {
            if (!view.isOnScreen) return withdraw()
            for ((callback, priority) in callbacks) if (callback !in entered) enter(priority, callback)
        }

        fun withdraw() = callbacks.keys.forEach(::leave)
    }
}
