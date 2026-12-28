package dev.hatch.app.core

import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull

/**
 * Opening an App's package from the cache: a cached package the trust store
 * refuses (its release key was revoked, say) is replaced by the live one right
 * away, once, instead of failing this open.
 */
class PackageLoadTest {
    private class Unreachable : Exception()

    private val cached = File("/cache/4.nshpkg")
    private val live = File("/cache/download.nshpkg")
    private var downloads = 0
    private val opened = mutableListOf<String>()
    private val discarded = mutableListOf<String>()

    private fun load(
        cached: File?,
        refusing: Set<String>,
        failing: Set<String> = emptySet(),
    ): PackageLoad.Opened<String, String> =
        PackageLoad.open(
            cached = cached,
            download = {
                downloads++
                live to "deployment-live"
            },
            open = { file ->
                opened += file.name
                if (file.name in failing) throw Unreachable()
                if (file.name in refusing) throw PackageRefusedException("revoked")
                file.name
            },
            discard = { discarded += it.name },
        )

    @Test
    fun aRefusedCachedPackageIsReplacedByTheLiveOneOnce() {
        val result = load(cached, setOf("4.nshpkg"))
        assertEquals("download.nshpkg", result.pkg)
        assertEquals("deployment-live", result.downloaded)
        assertEquals(1, downloads)
        assertEquals(listOf("4.nshpkg", "download.nshpkg"), opened)
        assertEquals(listOf("4.nshpkg"), discarded)
    }

    @Test
    fun failsWhenTheLivePackageIsRefusedToo() {
        assertFailsWith<PackageRefusedException> { load(cached, setOf("4.nshpkg", "download.nshpkg")) }
        assertEquals(1, downloads)
        assertEquals(listOf("4.nshpkg", "download.nshpkg"), discarded)
    }

    @Test
    fun aFreshDownloadThatIsRefusedIsNotFetchedAgain() {
        assertFailsWith<PackageRefusedException> { load(null, setOf("download.nshpkg")) }
        assertEquals(1, downloads)
        assertEquals(listOf("download.nshpkg"), discarded)
    }

    @Test
    fun anotherFailureKeepsTheCachedPackage() {
        assertFailsWith<Unreachable> { load(cached, emptySet(), failing = setOf("4.nshpkg")) }
        assertEquals(0, downloads)
        assertEquals(emptyList(), discarded)
    }

    @Test
    fun aCachedPackageTheStoreTakesNeedsNoDownload() {
        val result = load(cached, emptySet())
        assertEquals("4.nshpkg", result.pkg)
        assertNull(result.downloaded)
        assertEquals(0, downloads)
        assertEquals(emptyList(), discarded)
    }
}
