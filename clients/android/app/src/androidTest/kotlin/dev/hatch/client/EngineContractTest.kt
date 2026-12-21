package dev.hatch.client

import android.widget.FrameLayout
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.longbridge.nsh.NshTrust
import com.longbridge.nsh.NshView
import dev.hatch.shell.HostCall
import dev.hatch.shell.PlatformGrant
import dev.hatch.shell.Role
import java.io.File
import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import org.junit.After
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/**
 * What the app's NSH engine lets a package do, on a real engine: the grant the
 * shell narrows for each role holds whatever the package declares, and the
 * engine runs packages that need any optional runtime part the SDK records.
 * The fixtures (`app/src/androidTest/fixtures`) are signed packages that
 * scripts/test-device.sh builds into the test's assets, with a throwaway
 * root key; the engine runs them as it will run instance and App packages.
 */
@RunWith(AndroidJUnit4::class)
class EngineContractTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val app = instrumentation.targetContext
    private val fixtures = instrumentation.context.assets

    /** A local HTTP server that answers every request and counts them. */
    private class Server : AutoCloseable {
        val socket = ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"))
        val requests = AtomicInteger()
        val port get() = socket.localPort

        init {
            thread(isDaemon = true) {
                while (!socket.isClosed) {
                    val client = runCatching { socket.accept() }.getOrNull() ?: break
                    client.use {
                        requests.incrementAndGet()
                        it.getInputStream().read(ByteArray(4096))
                        it.getOutputStream().write("HTTP/1.1 204 No Content\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".toByteArray())
                    }
                }
            }
        }

        override fun close() = socket.close()
    }

    private lateinit var instance: Server
    private lateinit var other: Server

    @Before
    fun start() {
        instance = Server()
        other = Server()
    }

    @After
    fun stop() {
        instance.close()
        other.close()
    }

    private val origin get() = "http://127.0.0.1:${instance.port}"

    private val builtInGrant: ByteArray
        get() = assertNotNull(BuiltInPlatformUi.grant(app), "run scripts/build.sh prepare, which builds the platform UI")

    /** Runs the fixture package [name] under [grant], with [handlers] answering its calls; done when [finished] counts down. */
    private fun run(name: String, grant: String, finished: CountDownLatch, handlers: (NshView) -> Unit) {
        val directory = File(app.cacheDir, "engine-contract-test").apply { deleteRecursively(); mkdirs() }
        val file = File(directory, "$name.nshpkg")
        fixtures.open("$name.nshpkg").use { input -> file.outputStream().use { input.copyTo(it) } }
        val root = fixtures.open("root.pub").use { String(it.readBytes()).trim() }
        var failure: String? = null
        var engine: NshView? = null
        NshTrust(File(directory, "trust")).use { trust ->
            assertTrue(trust.addRoot(root), "the test root is accepted")
            val pkg = trust.openPackage(file)
            ActivityScenario.launch(EngineTestActivity::class.java).use { scenario ->
                scenario.onActivity { activity ->
                    val view = NshView(activity)
                    engine = view
                    activity.setContentView(FrameLayout(activity).apply { addView(view) })
                    view.setErrorListener { failure = it }
                    assertTrue(view.setGrantedCapabilities(grant), "the grant parses")
                    handlers(view)
                    view.runPackage(pkg)
                }
                try {
                    assertTrue(finished.await(30, TimeUnit.SECONDS), "$name finishes (engine error: $failure)")
                } finally {
                    scenario.onActivity { engine?.destroy() }
                }
            }
        }
        assertNull(failure)
    }

    /** Runs the grant probe under [grant]: tries [fetches] and [calls], and returns what each did. */
    private fun probe(grant: String, fetches: Map<String, String>, calls: List<String>): Map<String, String> {
        val reported = CountDownLatch(1)
        var results = emptyMap<String, String>()
        run("grant-probe", grant, reported) { view ->
            // Every call answers when the grant lets it through.
            for (call in HostCall.entries.map { it.wire } + "probe.reach") {
                view.handle(call) { _, reply -> reply.resolve(mapOf("ok" to true)) }
            }
            view.handle(HostCall.Hello.wire) { data, reply ->
                val input = data as? Map<*, *>
                when (input?.get("probe")) {
                    "plan" -> reply.resolve(mapOf("fetches" to fetches, "calls" to calls))
                    "report" -> {
                        results = (input["results"] as Map<*, *>).entries.associate { it.key.toString() to it.value.toString() }
                        reply.resolve(mapOf("ok" to true))
                        reported.countDown()
                    }
                    else -> reply.resolve(mapOf("ok" to true))
                }
            }
        }
        return results
    }

    @Test
    fun thePickerReachesNoInstanceAndMakesOnlyItsOwnCalls() {
        val results =
            probe(
                PlatformGrant.narrowed(builtInGrant, Role.Picker),
                fetches = mapOf("instance" to "$origin/"),
                calls = listOf(HostCall.InstancesList.wire, HostCall.SessionSignOut.wire, HostCall.SignInBegin.wire, "probe.reach"),
            )
        assertEquals("ERR_ACCESS_DENIED", results["fetch:instance"])
        assertEquals("OK", results["call:${HostCall.InstancesList.wire}"])
        assertEquals("ERR_ACCESS_DENIED", results["call:${HostCall.SessionSignOut.wire}"])
        assertEquals("OK", results["call:${HostCall.SignInBegin.wire}"])
        assertEquals("ERR_ACCESS_DENIED", results["call:probe.reach"])
        assertEquals(0, instance.requests.get())
    }

    @Test
    fun aSignedInEngineReachesOnlyItsOwnInstance() {
        val results =
            probe(
                PlatformGrant.narrowed(builtInGrant, Role.SignedIn(origin)),
                fetches =
                    mapOf(
                        "instance" to "$origin/",
                        "otherPort" to "http://127.0.0.1:${other.port}/",
                        "otherScheme" to "https://127.0.0.1:${instance.port}/",
                    ),
                calls = listOf(HostCall.SessionGet.wire, HostCall.InstancesAdd.wire, HostCall.SignInBegin.wire, "probe.reach"),
            )
        assertEquals("OK", results["fetch:instance"])
        assertEquals("ERR_ACCESS_DENIED", results["fetch:otherPort"])
        assertEquals("ERR_ACCESS_DENIED", results["fetch:otherScheme"])
        assertEquals("OK", results["call:${HostCall.SessionGet.wire}"])
        assertEquals("ERR_ACCESS_DENIED", results["call:${HostCall.InstancesAdd.wire}"])
        assertEquals("ERR_ACCESS_DENIED", results["call:${HostCall.SignInBegin.wire}"])
        assertEquals("ERR_ACCESS_DENIED", results["call:probe.reach"])
        assertEquals(1, instance.requests.get())
        assertEquals(0, other.requests.get())
    }

    /** Why the shell narrows: the platform UI's own declaration reaches every host. */
    @Test
    fun theDeclarationAloneReachesAnyHost() {
        val results =
            probe(
                String(builtInGrant),
                fetches = mapOf("otherPort" to "http://127.0.0.1:${other.port}/"),
                calls = listOf(HostCall.InstancesAdd.wire),
            )
        assertEquals("OK", results["fetch:otherPort"])
        assertEquals("OK", results["call:${HostCall.InstancesAdd.wire}"])
        assertEquals(1, other.requests.get())
    }

    /**
     * The engine runs a signed package that needs every optional runtime part
     * NSH records (`plot`, `editor`, …): the App packages the shell will run
     * may use any of them.
     */
    @Test
    fun aPackageNeedingEveryRuntimePartRuns() {
        val ran = CountDownLatch(1)
        run("parts-probe", """{"host":["hatch.theme.get"]}""", ran) { view ->
            view.handle("hatch.theme.get") { _, reply ->
                reply.resolve(mapOf("ok" to true))
                ran.countDown()
            }
        }
    }
}
