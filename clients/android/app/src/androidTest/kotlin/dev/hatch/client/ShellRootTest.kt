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
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.SdkSuppress
import androidx.test.platform.app.InstrumentationRegistry
import kotlin.test.assertEquals
import org.junit.Test
import org.junit.runner.RunWith

/** The system's back goes to the App on screen, then the platform UI, and never to an App out of sight. */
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
}
