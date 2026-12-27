package dev.hatch.app.core

import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** The shared cases (`mobile/native/fixtures/media`), which every client's core runs. */
class MediaTest {
    private fun fixture(name: String) = Json.parse(File("../../fixtures/media/$name.json").readText()) as Map<*, *>

    private fun Map<*, *>.cases(name: String): List<Map<*, *>> = (this[name] as List<*>).map { it as Map<*, *> }.also { assertTrue(it.size > 5, name) }

    private fun addresses(instance: Any? = null) = assertNotNull(MediaAddresses.of(instance as String? ?: "https://hatch.example", "podcasts"))

    private fun use(name: Any?) = MediaAddresses.Use.valueOf((name as String).uppercase())

    private fun name(request: MediaRequest?) = if (request == null) "refused" else if (request.token) "token" else "open"

    private fun double(value: Any?) = (value as Number).toDouble()

    @Test
    fun addressesAndWhereTheTokenGoes() {
        val fixture = fixture("addresses")
        for (case in fixture.cases("addresses")) {
            for (use in case["use"] as List<*>) {
                val request = addresses(case["instance"]).request(case["value"] as String, use(use))
                assertEquals(case["expected"], name(request), "${case["name"]} as $use")
            }
        }
        for (case in fixture.cases("redirects")) {
            val addresses = addresses(case["instance"])
            var request = addresses.request(case["start"] as String, use(case["use"]))
            for ((index, hop) in (case["hops"] as List<*>).withIndex()) {
                hop as Map<*, *>
                request = addresses.redirect(assertNotNull(request, "${case["name"]}"), hop["location"] as String)
                assertEquals(hop["expected"], name(request), "${case["name"]}, hop ${index + 1}")
            }
        }
    }

    /** The text that was checked is what goes out. */
    @Test
    fun whatIsRequested() {
        val addresses = addresses("https://hatch.example:8443")
        val own = assertNotNull(addresses.request("/episodes/My%20trip.m4a?a=%2F..", MediaAddresses.Use.PATH))
        assertEquals("https://hatch.example:8443/api/app/podcasts/hook/episodes/My%20trip.m4a?a=%2F..", own.url)
        assertEquals("https://hatch.example:8443/api/app/podcasts/hook/episodes/b.m4a", addresses.redirect(own, "./x/../b.m4a")?.url)
        assertEquals("https://hatch.example:8443/api/app/podcasts/hook/episodes/My%20trip.m4a?v=2", addresses.redirect(own, "?v=2")?.url)
        assertEquals("https://cdn.example/?v=2", addresses.redirect(own, "//CDN.example:443?v=2")?.url)
        assertEquals("https://[2001:db8::1]:444/a", addresses.request("https://[2001:DB8::1]:444/a", MediaAddresses.Use.URL)?.url)
        for (refused in listOf("https://cdn%2eexample/a", "https://cdn.example:x/a", "https://cdn.example:99999/a", "https://[::1/a")) {
            assertNull(addresses.request(refused, MediaAddresses.Use.URL), refused)
        }
        assertNull(MediaAddresses.of("https://hatch.example", "../notes"))
    }

    /** An App writes the path, and the host's main thread reads it. */
    @Test
    fun escapesNestedWithoutEnd() {
        fun nested(times: Int) = addresses().request("/%" + "25".repeat(times) + "61", MediaAddresses.Use.PATH)
        assertNotNull(nested(3))
        val started = System.nanoTime()
        assertNull(nested(100_000))
        assertTrue(System.nanoTime() - started < 2_000_000_000, "it is not read to its end")
    }

    @Test
    fun whatPlayTakes() {
        for (case in fixture("player").cases("read")) {
            val name = "${case["name"]}"
            var args = case["args"] as Map<*, *>
            case["copies"]?.let { copies ->
                val item = (args["items"] as List<*>)[0] as Map<*, *>
                args = args + ("items" to (1..(copies as Int)).map { item + ("id" to "$it") })
            }
            val expected = case["expected"]
            if (expected is String) {
                assertEquals(expected, assertFailsWith<PlatformException>(name) { MediaQueue.read(args, addresses()) }.code, name)
            } else {
                expected as Map<*, *>
                val queue = MediaQueue.read(args, addresses())
                assertEquals(listOf("index", "seconds", "rate").map { double(expected[it]) }, listOf(queue.index.toDouble(), queue.seconds, queue.rate), name)
            }
        }
    }

    @Test
    fun theQueuesMoves() {
        for (case in fixture("player").cases("moves")) {
            val name = "${case["name"]}"
            val playback = playback(case["before"] as Map<*, *>)
            when (case["do"]) {
                "pause" -> playback.pause()
                "resume" -> playback.resume()
                "next" -> playback.next()
                "previous" -> playback.previous()
                "seek" -> playback.seek(double(case["to"]))
                "setRate" -> playback.setRate(double(case["to"]))
                "itemEnded" -> playback.itemEnded()
                "itemFailed" -> playback.itemFailed(failure(case["error"]))
                else -> error("$name: an unknown move")
            }
            for ((key, value) in case["expected"] as Map<*, *>) assertEquals(plain(value), plain(playback.state.json[key]), "$name: $key")
        }
    }

    private fun plain(value: Any?) = (value as? Number)?.toDouble() ?: value

    private fun failure(wire: Any?) = Media.Failure.entries.first { it.wire == wire }

    /** A queue of three items of 1800 seconds, brought to [state] the way the player gets there. */
    private fun playback(state: Map<*, *>): MediaPlayback {
        val items = (0..2).map { mapOf("id" to "$it", "path" to "/$it.m4a", "title" to "$it", "seconds" to 1800) }
        val start = mapOf("id" to "${state["index"]}", "seconds" to state["seconds"])
        val playback = MediaPlayback(MediaQueue.read(mapOf("items" to items, "start" to start, "rate" to state["rate"]), addresses()))
        when (state["status"]) {
            "playing" -> playback.moves(true)
            "paused" -> playback.pause()
            "ended" -> playback.itemEnded()
            "failed" -> playback.itemFailed(failure(state["error"]))
        }
        assertEquals(state["status"], playback.status.wire)
        return playback
    }
}
