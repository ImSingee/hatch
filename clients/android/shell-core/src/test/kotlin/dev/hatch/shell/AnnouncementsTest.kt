package dev.hatch.shell

import com.google.crypto.tink.subtle.Ed25519Sign
import dev.hatch.app.core.HttpResponse
import dev.hatch.app.core.Json
import dev.hatch.app.core.ResponseTooLargeException
import java.util.Base64
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest

/**
 * The central server's answers, checked with the vectors every client
 * shares (`packages/hatch-platform-ui/announcement-vectors.json`).
 */
class AnnouncementsTest {
    private val vectors = Json.parse(Repo.file("packages/hatch-platform-ui/announcement-vectors.json").readText()) as Map<*, *>
    private val keys = (vectors["keys"] as List<*>).map { it as Map<*, *> }
    private val publicKeys = keys.map { it["public_key"] as String }
    private val server = assertNotNull(CentralServer.of("https://central.example", publicKeys, allowLoopbackHttp = false))

    private fun rows(name: String) = (vectors[name] as List<*>).map { it as Map<*, *> }

    /** A JSON value with every whole number a Long, so numbers compare. */
    private fun plain(value: Any?): Any? =
        when (value) {
            is Map<*, *> -> value.mapValues { plain(it.value) }
            is List<*> -> value.map(::plain)
            is Number -> value.toLong()
            else -> value
        }

    @Test
    fun readsEveryAnswerAsTheVectorsSay() {
        assertEquals(keys.map { it["id"] as String }.toSet(), server.keys.keys)
        val cases = rows("cases")
        assertTrue(cases.size > 60)
        for (case in cases) {
            val name = case["name"] as String
            var body = (case["body"] as String).toByteArray()
            (case["pad_to"] as? Number)?.let { body += ByteArray(it.toInt() - body.size) { 0x20 } }
            val now = (case["now"] as Number).toLong()
            var refused: String? = null
            val read =
                try {
                    AnnouncementPayload.read(body, vectors["client"] as String, server, now, (case["newest"] as? Number)?.toLong())
                } catch (refusal: AnnouncementPayload.Refusal) {
                    refused = refusal.reason.wire
                    null
                }
            assertEquals(case["refused"] as String?, refused, name)
            val accepted = case["accepted"] as? Map<*, *> ?: continue
            assertEquals(
                plain(accepted),
                plain(
                    mapOf(
                        "issued_at" to read!!.issuedAt,
                        "poll_after_s" to read.pollAfter,
                        "shown" to read.shown(now).map { it.entry },
                    )
                ),
                name,
            )
        }
    }

    @Test
    fun actionsOpenWebPagesOnly() {
        for (link in rows("links")) {
            val url = link["url"] as String
            assertEquals(link["opens"], Announcement.isWebLink(url), url.take(60))
        }
    }

    @Test
    fun tellsTheServerOnlyWhatTheProtocolNames() {
        for (request in rows("requests")) {
            fun text(name: String) = request[name] as String
            val server = assertNotNull(CentralServer.of(text("server") + "/", publicKeys, allowLoopbackHttp = false))
            val client = AnnouncementClient(text("client"), text("version"), text("build"), text("channel"), text("os_version"))
            assertEquals(text("url"), server.announcementsAddress(client))
        }
    }

    @Test
    fun aBuildWithoutAServerOrAKeyAsksNobody() {
        fun usable(url: String, keys: List<String> = publicKeys, loopback: Boolean = false) =
            CentralServer.of(url, keys, loopback) != null
        assertTrue(usable("https://central.example"))
        assertFalse(usable(""))
        assertFalse(usable("https://central.example", emptyList()))
        assertFalse(usable("https://central.example", listOf("AAAA")))
        assertFalse(usable("http://central.example", loopback = true))
        assertFalse(usable("http://127.0.0.1:4000"))
        assertTrue(usable("http://127.0.0.1:4000", loopback = true))
        assertFalse(usable("https://user@central.example"))
        assertFalse(usable("https://central.example?a=b"))
    }
}

/** When the app asks, what it keeps and what the engine hears. */
class AnnouncementFeedTest {
    private val start = 1_797_897_600_000L
    private val key = Ed25519Sign.KeyPair.newKeyPair()
    private val store =
        object : AnnouncementStore {
            var data: String? = null

            override fun load() = data

            override fun save(data: String) {
                this.data = data
            }
        }

    /** What the clock says beyond the time the test let pass. */
    private var set = 0L

    private fun TestScope.now(): Long = start + set + testScheduler.currentTime

    private fun entry(id: String, starts: Long = 0, ends: Long = 100_000_000_000_000) =
        mapOf(
            "id" to id,
            "severity" to "critical",
            "title" to mapOf("en" to id),
            "body" to mapOf("en" to "Text"),
            "starts_at" to starts,
            "ends_at" to ends,
        )

    private fun answer(vararg entries: Map<String, Any?>, issued: Long = start, expires: Long = start + 30 * 86_400_000L): HttpResponse {
        val payload =
            Json.stringify(
                    mapOf(
                        "v" to 1,
                        "client" to "android",
                        "issued_at" to issued,
                        "expires_at" to expires,
                        "poll_after_s" to 3600,
                        "announcements" to entries.toList(),
                    )
                )
                .toByteArray()
        val signature = Ed25519Sign(key.privateKey).sign("hatch.announcements.v1\n".toByteArray() + payload)
        val base64 = Base64.getEncoder()
        val body =
            mapOf(
                "payload" to base64.encodeToString(payload),
                "signatures" to
                    listOf(mapOf("key" to CentralServer.keyId(key.publicKey), "sig" to base64.encodeToString(signature))),
            )
        return HttpResponse(200, mapOf("etag" to "\"1\""), Json.stringify(body).toByteArray())
    }

    private fun TestScope.feed(http: Http, version: String = "0.1.0", server: String = "https://central.example") =
        AnnouncementFeed(
            CentralServer.of(server, listOf(Base64.getEncoder().encodeToString(key.publicKey)), allowLoopbackHttp = false)!!,
            AnnouncementClient("android", version, "4", "stable", "15"),
            http,
            store,
            this,
            object : HostClock {
                override fun now(): Long = this@feed.now()

                override suspend fun sleep(millis: Long) = delay(millis)
            },
        )

    private fun ids(payload: Map<String, Any?>?): List<Any?>? =
        (payload?.get("announcements") as? List<*>)?.map { (it as Map<*, *>)["id"] }

    /** Lets [millis] pass, with everything due by then done. */
    private fun TestScope.pass(millis: Long) {
        advanceTimeBy(millis)
        runCurrent()
    }

    @Test
    fun asksWithNothingButTheAddressAndTellsTheEngineThatListens() = runTest {
        val first = answer(entry("a"))
        val http = FakeHttp { first }
        val feed = feed(http)
        val heard = mutableListOf<List<Any?>?>()
        feed.onChange = { heard.add(ids(it)) }
        // Not before the app is in the foreground.
        pass(1000)
        assertEquals(0, http.requests.size)
        feed.setActive(true)
        pass(0)
        val request = http.requests.single()
        assertEquals("GET", request.method)
        assertEquals(
            "https://central.example/v1/announcements?client=android&version=0.1.0&build=4&channel=stable&os_version=15",
            request.url,
        )
        assertEquals(mapOf("Accept" to "application/json", "Accept-Language" to "*", "User-Agent" to "Hatch"), request.headers)
        assertEquals(262_144, request.maxBodyBytes)
        assertEquals(15_000, request.timeoutMillis)
        // An engine whose UI predates announcements hears nothing.
        assertEquals(0, heard.size)
        assertNull(feed.hello(8))
        feed.engineStopped()
        assertEquals<Any?>(listOf("a"), ids(feed.hello(9)))
        feed.setActive(false)
    }

    @Test
    fun aWithdrawalAndARefusalAndANotModified() = runTest {
        val http = FakeHttp { answer(entry("a")) }
        val feed = feed(http)
        val heard = mutableListOf<List<Any?>?>()
        val failures = mutableListOf<String>()
        feed.onChange = { heard.add(ids(it)) }
        feed.onFailure = { failures.add(it) }
        assertEquals<Any?>(emptyList<Any?>(), ids(feed.hello(9)))
        feed.setActive(true)
        pass(0)
        assertEquals<Any?>(listOf(listOf("a")), heard)

        http.answer = { HttpResponse(304, emptyMap(), ByteArray(0)) }
        pass(3_600_000)
        assertEquals(2, http.requests.size)
        assertEquals("\"1\"", http.requests[1].headers["If-None-Match"])
        // Neither a page in its place, an endless one nor an old answer withdraws it.
        http.answer = { HttpResponse(200, emptyMap(), "[]".toByteArray()) }
        pass(3_600_000)
        http.answer = { throw ResponseTooLargeException(ByteArray(0)) }
        pass(60_000)
        val old = answer(issued = start - 86_400_000)
        http.answer = { old }
        pass(120_000)
        // Nor does an error, whatever its body says.
        val error = HttpResponse(500, emptyMap(), answer(issued = now()).body)
        http.answer = { error }
        pass(240_000)
        assertEquals(6, http.requests.size)
        assertEquals(listOf("malformed", "too_large", "older", "java.io.IOException: HTTP 500"), failures)
        assertEquals<Any?>(listOf(listOf("a")), heard)

        val withdrawn = answer(issued = now())
        http.answer = { withdrawn }
        pass(480_000)
        assertEquals<Any?>(listOf(listOf("a"), emptyList<Any?>()), heard)
        feed.setActive(false)
    }

    @Test
    fun followsTheClockWithoutAsking() = runTest {
        val first = answer(entry("a", ends = start + 600_000), entry("b", starts = start + 300_000), expires = start + 1_200_000)
        val http = FakeHttp { first }
        val feed = feed(http)
        val heard = mutableListOf<List<Any?>?>()
        feed.onChange = { heard.add(ids(it)) }
        feed.hello(9)
        feed.setActive(true)
        pass(299_999)
        assertEquals<Any?>(listOf(listOf("a")), heard)
        pass(1)
        assertEquals<Any?>(listOf("a", "b"), heard.last())
        pass(300_000)
        assertEquals<Any?>(listOf("b"), heard.last())
        // The payload expires: nothing of it shows.
        pass(600_000)
        assertEquals<Any?>(emptyList<Any?>(), heard.last())
        assertEquals(4, heard.size)
        assertEquals(1, http.requests.size)
        // It asks for a whole one next: a 304 would bring nothing back.
        pass(2_400_000)
        assertEquals(2, http.requests.size)
        assertNull(http.requests[1].headers["If-None-Match"])
        feed.setActive(false)
    }

    @Test
    fun waitsLongerAfterEachFailureAndAsksOnlyInTheForeground() = runTest {
        val asked = mutableListOf<Long>()
        val feed =
            feed(
                FakeHttp {
                    asked.add((now() - start) / 60_000)
                    null
                }
            )
        feed.setActive(true)
        pass(15 * 3_600_000L)
        // 1, 2, 4 … minutes apart, then 6 hours.
        assertEquals(listOf<Long>(0, 1, 3, 7, 15, 31, 63, 127, 255, 511, 871), asked)
        feed.setActive(false)
        pass(86_400_000)
        assertEquals(11, asked.size)
        feed.setActive(true)
        pass(0)
        assertEquals(12, asked.size)
        feed.setActive(false)
    }

    @Test
    fun keepsTheAnswerForTheNextLaunchUntilTheAppIsUpdated() = runTest {
        val first = answer(entry("a"))
        feed(FakeHttp { first }).apply {
            setActive(true)
            pass(0)
            setActive(false)
        }

        // Offline, and before the poll is due: shown, nobody asked.
        val offline = FakeHttp { null }
        val again = feed(offline)
        again.setActive(true)
        pass(1000)
        assertEquals<Any?>(listOf("a"), ids(again.hello(9)))
        assertEquals(0, offline.requests.size)
        again.setActive(false)

        // Another server's record counts for nothing, not even its age.
        val old = answer(entry("old"), issued = start - 86_400_000)
        val kept = store.data
        val elsewhere = feed(FakeHttp { old }, server = "https://other.example")
        assertEquals<Any?>(emptyList<Any?>(), ids(elsewhere.hello(9)))
        elsewhere.setActive(true)
        pass(0)
        assertEquals<Any?>(listOf("old"), ids(elsewhere.hello(9)))
        elsewhere.setActive(false)
        store.data = kept

        // Updated: it asks at once and as if for the first time, but takes
        // nothing older than what it accepted before.
        val http = FakeHttp { old }
        val updated = feed(http, version = "0.2.0")
        assertEquals<Any?>(emptyList<Any?>(), ids(updated.hello(9)))
        updated.setActive(true)
        pass(0)
        assertNull(http.requests.single().headers["If-None-Match"])
        assertEquals<Any?>(emptyList<Any?>(), ids(updated.hello(9)))
        // It has nothing a 304 could stand for.
        http.answer = { HttpResponse(304, emptyMap(), ByteArray(0)) }
        pass(60_000)
        assertEquals(2, http.requests.size)
        val next = answer(entry("b"), issued = now())
        http.answer = { next }
        pass(120_000)
        assertEquals<Any?>(listOf("b"), ids(updated.hello(9)))
        updated.setActive(false)
    }

    @Test
    fun aKeptAnswerIsCheckedAgain() = runTest {
        val first = answer(entry("a"), expires = start + 60_000)
        feed(FakeHttp { first }).apply {
            setActive(true)
            pass(0)
            setActive(false)
        }
        set = 60_000
        val http = FakeHttp { null }
        val expired = feed(http)
        assertEquals<Any?>(emptyList<Any?>(), ids(expired.hello(9)))
        expired.setActive(true)
        pass(0)
        assertNull(http.requests.single().headers["If-None-Match"])
        expired.setActive(false)
    }
}
