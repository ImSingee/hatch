package dev.hatch.client

import android.content.Intent
import android.widget.TextView
import androidx.lifecycle.Lifecycle
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import dev.hatch.shell.ActionId
import java.util.concurrent.atomic.AtomicReference
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertSame
import kotlin.test.assertTrue

/** What a press on an action's shortcut shows; the runs behind it are the shell core's (`AppActionCenterTest`). */
class ActionTest {
    private val app = InstrumentationRegistry.getInstrumentation().targetContext
    private val id = ActionId("https://nowhere.example", "garden", "log-water")

    private fun until(what: String, met: () -> Boolean) {
        val deadline = System.currentTimeMillis() + 10_000
        while (!met()) {
            assertTrue(System.currentTimeMillis() < deadline, what)
            Thread.sleep(50)
        }
    }

    private fun ActivityScenario<ActionActivity>.shows(words: String): Boolean {
        val found = AtomicReference(false)
        onActivity { activity ->
            val views = arrayListOf<android.view.View>()
            activity.window.decorView.findViewsWithText(views, words, android.view.View.FIND_VIEWS_WITH_TEXT)
            found.set(views.any { it is TextView })
        }
        return found.get()
    }

    /** A pinned one outlives the sign-in it was made with. It says so until the user has read it, and a rotation begins nothing anew. */
    @Test
    fun aShortcutOfAnInstanceThatIsGoneSaysWhatIsWrong() {
        ActivityScenario.launch<ActionActivity>(ActionActivity.intent(app, id)).use { scenario ->
            until("it says to sign in") { scenario.shows("Sign in to nowhere.example in") }
            val press = AtomicReference<Any>()
            scenario.onActivity { press.set(it.press) }
            scenario.recreate()
            assertTrue(scenario.shows("Sign in to nowhere.example in"))
            scenario.onActivity { assertSame(press.get(), it.press) }
            Thread.sleep(5_000)
            assertEquals(Lifecycle.State.RESUMED, scenario.state)
        }
    }

    @Test
    fun onlyThisAppsShortcutsStartIt() {
        assertFalse(app.packageManager.getActivityInfo(ActionActivity.intent(app, id).component!!, 0).exported)
        ActivityScenario.launch<ActionActivity>(Intent(app, ActionActivity::class.java).putExtra("id", "https://nowhere.example#../x")).use { scenario ->
            until("one that names nothing closes") { scenario.state == Lifecycle.State.DESTROYED }
        }
    }
}
