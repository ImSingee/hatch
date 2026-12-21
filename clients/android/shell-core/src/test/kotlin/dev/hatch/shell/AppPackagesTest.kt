package dev.hatch.shell

import dev.hatch.app.core.AppDescription
import dev.hatch.app.core.AppPackageInfo
import dev.hatch.app.core.PackageTooLargeException
import dev.hatch.app.core.RuntimeTrust
import java.io.File
import java.io.IOException
import java.nio.file.Files
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest

/** A native App's package from a played instance, opened in the instance's one trust store. */
class AppPackagesTest {
    /** The instance's side: GetApp, GetAppRuntimeTrust and GetAppPackage. */
    class Source : AppPackageSource {
        val trust = FakeSource()
        var pkg = FakePackage(build = 1, id = "dev.hatch.app.a1")
        var appId = "a1"
        var deployment = "d1"
        var archived = false
        var downloadError: Exception? = null
        var gate: CompletableDeferred<Unit>? = null
        val calls = mutableListOf<String>()

        val app: AppDescription
            get() = AppDescription(appId, "notes", "Notes", "native", pkg.build, deployment, emptyMap(), false, archived = archived)

        override suspend fun describe(appId: String): AppDescription {
            calls += "describe"
            return app
        }

        override suspend fun runtimeTrust(): RuntimeTrust {
            calls += "trust"
            return trust.runtimeTrust()
        }

        override suspend fun download(appId: String, file: File): AppPackageInfo {
            calls += "download"
            gate?.await()
            downloadError?.let { throw it }
            file.parentFile.mkdirs()
            file.writeBytes(pkg.bytes)
            return AppPackageInfo(appId, deployment, 1, pkg.build, pkg.id, "", pkg.bytes.size, pkg.key)
        }
    }

    private val root: File = Files.createTempDirectory("app-packages-").toFile()
    private val source = Source()
    private val handles = mutableListOf<FakeHandle>()

    @AfterTest
    fun cleanUp() {
        root.deleteRecursively()
    }

    private fun TestScope.packages(trustChanged: () -> Unit = {}): Pair<AppPackages, InstanceTrust> {
        val io = coroutineContext[kotlin.coroutines.ContinuationInterceptor]!!
        val trust = InstanceTrust(File(root, "instance"), File(root, "scratch"), io) { FakeStore(it, handles) }
        return AppPackages(File(root, "apps"), trust, io, trustChanged) to trust
    }

    private suspend fun AppPackages.open() = open("a1", source.app, source)

    private suspend fun code(body: suspend () -> Unit): String? =
        try {
            body()
            null
        } catch (failure: AppOpenFailure) {
            failure.code
        }

    @Test
    fun appliesTheInstancesTrustThenOpensTheLiveBuildAndKeepsIt() = runTest {
        val (packages, _) = packages()
        assertEquals(1L, packages.open().pkg.build)
        assertEquals(listOf("trust", "download"), source.calls)
        // The cached build opens without a download.
        source.calls.clear()
        packages.open()
        assertEquals(listOf("trust"), source.calls)
        // A new build replaces it.
        source.pkg = source.pkg.copy(build = 2)
        assertEquals(2L, packages.open().pkg.build)
        assertEquals(listOf("2.nshpkg"), File(root, "apps/a1").list()!!.toList())
    }

    /** The cache is keyed on the id the platform UI asked for: never on the one the instance described. */
    @Test
    fun anAppIdFromTheInstanceNeverBecomesAPathOutsideTheCache() = runTest {
        val (packages, _) = packages()
        // Something beside the cache that a prune must not reach.
        val victim = File(root, "victim").apply { mkdirs() }
        File(victim, "instances.json").writeText("keep")
        source.appId = "../victim"
        assertEquals("not_found", code { packages.open() })
        assertEquals("not_found", code { packages.open("../victim", source.app, source) })
        // The App the UI asked for, described as another one.
        source.appId = "a2"
        assertEquals("not_found", code { packages.open() })
        assertEquals(listOf("instances.json"), victim.list()!!.toList())
        assertFalse("download" in source.calls)
    }

    /** The package's signed id must be the requested App's NSH id. */
    @Test
    fun aPackageSignedForAnotherAppDoesNotOpen() = runTest {
        val (packages, _) = packages()
        for (id in listOf("dev.hatch.app.a2", "dev.hatch.app.platform-ui")) {
            source.pkg = source.pkg.copy(id = id)
            assertEquals("untrusted_package", code { packages.open() }, id)
        }
        assertTrue(handles.all { it.closed }, "a refused package stays open")
        source.pkg = source.pkg.copy(id = "dev.hatch.app.a1")
        packages.open()
    }

    /** A new build that is refused deletes only itself: the builds cached before it stay. */
    @Test
    fun aRefusedNewBuildKeepsTheCachedOnes() = runTest {
        val (packages, _) = packages()
        packages.open()
        source.pkg = source.pkg.copy(build = 2, id = "dev.hatch.app.a2")
        assertEquals("untrusted_package", code { packages.open() })
        assertEquals(listOf("1.nshpkg"), File(root, "apps/a1").list()!!.toList())
    }

    /**
     * A package signed for another identity is refused before the instance's
     * store sees it: the store records the builds it opens, and a higher
     * build recorded for the platform UI (or another App) would refuse its
     * own, lower, build later.
     */
    @Test
    fun aPackageSignedForAnotherIdentityLeavesNoBuildInTheStore() = runTest {
        val (packages, _) = packages()
        source.pkg = source.pkg.copy(id = "dev.hatch.app.platform-ui", build = 99)
        assertEquals("untrusted_package", code { packages.open() })
        val saved = File(root, "instance/trust/nsh-trust.json").takeIf { it.exists() }?.readText().orEmpty()
        assertFalse("dev.hatch.app.platform-ui" in saved, saved)
    }

    @Test
    fun namesTheNshAppIdAsTheInstanceSigns() {
        assertEquals("dev.hatch.app.habitx2dtracker", AppPackages.nshAppId("habit-tracker"))
        assertEquals("dev.hatch.app.box78", AppPackages.nshAppId("box"))
        assertEquals("dev.hatch.app.01m8f6110hdf7rm7hbgrh239ae", AppPackages.nshAppId("01m8f6110hdf7rm7hbgrh239ae"))
        assertEquals("dev.hatch.app.x41bx5fc", AppPackages.nshAppId("Ab_c"))
    }

    @Test
    fun aCachedPackageWhoseKeyWasRevokedIsReplacedByTheReSignedOne() = runTest {
        val (packages, _) = packages()
        packages.open()
        source.trust.revoke("k1")
        source.pkg = source.pkg.copy(key = "k2")
        source.calls.clear()
        val opened = packages.open()
        assertEquals("k2", (opened.pkg.handle as FakeHandle).key)
        assertEquals(listOf("trust", "download"), source.calls)
    }

    @Test
    fun namesWhyAPackageDidNotOpen() = runTest {
        val (packages, _) = packages()
        source.pkg = source.pkg.copy(root = "elsewhere")
        assertEquals("untrusted_package", code { packages.open() })
        source.pkg = source.pkg.copy(root = "root", build = 5)
        packages.open()
        source.pkg = source.pkg.copy(build = 4)
        File(root, "apps").deleteRecursively()
        assertEquals("incompatible_package", code { packages.open() })
        source.downloadError = IOException("connection lost")
        source.pkg = source.pkg.copy(build = 6)
        assertEquals("package_unavailable", code { packages.open() })
    }

    /** A package larger than the app takes is not downloaded again for every open, only once its build changes. */
    @Test
    fun aPackageTooLargeIsNotDownloadedAgainUntilItsBuildChanges() = runTest {
        val (packages, _) = packages()
        source.downloadError =
            PackageTooLargeException(AppPackageInfo("a1", "d1", 1, source.pkg.build, source.pkg.id, "ab".repeat(32), 70_000_000, ""))
        assertEquals("incompatible_package", code { packages.open() })
        assertEquals("incompatible_package", code { packages.open() })
        assertEquals(1, source.calls.count { it == "download" })
        source.downloadError = null
        source.pkg = source.pkg.copy(build = source.pkg.build + 1)
        packages.open()
        assertEquals(2, source.calls.count { it == "download" })
    }

    @Test
    fun aDeploymentThatChangedWhileItOpenedIsDescribedOrRefused() = runTest {
        val (packages, _) = packages()
        val stale = source.app
        source.deployment = "d2"
        val opened = packages.open("a1", stale, source)
        assertEquals("d2", opened.app.deploymentId)
        assertEquals(listOf("trust", "download", "describe"), source.calls)
    }

    /** The deployment that replaced the one described was archived before the open finished: nothing runs. */
    @Test
    fun aDeploymentThatChangedAndWasArchivedWhileItOpenedDoesNotRun() = runTest {
        val (packages, _) = packages()
        val stale = source.app
        source.deployment = "d2"
        source.archived = true
        assertEquals("not_deployed", code { packages.open("a1", stale, source) })
        assertTrue(handles.none { !it.closed })
    }

    /**
     * A newer revocation list (or a root the instance dropped) that an App's
     * open applies is reported: the platform UI that runs from the same store
     * is checked against it at once.
     */
    @Test
    fun trustThatAnOpenChangedIsReported() = runTest {
        var changes = 0
        val (packages, _) = packages { changes += 1 }
        packages.open()
        assertEquals(0, changes)
        source.trust.revoke("another")
        packages.open()
        assertEquals(1, changes)
        packages.open()
        assertEquals(1, changes, "a list applied already changes nothing")
        source.trust.roots = listOf("root2")
        source.pkg = source.pkg.copy(key = "k2")
        runCatching { packages.open() }
        assertEquals(2, changes)
    }

    /** Trust the store took before keeping it failed is reported too: the platform UI is checked against it. */
    @Test
    fun trustThatChangedBeforeKeepingItFailedIsReported() = runTest {
        var changes = 0
        val (packages, _) = packages { changes += 1 }
        packages.open()
        source.trust.revoke("another")
        // The roots cannot be kept: a directory stands where their file goes.
        val roots = File(root, "instance/trust/roots.json")
        roots.delete()
        roots.mkdirs()
        File(roots, "in-the-way").writeText("x")
        assertEquals("package_unavailable", code { packages.open() })
        assertEquals(1, changes)
    }

    /** A load stopped once its new package opened (an engine stopped, a sign-out) leaves no package open. */
    @Test
    fun aLoadStoppedAfterItsPackageOpenedClosesIt() = runTest {
        val io = coroutineContext[kotlin.coroutines.ContinuationInterceptor]!!
        var stop: () -> Unit = {}
        val instance = File(root, "instance")
        val trust =
            InstanceTrust(instance, File(root, "scratch"), io) { directory ->
                FakeStore(directory, handles).also { store ->
                    store.onOpen = { if (directory.startsWith(instance)) stop() }
                }
            }
        val packages = AppPackages(File(root, "apps"), trust, io) {}
        val load = async { packages.open() }
        stop = { load.cancel() }
        runCurrent()
        assertTrue(load.isCancelled)
        assertTrue(handles.isNotEmpty() && handles.none { !it.closed }, "a package stays open")
    }

    /** The same with the store's work on a dispatcher of its own, as in the app: the way back is not where it stays open. */
    @Test
    fun aLoadStoppedAfterItsPackageOpenedOnAnotherDispatcherClosesIt() = runTest {
        val io = StandardTestDispatcher(testScheduler, "io")
        var stop: () -> Unit = {}
        val instance = File(root, "instance")
        val trust =
            InstanceTrust(instance, File(root, "scratch"), io) { directory ->
                FakeStore(directory, handles).also { store ->
                    store.onOpen = { if (directory.startsWith(instance)) stop() }
                }
            }
        val packages = AppPackages(File(root, "apps"), trust, io) {}
        val load = async { packages.open() }
        stop = { load.cancel() }
        advanceUntilIdle()
        assertTrue(load.isCancelled)
        assertTrue(handles.isNotEmpty() && handles.none { !it.closed }, "a package stays open")
    }

    @Test
    fun removingTheInstanceWaitsForALoadAndKeepsNothing() = runTest {
        val (packages, _) = packages()
        source.gate = CompletableDeferred()
        val load = async { code { packages.open() } }
        runCurrent()
        val removal = async { packages.remove() }
        runCurrent()
        assertFalse(removal.isCompleted, "removed before the load ended")
        source.gate!!.complete(Unit)
        removal.await()
        assertEquals("package_unavailable", load.await())
        assertFalse(File(root, "apps").exists())
        assertTrue(handles.none { !it.closed })
    }
}
