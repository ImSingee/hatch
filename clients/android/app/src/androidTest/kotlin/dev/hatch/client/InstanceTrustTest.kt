package dev.hatch.client

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.hatch.app.core.PackageRefusedException
import dev.hatch.app.core.RuntimeTrust
import dev.hatch.shell.InstanceTrust
import java.io.File
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Test
import org.junit.runner.RunWith

/**
 * An instance's trust store on NSH itself, as the host relies on it
 * (`InstanceTrust`, `NshStore`): opening records the build, a probe records
 * nothing and can leave the builds accepted out, a revocation list refuses
 * what it names, and a file NSH cannot read is not a refusal. The fixtures are
 * the parts probe at builds 1 and 2 and a revocation list of its release key,
 * signed under the tests' own root (scripts/test-device.sh).
 */
@RunWith(AndroidJUnit4::class)
class InstanceTrustTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val fixtures = instrumentation.context.assets
    private val directory = File(instrumentation.targetContext.cacheDir, "instance-trust-test").apply { deleteRecursively() }
    private val root = fixtures.open("root.pub").use { String(it.readBytes()).trim() }

    private fun fixture(name: String): File =
        File(directory, name).also { file ->
            file.parentFile?.mkdirs()
            fixtures.open(name).use { input -> file.outputStream().use { input.copyTo(it) } }
        }

    private fun trust() = InstanceTrust(File(directory, "instance"), scratch = File(directory, "scratch"), makeStore = ::NshStore)

    @After
    fun tearDown() {
        directory.deleteRecursively()
    }

    @Test
    fun opensRecordsProbesDoNotAndRevocationsRefuse() = runBlocking {
        val build1 = fixture("parts-probe.nshpkg")
        val build2 = fixture("parts-probe-2.nshpkg")
        val trust = trust()
        assertFailsWith<InstanceTrust.NoRoots> { trust.open(build1) }
        trust.apply(RuntimeTrust(initialized = true, roots = listOf(root), revocations = null, revocationSequence = 0))

        // A probe of build 2 records nothing: build 1 still opens.
        trust.probe(build2).use { assertEquals(2L, it.build) }
        trust.open(build1).close()
        trust.open(build2).use { assertEquals("dev.hatch.test.parts-probe", it.id) }
        // Build 2 was accepted: build 1 is refused, unless the builds accepted are left out.
        assertFailsWith<PackageRefusedException> { trust.probe(build1) }
        assertFailsWith<PackageRefusedException> { trust.open(build1) }
        trust.probe(build1, acceptedBuilds = false).close()

        // A file NSH cannot read is no verdict on a package.
        val missing = assertFailsWith<Exception> { trust.open(File(directory, "missing.nshpkg")) }
        assertFalse(missing is PackageRefusedException, "$missing")

        // The release key is revoked: what it signed opens no more, in the store or a probe.
        val revocations = fixtures.open("revocations.json").use { String(it.readBytes()) }
        trust.apply(RuntimeTrust(initialized = true, roots = listOf(root), revocations = revocations, revocationSequence = 1))
        assertFailsWith<PackageRefusedException> { trust.open(build2) }
        assertFailsWith<PackageRefusedException> { trust.probe(build2, acceptedBuilds = false) }

        // The probes left nothing behind, and a removed store opens nothing.
        assertEquals(emptyList(), File(directory, "scratch").list()?.toList() ?: emptyList<String>())
        trust.remove()
        assertFailsWith<InstanceTrust.Removed> { trust.open(build2) }
        assertTrue(!File(directory, "instance/trust").exists())
    }
}
