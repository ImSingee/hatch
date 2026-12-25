package dev.hatch.shell

import dev.hatch.app.core.HttpRequest
import dev.hatch.app.core.HttpResponse
import dev.hatch.app.core.HttpTransport
import dev.hatch.app.core.Json
import dev.hatch.app.core.PackageRefusedException
import dev.hatch.app.core.PlatformException
import dev.hatch.app.core.PlatformUiGrant
import dev.hatch.app.core.PlatformUiPackageInfo
import dev.hatch.app.core.RuntimeTrust
import dev.hatch.app.core.StrictJson
import dev.hatch.shell.PlatformUiPackages.Companion.toMap
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.file.Files
import java.util.concurrent.CancellationException
import kotlin.coroutines.ContinuationInterceptor
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.test.fail
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.launch
import kotlinx.coroutines.Job
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest

/**
 * The instance's copy of the platform UI on the device
 * (`docs/platform-ui-host.md`, "The instance's package"): what a start runs,
 * and what a background refresh changes, for each row of the fallback table.
 */
class PlatformUiPackagesTest {
    private val root: File = Files.createTempDirectory("ui-packages-").toFile()
    private val source = FakeSource()
    private val trusts = mutableMapOf<String, InstanceTrust>()

    /** Runs inside every store's `openPackage` with the store's directory, before it reads the file. */
    private var onOpen: ((File) -> Unit)? = null

    /** Every store fails to read what it opens (an I/O error, no verdict). */
    private var storesFail = false

    /** Only the throwaway copies of a store fail (the scratch directory cannot be written, say). */
    private var probesFail = false

    private val scratch = File(root, "scratch")

    /** The instance's real trust store, where opening a package records its build. */
    private fun trustStore(origin: String) = File(root, "instances/${InstanceKeys.of(origin)}/trust")

    /** Every package a store opened, closed or not. */
    private val handles = mutableListOf<FakeHandle>()

    @AfterTest
    fun cleanUp() {
        root.deleteRecursively()
    }

    private fun cacheDirectory(origin: String) = File(root, "cache/${InstanceKeys.of(origin)}")

    /** The packages as a build of the app sees them, over the same files. */
    private fun TestScope.packages(
        hostBuild: String = "1",
        /** The test's own dispatcher, or another one: work that switches to it comes back through a dispatch. */
        io: CoroutineDispatcher = coroutineContext[ContinuationInterceptor] as CoroutineDispatcher,
        directory: (String) -> File = ::cacheDirectory,
    ): PlatformUiPackages {
        return PlatformUiPackages(
            directory = directory,
            trust = { origin ->
                trusts.getOrPut(origin) {
                    InstanceTrust(
                        File(root, "instances/${InstanceKeys.of(origin)}"),
                        scratch = scratch,
                        io = io,
                        makeStore = { directory ->
                            FakeStore(directory, handles).also { store ->
                                store.onOpen = { onOpen?.invoke(it) }
                                store.fails = storesFail || (probesFail && directory.startsWith(scratch))
                            }
                        },
                    )
                }
            },
            hostGrant = PlatformUiGrant.read(StrictJson.read(GRANT.toByteArray())),
            hostMajors = 1..1,
            hostBuild = hostBuild,
            io = io,
        )
    }

    /** What a start runs now: the instance's package as `<version>#<build>` (builds may share a version), null for the built-in copy. */
    private suspend fun PlatformUiPackages.starts(): String? =
        (choose(ORIGIN) as? PlatformUiChoice.Instance)?.opened?.use { "${it.version}#${it.build}" }

    private suspend fun PlatformUiPackages.running(): PlatformUiPackageInfo =
        (choose(ORIGIN) as? PlatformUiChoice.Instance)?.info ?: fail("the package did not start")

    @Test
    fun runsTheBuiltInCopyUntilAPackagePassedEveryCheck() = runTest {
        val packages = packages()
        assertNull(packages.starts())
        source.serve(FakePackage(build = 1))
        assertEquals(PlatformUiRefresh.Staged, packages.refresh(ORIGIN, source, running = null))
        assertEquals(FakePackage(build = 1).started, packages.starts())
    }

    @Test
    fun asksForTheDescriptionBeforeTheTrustMaterial() = runTest {
        // The instance creates its signing keys on the first package request.
        source.serve(FakePackage(build = 1))
        packages().refresh(ORIGIN, source, running = null)
        assertEquals(listOf("describe", "trust"), source.calls.take(2))
    }

    @Test
    fun startsTheCachedPackageWithoutTheNetwork() = runTest {
        val packages = packages()
        source.serve(FakePackage(build = 1))
        packages.refresh(ORIGIN, source, running = null)
        source.offline = true
        source.calls.clear()
        assertEquals(FakePackage(build = 1).started, packages.starts())
        assertEquals(emptyList(), source.calls)
    }

    @Test
    fun anInstanceWithoutAPackageDropsTheCacheAndLeavesTheEngineRunning() = runTest {
        val packages = packages()
        for (error in listOf(UNAVAILABLE, PlatformException("unimplemented", message = "older"), notFound("""{"code":"not_found"}"""))) {
            source.serve(FakePackage(build = 1))
            packages.refresh(ORIGIN, source, running = null)
            val running = packages.running()
            source.describeError = error
            assertEquals(PlatformUiRefresh.Dropped, packages.refresh(ORIGIN, source, running), "$error")
            assertNull(packages.starts())
            source.describeError = null
        }
    }

    /**
     * An instance that serves no package still has its trust material
     * applied (App packages share the store), and one whose material fails
     * too is still dropped, not asked again and again.
     */
    @Test
    fun anInstanceWithoutAPackageStillGivesItsRevocations() = runTest {
        val packages = packages()
        source.describeError = UNAVAILABLE
        source.revoke("k1")
        assertEquals(PlatformUiRefresh.Dropped, packages.refresh(ORIGIN, source, running = null))
        val saved = Json.parse(File(trustStore(ORIGIN), "nsh-trust.json").readText()) as Map<*, *>
        assertEquals(listOf("k1"), (saved["revocations"] as Map<*, *>)["keys"])
        source.trustError = PlatformException("failed_precondition", message = "no keys yet")
        assertEquals(PlatformUiRefresh.Dropped, packages.refresh(ORIGIN, source, running = null))
    }

    @Test
    fun anUnreachableInstanceKeepsTheCachedPackage() = runTest {
        val packages = packages()
        source.serve(FakePackage(build = 1))
        packages.refresh(ORIGIN, source, running = null)
        for (error in listOf(IOException("offline"), PlatformException("aborted", "PLATFORM_UI_CHANGED", "changed"))) {
            source.describeError = error
            assertFails { packages.refresh(ORIGIN, source, running = null) }
            assertEquals(FakePackage(build = 1).started, packages.starts())
        }
        source.describeError = null
        source.hangs = true
        assertIs<PlatformUiTimeout>(assertFails { packages.refresh(ORIGIN, source, running = null) })
        assertEquals(FakePackage(build = 1).started, packages.starts())
    }

    @Test
    fun aPackageThatFailsACheckIsNotCachedAndDoesNotRetireTheCachedOne() = runTest {
        val packages = packages()
        source.serve(FakePackage(build = 1))
        packages.refresh(ORIGIN, source, running = null)
        val garbage = FakePackage(build = 2).info.copy(sha256 = "f".repeat(64)) to "not a package".toByteArray()
        for (refused in listOf(
            FakePackage(build = 2, capabilities = """{"host":["hatch.host.hello","hatch.host.files"]}""").served,
            FakePackage(build = 2, capabilities = null).served,
            FakePackage(build = 2, hostApi = 2).served,
            FakePackage(build = 2, id = "dev.hatch.app.other").served,
            garbage,
        )) {
            source.served = refused
            assertEquals(PlatformUiRefresh.Current, packages.refresh(ORIGIN, source, running = null))
            // Build 2 was never accepted: build 1 still opens.
            assertEquals(FakePackage(build = 1).started, packages.starts())
            // Not downloaded again while the instance serves it.
            source.calls.clear()
            packages.refresh(ORIGIN, source, running = null)
            assertFalse("download" in source.calls)
        }
    }

    @Test
    fun aPackageThatDidNotStartRunsNoMoreUntilTheInstanceOrTheAppChanges() = runTest {
        var packages = packages()
        source.serve(FakePackage(build = 1))
        packages.refresh(ORIGIN, source, running = null)
        val running = packages.running()
        packages.refuse(ORIGIN, running.sha256)
        assertNull(packages.starts())
        source.calls.clear()
        packages.refresh(ORIGIN, source, running = null)
        assertFalse("download" in source.calls)
        assertNull(packages.starts())
        // Another version of the app tries it again.
        packages = packages(hostBuild = "2")
        assertEquals(PlatformUiRefresh.Staged, packages.refresh(ORIGIN, source, running = null))
        assertEquals(FakePackage(build = 1).started, packages.starts())
        // So does a new package from the instance.
        packages.refuse(ORIGIN, running.sha256)
        source.serve(FakePackage(build = 2))
        assertEquals(PlatformUiRefresh.Staged, packages.refresh(ORIGIN, source, running = null))
        assertEquals(FakePackage(build = 2).started, packages.starts())
    }

    @Test
    fun aNewerBuildStagedWhileAnOlderRunsDoesNotStopIt() = runTest {
        val packages = packages()
        source.serve(FakePackage(build = 1))
        packages.refresh(ORIGIN, source, running = null)
        val running = packages.running()
        source.serve(FakePackage(build = 2))
        assertEquals(PlatformUiRefresh.Staged, packages.refresh(ORIGIN, source, running))
        // Back in the foreground with build 1 still running.
        source.calls.clear()
        assertEquals(PlatformUiRefresh.Current, packages.refresh(ORIGIN, source, running))
        assertFalse("download" in source.calls)
        assertEquals(FakePackage(build = 2).started, packages.starts())
    }

    @Test
    fun anOlderBuildThanOneAcceptedIsRefused() = runTest {
        val packages = packages()
        source.serve(FakePackage(build = 3))
        packages.refresh(ORIGIN, source, running = null)
        source.serve(FakePackage(build = 2))
        packages.refresh(ORIGIN, source, running = null)
        assertEquals(FakePackage(build = 3).started, packages.starts())
    }

    @Test
    fun aRevocationStopsTheRunningPackageBeforeItsReplacementDownloads() = runTest {
        val packages = packages()
        source.serve(FakePackage(build = 1, key = "k1"))
        packages.refresh(ORIGIN, source, running = null)
        val running = packages.running()
        // The key is revoked and the instance re-signs the same build.
        source.revoke("k1")
        source.serve(FakePackage(build = 1, key = "k2"))
        source.calls.clear()
        assertEquals(PlatformUiRefresh.Revoked, packages.refresh(ORIGIN, source, running))
        assertFalse("download" in source.calls)
        // The engine that replaces it runs the built-in copy and fetches the
        // re-signed package for the next start.
        assertNull(packages.starts())
        assertEquals(PlatformUiRefresh.Staged, packages.refresh(ORIGIN, source, running = null))
        val opened = (packages.choose(ORIGIN) as? PlatformUiChoice.Instance)?.opened ?: fail("the re-signed package did not start")
        assertEquals("k2", (opened.handle as FakeHandle).key)
    }

    @Test
    fun aRevocationStopsTheRunningPackageWhenItsDescriptionFails() = runTest {
        val packages = packages()
        source.serve(FakePackage(build = 1, key = "k1"))
        packages.refresh(ORIGIN, source, running = null)
        val running = packages.running()
        source.revoke("k1")
        for (error in listOf(PlatformException("aborted", "PLATFORM_UI_CHANGED", "changed"), UNAVAILABLE)) {
            source.describeError = error
            assertEquals(PlatformUiRefresh.Revoked, packages.refresh(ORIGIN, source, running), "$error")
            assertNull(packages.starts())
        }
    }

    @Test
    fun aDownloadThatFailsIsReportedSoItIsTriedAgain() = runTest {
        val packages = packages()
        source.serve(FakePackage(build = 1))
        source.downloadError = IOException("connection lost")
        assertFails { packages.refresh(ORIGIN, source, running = null) }
        assertNull(packages.starts())
        source.downloadError = null
        assertEquals(PlatformUiRefresh.Staged, packages.refresh(ORIGIN, source, running = null))
        assertEquals(FakePackage(build = 1).started, packages.starts())
    }

    @Test
    fun aDownloadTheInstanceNoLongerServesDropsTheCache() = runTest {
        val packages = packages()
        source.serve(FakePackage(build = 1))
        packages.refresh(ORIGIN, source, running = null)
        source.serve(FakePackage(build = 2))
        source.downloadError = UNAVAILABLE
        assertEquals(PlatformUiRefresh.Dropped, packages.refresh(ORIGIN, source, running = null))
        assertNull(packages.starts())
    }

    @Test
    fun removingAnInstanceForgetsItsPackageAndTrust() = runTest {
        val packages = packages()
        source.serve(FakePackage(build = 2))
        packages.refresh(ORIGIN, source, running = null)
        packages.remove(ORIGIN)
        trusts.remove(ORIGIN)!!.remove()
        assertNull(packages.starts())
        // A new store accepts an older build again.
        source.serve(FakePackage(build = 1))
        packages.refresh(ORIGIN, source, running = null)
        assertEquals(FakePackage(build = 1).started, packages.starts())
    }

    /**
     * A removal does not wait out a slow download: the refresh under way is
     * given up, and the removal ends once it stopped, with nothing kept.
     */
    @Test
    fun removingAnInstanceGivesUpTheRefreshUnderWayAndKeepsNothing() = runTest {
        val packages = packages()
        source.serve(FakePackage(build = 1))
        source.downloadGate = CompletableDeferred()
        val refresh = async { runCatching { packages.refresh(ORIGIN, source, running = null) } }
        runCurrent()
        assertEquals("download", source.calls.last())
        val removal = async { packages.remove(ORIGIN) }
        runCurrent()
        assertTrue(removal.isCompleted, "the removal waited for the download")
        assertIs<CancellationException>(refresh.await().exceptionOrNull())
        assertFalse(cacheDirectory(ORIGIN).exists())
    }

    @Test
    fun aPackageLargerThanTheHostTakesIsRefusedBeforeItDownloads() = runTest {
        val packages = packages()
        source.served = FakePackage(build = 1).info.copy(size = PlatformUiPackages.MAX_SIZE + 1) to FakePackage(build = 1).bytes
        assertEquals(PlatformUiRefresh.Current, packages.refresh(ORIGIN, source, running = null))
        assertFalse("download" in source.calls)
        assertNull(packages.starts())
        // The download is asked to read no more than the host takes.
        source.serve(FakePackage(build = 2))
        packages.refresh(ORIGIN, source, running = null)
        assertEquals(PlatformUiPackages.MAX_SIZE, source.downloadLimit)
    }

    @Test
    fun aRunningPackageThatCannotBeCheckedAnyMoreCountsAsRevoked() = runTest {
        val packages = packages()
        source.serve(FakePackage(build = 1))
        packages.refresh(ORIGIN, source, running = null)
        val running = packages.running()
        // Its files were deleted while it ran.
        cacheDirectory(ORIGIN).deleteRecursively()
        assertEquals(PlatformUiRefresh.Revoked, packages.refresh(ORIGIN, source, running))
    }

    @Test
    fun aRunningPackageTheStoreCouldNotCheckStopsButIsNotRefused() = runTest {
        val packages = packages()
        source.serve(FakePackage(build = 1))
        packages.refresh(ORIGIN, source, running = null)
        val running = packages.running()
        trusts.clear()
        storesFail = true
        assertEquals(PlatformUiRefresh.Revoked, packages.refresh(ORIGIN, source, running))
        // Once the store reads again, the same package is taken again: it was not refused.
        trusts.clear()
        storesFail = false
        assertEquals(PlatformUiRefresh.Staged, packages.refresh(ORIGIN, source, running = null))
        assertEquals(FakePackage(build = 1).started, packages.starts())
    }

    /**
     * A running package that only the check could not open (its throwaway
     * copy of the store failed, the store itself opens it) stops, and the
     * restart runs the built-in copy: starting it again would stop it again
     * at the restart's first check, and so on.
     */
    @Test
    fun aRunningPackageThatCannotBeCheckedDoesNotStartAgainUntilChecked() = runTest {
        val packages = packages()
        source.serve(FakePackage(build = 1))
        packages.refresh(ORIGIN, source, running = null)
        val running = packages.running()
        probesFail = true
        assertEquals(PlatformUiRefresh.Revoked, packages.refresh(ORIGIN, source, running))
        assertNull(packages.starts())
        // Checked again, it runs from the next start: it was not refused.
        probesFail = false
        assertEquals(PlatformUiRefresh.Staged, packages.refresh(ORIGIN, source, running = null))
        assertEquals(FakePackage(build = 1).started, packages.starts())
    }

    /**
     * A refresh given up just as the store accepts a newer build (the engine
     * stopped) still makes it the cached package and closes what it opened:
     * the store refuses the older build from then on, so a cache left naming
     * it would start the built-in copy.
     */
    @Test
    fun aRefreshGivenUpAsTheStoreAcceptsABuildStillCachesIt() = runTest {
        val packages = packages(io = StandardTestDispatcher(testScheduler, "io"))
        source.serve(FakePackage(build = 1))
        packages.refresh(ORIGIN, source, running = null)
        val running = packages.running()
        source.serve(FakePackage(build = 2))
        val refresh = async { packages.refresh(ORIGIN, source, running) }
        onOpen = { directory -> if (directory == trustStore(ORIGIN)) refresh.cancel() }
        runCurrent()
        onOpen = null
        assertTrue(refresh.isCancelled)
        // Only the running package is open.
        assertEquals(1, handles.count { !it.closed }, "${handles.map { it.closed }}")
        assertEquals(FakePackage(build = 2).started, packages.starts())
    }

    /**
     * An instance removed while a refresh it gave up still accepts a build
     * (which is not given up half way) loses its files only once that ended:
     * nothing is written back after the removal.
     */
    @Test
    fun anInstanceRemovedWhileAGivenUpRefreshAcceptsABuildKeepsNoFile() = runTest {
        val packages = packages(io = StandardTestDispatcher(testScheduler, "io"))
        source.serve(FakePackage(build = 1))
        val refresh = async { packages.refresh(ORIGIN, source, running = null) }
        var removing: Job? = null
        onOpen = { directory ->
            if (directory == trustStore(ORIGIN)) {
                refresh.cancel()
                removing = launch { packages.remove(ORIGIN) }
            }
        }
        runCurrent()
        onOpen = null
        advanceUntilIdle()
        assertTrue(removing!!.isCompleted)
        assertFalse(cacheDirectory(ORIGIN).exists(), "${cacheDirectory(ORIGIN).list()?.toList()}")
    }

    /**
     * A cached package damaged on disk is not refused (the instance's
     * package is fine): it is not run, and the next check downloads it again.
     */
    @Test
    fun aPackageDamagedOnDiskIsDownloadedAgainNotRefused() = runTest {
        val packages = packages()
        source.serve(FakePackage(build = 1))
        packages.refresh(ORIGIN, source, running = null)
        val file = File(cacheDirectory(ORIGIN), "${FakePackage(build = 1).info.sha256}.nshpkg")
        file.writeBytes("XXXX".toByteArray() + file.readBytes().drop(4))
        assertNull(packages.starts())
        assertEquals(PlatformUiRefresh.Staged, packages.refresh(ORIGIN, source, running = null))
        assertEquals(FakePackage(build = 1).started, packages.starts())
    }

    /** A refresh that makes a package current while a start prunes the cache keeps it: prune reads the cached package per file. */
    @Test
    fun aPackageMadeCurrentWhileTheCacheIsPrunedIsKept() = runTest {
        source.serve(FakePackage(build = 1))
        packages().refresh(ORIGIN, source, running = null)
        val newer = FakePackage(build = 2)
        val kept = File(cacheDirectory(ORIGIN), "${newer.info.sha256}.nshpkg")
        // The refresh writes the package and names it, and leaves staging,
        // after the prune began and before it lists the files.
        val racing =
            packages(
                directory = { origin ->
                    object : File(cacheDirectory(origin).path) {
                        override fun listFiles(): Array<File>? {
                            kept.writeBytes(newer.bytes)
                            File(this, "current.json").writeText(Json.stringify(newer.info.toMap()))
                            return super.listFiles()
                        }
                    }
                }
            )
        racing.prune(ORIGIN)
        assertTrue(kept.exists())
    }

    @Test
    fun aPackageWhoseFileWasDeletedIsDownloadedAgain() = runTest {
        val packages = packages()
        source.serve(FakePackage(build = 1))
        packages.refresh(ORIGIN, source, running = null)
        // The file is gone and its description stayed.
        assertTrue(File(cacheDirectory(ORIGIN), "${FakePackage(build = 1).info.sha256}.nshpkg").delete())
        assertEquals(PlatformUiRefresh.Staged, packages.refresh(ORIGIN, source, running = null))
        assertEquals(FakePackage(build = 1).started, packages.starts())
    }

    @Test
    fun aPackageTheStoreCouldNotReadIsKeptNotRefused() = runTest {
        val packages = packages()
        source.serve(FakePackage(build = 1))
        packages.refresh(ORIGIN, source, running = null)
        trusts.clear()
        storesFail = true
        assertNull(packages.starts())
        trusts.clear()
        storesFail = false
        assertEquals(FakePackage(build = 1).started, packages.starts())
    }

    @Test
    fun aStartWhileAPackageDownloadsLeavesTheDownloadAlone() = runTest {
        val packages = packages()
        source.serve(FakePackage(build = 1))
        // A start prunes the cache while the download is being checked.
        onOpen = { packages.prune(ORIGIN) }
        assertEquals(PlatformUiRefresh.Staged, packages.refresh(ORIGIN, source, running = null))
    }

    @Test
    fun aRootTheInstanceDroppedOpensNothingAnyMore() = runTest {
        val packages = packages()
        source.serve(FakePackage(build = 1))
        packages.refresh(ORIGIN, source, running = null)
        assertEquals(FakePackage(build = 1).started, packages.starts())
        // The instance replaced its root: what it signed under the old one
        // opens no more, without a restart of the app.
        trusts.getValue(ORIGIN).apply(RuntimeTrust(initialized = true, roots = listOf("root2"), revocations = null, revocationSequence = 0))
        assertNull(packages.starts())
    }

    /**
     * A revocation list the store took is enforced on the package that runs
     * even when keeping it failed afterwards (recording its sequence, say):
     * the failure is reported, but only after the package was stopped.
     */
    @Test
    fun aRevocationTheStoreTookStopsThePackageEvenIfRecordingItFailed() = runTest {
        val packages = packages()
        source.serve(FakePackage(build = 1, key = "k1"))
        packages.refresh(ORIGIN, source, running = null)
        val running = packages.running()
        // The sequence cannot be recorded: its partial file's place is taken.
        assertTrue(File(trustStore(ORIGIN), "revocations-sequence.partial").mkdirs())
        source.revoke("k1")
        assertEquals(PlatformUiRefresh.Revoked, packages.refresh(ORIGIN, source, running))
    }

    /**
     * A revocation list the store took but could not save stops the package
     * that runs: the check of it, made in a copy of what the store saved,
     * is given the instance's list too.
     */
    @Test
    fun aRevocationTheStoreCouldNotSaveStopsThePackage() = runTest {
        val packages = packages()
        source.serve(FakePackage(build = 1, key = "k1"))
        packages.refresh(ORIGIN, source, running = null)
        val running = packages.running()
        val saved = File(trustStore(ORIGIN), "nsh-trust.json")
        assertTrue(saved.setWritable(false))
        try {
            source.revoke("k1")
            assertEquals(PlatformUiRefresh.Revoked, packages.refresh(ORIGIN, source, running))
        } finally {
            saved.setWritable(true)
        }
    }

    /**
     * A root the instance dropped is not trusted again when keeping the new
     * roots failed: the package it signed stops, and no start runs it.
     */
    @Test
    fun aDroppedRootStaysDroppedWhenKeepingTheNewRootsFailed() = runTest {
        val packages = packages()
        source.roots = listOf("old")
        source.serve(FakePackage(build = 1, root = "old"))
        packages.refresh(ORIGIN, source, running = null)
        val running = packages.running()
        // The roots cannot be kept: their partial file's place is taken.
        assertTrue(File(trustStore(ORIGIN), "roots.json.partial").mkdirs())
        source.roots = listOf("new")
        assertEquals(PlatformUiRefresh.Revoked, packages.refresh(ORIGIN, source, running))
        assertNull(packages.starts())
    }

    /** A start given up while the store opens the cached package (a newer start began) leaves it closed. */
    @Test
    fun aStartGivenUpWhileItOpensThePackageLeavesItClosed() = runTest {
        val packages = packages(io = StandardTestDispatcher(testScheduler, "io"))
        source.serve(FakePackage(build = 1))
        packages.refresh(ORIGIN, source, running = null)
        val start = async { packages.choose(ORIGIN) }
        onOpen = { directory -> if (directory == trustStore(ORIGIN)) start.cancel() }
        runCurrent()
        onOpen = null
        assertTrue(start.isCancelled)
        assertTrue(handles.all { it.closed }, "${handles.map { it.closed }}")
    }

    /** Every package a check opened is closed; only what a start runs stays open, for its engine. */
    @Test
    fun aRefreshLeavesNoPackageOpen() = runTest {
        val packages = packages()
        source.serve(FakePackage(build = 1))
        packages.refresh(ORIGIN, source, running = null)
        val running = packages.running()
        source.serve(FakePackage(build = 2))
        packages.refresh(ORIGIN, source, running)
        assertEquals(1, handles.count { !it.closed }, "${handles.map { it.closed }}")
    }

    @Test
    fun onlyTheInstancesOwnAnswersAreDefinite() {
        assertTrue(PlatformUiPackages.isDefinite(UNAVAILABLE))
        assertTrue(PlatformUiPackages.isDefinite(PlatformException("unimplemented", message = "older")))
        // An instance older than the procedure answers 404, which the client reads as not_found.
        assertTrue(PlatformUiPackages.isDefinite(notFound("""{"code":"not_found","message":"Resource not found."}""")))
        // A 404 without the platform's code is somebody else's, a reverse proxy's.
        assertFalse(PlatformUiPackages.isDefinite(notFound("Not Found")))
        assertFalse(PlatformUiPackages.isDefinite(PlatformException("aborted", "PLATFORM_UI_CHANGED", "changed")))
        assertFalse(PlatformUiPackages.isDefinite(PlatformException("unavailable", message = "busy")))
    }

    /** A failure, whatever it was. */
    private suspend fun assertFails(block: suspend () -> Unit): Throwable {
        try {
            block()
        } catch (error: Throwable) {
            return error
        }
        fail("a failure was not reported")
    }

    companion object {
        const val ORIGIN = "https://hatch.example.com"
        const val GRANT = """{"host":["hatch.host.hello"]}"""
        val UNAVAILABLE = PlatformException("failed_precondition", "PLATFORM_UI_UNAVAILABLE", "none")

        /** What the client makes of a 404 to the procedure, with [body]. */
        fun notFound(body: String): PlatformException {
            val transport =
                object : HttpTransport {
                    override fun send(request: HttpRequest) = HttpResponse(404, body = body.toByteArray())

                    override fun lines(request: HttpRequest, deadlineMillis: Long, line: (String) -> Boolean) = error("not streamed")
                }
            return assertFailsWith<PlatformException> {
                dev.hatch.app.core.PlatformClient(ORIGIN, { "token" }, transport).describePlatformUi()
            }
        }
    }
}

/**
 * A package as the fake store reads it: the NSH package layout (`NSHP`,
 * format 1, the header's length, the header, a 64-byte signature), with the
 * identity the signature would cover in the header.
 */
data class FakePackage(
    val build: Int,
    val key: String = "k1",
    val root: String = "root",
    val capabilities: String? = PlatformUiPackagesTest.GRANT,
    val hostApi: Int = 1,
    val id: String = PlatformUiPackageInfo.NSH_APP_ID,
) {
    val version: String
        get() = "0.1.0+hostapi.$hostApi.5.0123456789ab"

    /** How a start that ran it reports it. */
    val started: String
        get() = "$version#$build"

    val bytes: ByteArray
        get() {
            var header = """{"id":"$id","version":"$version","build":$build,"key":"$key","root":"$root""""
            if (capabilities != null) header += ""","capabilities":$capabilities"""
            header += "}"
            val text = header.toByteArray()
            val length = ByteBuffer.allocate(4).order(ByteOrder.LITTLE_ENDIAN).putInt(text.size).array()
            return "NSHP".toByteArray() + byteArrayOf(2, 0, 0, 0) + length + text + ByteArray(64)
        }

    val served: Pair<PlatformUiPackageInfo, ByteArray>
        get() = info to bytes

    val info: PlatformUiPackageInfo
        get() {
            // The bytes' SHA-256, as the instance describes them.
            val digest = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
            return PlatformUiPackageInfo(
                nshAppId = PlatformUiPackageInfo.NSH_APP_ID,
                version = version,
                build = build,
                hostApiMajor = hostApi,
                hostApiMinor = 5,
                nshVersion = "0.11.0",
                sha256 = digest,
                size = bytes.size,
                keyId = key,
            )
        }
}

/** A package the fake store opened: what an engine would run. */
class FakeHandle(val key: String) : AutoCloseable {
    var closed = false

    override fun close() {
        closed = true
    }
}

/**
 * NSH's trust store as far as the host relies on it (as NSH 0.11.0 behaves
 * on Android): roots it is given (kept until it closes), a revocation list
 * (newer only) and the builds it accepted, kept in `nsh-trust.json`; opening
 * a package records its build. A refusal is a [PackageRefusedException]; a
 * file it cannot read throws as it is.
 */
class FakeStore(private val directory: File, private val handles: MutableList<FakeHandle>) : PackageStore {
    private val roots = mutableSetOf<String>()
    var onOpen: ((File) -> Unit)? = null
    var fails = false
    private var revocations: Map<*, *>? = null
    private val builds = mutableMapOf<String, Long>()

    init {
        val state = File(directory, "nsh-trust.json").takeIf { it.exists() }?.let { Json.parse(it.readText()) as? Map<*, *> }
        revocations = state?.get("revocations") as? Map<*, *>
        (state?.get("builds") as? Map<*, *>)?.forEach { (id, build) -> builds[id as String] = (build as Number).toLong() }
    }

    override fun addRoot(publicKey: String): Boolean = roots.add(publicKey) || true

    override fun updateRevocations(json: String): Boolean {
        val list = Json.parse(json) as Map<*, *>
        val have = (revocations?.get("sequence") as? Number)?.toInt() ?: 0
        if (((list["sequence"] as? Number)?.toInt() ?: 0) <= have) return false
        revocations = list
        save()
        return true
    }

    override fun openPackage(file: File): OpenedPackage {
        onOpen?.invoke(directory)
        if (fails) throw IOException("could not read the store")
        val bytes = file.readBytes()
        if (bytes.size <= 76 || String(bytes, 0, 4) != "NSHP") throw PackageRefusedException("not a package")
        val header = Json.parse(String(bytes, 12, bytes.size - 76)) as Map<*, *>
        if (header["root"] !in roots) throw PackageRefusedException("not trusted")
        val id = header["id"] as String
        val build = (header["build"] as Number).toLong()
        val key = header["key"] as String
        if (key in ((revocations?.get("keys") as? List<*>) ?: emptyList<Any>())) throw PackageRefusedException("revoked")
        builds[id]?.let { accepted -> if (build < accepted) throw PackageRefusedException("build $build is older than build $accepted") }
        builds[id] = maxOf(builds[id] ?: 0, build)
        save()
        val handle = FakeHandle(key).also { handles += it }
        return OpenedPackage(id, header["version"] as String, build, handle)
    }

    private fun save() {
        directory.mkdirs()
        File(directory, "nsh-trust.json").writeText(Json.stringify(mapOf("revocations" to revocations, "builds" to builds)))
    }
}

/** The instance: the package it serves and its trust material. */
class FakeSource : PlatformUiSource {
    var served: Pair<PlatformUiPackageInfo, ByteArray>? = null
    private val revokedKeys = mutableListOf<String>()
    private var sequence = 0
    var describeError: Exception? = null
    var trustError: Exception? = null
    var downloadError: Exception? = null

    /** Holds the download until the test completes it. */
    var downloadGate: CompletableDeferred<Unit>? = null
    var offline = false
    var hangs = false
    val calls = mutableListOf<String>()

    /** The root keys the instance trusts. */
    var roots = listOf("root")

    /** The largest package the last download was asked to read. */
    var downloadLimit: Int? = null

    fun serve(pkg: FakePackage) {
        served = pkg.served
    }

    fun revoke(key: String) {
        revokedKeys += key
        sequence += 1
    }

    private suspend fun reach() {
        if (offline) throw IOException("offline")
        if (hangs) delay(10_000)
    }

    override suspend fun describe(): PlatformUiPackageInfo {
        calls += "describe"
        reach()
        describeError?.let { throw it }
        return served?.first ?: throw PlatformUiPackagesTest.UNAVAILABLE
    }

    override suspend fun download(maxSize: Int): Pair<PlatformUiPackageInfo, ByteArray> {
        calls += "download"
        downloadLimit = maxSize
        reach()
        downloadGate?.await()
        downloadError?.let { throw it }
        return served!!
    }

    override suspend fun runtimeTrust(): RuntimeTrust {
        calls += "trust"
        reach()
        trustError?.let { throw it }
        val list = if (sequence == 0) null else Json.stringify(mapOf("sequence" to sequence, "keys" to revokedKeys))
        return RuntimeTrust(initialized = true, roots = roots, revocations = list, revocationSequence = sequence)
    }
}
