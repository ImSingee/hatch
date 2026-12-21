package dev.hatch.shell

import java.io.File
import java.nio.file.Files
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest

/**
 * What web widgets keep in WebView's one shared profile belongs to one
 * account at a time: another account's widgets never start on it, and an
 * account signed out of leaves none of it (its cookie among it) behind.
 */
class WidgetWebDataOwnerTest {
    private val root: File = Files.createTempDirectory("widget-web-data-").toFile()
    private val file = File(root, "widget-web-data.json")
    private var clears = 0
    private var clearWorks = true

    private fun owner() = WidgetWebDataOwner(file) { clears += 1; clearWorks }

    @AfterTest
    fun cleanUp() {
        root.deleteRecursively()
    }

    @Test
    fun anotherAccountsWidgetsStartOnlyOnceTheLastOnesDataIsGone() = runTest {
        // No record (a first launch, or one from before it was kept): whatever is there goes.
        assertTrue(owner().claim(A, "x"))
        assertEquals(1, clears)
        // The same account again (a restart, another launch): its data stays.
        assertTrue(owner().claim(A, "x"))
        assertEquals(1, clears)
        // Another account of the instance, or another instance.
        assertTrue(owner().claim(A, "y"))
        assertEquals(2, clears)
        assertTrue(owner().claim(B, "y"))
        assertEquals(3, clears)
    }

    @Test
    fun aClearThatFailsKeepsTheNextAccountsWidgetsFromStarting() = runTest {
        owner().claim(A, "x")
        clearWorks = false
        assertFalse(owner().claim(A, "y"))
        // Not even after a launch: the data is still the other account's.
        assertFalse(owner().claim(A, "y"))
        clearWorks = true
        assertTrue(owner().claim(A, "y"))
    }

    @Test
    fun anAccountSignedOutOfLeavesNoDataOnceTheSweepRan() = runTest {
        owner().claim(A, "x")
        clears = 0
        // Still signed in: kept.
        owner().sweep { origin -> if (origin == A) "x" else null }
        assertEquals(0, clears)
        // Signed out (offline, or the app stopped in the sign-out): cleared, until that works.
        clearWorks = false
        owner().sweep { null }
        assertEquals(1, clears)
        clearWorks = true
        owner().sweep { null }
        assertEquals(2, clears)
        owner().sweep { null }
        assertEquals(2, clears, "cleared already")
        // An account signs in again: nothing left to clear for it.
        assertTrue(owner().claim(A, "x"))
        assertEquals(2, clears)
    }

    @Test
    fun aRecordItCannotReadCountsAsAnotherAccounts() = runTest {
        file.writeText("not json")
        assertTrue(owner().claim(A, "x"))
        assertEquals(1, clears)
    }

    /**
     * A record that cannot be read may name an account signed out of since:
     * the sweep clears the profile then too, as it does for no record at all
     * (an app that stopped before its first claim saved one).
     */
    @Test
    fun theSweepClearsWhatARecordItCannotReadLeft() = runTest {
        for (record in listOf<String?>("not json", "{\"origin\":\"$A\"}", null)) {
            if (record == null) file.delete() else file.writeText(record)
            clears = 0
            owner().sweep { "x" }
            assertEquals(1, clears, "$record")
            // The profile is nobody's now: the next sweep and claim clear nothing.
            owner().sweep { "x" }
            assertTrue(owner().claim(A, "x"))
            assertEquals(1, clears, "$record")
        }
    }

    private companion object {
        const val A = "https://a.example.test"
        const val B = "https://b.example.test"
    }
}
