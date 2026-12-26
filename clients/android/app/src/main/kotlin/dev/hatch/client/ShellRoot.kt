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
 * last would take it, on screen or not. It also shows one App in full
 * screen above all of them, which back always ends, before the App is asked.
 */
class ShellRoot(context: Context) : FrameLayout(context) {
    /** A `BackOrder`, from Android 13. */
    private var order: Any? = null

    private var fullscreen: FullscreenLayer? = null

    /** Hears that an App covers everything else here, and that it no longer does. */
    var onCovered: (covered: Boolean) -> Unit = {}

    /** Whether an App in full screen hides [child]. */
    fun covers(child: View): Boolean = fullscreen.let { it != null && it !== child }

    fun isFullscreen(runner: ShownRunner): Boolean = fullscreen?.runner === runner

    /**
     * Shows [runner], on screen in a surface now, in full screen; [changed]
     * hears that it began and that it ended. False when the user does not
     * look at it, or something with a window of its own is over it: then the
     * note that says how to leave would not be seen.
     */
    fun enterFullscreen(runner: ShownRunner, name: String, changed: (active: Boolean) -> Unit): Boolean {
        if (isFullscreen(runner)) return true
        val origin = runner.view.parent as? AppSurfaceView ?: return false
        if (!hasWindowFocus() || !runner.view.isOnScreen) return false
        val layer = FullscreenLayer(this, runner, origin, name, changed)
        fullscreen = layer
        addView(layer, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
        layer.begin()
        onCovered(true)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) backOrder()?.alone { exitFullscreen() }
        return true
    }

    /** Back to where the App was; false when none is in full screen. */
    fun exitFullscreen(): Boolean {
        val layer = fullscreen ?: return false
        fullscreen = null
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) (order as? BackOrder)?.together()
        release(layer)
        layer.end()
        onCovered(false)
        surfacesChanged()
        return true
    }

    /**
     * The platform UI is about to show [runner] in [surface]: an App in full
     * screen goes back first when it is that App, or its place. Anything else
     * shows below it, such as a widget that finishes opening.
     */
    fun attaching(runner: ShownRunner, surface: AppSurfaceView) {
        if (fullscreen?.let { it.runner === runner || it.origin === surface } == true) exitFullscreen()
    }

    @RequiresApi(Build.VERSION_CODES.TIRAMISU)
    private fun backOrder(): BackOrder? = order as? BackOrder ?: findOnBackInvokedDispatcher()?.let { BackOrder(it).also { made -> order = made } }

    @RequiresApi(Build.VERSION_CODES.TIRAMISU)
    override fun findOnBackInvokedDispatcherForChild(child: View, requester: View): OnBackInvokedDispatcher? {
        val window = super.findOnBackInvokedDispatcherForChild(child, requester) ?: return null
        val order = order as? BackOrder ?: BackOrder(window).also { order = it }
        return if (requester === child) order.platform else order.app(requester)
    }

    /** What an App's surface shows may have appeared or gone. */
    fun surfacesChanged() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) (order as? BackOrder)?.refresh()
        // On a later turn: views on their way out still say they are there, and none may move then.
        if (fullscreen != null) post { if (fullscreen?.hasOrigin == false) exitFullscreen() }
    }

    /** Before Android 13 back is a key, which the platform UI's view would see first. */
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU && event.keyCode == KeyEvent.KEYCODE_BACK) {
            if (fullscreen != null) {
                if (event.action == KeyEvent.ACTION_UP && !event.isCanceled) exitFullscreen()
                return true
            }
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

    /** Takes back before every engine, and instead of the Apps. */
    private var alone: OnBackInvokedCallback? = null

    fun alone(leave: () -> Unit) {
        together()
        alone = OnBackInvokedCallback { leave() }
        refresh()
    }

    fun together() {
        val was = alone ?: return
        alone = null
        leave(was)
        refresh()
    }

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
        alone?.let { callback ->
            apps.forEach(App::withdraw)
            // The newest again, if the platform UI asked since.
            if (outOfOrder || callback !in entered) enter(OnBackInvokedDispatcher.PRIORITY_DEFAULT, callback)
            outOfOrder = false
            return
        }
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
