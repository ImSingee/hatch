package dev.hatch.client

import android.Manifest
import android.app.Notification
import android.app.NotificationManager
import android.content.Intent
import android.os.Build
import android.view.View
import android.view.ViewGroup
import android.view.inspector.WindowInspector
import android.widget.Button
import android.widget.TextView
import androidx.core.view.children
import androidx.lifecycle.Lifecycle
import androidx.test.core.app.ActivityScenario
import androidx.test.filters.SdkSuppress
import androidx.test.platform.app.InstrumentationRegistry
import dev.hatch.shell.ActionEnd
import dev.hatch.shell.ActionId
import java.util.concurrent.atomic.AtomicReference
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertSame
import kotlin.test.assertTrue
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.launch

/** What a press on an action's shortcut shows; the runs behind it are the shell core's (`AppActionCenterTest`). */
class ActionTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val app = instrumentation.targetContext
    private val actions = (app.applicationContext as HatchApplication).shell.actions
    private val id = ActionId("https://nowhere.example", "garden", "log-water")

    @AfterTest
    fun forget() {
        instrumentation.runOnMainSync { MainScope().launch { actions.signedOut(id.origin) } }
        until("nothing is left") { actions.ends.kept.value.isEmpty() }
    }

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

    /** A pinned one outlives the sign-in it was made with. It says so, and a rotation begins nothing anew. */
    @Test
    fun aShortcutOfAnInstanceThatIsGoneSaysWhatIsWrong() {
        ActivityScenario.launch<ActionActivity>(ActionActivity.intent(app, id)).use { scenario ->
            until("it says to sign in") { scenario.shows("Sign in to nowhere.example in") }
            val press = AtomicReference<Any>()
            scenario.onActivity { press.set(it.press) }
            scenario.recreate()
            assertTrue(scenario.shows("Sign in to nowhere.example in"))
            scenario.onActivity { assertSame(press.get(), it.press) }
        }
    }

    /** Where Hatch may show no notifications. */
    @Test
    @SdkSuppress(minSdkVersion = 29)
    fun whatALeftRunCameToWaitsForTheNextCard() {
        val ends = listOf("Logged 250 ml.", "On Friday.").mapIndexed { at, text -> ActionEnd(id.origin, null, "Log water", "Garden", text, at.toLong()) }
        instrumentation.runOnMainSync { MainScope().launch { for (end in ends) actions.ends.add(end) } }
        // In this process: a window of the system's may be in front of it.
        fun dialog(end: ActionEnd, close: Boolean = false): Boolean {
            var there = false
            instrumentation.runOnMainSync {
                fun View.all(): Sequence<View> = sequenceOf(this) + ((this as? ViewGroup)?.children?.flatMap { it.all() } ?: emptySequence())
                val views = WindowInspector.getGlobalWindowViews().map { it.all().filterIsInstance<TextView>().toList() }
                val dialog = views.find { window -> window.any { it.text.startsWith(end.text) } && window.any { it.text.contentEquals(end.name) } }
                there = dialog != null
                if (close) dialog!!.single { it is Button && it.isShown }.performClick()
            }
            return there
        }
        ActivityScenario.launch<ActionActivity>(ActionActivity.intent(app, id)).use { scenario ->
            for (end in ends) {
                until("it says: ${end.text}") { dialog(end) }
                // Turning the device is not reading it.
                scenario.recreate()
                until("it says again: ${end.text}") { dialog(end) }
                dialog(end, close = true)
            }
            until("both were seen") { actions.ends.kept.value.isEmpty() }
            assertTrue(scenario.shows("Sign in to nowhere.example in"))
        }
    }

    @Test
    fun aLeftRunEndsInANotification() {
        if (Build.VERSION.SDK_INT >= 33) instrumentation.uiAutomation.grantRuntimePermission(app.packageName, Manifest.permission.POST_NOTIFICATIONS)
        val manager = app.getSystemService(NotificationManager::class.java)
        fun told() = manager.activeNotifications.map { it.notification }.find { it.channelId == "actions" && it.extras.getString(Notification.EXTRA_TITLE) != null }
        instrumentation.runOnMainSync {
            actions.press(id).run {
                run()
                watched = false
            }
        }
        until("it is told") { told() != null }
        assertTrue(told()!!.extras.getCharSequence(Notification.EXTRA_BIG_TEXT)!!.startsWith("Sign in to nowhere.example in"))
        assertTrue(actions.ends.kept.value.isEmpty())
        instrumentation.runOnMainSync { MainScope().launch { actions.signedOut(id.origin) } }
        until("it goes with the instance") { told() == null }
    }

    @Test
    fun onlyThisAppsShortcutsStartIt() {
        assertFalse(app.packageManager.getActivityInfo(ActionActivity.intent(app, id).component!!, 0).exported)
        ActivityScenario.launch<ActionActivity>(Intent(app, ActionActivity::class.java).putExtra("id", "https://nowhere.example#../x")).use { scenario ->
            until("one that names nothing closes") { scenario.state == Lifecycle.State.DESTROYED }
        }
    }
}
