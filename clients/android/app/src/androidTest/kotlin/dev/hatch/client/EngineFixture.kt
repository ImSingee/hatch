package dev.hatch.client

import android.widget.FrameLayout
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import com.longbridge.nsh.NshPackage
import com.longbridge.nsh.NshTrust
import com.longbridge.nsh.NshView
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * Runs the signed fixture package [name] that scripts/test-device.sh built
 * under [grant], on a real engine that fills an empty screen, with [handlers]
 * answering its calls; done when [finished] counts down.
 */
internal fun runFixture(name: String, grant: String, finished: CountDownLatch, handlers: (NshView) -> Unit) =
    runFixture(name, finished) { view ->
        assertTrue(view.setGrantedCapabilities(grant), "the grant parses")
        handlers(view)
    }

/** Like the other [runFixture], on an engine that [configure] gives its grant too. */
internal fun runFixture(name: String, finished: CountDownLatch, configure: (NshView) -> Unit) = withFixture(name) { pkg ->
    var failure: String? = null
    var engine: NshView? = null
    ActivityScenario.launch(EngineTestActivity::class.java).use { scenario ->
        scenario.onActivity { activity ->
            val view = NshView(activity)
            engine = view
            activity.setContentView(FrameLayout(activity).apply { addView(view) })
            view.setErrorListener { failure = it }
            configure(view)
            view.runPackage(pkg)
        }
        try {
            assertTrue(finished.await(30, TimeUnit.SECONDS), "$name finishes (engine error: $failure)")
        } finally {
            scenario.onActivity { engine?.destroy() }
        }
    }
    assertNull(failure)
}

/** Opens the signed fixture package [name] for [use], which gives it to an engine. */
internal fun withFixture(name: String, use: (NshPackage) -> Unit) = withFixtures(name, 1) { use(it.single()) }

/** Like [withFixture], opened [count] times: an opened package runs once. */
internal fun withFixtures(name: String, count: Int, use: (List<NshPackage>) -> Unit) {
    val instrumentation = InstrumentationRegistry.getInstrumentation()
    val fixtures = instrumentation.context.assets
    val directory = File(instrumentation.targetContext.cacheDir, "engine-fixture").apply { deleteRecursively(); mkdirs() }
    val file = File(directory, "$name.nshpkg")
    fixtures.open("$name.nshpkg").use { input -> file.outputStream().use { input.copyTo(it) } }
    val root = fixtures.open("root.pub").use { String(it.readBytes()).trim() }
    NshTrust(File(directory, "trust")).use { trust ->
        assertTrue(trust.addRoot(root), "the test root is accepted")
        use(List(count) { trust.openPackage(file) })
    }
}
