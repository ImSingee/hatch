package dev.hatch.client

import android.accessibilityservice.AccessibilityServiceInfo
import android.app.Activity
import android.app.Dialog
import android.content.Context
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.os.Build
import android.os.SystemClock
import android.view.Gravity
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.accessibility.AccessibilityManager
import android.widget.Button
import android.widget.FrameLayout
import android.widget.PopupWindow
import android.window.BackEvent
import android.window.OnBackAnimationCallback
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher
import androidx.annotation.RequiresApi
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.SdkSuppress
import androidx.test.platform.app.InstrumentationRegistry
import dev.hatch.app.core.AppScope
import dev.hatch.app.core.FullscreenRule
import dev.hatch.app.core.HostBridge
import dev.hatch.app.core.NativeGrant
import dev.hatch.app.core.NativeGrants
import dev.hatch.app.core.UrlConnectionTransport
import dev.hatch.shell.NativeTheme
import java.util.concurrent.CompletableFuture
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The system's back goes to the App on screen, then the platform UI, and
 * never to an App out of sight; and an App in full screen, which back ends
 * whatever the engines ask for.
 */
@RunWith(AndroidJUnit4::class)
@SdkSuppress(minSdkVersion = Build.VERSION_CODES.TIRAMISU)
@RequiresApi(Build.VERSION_CODES.TIRAMISU)
class ShellRootTest {
    /** Asks for back as an engine's view does: from the window it finds, while attached. */
    private class Engine(context: Context, private val name: String, private val asked: MutableList<String>) :
        FrameLayout(context) {
        /** The preview the engine draws of the page below, as the gesture starts. */
        var preview: () -> Unit = {}

        private val callback: OnBackInvokedCallback =
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) OnBackInvokedCallback { asked += name }
            else
                object : OnBackAnimationCallback {
                    override fun onBackStarted(backEvent: BackEvent) = preview()

                    override fun onBackInvoked() {
                        asked += name
                    }

                    override fun onBackCancelled() {
                        asked += "$name cancelled"
                    }
                }
        private var dispatcher: OnBackInvokedDispatcher? = null

        fun want(back: Boolean) {
            dispatcher?.unregisterOnBackInvokedCallback(callback)
            dispatcher = if (back) findOnBackInvokedDispatcher() else null
            dispatcher?.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, callback)
        }

        override fun onDetachedFromWindow() {
            super.onDetachedFromWindow()
            want(false)
        }
    }

    @Test
    fun backGoesToTheAppOnScreenThenThePlatformUi() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val asked = mutableListOf<String>()
        ActivityScenario.launch(NoticesActivity::class.java).use { scenario ->
            lateinit var platform: Engine
            lateinit var section: FrameLayout
            lateinit var app: Engine
            fun back(change: () -> Unit = {}): String {
                scenario.onActivity { change() }
                instrumentation.waitForIdleSync()
                asked.clear()
                instrumentation.sendKeyDownUpSync(KeyEvent.KEYCODE_BACK)
                instrumentation.waitForIdleSync()
                return asked.joinToString()
            }
            scenario.onActivity { activity ->
                val match = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
                platform = Engine(activity, "platform", asked)
                app = Engine(activity, "app", asked)
                section = FrameLayout(activity)
                section.addView(AppSurfaceView(activity) {}.apply { addView(app, match) }, match)
                platform.addView(section, match)
                activity.setContentView(ShellRoot(activity).apply { addView(platform, match) }, match)
            }
            assertEquals("app", back { platform.want(true); app.want(true) })
            // The platform UI asks again while the App shows (a window made narrow).
            assertEquals("app", back { platform.want(false); platform.want(true) })
            // Another section: the App keeps its page, whoever asked last.
            assertEquals("platform", back { section.visibility = View.GONE })
            assertEquals("platform", back { app.want(false); app.want(true) })
            assertEquals("app", back { section.visibility = View.VISIBLE })
            // The platform UI's page over the App, whose back previews the App: the page still goes, then the App's own.
            assertEquals("platform", back { section.visibility = View.GONE; platform.preview = { section.visibility = View.VISIBLE } })
            // Before Android 14 a gesture has no preview: the App shows once the page is gone.
            assertEquals("app", back { section.visibility = View.VISIBLE })
            assertEquals("platform", back { app.want(false) })
        }
    }

    /** An App session shown in a surface, which counts what the user does in it. */
    private class Session(override val view: View, activity: Activity) : ShownRunner {
        var touches = 0
        var heard: () -> Unit = {}
        val context = AppContext(activity)
        private val windows = AppWindows(context, view, ::touched)

        override fun touched() {
            touches += 1
            heard()
        }

        override fun focusLeft() = windows.look()

        override fun stop() {}

        override fun theme(theme: NativeTheme) {}

        override fun visibilityChanged(visible: Boolean) {}

        override val isOnScreen: Boolean
            get() = view.isOnScreen
    }

    /** A platform UI with two Apps beside each other, on a real window. */
    private class Screen(val scenario: ActivityScenario<NoticesActivity>, val asked: MutableList<String>) {
        private val instrumentation = InstrumentationRegistry.getInstrumentation()
        lateinit var root: ShellRoot
        lateinit var platform: Engine
        lateinit var page: FrameLayout
        lateinit var origin: AppSurfaceView
        lateinit var app: Engine
        lateinit var other: Engine
        lateinit var otherSurface: AppSurfaceView
        lateinit var session: Session
        val heard = mutableListOf<Boolean>()
        val covered = mutableListOf<Boolean>()

        /** Whether the other App was on screen, each time the sessions were told to look again. */
        val otherSeen = mutableListOf<Boolean>()

        init {
            scenario.onActivity { activity ->
                val match = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
                platform = Engine(activity, "platform", asked)
                app = Engine(activity, "app", asked)
                other = Engine(activity, "other", asked)
                session = Session(app, activity)
                page = FrameLayout(activity)
                origin = AppSurfaceView(activity) { otherSeen += other.isOnScreen }.apply { take(session) }
                otherSurface = AppSurfaceView(activity) {}.apply { take(Session(other, activity)) }
                page.addView(otherSurface, match)
                page.addView(origin, match)
                platform.addView(page, match)
                root = ShellRoot(activity).apply { addView(platform, match); onCovered = { covered += it } }
                activity.setContentView(root, match)
            }
            instrumentation.waitForIdleSync()
        }

        fun <T> on(read: () -> T): T {
            var result: Result<T>? = null
            scenario.onActivity { result = runCatching(read) }
            instrumentation.waitForIdleSync()
            return result!!.getOrThrow()
        }

        fun enter() = on { root.enterFullscreen(session, "Notes") { heard += it } }

        /** How often an `enter` looked at the App. */
        var looks = 0
        val calls by lazy { FullscreenCalls(session, { looks += 1; app.isOnScreen }) { heard += it } }

        /** What the App hears of its call `hatch.native.fullscreen.<method>`. */
        fun call(method: String): Any? {
            val scope = AppScope.of("app1", "dep1", emptyMap(), false, NativeGrants(listOf(NativeGrant("fullscreen", emptyMap()))), "Notes")!!
            val bridge =
                HostBridge(
                    "https://hatch.example.test", scope, { null }, UrlConnectionTransport(), null,
                    offered = setOf("fullscreen"), capabilityHandlers = mapOf("fullscreen" to calls),
                )
            return bridge.call("hatch.native.fullscreen.$method", emptyMap<String, Any?>()).let { it["code"] ?: it["ok"] }
        }

        fun back(): String {
            asked.clear()
            instrumentation.sendKeyDownUpSync(KeyEvent.KEYCODE_BACK)
            instrumentation.waitForIdleSync()
            return asked.joinToString()
        }

        /** Opens a dialog made with [context] and presses its one button. */
        fun pressInDialog(context: Context): Dialog =
            pressIn(context) { button -> Dialog(context).apply { setContentView(button, ViewGroup.LayoutParams(400, 400)); show() } }

        /** The same in a popup, as the system's menus are: what it shows lies higher than its window's root. */
        fun pressInPopup(context: Context): PopupWindow =
            pressIn(context) { button ->
                PopupWindow(button, 400, 400, true).apply {
                    elevation = 24f
                    setBackgroundDrawable(ColorDrawable(Color.WHITE))
                    showAtLocation(root, Gravity.CENTER, 0, 0)
                }
            }

        private fun <T> pressIn(context: Context, open: (Button) -> T): T {
            var pressed = false
            val button = on { Button(context).apply { setOnClickListener { pressed = true } } }
            val window = on { open(button) }
            until { button.hasWindowFocus() }
            // As fast as anyone presses what just appeared.
            Thread.sleep(300)
            val at = IntArray(2).also { on { button.getLocationOnScreen(it) } }
            val down = SystemClock.uptimeMillis()
            for (action in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) {
                MotionEvent.obtain(down, SystemClock.uptimeMillis(), action, at[0] + 200f, at[1] + 200f, 0).let { instrumentation.sendPointerSync(it); it.recycle() }
            }
            until { pressed }
            return window
        }

        fun until(holds: () -> Boolean) {
            for (attempt in 0 until 100) if (on(holds)) return else Thread.sleep(50)
            error("it never came to be")
        }
    }

    private fun screen(use: Screen.() -> Unit) =
        ActivityScenario.launch(NoticesActivity::class.java).use { Screen(it, mutableListOf()).use() }

    @Test
    fun backEndsFullScreenBeforeAnyEngineHearsOfIt() = screen {
        on { platform.want(true); other.want(true); app.want(true) }
        assertTrue(enter())
        assertEquals(listOf(true, false, false), on { listOf(app.isOnScreen, other.isOnScreen, platform.isOnScreen) })
        // Both ask anew, so theirs is the newest: a page of the App that keeps back, and one of the platform UI.
        on { app.want(false); app.want(true); platform.want(false); platform.want(true) }
        assertEquals(listOf(true), covered)
        assertEquals("", back())
        assertEquals(listOf(true, false), heard)
        assertEquals(listOf(true, false), covered, "what the platform UI is told")
        assertEquals(listOf<Any?>(origin, true, true), on { listOf(app.parent, other.isOnScreen, platform.isOnScreen) })
        // Back in its place, the App has its back again (an engine asks anew as its view moves).
        on { app.want(true) }
        assertEquals("app", back())
    }

    /** Ended by a swipe of the bars, an exit or a link, no back of the user's is spent on it. */
    @Test
    fun theFirstBackAfterFullScreenIsTheEnginesAgain() = screen {
        on { platform.want(true); other.want(true); app.want(true) }
        fun ends(end: () -> Unit): String {
            assertTrue(enter())
            // As the platform UI does when it hears that it is covered.
            on { platform.want(false); platform.want(true) }
            on(end)
            until { !root.isFullscreen(session) }
            return back()
        }
        fun swipe() = root.getChildAt(root.childCount - 1).let { layer ->
            for (visible in listOf(false, true)) {
                layer.dispatchApplyWindowInsets(WindowInsets.Builder().setVisible(WindowInsets.Type.statusBars(), visible).build())
            }
        }

        // An App with a page of its own to go back from asks anew as its view moves.
        assertEquals("app", ends { root.exitFullscreen(); app.want(true) })
        on { app.want(false); other.want(false) }
        assertEquals("platform", ends { root.exitFullscreen() })
        assertEquals("platform", ends(::swipe))
        assertEquals("platform", back())
    }

    @Test
    fun fullScreenEndsWithThePageItCameFrom() = screen {
        assertTrue(enter())
        on { page.visibility = View.GONE }
        assertEquals(listOf(true, false), heard)
        assertEquals(listOf<Any?>(origin, false, 1), on { listOf(app.parent, app.isOnScreen, root.childCount) })
        assertFalse(enter(), "an App out of sight stays there")

        on { page.visibility = View.VISIBLE }
        assertTrue(enter())
        on { platform.removeView(page) }
        assertEquals(listOf<Any?>(origin, 1), on { listOf(app.parent, root.childCount) })
        assertEquals(listOf(true, false, true, false), heard)
    }

    @Test
    fun theOtherAppsHearThatTheyAreCovered() = screen {
        otherSeen.clear()
        assertTrue(enter())
        assertEquals(false, otherSeen.lastOrNull(), "covered")
        otherSeen.clear()
        on { root.exitFullscreen() }
        assertEquals(true, otherSeen.lastOrNull(), "back in sight")
    }

    /** A widget of the page below that finishes opening is attached too. */
    @Test
    fun onlyAnAttachThatNeedsItsPlaceEndsFullScreen() = screen {
        val widget = on { Session(Engine(root.context, "widget", asked), root.context as Activity) }
        assertTrue(enter())
        on { root.attaching(widget, otherSurface) }
        assertTrue(on { root.isFullscreen(session) }, "something else shows elsewhere below")
        on { root.attaching(widget, origin) }
        assertFalse(on { root.isFullscreen(session) }, "in the place it came from")
        assertTrue(enter())
        on { root.attaching(session, otherSurface) }
        assertFalse(on { root.isFullscreen(session) }, "the App itself goes elsewhere")
    }

    /** The system shows its bars for a dialog too, and may say so before it says that the dialog has the focus. */
    @Test
    fun barsShownEndFullScreenUnlessTheyAreADialogs() = screen {
        assertTrue(enter())
        val layer = on { root.getChildAt(root.childCount - 1) }
        fun bars(visible: Boolean) =
            layer.dispatchApplyWindowInsets(WindowInsets.Builder().setVisible(WindowInsets.Type.statusBars(), visible).build())

        on { bars(false); bars(true); root.postDelayed({ root.dispatchWindowFocusChanged(false) }, 10) }
        Thread.sleep(500)
        assertTrue(on { root.isFullscreen(session) }, "a dialog opened")

        on { root.dispatchWindowFocusChanged(true); bars(false); bars(true) }
        until { !root.isFullscreen(session) }
        assertEquals(listOf(true, false), heard, "the user swiped them in")
    }

    @Test
    fun aSurfaceHearsWhatTheUserDoesInItsApp() = screen {
        on {
            val at = SystemClock.uptimeMillis()
            for (action in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_CANCEL)) {
                MotionEvent.obtain(at, at, action, 5f, 5f, 0).let { root.dispatchTouchEvent(it); it.recycle() }
            }
        }
        assertEquals(1, session.touches, "touched, once: a gesture the system took is no second touch")

        fun key(action: Int, code: Int, repeat: Int = 0) = on {
            origin.dispatchKeyEvent(KeyEvent(0, 0, action, code, repeat))
            session.touches
        }
        // Pressed in the page before the App had the focus: it opened the App, say.
        assertEquals(1, key(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_ENTER, repeat = 1), "held since before")
        assertEquals(1, key(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_ENTER), "released over the App only")
        assertEquals(2, key(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_ENTER))
        assertEquals(3, key(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_ENTER))
        assertEquals(3, key(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_VOLUME_UP), "the device's own keys are not the App's")

        // Another App takes the surface while a finger and a key are down in this one.
        on {
            val at = SystemClock.uptimeMillis()
            fun finger(action: Int) = MotionEvent.obtain(at, at, action, 5f, 5f, 0).let { origin.dispatchTouchEvent(it); it.recycle() }
            val next = Session(Engine(root.context, "next", asked), root.context as Activity)
            finger(MotionEvent.ACTION_DOWN)
            origin.dispatchKeyEvent(KeyEvent(0, 0, KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_ENTER, 0))
            origin.take(next)
            finger(MotionEvent.ACTION_UP)
            origin.dispatchKeyEvent(KeyEvent(0, 0, KeyEvent.ACTION_UP, KeyEvent.KEYCODE_ENTER, 0))
            assertEquals(0, next.touches, "released in the next App, pressed in the one before")
        }
    }

    @Test
    fun anAppHearsWhetherItEntered() = screen {
        assertEquals("needs_touch", call("enter"))
        on { calls.touched() }
        assertEquals(true, call("enter"))
        assertTrue(on { root.isFullscreen(session) })
        assertEquals(true, call("enter"), "again, while it is in full screen")
        assertEquals(listOf(true), heard, "which it hears nothing of")
        assertEquals("", back())
        assertEquals("needs_touch", call("enter"), "the touch was from before the user left")

        on { calls.touched() }
        assertEquals(listOf<Any?>(true, true, true), listOf(call("enter"), call("exit"), call("exit")))
        assertEquals(listOf(true, false, true, false), heard)

        // A screen reader runs: its press is no touch the host sees.
        val automation = InstrumentationRegistry.getInstrumentation().uiAutomation
        val info = automation.serviceInfo
        val flags = info.flags
        info.flags = flags or AccessibilityServiceInfo.FLAG_REQUEST_TOUCH_EXPLORATION_MODE
        automation.serviceInfo = info
        try {
            val manager = on { root.context.getSystemService(AccessibilityManager::class.java) }
            for (attempt in 0 until 50) if (manager.isTouchExplorationEnabled) break else Thread.sleep(100)
            assertEquals("needs_touch", call("enter"), "just after it ended")
            Thread.sleep(FullscreenRule.TOUCH_MILLIS)
            assertEquals(listOf<Any?>(true, true), listOf(call("enter"), call("exit")))
        } finally {
            automation.serviceInfo = info.also { it.flags = flags }
        }

        on { calls.touched(); page.visibility = View.GONE }
        assertEquals("not_in_front", call("enter"))
    }

    @Test
    @SdkSuppress(minSdkVersion = Build.VERSION_CODES.Q)
    fun aPressInAnAppsOwnWindowCounts() = screen {
        session.heard = calls::touched
        val menu = pressInPopup(session.context)
        assertEquals(1, session.touches)
        on { menu.dismiss() }

        val theirs = pressInDialog(on { root.context })
        assertEquals(1, session.touches, "a dialog of the platform UI's is not the App's")

        // Opened while another one has the focus: the App's own window hears nothing of it.
        val dialog = pressInDialog(session.context)
        assertEquals(2, session.touches)
        on { theirs.dismiss() }
        assertEquals("not_in_front", call("enter"), "over the dialog")
        // An App closes its dialog and enters at once; the dialog takes a moment to go.
        on { root.postDelayed(dialog::dismiss, 300) }
        assertEquals(true, call("enter"))
    }

    @Test
    fun anExitCallsOffAnEnterThatWaitsForADialogToGo() = screen {
        session.heard = calls::touched
        val dialog = pressInDialog(session.context)
        val entered = CompletableFuture.supplyAsync { call("enter") }
        until { looks > 0 }
        assertEquals(true, call("exit"))
        on { dialog.dismiss() }
        assertEquals("failed", entered.get())
        assertFalse(on { root.isFullscreen(session) })
        assertEquals(emptyList(), heard)
    }
}
