package dev.hatch.client

import android.view.View
import android.view.ViewGroup
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.hatch.shell.AppOpenRequest
import dev.hatch.shell.AppSessionEvents
import dev.hatch.shell.AppSessionLauncher
import dev.hatch.shell.AppSessionRunner
import dev.hatch.shell.AppSessions
import dev.hatch.shell.NativeTheme
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import org.junit.Test
import org.junit.runner.RunWith

/** A `HatchAppSurface` shows the session attached to it last, and only that one. */
@RunWith(AndroidJUnit4::class)
class AppSurfaceTest {
    private class Shown(override val view: View) : ShownRunner {
        override fun stop() {}

        override fun theme(theme: NativeTheme) {}

        override fun visibilityChanged(visible: Boolean) {}

        override val isOnScreen: Boolean
            get() = view.isOnScreen
    }

    @Test
    fun aSurfaceShowsOnlyTheSessionAttachedToItLast() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        instrumentation.runOnMainSync {
            val scope = MainScope()
            val context = instrumentation.targetContext
            val launcher =
                object : AppSessionLauncher {
                    override suspend fun launch(request: AppOpenRequest, events: AppSessionEvents): AppSessionRunner = error("not used")

                    override suspend fun launchPage(path: String, events: AppSessionEvents): AppSessionRunner = error("not used")
                }
            val surface = AppSurfaceComponent(context, AppSessions(launcher, 3, scope, { _, _ -> }, { _, _ -> }, now = { 0L }))
            val group = surface.view() as ViewGroup
            val a = Shown(View(context))
            val b = Shown(View(context))
            fun shown() = (0 until group.childCount).map { group.getChildAt(it) }

            surface.show(a)
            surface.show(b)
            assertEquals(listOf(b.view), shown())
            // Back to the one it showed first: the other leaves, still running for another surface.
            surface.show(a)
            assertEquals(listOf(a.view), shown())
            assertNull(b.view.parent)
            scope.cancel()
        }
    }
}
