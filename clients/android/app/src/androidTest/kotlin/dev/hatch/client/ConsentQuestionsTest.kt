package dev.hatch.client

import android.accessibilityservice.AccessibilityService
import android.app.Dialog
import android.content.Intent
import android.graphics.Color
import android.graphics.Rect
import android.graphics.drawable.ColorDrawable
import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import android.view.ViewGroup
import android.view.accessibility.AccessibilityNodeInfo
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.hatch.app.core.NativeConsentAnswer
import dev.hatch.shell.AlarmHost
import dev.hatch.shell.SteadyFocus
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import org.junit.After
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/** The App chooses when the question appears, and draws in the same window's app: neither may answer it for the user. */
@RunWith(AndroidJUnit4::class)
class ConsentQuestionsTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val app = instrumentation.targetContext.applicationContext as HatchApplication
    private lateinit var activity: ShellActivity
    private var onScreen = true
    @Volatile private var time = 0L
    private lateinit var run: ConsentQuestions.Run

    @Before
    fun open() {
        activity = instrumentation.startActivitySync(Intent(app, ShellActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as ShellActivity
        run = ConsentQuestions(app.shell) { time }.Run("https://hatch.example.test") { onScreen }
    }

    @After
    fun close() = instrumentation.runOnMainSync {
        run.end()
        activity.finish()
    }

    private fun ask(): CompletableFuture<NativeConsentAnswer> = CompletableFuture<NativeConsentAnswer>().also { run.ask("Kitchen", AlarmHost.CAPABILITY, emptyMap(), it) }

    /** Allow, once the question shows and takes no answer yet, or once it does: time passes for that, from whenever it has the focus. */
    private fun allow(enabled: Boolean): Rect {
        val text = HostText.get(activity, R.string.consent_yes)
        repeat(500) {
            if (enabled) time += SteadyFocus.HOLD_MILLIS
            val root: AccessibilityNodeInfo? = instrumentation.uiAutomation.rootInActiveWindow
            val button = root?.findAccessibilityNodeInfosByText(text)?.find { it.text.toString().equals(text, ignoreCase = true) }
            if (button?.isEnabled == enabled) return Rect().also(button::getBoundsInScreen)
            Thread.sleep(10)
        }
        error("no question")
    }

    /** The system's Back, once it knows whose it is: the question's window has just come. */
    private fun back() {
        instrumentation.uiAutomation.waitForIdle(300, 5_000)
        instrumentation.uiAutomation.performGlobalAction(AccessibilityService.GLOBAL_ACTION_BACK)
    }

    private fun tap(at: Rect) {
        val down = SystemClock.uptimeMillis()
        for (action in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) {
            val event = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action, at.exactCenterX(), at.exactCenterY(), 0)
            event.source = InputDevice.SOURCE_TOUCHSCREEN
            instrumentation.uiAutomation.injectInputEvent(event, true)
            event.recycle()
        }
    }

    @Test
    fun aTapCountsOnlyOnceTheQuestionWasBeforeTheUserForAMoment() {
        val answer = ask()
        time += SteadyFocus.HOLD_MILLIS - 1
        tap(allow(enabled = false))
        Thread.sleep(500)
        assertFalse(answer.isDone, "as it appeared")
        allow(enabled = true)

        // A window of the App's own over it, which goes as the user taps.
        lateinit var cover: Dialog
        instrumentation.runOnMainSync {
            cover = Dialog(activity)
            cover.window?.setBackgroundDrawable(ColorDrawable(Color.WHITE))
            cover.show()
            cover.window?.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        }
        Thread.sleep(500)
        instrumentation.runOnMainSync { cover.dismiss() }
        tap(allow(enabled = false))
        Thread.sleep(500)
        assertFalse(answer.isDone, "as it was uncovered")

        tap(allow(enabled = true))
        assertEquals(NativeConsentAnswer.YES, answer.get(5, TimeUnit.SECONDS))
    }

    /** A Back meant for something else is no answer either: the App would be refused for as long as it runs. */
    @Test
    fun backIsANoOnlyOnceTheQuestionWasBeforeTheUserForAMoment() {
        val early = ask()
        allow(enabled = false)
        back()
        assertEquals(NativeConsentAnswer.UNANSWERED, early.get(5, TimeUnit.SECONDS))
        // It is answered just before it is gone, and one shows at a time.
        instrumentation.waitForIdleSync()
        val answer = ask()
        allow(enabled = false)
        allow(enabled = true)
        back()
        assertEquals(NativeConsentAnswer.NO, answer.get(5, TimeUnit.SECONDS))
    }

    @Test
    fun itGoesUnansweredAsTheAppLeavesTheScreen() {
        val answer = ask()
        allow(enabled = false)
        instrumentation.runOnMainSync { onScreen = false }
        assertEquals(NativeConsentAnswer.UNANSWERED, answer.get(5, TimeUnit.SECONDS))
    }
}
