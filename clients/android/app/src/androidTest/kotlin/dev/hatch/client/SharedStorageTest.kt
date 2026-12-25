package dev.hatch.client

import android.content.Context
import android.widget.FrameLayout
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.longbridge.nsh.NshPackage
import com.longbridge.nsh.NshView
import dev.hatch.app.core.EngineSetup
import dev.hatch.app.core.Json
import dev.hatch.app.core.NativeGrants
import java.io.File
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** An App on screen and one that runs for a tap on its glance keep one storage, each on an engine of its own. */
@RunWith(AndroidJUnit4::class)
class SharedStorageTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()

    /** One engine, and what its App last saw in its storage. */
    private inner class Probe(context: Context, setup: EngineSetup, saves: String) {
        @Volatile var entries: Map<*, *>? = null
        @Volatile var failure: String? = null
        val view =
            NshView(context).apply {
                apply(setup.copy(params = setup.params + ("save" to saves)))
                setErrorListener { failure = it }
                handle("hatch.nav.setTitle") { data, reply ->
                    entries = Json.parse((data as Map<*, *>)["title"] as String) as Map<*, *>
                    reply.resolve(mapOf("ok" to true))
                }
            }

        fun close() = instrumentation.runOnMainSync(view::destroy)
    }

    @Test
    fun aTapAndTheOpenAppLoseNoneOfEachOthersEntries() = withFixtures("storage-probe", 2) { (onScreen, tapped) ->
        val app = instrumentation.targetContext
        val directory = File(app.cacheDir, "shared-storage").apply { deleteRecursively() }
        val setup = EngineSetup.of("android", "", 1, "storage-probe", directory, directory, NativeGrants.NONE)
        val both = mapOf("open" to "saved", "tap" to "saved")
        try {
            ActivityScenario.launch(EngineTestActivity::class.java).use { scenario ->
                lateinit var open: Probe
                scenario.onActivity { activity ->
                    open = Probe(activity, setup, saves = "open")
                    activity.setContentView(FrameLayout(activity).apply { addView(open.view) })
                    open.view.runPackage(onScreen)
                }
                waitFor("the open App saves", mapOf("open" to "saved")) { open.entries }

                val tap = run(app, setup, tapped)
                waitFor("the tap reads what the open App saved", both) { tap.entries }
                waitFor("the open App hears of what the tap saved", both) { open.entries }
                tap.close()
                // The App closes last, and writes what it holds.
                open.close()
                assertNull(open.failure)
                assertNull(tap.failure)
            }
            val saved = File(setup.storageDirectory, "storage.json")
            waitFor("both are on the disk", both) { saved.takeIf { it.isFile }?.let { Json.parse(it.readText()) } }
        } finally {
            directory.deleteRecursively()
        }
    }

    /** An engine with no window, started as [HeadlessApps] starts one. */
    private fun run(app: Context, setup: EngineSetup, pkg: NshPackage): Probe {
        lateinit var tap: Probe
        instrumentation.runOnMainSync {
            tap = Probe(app, setup, saves = "tap")
            assertTrue(tap.view.runWindowless(pkg) { start -> start(); true })
        }
        return tap
    }

    private fun waitFor(what: String, expected: Any, actual: () -> Any?) {
        val deadline = System.currentTimeMillis() + 30_000
        while (actual() != expected && System.currentTimeMillis() < deadline) Thread.sleep(50)
        assertEquals(expected, actual(), what)
    }
}
