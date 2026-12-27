package dev.hatch.client

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.AudioPlaybackConfiguration
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.hatch.app.core.AlarmRecord
import dev.hatch.app.core.Json
import dev.hatch.app.core.MediaPlayback
import dev.hatch.shell.AlarmHost
import dev.hatch.shell.AlarmKey
import dev.hatch.shell.DeviceAccount
import dev.hatch.shell.KeptAlarm
import dev.hatch.shell.MediaShown
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import org.junit.After
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/** An alarm sounds until its user stops it, whatever else the device plays or shows. */
@RunWith(AndroidJUnit4::class)
class AlarmTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val app = instrumentation.targetContext.applicationContext as HatchApplication
    private val system = app.getSystemService(NotificationManager::class.java)
    private val audio = app.getSystemService(AudioManager::class.java)
    private val ringing = File(app.noBackupFilesDir, Alarms.RINGING_FILE)
    private val now = System.currentTimeMillis()
    private val tea = alarm("tea", "Kitchen")
    private val wake = alarm("wake", "Clock")

    private fun alarm(id: String, app: String): Pair<AlarmKey, KeptAlarm> {
        val record = AlarmRecord.from(mapOf("alarm" to mapOf("id" to id, "title" to "It is time: $id", "at" to now), "next" to now))!!
        val alarm = KeptAlarm("01mamygrsq2ba35x3kyr0y5dn1", app, "kitchen", record)
        return AlarmKey(DeviceAccount("https://hatch.example.test", "nobody"), alarm.appId, id) to alarm
    }

    @Before
    fun allow() {
        // These tests notify faster than any user is woken: the system would mute the second of two notifications that
        // come close together, and drop the updates of one.
        shell("settings put system notification_cooldown_enabled 0")
        shell("settings put global max_notification_enqueue_rate 1000")
        if (Build.VERSION.SDK_INT >= 33) instrumentation.uiAutomation.grantRuntimePermission(app.packageName, Manifest.permission.POST_NOTIFICATIONS)
    }

    @After
    fun clear() {
        onMain {
            listOf(tea, wake).forEach { app.shell.alarms.silence(it.first) }
            app.shell.media.controls.show(null)
        }
        system.cancel(OTHER)
        // The next test would take one that is still there for its own.
        shell("settings delete system notification_cooldown_enabled")
        shell("settings delete global max_notification_enqueue_rate")
        eventually("nothing rings") { !sounds() && notices().isEmpty() }
    }

    /** Runs as the shell, to its end. */
    private fun shell(command: String) =
        ParcelFileDescriptor.AutoCloseInputStream(instrumentation.uiAutomation.executeShellCommand(command)).use { it.readBytes() }

    private fun onMain(work: () -> Unit) = instrumentation.runOnMainSync(work)

    private fun ring(alarm: Pair<AlarmKey, KeptAlarm>) = onMain { app.shell.alarms.ring(alarm.first, alarm.second) }

    private fun stop(alarm: Pair<AlarmKey, KeptAlarm>) = onMain { app.shell.alarms.stop(alarm.first) }

    private fun eventually(what: String, condition: () -> Boolean) {
        repeat(100) { if (!condition()) Thread.sleep(100) }
        assertTrue(condition(), what)
    }

    /** Whether a player with the alarm usage runs, whoever's it is. */
    private fun sounds() = audio.activePlaybackConfigurations.any { it.audioAttributes.usage == AudioAttributes.USAGE_ALARM }

    /**
     * The ids of the notifications that show what rings. Not the summary the system adds, in the same channel, as the
     * next one comes before the last is gone: it can stay, and shows nothing.
     */
    private fun notices() =
        system.activeNotifications
            .filter { it.notification.channelId == "alarms" && it.notification.flags and Notification.FLAG_GROUP_SUMMARY == 0 }
            .map { it.id }

    private fun shown(alarm: Pair<AlarmKey, KeptAlarm>, channel: String = "alarms"): Notification? =
        system.activeNotifications.map { it.notification }
            .find { it.channelId == channel && alarm.second.record.alarm.title in it.extras.getString(Notification.EXTRA_TITLE).orEmpty() }

    /** Whether a service in the foreground shows it. */
    private fun isHeld(notification: Notification?) = (notification?.flags ?: 0) and Notification.FLAG_FOREGROUND_SERVICE != 0

    @Test
    fun itSoundsUntilItIsStopped() {
        ring(tea)
        eventually("it sounds") { sounds() }
        eventually("the service holds it") { isHeld(shown(tea)) }
        assertNull(system.getNotificationChannel("alarms").sound, "the notification makes no sound of its own")
        stop(tea)
        eventually("it is quiet") { !sounds() && shown(tea) == null }
        assertNull(shown(tea, "alarms-missed"), "stopped is not missed")
        @Suppress("DEPRECATION")
        eventually("the service ends") { app.getSystemService(android.app.ActivityManager::class.java).getRunningServices(10).none { it.service.className == AlarmService::class.java.name } }
    }

    /** One App's alarm cannot silence another's. */
    @Test
    fun twoRingUntilBothAreStopped() {
        for ((first, second) in listOf(tea to wake, wake to tea)) {
            ring(tea)
            eventually("it sounds") { sounds() }
            ring(wake)
            // The newest, alone: the system folds two into a group, which hides how to stop them.
            eventually("the newest shows") { shown(wake) != null && shown(tea) == null }
            Thread.sleep(1_000)
            stop(first)
            Thread.sleep(2_000)
            assertTrue(sounds(), "the other still sounds")
            assertNull(shown(first))
            eventually("the service holds the other") { isHeld(shown(second)) }
            stop(second)
            eventually("it is quiet") { !sounds() && shown(second) == null }
        }
    }

    /**
     * Neither what plays nor what rings takes the other's notification, or the service that shows it out of the
     * foreground. What rings has an id other than the one before: each test has it ring under both.
     */
    @Test
    fun whatPlaysStaysWhileAlarmsRing() = playing { controls, play, both ->
        play("Episode 41")
        eventually("it plays") { controls.service?.isPlaybackOngoing == true }
        val service = controls.service
        ring(tea)
        both("one rings while it plays", "Episode 41", tea)
        ring(wake)
        both("the next one rings", "Episode 41", wake)
        listOf(wake, tea).forEach(::stop)
        eventually("it is quiet") { !sounds() && notices().isEmpty() }
        assertTrue(plays("Episode 41") && controls.service === service, "it plays on")
    }

    @Test
    fun whatRingsStaysWhilePlayingStartsAndEnds() = playing { controls, play, both ->
        for (alarm in listOf(tea, wake)) {
            ring(alarm)
            eventually("it rings") { isHeld(shown(alarm)) }
            play("Episode 41")
            both("it plays while one rings", "Episode 41", alarm)
            play("Episode 42")
            both("the next item plays", "Episode 42", alarm)
            play(null)
            eventually("nothing plays") { played() == null && controls.service == null }
            assertTrue(isHeld(shown(alarm)) && sounds(), "it rings on")
        }
    }

    private fun played() = system.activeNotifications.map { it.notification }.find { it.channelId == SystemMediaControls.CHANNEL }

    private fun plays(title: String) = played()?.run { isHeld(this) && extras.getCharSequence(Notification.EXTRA_TITLE)?.toString() == title } == true

    /** With a way to play an item, or nothing, and one to wait until an item and an alarm both show, and stay so. */
    private fun playing(test: (SystemMediaControls, play: (String?) -> Unit, both: (String, String, Pair<AlarmKey, KeptAlarm>) -> Unit) -> Unit) =
        ActivityScenario.launch(EngineTestActivity::class.java).use {
            val controls = app.shell.media.controls
            test(
                controls,
                { title ->
                    onMain { controls.show(title?.let { MediaShown(it, it, "The show", null, null, false, MediaPlayback.Status.PLAYING, 12.0, 60.0, 1.0, queue = true, hasNext = true) }) }
                },
                { what, title, alarm ->
                    eventually(what) { plays(title) && isHeld(shown(alarm)) }
                    // One would take the other's place a moment later.
                    Thread.sleep(1_000)
                    assertTrue(plays(title) && isHeld(shown(alarm)), "$what, and stays so")
                },
            )
        }

    /** Only a notification that is new lights the screen of a locked phone. */
    @Test
    fun eachRingIsANewNotification() {
        ring(tea)
        eventually("it shows") { shown(tea) != null }
        val first = notices().single()
        ring(tea)
        eventually("only the new one shows") { notices().singleOrNull().let { it != null && it != first } }
        assertTrue(sounds())
    }

    @Test
    fun anotherNotificationWithASoundDoesNotEndIt() {
        system.createNotificationChannel(NotificationChannel("test-sound", "Test", NotificationManager.IMPORTANCE_DEFAULT))
        val other = CountDownLatch(1)
        val heard =
            object : AudioManager.AudioPlaybackCallback() {
                override fun onPlaybackConfigChanged(configs: List<AudioPlaybackConfiguration>) {
                    if (configs.any { it.audioAttributes.usage == AudioAttributes.USAGE_NOTIFICATION }) other.countDown()
                }
            }
        audio.registerAudioPlaybackCallback(heard, Handler(Looper.getMainLooper()))
        try {
            ring(tea)
            eventually("it sounds") { sounds() }
            system.notify(OTHER, Notification.Builder(app, "test-sound").setSmallIcon(R.drawable.ic_alarm).setContentTitle("A message").build())
            assertTrue(other.await(10, TimeUnit.SECONDS), "the other one sounds")
        } finally {
            audio.unregisterAudioPlaybackCallback(heard)
        }
        Thread.sleep(2_000)
        assertTrue(sounds())
    }

    /** A process that starts after the one that rang finds it, and says it was missed where its time is up. */
    @Test
    fun oneNobodyStoppedWasMissed() {
        val shown = Alarms.Shown(tea.first, tea.second, now - AlarmRecord.LATE_MILLIS)
        assertEquals(shown, Alarms.decode(Alarms.encode(shown)))
        ringing.writeText(Json.stringify(listOf(Alarms.encode(shown))))
        val consents = app.shell.alarms.consents(tea.first.account)
        // Without it an alarm goes, and nothing is said.
        consents.record(tea.first.appId, AlarmHost.CAPABILITY, emptyMap())
        try {
            onMain { Alarms(app, app.shell) }
            eventually("it was missed") { shown(tea, "alarms-missed") != null }
        } finally {
            consents.revokeApp(tea.first.appId)
        }
        assertNull(assertNotNull(shown(tea, "alarms-missed")).sound)
        assertNull(shown(tea))
        assertTrue(!sounds())
    }

    /** Its end could not be written to the App's alarms, so the host rings it again as the process starts: that is no new ring. */
    @Test
    fun oneThatRangAlreadyKeepsItsTime() {
        val shown = Alarms.Shown(tea.first, tea.second, now - 5 * 60_000)
        ringing.writeText(Json.stringify(listOf(Alarms.encode(shown))))
        onMain {
            val alarms = Alarms(app, app.shell)
            try {
                alarms.ring(tea.first, tea.second)
                assertEquals(shown.at, alarms.ringing.value.single().at)
                // The same alarm, another day.
                val next = tea.second.copy(record = tea.second.record.copy(next = now + 1))
                alarms.ring(tea.first, next)
                assertTrue(alarms.ringing.value.single().at >= now)
            } finally {
                alarms.silence(tea.first)
            }
        }
    }

    /** Other apps' music stays paused for the next one, though the one before is still ending. */
    @Test
    fun oneThatEndsLateLeavesTheNextTheFocus() {
        val changes = LinkedBlockingQueue<Int>()
        // Another client's: what this one is told is what a music app is.
        val music = instrumentation.context.getSystemService(AudioManager::class.java)
        val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN).setOnAudioFocusChangeListener({ changes += it }, Handler(Looper.getMainLooper())).build()
        assertEquals(AudioManager.AUDIOFOCUS_REQUEST_GRANTED, music.requestAudioFocus(focus))
        val sound = AlarmSound(app, app.shell.scope)
        try {
            // The first has the focus, and still gets its sound ready: that is what ends late.
            var late = false
            for (attempt in 1..20) {
                onMain(sound::start)
                onMain {
                    late = !sounds()
                    sound.stop()
                    if (late) sound.start()
                }
                if (late) break
                // It sounded already: once more.
                eventually("the music goes on") { changes.last() == AudioManager.AUDIOFOCUS_GAIN }
            }
            assertTrue(late, "one was stopped before it sounded")
            eventually("it sounds") { sounds() }
            Thread.sleep(1_000)
            assertEquals(AudioManager.AUDIOFOCUS_LOSS_TRANSIENT, changes.last())
        } finally {
            onMain(sound::stop)
            eventually("the music goes on") { changes.last() == AudioManager.AUDIOFOCUS_GAIN }
            music.abandonAudioFocusRequest(focus)
        }
    }

    /** Written with nothing in it, one stopped on a full disk would be heard again. */
    @Test
    fun aStoppedOneLeavesNoFile() {
        ring(tea)
        assertTrue(ringing.exists())
        stop(tea)
        assertTrue(!ringing.exists())
    }

    /** Another account signed in, say, and the process ended before it was silent: what that one showed goes too. */
    @Test
    fun oneThatDoesNotGoOnLeavesNothingOnTheScreen() {
        // Makes the channel.
        ring(tea)
        stop(tea)
        eventually("nothing rings") { !sounds() && notices().isEmpty() }
        // As a process that is gone leaves it.
        for (notice in listOf(ServiceNotice.ALARM, ServiceNotice.ALARM_NEXT)) system.notify(notice.id, Notification.Builder(app, "alarms").setSmallIcon(R.drawable.ic_alarm).setContentTitle("It is time").build())
        eventually("both show") { notices().size == 2 }
        ringing.writeText(Json.stringify(listOf(Alarms.encode(Alarms.Shown(tea.first, tea.second, now)))))
        onMain { Alarms(app, app.shell).silence(tea.first) }
        assertFalse(ringing.exists())
        eventually("nothing shows") { notices().isEmpty() }
    }

    /** What rings is written as soon as that can be: a process started later neither forgets one nor rings one that was stopped. */
    @Test
    fun whatRingsIsWrittenOnceItCanBe() {
        // In the way of the next write.
        val partial = File(ringing.path + ".partial")
        fun written() = if (ringing.exists()) (Json.parse(ringing.readText()) as List<*>).map { Alarms.decode(it as String)!!.key } else emptyList()
        try {
            assertTrue(partial.mkdir())
            ring(tea)
            assertEquals(emptyList(), written())
            onMain { assertTrue(!app.shell.alarms.remembers(tea.first.account)) }
            partial.delete()
            eventually("it is written") { written() == listOf(tea.first) }
            onMain { assertTrue(app.shell.alarms.remembers(tea.first.account)) }
            ring(wake)

            assertTrue(partial.mkdir())
            stop(tea)
            assertEquals(listOf(tea.first, wake.first), written())
            partial.delete()
            eventually("the stopped one is gone") { written() == listOf(wake.first) }
        } finally {
            partial.delete()
        }
    }

    private companion object {
        const val OTHER = 77
    }
}
