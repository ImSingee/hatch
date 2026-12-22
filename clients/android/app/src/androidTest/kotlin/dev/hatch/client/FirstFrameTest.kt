package dev.hatch.client

import androidx.test.ext.junit.runners.AndroidJUnit4
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Where the platform UI's pages (`@hatch/ui`'s `NavStack` and `Page`) are from
 * their first layout on: Android gives a page its insets only after the engine
 * has laid it out, and NSH's headless tests never do. The fixture is
 * `packages/hatch-platform-ui/app/dev/first-frame.tsx`.
 */
@RunWith(AndroidJUnit4::class)
class FirstFrameTest {
    /**
     * A page that does not know the status bar's height yet is drawn under
     * it, and moves once it does: its content changes its height. The same
     * when a strip over the status bar comes, and when it goes.
     */
    @Test
    fun pagesKeepTheirPlaceFromTheFirstLayout() {
        val heights = ConcurrentHashMap<String, CopyOnWriteArrayList<Int>>()
        val done = CountDownLatch(1)
        var top = 0.0
        runFixture("first-frame", """{"host":["test.layout","test.done"]}""", done) { view ->
            view.handle("test.layout") { data, _ ->
                val layout = data as Map<*, *>
                heights
                    .getOrPut(layout["page"].toString()) { CopyOnWriteArrayList() }
                    .add((layout["height"] as Number).toInt())
            }
            view.handle("test.done") { data, _ ->
                top = ((data as Map<*, *>)["top"] as Number).toDouble()
                done.countDown()
            }
        }
        // Without a status bar there is nothing to be under.
        assertTrue(top > 0, "the screen has a status bar")
        for (page in listOf("first", "pushed", "strip", "gone")) {
            assertEquals(1, heights[page].orEmpty().toSet().size, "$page: ${heights[page]}")
        }
    }
}
