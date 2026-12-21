package dev.hatch.shell

import dev.hatch.app.core.Json
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class HatchLinkTest {
    /**
     * `packages/hatch-platform-api/deep-link-vectors.json`, which the
     * grammar's own TypeScript runs too: the path this host sends with
     * `link.open` is the one the Web and the Mobile app would open, and the
     * platform UI has a screen for the paths it says.
     */
    @Test
    fun readsEveryVectorAsTheSharedGrammarDoes() {
        val json = Json.parse(Repo.file("packages/hatch-platform-api/deep-link-vectors.json").readText()) as Map<*, *>
        val vectors = json["vectors"] as List<*>
        assertTrue(vectors.size > 50)
        for (vector in vectors) {
            val entry = vector as Map<*, *>
            val input = entry["input"] as String
            val loopback = entry["allowLoopbackHttp"] as Boolean? ?: false
            val link = entry["link"] as Map<*, *>?
            val expected = link?.let { HatchLink(it["instance"] as String?, it["path"] as String) }
            assertEquals(expected, HatchLinks.parse(input, allowLoopbackHttp = loopback), input.take(80))
            if (link != null) assertEquals(link["screen"] as Boolean, HatchLinks.hasScreen(link["path"] as String), input.take(80))
        }
    }

    /**
     * The longest link, written without slashes, gives the longest path
     * `link.open` carries (`LINK_PATH_MAX`); one character more is no link.
     */
    @Test
    fun givesAtMostTheLongestPathLinkOpenCarries() {
        val longest = ("/docs" + "/abcdefgh".repeat(HatchLinks.MAX_PATH_LENGTH / 9)).padEnd(HatchLinks.MAX_PATH_LENGTH, 'x')
        assertEquals(HatchLink(null, longest), HatchLinks.parse("hatch:" + longest.drop(1)))
        assertNull(HatchLinks.parse("hatch:" + longest.drop(1) + "x"))
    }

    /**
     * A notification's address on the instance that sent it opens that page;
     * one elsewhere, with credentials or out of a link's grammar opens
     * nothing in the app.
     */
    @Test
    fun readsAnAddressOnlyOnTheInstanceItself() {
        val origin = "https://hatch.example"
        assertEquals(
            HatchLink(origin, "/agent/c1?x=1#top"),
            HatchLinks.instanceAddress("https://Hatch.Example:443/agent/c1?x=1#top", origin),
        )
        assertEquals(HatchLink(origin, "/"), HatchLinks.instanceAddress("https://hatch.example", origin))
        for (address in
            listOf(
                "https://other.example/agent",
                "http://hatch.example/agent",
                "https://u@hatch.example/agent",
                "https://hatch.example.evil/agent",
                "https://hatch.example/app/%2e%2e/api",
                "https://hatch.example/API/x",
                "https://hatch.example/a b",
                "hatch://agent",
            )) {
            assertNull(HatchLinks.instanceAddress(address, origin), address)
        }
    }
}
