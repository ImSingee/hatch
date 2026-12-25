package dev.hatch.client

import android.Manifest
import android.app.Notification
import android.app.NotificationManager
import android.os.Build
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.hatch.app.core.AlarmRecord
import dev.hatch.shell.AlarmKey
import dev.hatch.shell.DeviceAccount
import dev.hatch.shell.KeptAlarm
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue
import org.junit.After
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/** What an alarm needs of the system's notifications: a sound that repeats by itself, and what is left of one nobody stopped. */
@RunWith(AndroidJUnit4::class)
class AlarmTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val app = instrumentation.targetContext.applicationContext as HatchApplication
    private val system = app.getSystemService(NotificationManager::class.java)
    private val now = System.currentTimeMillis()
    private val record = AlarmRecord.from(mapOf("alarm" to mapOf("id" to "tea", "title" to "Tea is ready", "at" to now), "next" to now))!!
    private val alarm = KeptAlarm("01mamygrsq2ba35x3kyr0y5dn1", "Kitchen", "kitchen", record)
    private val key = AlarmKey(DeviceAccount("https://hatch.example.test", "nobody"), alarm.appId, "tea")

    @Before
    fun allow() {
        if (Build.VERSION.SDK_INT >= 33) instrumentation.uiAutomation.grantRuntimePermission(app.packageName, Manifest.permission.POST_NOTIFICATIONS)
    }

    @After
    fun clear() = onMain { app.shell.alarms.silence(key) }

    private fun onMain(work: () -> Unit) = instrumentation.runOnMainSync(work)

    /** The test's notification on [channel], waiting until there is one, or none. */
    private fun shown(channel: String, expected: Boolean = true): Notification? {
        fun now() = system.activeNotifications.find { it.tag == Alarms.tag(key) && it.notification.channelId == channel }?.notification
        repeat(50) { if ((now() != null) != expected) Thread.sleep(100) }
        return now()
    }

    @Test
    fun itSoundsUntilItIsStopped() {
        onMain { app.shell.alarms.ring(key, alarm) }
        val ringing = checkNotNull(shown("alarms"))
        assertTrue(ringing.flags and Notification.FLAG_INSISTENT != 0, "the system repeats the sound")
        assertEquals(AlarmRecord.LATE_MILLIS, ringing.timeoutAfter)
        assertEquals("Tea is ready", ringing.extras.getString(Notification.EXTRA_TITLE))

        onMain { app.shell.alarms.silence(key) }
        assertNull(shown("alarms", expected = false))
        assertNull(shown("alarms-missed", expected = false), "stopped is not missed")
    }

    /** Its time was up while the app ran: the ring screen goes with it. The alarm comes back as the system kept it. */
    @Test
    fun theSystemEndsIt() {
        onMain { app.shell.alarms.ring(key, alarm) }
        val shown = app.shell.alarms.ringing.value.single { it.key == key }
        onMain { app.shell.alarms.gone(checkNotNull(Alarms.decode(Alarms.encode(shown)))) }
        assertTrue(app.shell.alarms.ringing.value.none { it.key == key })
    }

    /** The process that rang may be long gone as the system ends it. */
    @Test
    fun oneNobodyStoppedWasMissed() {
        onMain { app.shell.alarms.gone(Alarms.Shown(key, alarm, now - AlarmRecord.LATE_MILLIS)) }
        val missed = checkNotNull(shown("alarms-missed"))
        assertTrue("Tea is ready" in missed.extras.getString(Notification.EXTRA_TITLE).orEmpty())
        assertNull(missed.sound)
    }
}
