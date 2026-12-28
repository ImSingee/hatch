package dev.hatch.client

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.longbridge.nsh.NshView
import dev.hatch.app.core.EngineSetup
import dev.hatch.app.core.Json
import dev.hatch.app.core.NativeGrant
import dev.hatch.app.core.NativeGrants
import java.io.File
import java.util.concurrent.CountDownLatch
import kotlin.test.assertEquals
import org.junit.After
import org.junit.Test
import org.junit.runner.RunWith

/**
 * What NSH lets an App do under the setup the app gives every App's engine.
 * The App (`grant-probe` in `clients/phone-core/fixtures`) declares every
 * capability and reports what it reached.
 */
@RunWith(AndroidJUnit4::class)
class AppGrantTest {
    private val directory = File(InstrumentationRegistry.getInstrumentation().targetContext.cacheDir, "app-grant")

    @After
    fun clean() {
        directory.deleteRecursively()
    }

    private fun setup(grants: NativeGrants = NativeGrants.NONE) =
        EngineSetup.of("android", "", 1, "grant-probe", directory, directory, grants)

    /** Runs the probe on an engine set up by [configure]: what each thing it tried did. */
    private fun probe(configure: (NshView) -> Unit): Map<*, *> {
        val reported = CountDownLatch(1)
        var results: Map<*, *> = emptyMap<String, String>()
        runFixture("app-grant-probe", reported) { view ->
            configure(view)
            // Each answers when the grant lets the call through.
            for (name in listOf("probe.reach", "hatch.native.health.read", "hatch.native.widget.reload")) {
                view.handle(name) { _, reply -> reply.resolve(mapOf("ok" to true)) }
            }
            view.handle("hatch.nav.setTitle") { data, reply ->
                results = Json.parse((data as Map<*, *>)["title"] as String) as Map<*, *>
                reply.resolve(mapOf("ok" to true))
                reported.countDown()
            }
        }
        return results
    }

    @Test
    fun anAppGetsOnlyTheHostCalls() {
        assertEquals(
            mapOf<Any?, Any?>(
                "fetch" to "ERR_ACCESS_DENIED",
                "clipboard" to "ERR_ACCESS_DENIED",
                "openUrl" to "ERR_ACCESS_DENIED",
                "host" to "ERR_ACCESS_DENIED",
                "nativeGranted" to "ERR_ACCESS_DENIED",
                "nativeUngranted" to "ERR_ACCESS_DENIED",
            ),
            probe { it.apply(setup()) },
        )
    }

    /** A granted native capability adds its calls, and only its calls. */
    @Test
    fun aGrantedCapabilityAddsOnlyItsCalls() {
        val health = NativeGrants(listOf(NativeGrant("health", mapOf("types" to listOf("steps")))))
        assertEquals(
            mapOf<Any?, Any?>(
                "fetch" to "ERR_ACCESS_DENIED",
                "clipboard" to "ERR_ACCESS_DENIED",
                "openUrl" to "ERR_ACCESS_DENIED",
                "host" to "ERR_ACCESS_DENIED",
                "nativeGranted" to "OK",
                "nativeUngranted" to "ERR_ACCESS_DENIED",
            ),
            probe { it.apply(setup(health)) },
        )
    }

    /** Why the grant must always be set: without one NSH lets a package do whatever it declares. */
    @Test
    fun withoutAGrantAnAppGetsWhatItDeclares() {
        val results = probe { it.setGrantedCapabilities(null) }
        assertEquals("OK", results["clipboard"])
        assertEquals("OK", results["host"])
    }
}
