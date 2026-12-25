package dev.hatch.client

import android.Manifest
import android.app.Notification
import android.app.NotificationManager
import android.appwidget.AppWidgetHost
import android.appwidget.AppWidgetHostView
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.os.Build
import android.view.View
import androidx.core.content.ContextCompat
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.longbridge.nsh.NshView
import dev.hatch.app.core.GlanceActionDispatcher
import dev.hatch.app.core.GlanceActionRequest
import dev.hatch.app.core.GlanceActionResult
import dev.hatch.app.core.GlanceActionSource
import dev.hatch.app.core.HeadlessEngine
import dev.hatch.app.core.HeadlessEngineLauncher
import dev.hatch.app.core.Json
import dev.hatch.app.glance.await
import dev.hatch.shell.GlanceActivity
import dev.hatch.shell.GlanceNotification
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/** What the Apps' glances need of the device: an engine with no window for a tap, and the system's notifications for a Live Activity. */
@RunWith(AndroidJUnit4::class)
class GlanceTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val app = instrumentation.targetContext
    private val notifications = GlanceNotifications(app)
    private val system = app.getSystemService(NotificationManager::class.java)

    @Before
    fun allow() {
        if (Build.VERSION.SDK_INT >= 33) instrumentation.uiAutomation.grantRuntimePermission(app.packageName, Manifest.permission.POST_NOTIFICATIONS)
    }

    @After
    fun clear() {
        notifications.shown(ORIGIN).forEach { notifications.cancel(ORIGIN, it) }
    }

    /** One on a home screen no App was chosen for: its words are the host's, in the language the user picks in Hatch. */
    @Test
    fun aWidgetSpeaksTheLanguageTheUserPicks() {
        val home = AppWidgetHost(app, 1)
        val id = home.allocateAppWidgetId()
        try {
            HostText.language = "en"
            instrumentation.uiAutomation.adoptShellPermissionIdentity(Manifest.permission.BIND_APPWIDGET)
            val widgets = AppWidgetManager.getInstance(app)
            assertTrue(widgets.bindAppWidgetIdIfAllowed(id, ComponentName(app, HatchWidgetReceiver::class.java)))
            instrumentation.runOnMainSync { home.startListening() }
            var view: AppWidgetHostView? = null
            instrumentation.runOnMainSync { view = home.createView(app, id, widgets.getAppWidgetInfo(id)) }
            reads(view!!, "Choose a widget")
            HostText.language = "zh-CN"
            reads(view!!, "选择小组件")
        } finally {
            HostText.language = null
            instrumentation.uiAutomation.dropShellPermissionIdentity()
            instrumentation.runOnMainSync { home.stopListening() }
            home.deleteAppWidgetId(id)
        }
    }

    private fun reads(widget: View, words: String) {
        val deadline = System.currentTimeMillis() + 30_000
        val found = arrayListOf<View>()
        while (true) {
            instrumentation.runOnMainSync { widget.findViewsWithText(found, words, View.FIND_VIEWS_WITH_TEXT) }
            if (found.isNotEmpty()) return
            assertTrue(System.currentTimeMillis() < deadline, "The widget never read \"$words\".")
            Thread.sleep(100)
        }
    }

    /** With no activity at all, under the grant of a tap: its own answer and nothing of another capability. */
    @Test
    fun anAppRunsForATapWithoutAWindow() = withFixture("glance-action") { pkg ->
        var engine: NshView? = null
        val launcher = HeadlessEngineLauncher { spec, runApp, failed ->
            instrumentation.runOnMainSync {
                val view = NshView(app)
                engine = view
                assertTrue(view.setGrantedCapabilities(spec.grant))
                view.setParams(spec.params)
                view.setErrorListener { failed("app_error", it) }
                for ((name, handler) in spec.handlers) view.handle(name) { data, reply -> reply.resolve(handler.call(data)) }
                assertTrue(view.runWindowless(pkg, runApp))
            }
            HeadlessEngine { ContextCompat.getMainExecutor(app).execute { engine?.destroy() } }
        }
        val request = GlanceActionRequest(APP, "water.add", GlanceActionSource.Widget("water"))
        assertEquals(GlanceActionResult.Ok, runBlocking { GlanceActionDispatcher(launcher).await(request) })
    }

    private fun notification(progress: Double?, active: Boolean = true) =
        GlanceNotification(
            APP,
            "Courier",
            "courier",
            GlanceActivity(
                ACTIVITY,
                Json.parse(
                    """
                    {"v":1,"route":"/order","data":{"progress":$progress},"layouts":{
                      "lock":{"type":"stack","axis":"v","children":[
                        {"type":"text","text":"Order #1042","style":"headline"},
                        {"type":"text","text":"12 min"},
                        ${if (progress == null) "" else """{"type":"progress","bind":"progress"},"""}
                        {"type":"button","label":"Received","action":"order.done"}]},
                      "compactTrailing":{"type":"text","text":"12 min"}}}
                    """
                ) as Map<*, *>,
                active,
                startedAt = System.currentTimeMillis(),
                updatedAt = System.currentTimeMillis(),
                staleAt = null,
                dismissAt = if (active) null else System.currentTimeMillis() + 60_000,
            ),
        )

    /** The test's one notification, once the system has it; a signed-in app may have others up. */
    private fun shown(until: (Notification) -> Boolean): Notification {
        repeat(50) {
            system.activeNotifications.singleOrNull { it.tag?.endsWith(ACTIVITY) == true }?.notification?.takeIf(until)?.let { return it }
            Thread.sleep(100)
        }
        throw AssertionError("not shown: ${system.activeNotifications.toList()}")
    }

    @Test
    fun aLiveActivityIsOneOngoingNotificationTheSystemMayPromote() {
        for (progress in listOf(0.25, null)) {
            assertTrue(notifications.show(ORIGIN, notification(progress), null, alert = false))
            val shown = shown { it.extras.getInt(Notification.EXTRA_PROGRESS) == ((progress ?: 0.0) * 1000).toInt() }
            assertEquals("Order #1042", shown.extras.getString(Notification.EXTRA_TITLE))
            assertEquals("12 min", shown.extras.getString(Notification.EXTRA_TEXT))
            assertTrue(shown.flags and Notification.FLAG_ONGOING_EVENT != 0)
            assertEquals(listOf("Received"), shown.actions.map { it.title.toString() })
            assertNotNull(shown.contentIntent)
            // Android 16's rules for a Live Update, which this app must not break.
            if (Build.VERSION.SDK_INT >= 36) assertTrue(shown.hasPromotableCharacteristics(), "progress $progress")
        }
        assertEquals(setOf(ACTIVITY), notifications.shown(ORIGIN))
        assertEquals(emptySet(), notifications.shown("https://other.example.test"))

        // Ended: it stays until its dismissal, but the user can swipe it away.
        notifications.show(ORIGIN, notification(1.0, active = false), null, alert = false)
        shown { it.flags and Notification.FLAG_ONGOING_EVENT == 0 }
        notifications.cancel(ORIGIN, ACTIVITY)
        repeat(50) { if (notifications.shown(ORIGIN).isNotEmpty()) Thread.sleep(100) }
        assertEquals(emptySet(), notifications.shown(ORIGIN))
    }

    private companion object {
        const val ORIGIN = "https://hatch.example.test"
        const val APP = "01mamygrsq2ba35x3kyr0y5dn1"
        const val ACTIVITY = "01mamyp2jbnsyneb1j4hpt9nqf"
    }
}
