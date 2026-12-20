package dev.hatch.shell

import dev.hatch.app.core.Json
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class InstanceOriginTest {
    /**
     * `packages/hatch-platform-ui/origin-vectors.json`, which the platform
     * UI's own `instanceOrigin` runs too: the host and the UI must agree on
     * which instance an address names.
     */
    @Test
    fun writesEveryVectorAsThePlatformUiDoes() {
        val json = Json.parse(Repo.file("packages/hatch-platform-ui/origin-vectors.json").readText()) as Map<*, *>
        val vectors = json["vectors"] as List<*>
        assertTrue(vectors.size > 50)
        for (vector in vectors) {
            val entry = vector as Map<*, *>
            val input = entry["input"] as String
            assertEquals(entry["origin"] as String?, InstanceOrigin.normalize(input), input)
        }
    }

    @Test
    fun readsTheSchemeHostAndPortOfAnOrigin() {
        assertEquals(InstanceOrigin.Parts("https", "hatch.example.test", 443), InstanceOrigin.parts("https://hatch.example.test"))
        assertEquals(InstanceOrigin.Parts("https", "hatch.example.test", 8443), InstanceOrigin.parts("https://hatch.example.test:8443"))
        assertEquals(InstanceOrigin.Parts("http", "[::1]", 3000), InstanceOrigin.parts("http://[::1]:3000"))
        assertEquals(InstanceOrigin.Parts("http", "127.0.0.1", 80), InstanceOrigin.parts("http://127.0.0.1"))
        // NSH drops a trailing dot from the hosts it checks.
        assertEquals(InstanceOrigin.Parts("https", "hatch.example.test", 443), InstanceOrigin.parts("https://hatch.example.test."))
        // Only an origin written as `normalize` writes it.
        assertNull(InstanceOrigin.parts("https://Hatch.example.test"))
        assertNull(InstanceOrigin.parts("https://hatch.example.test/"))
    }

    /** Per-instance storage is named by a collision-resistant key (not a 64-bit hash). */
    @Test
    fun keysAnInstanceBySha256OfItsOrigin() {
        assertEquals("93fb074e7b13b63568afcc41e2ed3c4bf3c8213528da1b0834baa3f2dce00389", InstanceKeys.of("https://a.test"))
    }
}
