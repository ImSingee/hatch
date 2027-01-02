package dev.hatch.client

import android.os.Build
import android.view.accessibility.AccessibilityNodeInfo
import androidx.annotation.RequiresApi
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.SdkSuppress
import androidx.test.platform.app.InstrumentationRegistry
import java.util.concurrent.CountDownLatch
import kotlin.concurrent.thread
import kotlin.test.assertEquals
import org.junit.Test
import org.junit.runner.RunWith

/**
 * What a screen reader finds in the platform UI's pages (`@hatch/ui`): NSH's
 * headless tests do not have the system's tree. The page is
 * `packages/hatch-platform-ui/app/dev/a11y-tree.tsx`, as in the iOS client's
 * `AccessibilityTreeTests`. Before Android 9 a node does not tell whether a
 * screen reader takes it as one.
 */
@RunWith(AndroidJUnit4::class)
@SdkSuppress(minSdkVersion = Build.VERSION_CODES.P)
@RequiresApi(Build.VERSION_CODES.P)
class AccessibilityTreeTest {
    /**
     * Every text and control of a page is in the tree, in order, in
     * containers that have names, and no scroll view repeats its page's.
     */
    @Test
    fun namedContainersKeepTheirContent() {
        val done = CountDownLatch(1)
        var tree = Tree()
        runFixture("a11y-tree", "{}", done) {
            thread {
                val automation = InstrumentationRegistry.getInstrumentation().uiAutomation
                // Until the toast, which comes last; the system may take a
                // while to give the first window.
                for (attempt in 0 until 80) {
                    tree = Tree().apply { automation.rootInActiveWindow?.let(::walk) }
                    if (tree.found == FOUND) break
                    Thread.sleep(250)
                }
                done.countDown()
            }
        }
        assertEquals(FOUND, tree.found)
        assertEquals(listOf("Period", "Soil", "Beds", "Harvest", "Notes", "Empty shed", "Bed saved. In the garden"), tree.names)
    }

    private class Tree {
        /** The texts and the controls' labels, in order. */
        val found = mutableListOf<String>()

        /** The labels of what has other nodes in it. */
        val names = mutableListOf<String>()

        fun walk(node: AccessibilityNodeInfo) {
            val label = node.contentDescription?.toString()
            val text = node.text?.toString()
            when {
                // A text in capitals has the words as written in its label.
                text != null -> found += label ?: text
                // A control, or a view told to be one: its label is all of it.
                label != null && (node.isClickable || node.isScreenReaderFocusable) -> {
                    found += label
                    return
                }
                label != null -> names += label
            }
            for (index in 0 until node.childCount) node.getChild(index)?.let(::walk)
        }
    }

    private companion object {
        val FOUND = listOf(
            "Garden", "Water in the morning", "Water now",
            "Day", "Week",
            "Soil", "Loam", "Sand",
            "Beds", "North bed", "South bed",
            "plan.pdf", "Remove plan.pdf",
            "Page 1 of 3", "Page 2 of 3", "Page 3 of 3",
            "Crop", "Weight", "Tomato", "12",
            "West bed",
            "Frost tonight",
            "Nothing here yet",
            "Bed saved", "In the garden", "Undo bed",
        )
    }
}
