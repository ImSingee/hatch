package dev.hatch.client

import android.Manifest
import android.app.ActivityManager
import android.app.Notification
import android.app.NotificationManager
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.widget.FrameLayout
import androidx.lifecycle.Lifecycle
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.hatch.app.core.AppDescription
import dev.hatch.app.core.HttpRequest
import dev.hatch.app.core.HttpResponse
import dev.hatch.app.core.HttpTransport
import dev.hatch.app.core.NativeConsentStore
import dev.hatch.app.core.NativeGrants
import dev.hatch.app.core.OpenAppResult
import dev.hatch.shell.AppHold
import dev.hatch.shell.BackgroundTaskCalls
import dev.hatch.shell.DeviceAccount
import dev.hatch.shell.DeviceHttp
import dev.hatch.shell.DeviceHttpServed
import dev.hatch.shell.RunningPackage
import java.io.File
import java.io.IOException
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketException
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/** What an App's HTTP server takes from the system: its networks, its ports, and going on off screen (`docs/device-http.md`, "On Android"). */
@RunWith(AndroidJUnit4::class)
class ServersTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val app = instrumentation.targetContext.applicationContext as HatchApplication
    private val servers = app.shell.servers
    private val notifications = app.getSystemService(NotificationManager::class.java)
    private val account = DeviceAccount("https://hatch.example.test", "nobody")
    private val appId = "01kxwz1tcme5j71fbqz3jq63mk"
    private val consents: NativeConsentStore
        get() = app.shell.alarms.consents(account)

    private object Offline : HttpTransport {
        override fun send(request: HttpRequest): HttpResponse = throw IOException("offline")

        override fun lines(request: HttpRequest, deadlineMillis: Long, line: (String) -> Boolean) = throw IOException("offline")
    }

    private object Held : AppHold {
        override fun may() = true

        override fun hold(held: Boolean) = true
    }

    @Before
    fun allow() {
        val automation = instrumentation.uiAutomation
        if (Build.VERSION.SDK_INT >= 33) automation.grantRuntimePermission(app.packageName, Manifest.permission.POST_NOTIFICATIONS)
        if (Build.VERSION.SDK_INT >= 37) automation.grantRuntimePermission(app.packageName, LocalNetwork.PERMISSION)
        consents.record(appId, DeviceHttp.CAPABILITY, DeviceHttp.Access.LINK.consent)
    }

    @After fun clear() = consents.revoke(appId, DeviceHttp.CAPABILITY)

    private fun waitUntil(what: String, met: () -> Boolean) {
        val until = System.currentTimeMillis() + 20_000
        while (!met()) {
            assertTrue(System.currentTimeMillis() < until, what)
            Thread.sleep(50)
        }
    }

    private fun served(): DeviceHttpServed? = runBlocking(Dispatchers.Main) { servers.host.served.find { it.appId == appId } }

    private fun notice(): Notification? = notifications.activeNotifications.find { it.notification.channelId == "servers" }?.notification

    @Suppress("DEPRECATION")
    private fun service(): ActivityManager.RunningServiceInfo? =
        app.getSystemService(ActivityManager::class.java).getRunningServices(50).find { it.service.className == ServerService::class.java.name }

    /** What [path] answers a sender with the address [from], by default the one in the network. */
    private fun ask(address: String, port: Int, path: String, from: String? = null): String =
        Socket().use {
            if (from != null) it.bind(InetSocketAddress(from, 0))
            it.soTimeout = 20_000
            it.connect(InetSocketAddress(address, port), 5_000)
            try {
                it.getOutputStream().write("GET $path HTTP/1.1\r\nHost: $address:$port\r\nConnection: close\r\n\r\n".toByteArray())
                String(it.getInputStream().readBytes())
            } catch (_: SocketException) {
                "" // Hung up before it was read.
            }
        }

    /**
     * An App's own engine answers on the Wi-Fi's address, also once another
     * app covers it: in the foreground service that says so, whose "Stop"
     * ends the server and gives the port back.
     */
    @Test
    fun anAppAnswersOffScreenUntilTheUserStopsIt() = withFixture("device-server") { pkg ->
        val described =
            AppDescription(
                appId, "device-server", "Garden", "native", pkg.build.toInt(), "d1", emptyMap(), false, false,
                NativeGrants.parse(listOf(mapOf("capability" to DeviceHttp.CAPABILITY))),
            )
        var runner: NativeAppRunner? = null
        ActivityScenario.launch(EngineTestActivity::class.java).use { scenario ->
            try {
                scenario.onActivity { activity ->
                    val device =
                        NativeAppRunner.Device(
                            emptySet(), { app.shell.questions.Run(account.origin, it) }, consents, { emptyMap() },
                            { open -> BackgroundTaskCalls(app.shell.tasks.host, app.shell.scope, account, "s1", open) }, app.shell.media,
                        )
                    val calls =
                        NativeAppRunner.Shell(
                            { null }, {}, { null }, { _, _ -> OpenAppResult.Unavailable }, {}, {}, device,
                            server = { onScreen, send -> servers.host.run(account, described, "s1", Held, onScreen, send) },
                        )
                    val started =
                        NativeAppRunner(
                            activity, pkg, RunningPackage(appId, pkg.build.toInt(), "test"), described, "", null, account.origin, "test", Offline,
                            File(app.cacheDir, "device-server"), app.cacheDir, calls, app.shell.downloads, { _, _ -> false },
                        )
                    runner = started
                    activity.setContentView(FrameLayout(activity).apply { addView(started.view) })
                }
                waitUntil("it listens: ${served()?.state}") { served()?.isReachable == true }
                val state = served()!!.state
                val port = state.port!!
                val address = state.addresses.first().substringAfter("://").substringBefore(':')
                val inside = NetworkInterface.getNetworkInterfaces().toList().filter { !it.isLoopback }.flatMap { it.inetAddresses.toList() }.filterIsInstance<Inet4Address>()
                assertTrue(InetAddress.getByName(address) in inside, "$address is one of $inside")
                val key = state.link!!.substringAfter('?')
                assertTrue(ask(address, port, "/").startsWith("HTTP/1.1 401"))
                assertTrue("asked for /on" in ask(address, port, "/on?$key"))
                assertEquals("", ask(address, port, "/on?$key", from = "127.0.0.1"), "one from outside the network is hung up on")

                scenario.moveToState(Lifecycle.State.CREATED)
                runBlocking(Dispatchers.Main) { runner!!.visibilityChanged(false) }
                waitUntil("it runs in the foreground") { service()?.foreground == true && notice() != null }
                assertTrue("asked for /off" in ask(address, port, "/off?$key"))
                val shown = notice()!!
                assertTrue("Garden" in shown.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
                val text = shown.extras.getCharSequence(Notification.EXTRA_TEXT).toString()
                assertTrue("$address:$port" in text && key.substringAfter('=') !in text, text)
                if (Build.VERSION.SDK_INT >= 29) assertEquals(ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE, ServerService.running!!.foregroundServiceType)

                // The screen of an alarm goes, and Hatch's own stays.
                instrumentation.runOnMainSync { ServerService.running!!.onTaskRemoved(Intent(app, AlarmActivity::class.java)) }
                assertTrue("asked for /still" in ask(address, port, "/still?$key"))

                shown.actions.single().actionIntent.send()
                waitUntil("it ended") { served() == null && service() == null && notice() == null }
                ServerSocket().use { it.bind(InetSocketAddress(address, port)) }
                // A screen that is covered takes long to end.
                scenario.moveToState(Lifecycle.State.RESUMED)
            } finally {
                scenario.onActivity { runner?.stop() }
            }
        }
    }
}
