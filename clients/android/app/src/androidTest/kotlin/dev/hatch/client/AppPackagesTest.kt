package dev.hatch.client

import android.widget.FrameLayout
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.longbridge.nsh.NshPackage
import com.longbridge.nsh.NshView
import dev.hatch.app.core.AppDescription
import dev.hatch.app.core.AppPackageInfo
import dev.hatch.app.core.RuntimeTrust
import dev.hatch.shell.AppPackageSource
import dev.hatch.shell.AppPackages
import dev.hatch.shell.InstanceTrust
import java.io.File
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Test
import org.junit.runner.RunWith

/** The instance's App packages ([AppPackages]) on NSH itself. */
@RunWith(AndroidJUnit4::class)
class AppPackagesTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val fixtures = instrumentation.context.assets
    private val directory = File(instrumentation.targetContext.cacheDir, "app-packages-test").apply { deleteRecursively() }

    @After
    fun tearDown() {
        directory.deleteRecursively()
    }

    /** An instance whose App `leaf` is live at [build]. */
    private inner class Source : AppPackageSource {
        var build = 1

        override suspend fun describe(appId: String) =
            AppDescription(appId, appId, "Leaf", "native", build, "d$build", emptyMap(), hasData = true)

        override suspend fun runtimeTrust(): RuntimeTrust {
            val root = fixtures.open("root.pub").use { String(it.readBytes()).trim() }
            return RuntimeTrust(initialized = true, roots = listOf(root), revocations = null, revocationSequence = 0)
        }

        override suspend fun download(appId: String, file: File): AppPackageInfo {
            fixtures.open("leaf-$build.nshpkg").use { input -> file.outputStream().use { input.copyTo(it) } }
            return AppPackageInfo(appId, "d$build", 1, build, "dev.hatch.app.leaf", "", file.length().toInt(), "")
        }
    }

    /**
     * The App runs, and a widget of it opens the build deployed meanwhile,
     * whose load deletes the package the App runs. The App still shows a
     * picture of its own that it had not read before.
     */
    @Test
    fun anAppReadsItsPicturesAfterItsNextBuildOpened() {
        val source = Source()
        val trust = InstanceTrust(File(directory, "instance"), scratch = File(directory, "scratch"), makeStore = ::NshStore)
        val packages = AppPackages(File(directory, "packages"), trust)

        fun open() = runBlocking { packages.open("leaf", source.describe("leaf"), source) }
        val first = open()
        val read = CompletableFuture<String>()
        var failure: String? = null
        var engine: NshView? = null
        ActivityScenario.launch(EngineTestActivity::class.java).use { scenario ->
            scenario.onActivity { activity ->
                val view = NshView(activity)
                engine = view
                activity.setContentView(FrameLayout(activity).apply { addView(view) })
                view.setErrorListener { failure = it }
                view.setGrantedCapabilities("""{"host":["hatch.theme.get","hatch.data.events"]}""")
                view.handle("hatch.theme.get") { _, reply ->
                    thread {
                        source.build = 2
                        runCatching { open().pkg.close() }.onFailure { read.completeExceptionally(it) }
                        reply.resolve(mapOf("ok" to true))
                    }
                }
                view.handle("hatch.data.events") { data, reply ->
                    reply.resolve(mapOf("ok" to true))
                    read.complete((data as Map<*, *>)["table"] as String)
                }
                view.runPackage(first.pkg.handle as NshPackage)
            }
            try {
                assertEquals("true", read.get(30, TimeUnit.SECONDS), "the App's picture")
                assertEquals(listOf("2.nshpkg"), File(directory, "packages/leaf").list()?.toList())
            } finally {
                scenario.onActivity { engine?.destroy() }
            }
        }
        assertNull(failure)
    }
}
