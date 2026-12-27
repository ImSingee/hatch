package dev.hatch.client

import android.accessibilityservice.AccessibilityService
import android.content.Intent
import android.os.ParcelFileDescriptor
import android.view.View
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.hatch.app.core.DeviceRefusal
import dev.hatch.shell.AppDevice
import dev.hatch.shell.DeviceShare
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import org.junit.After
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/** The system's own picker and share sheet, over the app's own screen. */
@RunWith(AndroidJUnit4::class)
class SystemScreensTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val app = instrumentation.targetContext.applicationContext as HatchApplication
    private lateinit var activity: ShellActivity

    @Before
    fun open() {
        activity = instrumentation.startActivitySync(Intent(app, ShellActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as ShellActivity
        until { onMain { activity.canShow } }
    }

    @After
    fun close() {
        back()
        onMain { activity.finish() }
    }

    private fun <T> onMain(body: () -> T): T {
        var result: Result<T>? = null
        instrumentation.runOnMainSync { result = runCatching(body) }
        return result!!.getOrThrow()
    }

    private fun until(done: () -> Boolean) {
        val end = System.nanoTime() + 30_000_000_000L
        while (!done()) check(System.nanoTime() < end) { "it did not happen" }.also { Thread.sleep(50) }
    }

    private fun back() {
        repeat(5) {
            if (onMain { activity.canShow }) return
            instrumentation.uiAutomation.performGlobalAction(AccessibilityService.GLOBAL_ACTION_BACK)
            Thread.sleep(1000)
        }
    }

    /** What the user has in front, as the system says. */
    private fun front(): String =
        ParcelFileDescriptor.AutoCloseInputStream(instrumentation.uiAutomation.executeShellCommand("dumpsys activity activities")).use { String(it.readBytes()) }
            .lines().firstOrNull { "topResumedActivity" in it }.orEmpty()

    @Test
    fun aPickerThatMayNotBeStartedBlocksNoOther() {
        val another = Intent().setClassName("com.android.settings", "com.android.settings.SubSettings")
        assertFalse(onMain { activity.pickFiles(another) {} })
        assertTrue(onMain { activity.pickFiles(Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")) {} })
        until { onMain { !activity.canShow } }
    }

    /** A text too long for the system's own messages shows no sheet, and nobody says so. */
    @Test
    fun theLongestTextComesUpInTheShareSheet() {
        val view = onMain { View(activity).also(activity::setContentView) }
        val device = NativeDevice(activity, view, "https://hatch.example.test", app.shell.downloads, activity::pickFiles, { _, _ -> }, {})
        until { device.isOnScreen }
        val words = DeviceShare.Words("菜".repeat(AppDevice.MAX_SHARED), null)
        device.share(words) { true }
        assertEquals("busy", assertFailsWith<DeviceRefusal> { device.share(words) { true } }.code)
        until { "Chooser" in front() || "Resolver" in front() }
        // It would be gone by now.
        Thread.sleep(2000)
        assertTrue("Chooser" in front() || "Resolver" in front(), front())
    }
}
