package dev.hatch.client

import android.Manifest
import android.app.Notification
import android.app.NotificationManager
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaMetadata
import android.media.session.MediaController
import android.media.session.PlaybackState
import android.graphics.Color
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.view.View
import android.widget.FrameLayout
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.hatch.app.core.Media
import dev.hatch.app.core.MediaAddresses
import dev.hatch.app.core.MediaPlayback
import dev.hatch.shell.MediaCalls
import dev.hatch.shell.MediaCommand
import dev.hatch.shell.MediaLoad
import dev.hatch.shell.MediaReport
import dev.hatch.shell.MediaShown
import java.net.InetAddress
import java.net.ServerSocket
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import kotlin.math.PI
import kotlin.math.sin
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import org.junit.After
import org.junit.Test
import org.junit.runner.RunWith

/** The device's player and the system's controls for it (`docs/media.md`). */
@RunWith(AndroidJUnit4::class)
class MediaTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val app = instrumentation.targetContext.applicationContext as HatchApplication
    private val controls = app.shell.media.controls
    private val command = controls.command
    private val reports = LinkedBlockingQueue<MediaReport>()
    private val device = ExoMediaDevice(app, app.shell.network).apply { report = { reports += it } }
    private val socket = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
    private val addresses = MediaAddresses.of("http://127.0.0.1:${socket.localPort}", "01mamygrsq2ba35x3kyr0y5dn1")!!

    init {
        thread(isDaemon = true) {
            while (true) {
                val connection = runCatching { socket.accept() }.getOrNull() ?: break
                thread(isDaemon = true) {
                    runCatching {
                        connection.use {
                            val lines = it.getInputStream().bufferedReader().let { reader -> generateSequence(reader::readLine).takeWhile(String::isNotEmpty).toList() }
                            val from = lines.first { line -> line.startsWith("Range:", ignoreCase = true) }.substringAfter("bytes=").substringBefore('-').toInt()
                            val (status, body) =
                                when (lines[0].split(' ')[1].substringAfterLast('/')) {
                                    "tone.wav" -> "206 Partial Content" to tone(3)
                                    "words.wav" -> "206 Partial Content" to "These are words, and no sound. ".repeat(200).toByteArray()
                                    "red.mp4" -> "206 Partial Content" to Base64.decode(RED, Base64.DEFAULT)
                                    else -> "401 Unauthorized" to ByteArray(0)
                                }
                            val head = "HTTP/1.1 $status\r\nConnection: close\r\nContent-Length: ${body.size - from}\r\nContent-Range: bytes $from-${body.size - 1}/${body.size}\r\n\r\n"
                            it.getOutputStream().apply {
                                write(head.toByteArray())
                                write(body, from, body.size - from)
                                flush()
                            }
                        }
                    }
                }
            }
        }
    }

    @After
    fun clear() {
        onMain {
            device.stop()
            controls.show(null)
            controls.command = command
        }
        socket.close()
    }

    private fun onMain(work: () -> Unit) = instrumentation.runOnMainSync(work)

    /** A wave file of a quiet tone. */
    private fun tone(seconds: Int): ByteArray {
        val samples = seconds * 8000
        val file = ByteBuffer.allocate(44 + samples * 2).order(ByteOrder.LITTLE_ENDIAN)
        file.put("RIFF".toByteArray()).putInt(36 + samples * 2).put("WAVEfmt ".toByteArray())
        file.putInt(16).putShort(1).putShort(1).putInt(8000).putInt(16_000).putShort(2).putShort(16)
        file.put("data".toByteArray()).putInt(samples * 2)
        repeat(samples) { file.putShort((sin(it * 2 * PI * 440 / 8000) * 1000).toInt().toShort()) }
        return file.array()
    }

    private fun load(name: String, seconds: Double = 0.0) = onMain {
        device.load(MediaLoad(addresses.request("/$name", MediaAddresses.Use.PATH)!!, addresses, "token", video = name.endsWith(".mp4"), seconds, rate = 1.0, plays = true))
    }

    private fun ExoMediaDevice.isPlaying(): Boolean {
        var plays = false
        onMain { plays = player?.isPlaying == true }
        return plays
    }

    private fun next(what: String) = assertNotNull(reports.poll(30, TimeUnit.SECONDS), what)

    /** The next report that is no more than how it goes. */
    private fun nextChange(what: String): MediaReport {
        while (true) next(what).let { if (it !is MediaReport.Moves && it != MediaReport.Measured) return it }
    }

    private fun eventually(what: String, condition: () -> Boolean) {
        repeat(150) { if (!condition()) Thread.sleep(100) }
        assertTrue(condition(), what)
    }

    /** The device's player gets the sound only for an app in front. */
    private fun inFront(work: () -> Unit) = ActivityScenario.launch(EngineTestActivity::class.java).use { work() }

    @Test
    fun aFilePlaysFromAPlaceToItsEnd() = inFront {
        load("tone.wav", seconds = 1.5)
        val told = generateSequence { next("it goes on") }.takeWhile { it != MediaReport.Ended }.toList()
        assertTrue(MediaReport.Measured in told && MediaReport.Moves(true) in told, "$told")
        onMain {
            val position = device.position!!
            assertEquals(3.0, position.duration!!, 0.05)
            assertEquals(3.0, position.seconds, 0.05)
            // It stays at its end, and plays again from where it is put.
            device.seek(2.5)
        }
        assertNull(reports.poll(1, TimeUnit.SECONDS))
        onMain { device.play() }
        assertEquals(MediaReport.Ended, nextChange("it plays again"))
    }

    @Test
    fun whatDoesNotPlayIsSaidOnce() = inFront {
        load("words.wav")
        assertEquals(MediaReport.Failed(Media.Failure.UNSUPPORTED_SOURCE), nextChange("it is no sound"))
        load("refused.wav")
        assertEquals(true, (nextChange("it may not have it") as MediaReport.Failed).tokenRefused)
        assertNull(reports.poll(1, TimeUnit.SECONDS))
    }

    @Test
    fun anotherAppsSoundInterruptsIt() = inFront {
        val audio = app.getSystemService(AudioManager::class.java)
        val focus =
            AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT).build())
                .setOnAudioFocusChangeListener {}
                .build()
        load("tone.wav")
        eventually("it plays") { MediaReport.Moves(true) in reports }
        audio.requestAudioFocus(focus)
        assertEquals(MediaReport.Interrupted, nextChange("it stops for it"))
        audio.abandonAudioFocusRequest(focus)
        assertEquals(MediaReport.InterruptionEnded(resumes = true), nextChange("it comes back"))
        audio.requestAudioFocus(focus)
        assertEquals(MediaReport.Interrupted, nextChange("it stops again"))
        onMain { device.pause() }
        audio.abandonAudioFocusRequest(focus)
        reports.poll(2, TimeUnit.SECONDS)?.let { assertEquals<MediaReport>(MediaReport.InterruptionEnded(resumes = false), it) }
        onMain { assertEquals(false, device.player!!.isPlaying, "the user paused it meanwhile") }
    }

    @Test
    fun aVideosPictureIsShownWholeWhereTheAppPutsIt() = ActivityScenario.launch(EngineTestActivity::class.java).use { scenario ->
        lateinit var component: MediaPictureComponent
        scenario.onActivity { activity ->
            component = MediaPictureComponent(activity, device, app.shell.media.calls("https://hatch.example.test", "test", "none", MediaCalls.Surface.Widget, {}))
            activity.setContentView(FrameLayout(activity).apply { addView(component.view(), FrameLayout.LayoutParams(300, 300)) })
            component.show(true)
        }
        load("red.mp4")
        fun middle(): Int {
            var color = 0
            onMain { color = component.texture.bitmap?.let { it.getPixel(it.width / 2, it.height / 2) } ?: 0 }
            return color
        }
        eventually("the picture is there") { middle().let { Color.red(it) > 200 && Color.green(it) < 60 } }
        // Twice as wide as it is high.
        eventually("it keeps its shape") { component.texture.run { width == 300 && height == 150 && top == 75 } }
        onMain { component.show(false) }
        eventually("nothing stays of it") { !component.texture.isAttachedToWindow }
    }

    /** An App may keep one in each of its tabs. */
    @Test
    fun aHiddenPlaceLeavesThePictureToTheOneThatIsSeen() = ActivityScenario.launch(EngineTestActivity::class.java).use { scenario ->
        lateinit var seen: MediaPictureComponent
        lateinit var other: MediaPictureComponent
        lateinit var tab: FrameLayout
        scenario.onActivity { activity ->
            fun component() = MediaPictureComponent(activity, device, app.shell.media.calls("https://hatch.example.test", "test", "none", MediaCalls.Surface.Widget, {}))
            seen = component()
            other = component()
            tab = FrameLayout(activity).apply { addView(other.view(), FrameLayout.LayoutParams(300, 300)) }
            activity.setContentView(
                FrameLayout(activity).apply {
                    addView(seen.view(), FrameLayout.LayoutParams(300, 300))
                    addView(tab, FrameLayout.LayoutParams(300, 300))
                }
            )
            tab.visibility = View.GONE
            seen.show(true)
            other.show(true)
        }
        fun isWatched(component: MediaPictureComponent) = component.view().keepScreenOn
        load("red.mp4")
        eventually("the one that is seen has it") { isWatched(seen) && !isWatched(other) }
        onMain { tab.visibility = View.VISIBLE }
        eventually("the one that came has it") { isWatched(other) && !isWatched(seen) }
        // Each is told again whenever anything changes, and may not take it from the other then.
        onMain {
            seen.show(true)
            assertTrue(isWatched(other) && !isWatched(seen), "it stays there")
        }
        onMain { tab.visibility = View.GONE }
        eventually("it is back") { isWatched(seen) && !isWatched(other) }
    }

    @Test
    fun theDisplayStaysOnWhileAVideoIsWatched() = ActivityScenario.launch(EngineTestActivity::class.java).use { scenario ->
        lateinit var component: MediaPictureComponent
        scenario.onActivity { activity ->
            component = MediaPictureComponent(activity, device, app.shell.media.calls("https://hatch.example.test", "test", "none", MediaCalls.Surface.Widget, {}))
            activity.setContentView(FrameLayout(activity).apply { addView(component.view(), FrameLayout.LayoutParams(300, 300)) })
            component.show(true)
        }
        fun staysOn(what: String, stays: Boolean) = eventually(what) { component.view().keepScreenOn == stays }
        load("red.mp4")
        staysOn("it plays", true)
        onMain { component.show(false) }
        staysOn("its picture is gone", false)
        onMain { component.show(true) }
        staysOn("it is back", true)
        lateinit var place: FrameLayout
        onMain {
            place = component.view().parent as FrameLayout
            place.removeView(component.view())
            assertEquals(false, component.view().keepScreenOn, "its place left the window")
            assertNull(component.texture.parent)
            place.addView(component.view(), FrameLayout.LayoutParams(300, 300))
            device.pause()
            device.seek(0.0)
        }
        onMain { assertEquals(false, component.view().keepScreenOn, "it is paused") }
        onMain { device.play() }
        staysOn("it goes on", true)
        assertEquals(MediaReport.Ended, nextChange("it ends"))
        staysOn("it ended", false)
        load("tone.wav")
        eventually("a sound plays") { device.isPlaying() }
        onMain { assertEquals(false, component.view().keepScreenOn, "there is nothing to watch") }
    }

    @Test
    fun theSystemsControlsShowTheQueueAndReachIt() = inFront {
        if (Build.VERSION.SDK_INT >= 33) instrumentation.uiAutomation.grantRuntimePermission(app.packageName, Manifest.permission.POST_NOTIFICATIONS)
        val commands = LinkedBlockingQueue<MediaCommand>()
        val shown = MediaShown("41", "Episode 41", "The show", null, null, false, MediaPlayback.Status.PLAYING, 12.0, 60.0, 1.0, queue = true, hasNext = true)
        lateinit var system: MediaController
        onMain {
            controls.command = { commands += it }
            controls.show(shown)
            system = MediaController(app, controls.session!!.platformToken)
        }
        val notifications = app.getSystemService(NotificationManager::class.java)
        fun notification() = notifications.activeNotifications.find { it.id == SystemMediaControls.NOTIFICATION }?.notification
        fun can(action: Long) = system.playbackState!!.actions and action != 0L
        eventually("the service holds it") { (notification()?.flags ?: 0) and Notification.FLAG_FOREGROUND_SERVICE != 0 }
        eventually("it plays") { system.playbackState?.state == PlaybackState.STATE_PLAYING }
        assertEquals("Episode 41", system.metadata!!.getString(MediaMetadata.METADATA_KEY_TITLE))
        assertEquals(60_000L, system.metadata!!.getLong(MediaMetadata.METADATA_KEY_DURATION))
        assertTrue(can(PlaybackState.ACTION_SKIP_TO_NEXT) && can(PlaybackState.ACTION_SKIP_TO_PREVIOUS) && can(PlaybackState.ACTION_SEEK_TO))

        fun does(expected: MediaCommand, act: MediaController.TransportControls.() -> Unit) {
            system.transportControls.act()
            assertEquals(expected, commands.poll(10, TimeUnit.SECONDS))
        }
        does(MediaCommand.Pause) { pause() }
        does(MediaCommand.Next) { skipToNext() }
        does(MediaCommand.Previous) { skipToPrevious() }
        does(MediaCommand.Seek(30.0)) { seekTo(30_000) }

        // One item, which the user paused.
        onMain { controls.show(shown.copy(itemId = "42", title = "Episode 42", status = MediaPlayback.Status.PAUSED, queue = false, hasNext = false)) }
        eventually("it is paused") { system.playbackState?.state == PlaybackState.STATE_PAUSED && !can(PlaybackState.ACTION_SKIP_TO_NEXT) }
        does(MediaCommand.Play) { play() }
        does(MediaCommand.Skip(15.0)) { fastForward() }
        does(MediaCommand.Skip(-15.0)) { rewind() }
        assertNull(commands.poll())

        onMain { controls.show(null) }
        eventually("nothing is left") { notification() == null && controls.session == null }
    }

    /** After a long pause Android ends the service, and the queue may still be resumed. */
    @Test
    fun aQueueGoesOnWithTheNextService() = inFront {
        if (Build.VERSION.SDK_INT >= 33) instrumentation.uiAutomation.grantRuntimePermission(app.packageName, Manifest.permission.POST_NOTIFICATIONS)
        val shown = MediaShown("41", "Episode 41", "The show", null, null, false, MediaPlayback.Status.PLAYING, 12.0, 60.0, 1.0, queue = true, hasNext = true)
        val paused = shown.copy(status = MediaPlayback.Status.PAUSED)
        val pressed = LinkedBlockingQueue<Pair<MediaCommand, Boolean>>()
        val notifications = app.getSystemService(NotificationManager::class.java)
        fun flags() = notifications.activeNotifications.find { it.id == SystemMediaControls.NOTIFICATION }?.notification?.flags
        fun isInForeground() = (flags() ?: 0) and Notification.FLAG_FOREGROUND_SERVICE != 0
        lateinit var system: MediaController
        onMain {
            controls.command = {
                // The notification says so a moment later.
                pressed += it to (Build.VERSION.SDK_INT < 29 || controls.service?.foregroundServiceType == ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
                controls.show(if (it == MediaCommand.Play) shown else paused.takeIf { _ -> it != MediaCommand.Stop })
            }
            controls.show(shown)
            system = MediaController(app, controls.session!!.platformToken)
        }
        eventually("the service holds it", ::isInForeground)
        val first = controls.service!!
        // As ten minutes later.
        onMain {
            first.setForegroundServiceTimeoutMs(0)
            controls.show(paused)
        }
        eventually("it is paused, and no longer held") { flags() != null && !isInForeground() }
        // The service is still there for a while.
        system.transportControls.play()
        assertEquals(MediaCommand.Play to true, pressed.poll(10, TimeUnit.SECONDS), "it plays once the same service holds it again")
        assertTrue(controls.service === first)
        eventually("Media3 holds it") { system.playbackState?.state == PlaybackState.STATE_PLAYING && isInForeground() }
        onMain { controls.show(paused) }
        eventually("it is paused again") { flags() != null && !isInForeground() }
        app.stopService(Intent(app, MediaService::class.java))
        eventually("the service ended") { controls.service == null }
        assertTrue(first.sessions.isEmpty(), "nothing of it listens")
        assertNotNull(flags(), "it can still be resumed")
        // The user goes on to the next one, and does not play it.
        onMain { controls.show(paused.copy(itemId = "42", title = "Episode 42", artist = "Another show", artwork = Base64.decode(DOT, Base64.DEFAULT))) }
        fun told() = notifications.activeNotifications.find { it.id == SystemMediaControls.NOTIFICATION }?.notification
        eventually("the notification has it too") {
            told()?.run { extras.getCharSequence(Notification.EXTRA_TITLE)?.toString() == "Episode 42" && extras.getCharSequence(Notification.EXTRA_TEXT)?.toString() == "Another show" && getLargeIcon() != null } == true
        }
        assertTrue(told()!!.actions.isNotEmpty() && controls.service == null)
        onMain { controls.show(paused.copy(itemId = "43", title = "Episode 43")) }
        eventually("and none of the last one's picture") { told()?.run { extras.getCharSequence(Notification.EXTRA_TITLE)?.toString() == "Episode 43" && getLargeIcon() == null } == true }

        system.transportControls.play()
        assertEquals(MediaCommand.Play to true, pressed.poll(10, TimeUnit.SECONDS), "it plays once the next service holds it")
        eventually("it goes on") { system.playbackState?.state == PlaybackState.STATE_PLAYING }
        val second = controls.service!!
        eventually("Media3 holds it") { second.isPlaybackOngoing }
        // What still loads goes on when Hatch is swiped away; what is paused ends.
        onMain {
            controls.show(shown.copy(status = MediaPlayback.Status.LOADING))
            second.onTaskRemoved(null)
        }
        assertNull(pressed.poll(1, TimeUnit.SECONDS))
        assertTrue(controls.service === second && isInForeground())
        onMain {
            controls.show(paused)
            second.onTaskRemoved(null)
        }
        assertEquals(MediaCommand.Stop, pressed.poll(10, TimeUnit.SECONDS)?.first)
        eventually("it ended") { controls.service == null && flags() == null }

        // Play is of the queue it was pressed for, not of one that takes its place meanwhile.
        onMain {
            controls.show(paused)
            controls.session!!.player.play()
            controls.show(null)
            controls.show(paused.copy(itemId = "7"))
        }
        eventually("the service came for it") { controls.service != null }
        assertNull(pressed.poll(2, TimeUnit.SECONDS))
        eventually("it is not held for nothing") { flags() != null && !isInForeground() }
    }

    /** An App stops and plays at once: the service that ends still seems to be there. */
    @Test
    fun aQueueThatStartsAsTheServiceEndsGetsTheNextOne() = inFront {
        if (Build.VERSION.SDK_INT >= 33) instrumentation.uiAutomation.grantRuntimePermission(app.packageName, Manifest.permission.POST_NOTIFICATIONS)
        val shown = MediaShown("41", "Episode 41", "The show", null, null, false, MediaPlayback.Status.PLAYING, 12.0, 60.0, 1.0, queue = true, hasNext = true)
        onMain { controls.show(shown) }
        eventually("Media3 holds it") { controls.service?.isPlaybackOngoing == true }
        val first = controls.service
        onMain {
            controls.show(null)
            // After the end it posted, and before the service hears of it.
            Handler(Looper.getMainLooper()).post { controls.show(shown.copy(itemId = "42")) }
        }
        eventually("the next service holds it") { controls.service.let { it != null && it !== first && it.isPlaybackOngoing } }
    }

    private companion object {
        /** A picture of one point. */
        const val DOT = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="

        /** Two seconds of red, 64 by 32. */
        const val RED =
            """
            AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAMnbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAB9AAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAA
            AAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAnZ0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAB9AAAAAAAAAAAAAAAAAAAAAAAAEAAAAA
            AAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAEAAAAAgAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAfQAAAAAAABAAAAAAHubWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAAo
            AAAAUABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABmW1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAA
            AQAAAAx1cmwgAAAAAQAAAVlzdGJsAAAAuXN0c2QAAAAAAAAAAQAAAKlhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAEAAIABIAAAASAAAAAAAAAABDExhdmMgbGlieDI2NAAAAAAA
            AAAAAAAAAAAAAAAAAAAAGP//AAAAL2F2Y0MBQsAK/+EAF2dCwArZBFsBEAAAAwAQAAADAKDxImSAAQAFaMuDyyAAAAAQcGFzcAAAAAEAAAABAAAAFGJ0cnQAAAAAAAALsAAAAAAAAAAY
            c3R0cwAAAAAAAAABAAAACgAACAAAAAAUc3RzcwAAAAAAAAABAAAAAQAAABxzdHNjAAAAAAAAAAEAAAABAAAACgAAAAEAAAA8c3RzegAAAAAAAAAAAAAACgAAApIAAAAKAAAACgAAAAoA
            AAAKAAAACgAAAAoAAAAKAAAACgAAAAoAAAAUc3RjbwAAAAAAAAABAAADVwAAAD11ZHRhAAAANW1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAG1kaXJhcHBsAAAAAAAAAAAAAAAACGlsc3QA
            AAAIZnJlZQAAAvRtZGF0AAACcAYF//9s3EXpvebZSLeWLNgg2SPu73gyNjQgLSBjb3JlIDE2NSByMzIyMiBiMzU2MDVhIC0gSC4yNjQvTVBFRy00IEFWQyBjb2RlYyAtIENvcHlsZWZ0
            IDIwMDMtMjAyNSAtIGh0dHA6Ly93d3cudmlkZW9sYW4ub3JnL3gyNjQuaHRtbCAtIG9wdGlvbnM6IGNhYmFjPTAgcmVmPTMgZGVibG9jaz0xOjA6MCBhbmFseXNlPTB4MToweDExMSBt
            ZT1oZXggc3VibWU9NyBwc3k9MSBwc3lfcmQ9MS4wMDowLjAwIG1peGVkX3JlZj0xIG1lX3JhbmdlPTE2IGNocm9tYV9tZT0xIHRyZWxsaXM9MSA4eDhkY3Q9MCBjcW09MCBkZWFkem9u
            ZT0yMSwxMSBmYXN0X3Bza2lwPTEgY2hyb21hX3FwX29mZnNldD0tMiB0aHJlYWRzPTEgbG9va2FoZWFkX3RocmVhZHM9MSBzbGljZWRfdGhyZWFkcz0wIG5yPTAgZGVjaW1hdGU9MSBp
            bnRlcmxhY2VkPTAgYmx1cmF5X2NvbXBhdD0wIGNvbnN0cmFpbmVkX2ludHJhPTAgYmZyYW1lcz0wIHdlaWdodHA9MCBrZXlpbnQ9MjUwIGtleWludF9taW49NSBzY2VuZWN1dD00MCBp
            bnRyYV9yZWZyZXNoPTAgcmNfbG9va2FoZWFkPTQwIHJjPWNyZiBtYnRyZWU9MSBjcmY9MjMuMCBxY29tcD0wLjYwIHFwbWluPTAgcXBtYXg9NjkgcXBzdGVwPTQgaXBfcmF0aW89MS40
            MCBhcT0xOjEuMDAAgAAAABpliIQEfEYoAApJxwABI5jgAC2tJycnXXXXgAAAAAZBmjgI+JgAAAAGQZpUAj4mAAAABkGaYBHxMAAAAAZBmoAR8TAAAAAGQZqgEfEwAAAABkGawBHxMAAA
            AAZBmuAR8TAAAAAGQZsAEPEwAAAABkGbID/EwA==
            """
    }
}
