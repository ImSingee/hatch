package dev.hatch.shell

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest

class HeadlessPackagesTest {
    @Test
    fun aRevokedPackageEndsAndNeverStarts() = runTest {
        val packages = HeadlessPackages()
        val bad = RunningPackage("a1", 1, "s1")
        val good = RunningPackage("a2", 1, "s2")
        val ended = mutableListOf<String>()
        packages.add(bad) { ended += "bad" }
        packages.add(good) { ended += "good" }
        packages.add(bad) { ended += "released before" }()
        val before = packages.revocations
        assertFalse(packages.isRevoked(bad, before))

        packages.endRevoked { it == bad }
        assertEquals(listOf("bad"), ended)
        // One that opened before the revocation and has not started yet.
        assertTrue(packages.isRevoked(bad, before))
        assertFalse(packages.isRevoked(good, before))
        // Opened after it: the trust store has refused it already.
        assertFalse(packages.isRevoked(bad, packages.revocations))
    }
}
