package dev.hatch.shell

import dev.hatch.app.core.Json
import java.util.Base64
import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFails
import kotlin.test.assertNotNull

/** What is let in and out, by the cases every client has (`clients/phone-core/fixtures/device-http`). */
class DeviceHttpChecksTest {
    private fun fixture(name: String) = Json.parse(Repo.file("clients/phone-core/fixtures/device-http/$name.json").readText()) as Map<*, *>

    private fun bytes(body: Any?): ByteArray =
        when (body) {
            is String -> body.toByteArray()
            is Map<*, *> -> Base64.getDecoder().decode(body["base64"] as String)
            else -> ByteArray(0)
        }

    @Test
    fun itLetsInWhatEveryClientLetsInAndNothingElse() {
        val shared = fixture("requests")
        val ip = (shared["address"] as String).split('.').map { it.toInt() }
        val at = DeviceHttp.Address(DeviceHttpIp(ip[0], ip[1], ip[2], ip[3]), shared["port"] as Int)
        for (one in (shared["cases"] as List<*>).map { it as Map<*, *> }) {
            val pads = (one["repeat"] as? Map<*, *>)?.let { pad -> List(pad["times"] as Int) { "X-Pad-$it: " + "a".repeat(pad["length"] as Int) } }.orEmpty()
            val head = (one["head"] as List<*>) + pads
            val sent = (head.joinToString("\r\n") + "\r\n\r\n").toByteArray() + bytes(one["body"])
            val access = DeviceHttp.Access.entries.first { it.id == (one["access"] ?: "link") }
            val expected = one["expect"] as Map<*, *>
            // However it comes in: at once, or byte by byte.
            for (step in listOf(sent.size, 1)) {
                val name = "${one["name"]}, $step at once"
                val device = ServedApp(kept = """{"app1":{"key":"${shared["key"]}"}}""")
                device.answers = { DeviceHttp.Answer(200, emptyList(), "yes".toByteArray()) }
                device.start(DeviceHttp.Wish(access))
                val pipe = Pipe()
                device.server.serve(pipe, PlayedSockets.SENDER, at, DeviceHttpServer.Listening(emptyList(), at.port, emptyList()))
                for (start in sent.indices step step) {
                    if (pipe.answer != null) break
                    pipe.say(sent.copyOfRange(start, minOf(start + step, sent.size)))
                }
                val answer = assertNotNull(pipe.answer, name)
                assertEquals(expected["status"], answer.status, name)
                for ((header, value) in expected["headers"] as? Map<*, *> ?: emptyMap<Any, Any>()) assertEquals<Any?>(listOf(value), answer.headers[header], "$name: $header")
                for (request in device.requests) {
                    assertEquals(PlayedSockets.SENDER.toString(), request["from"], name)
                    assertEquals(access.id, request["access"], name)
                }
                assertEquals<Any?>(listOfNotNull(expected["heard"]), device.requests.map { it - "from" - "access" - "requestId" }, name)
            }
        }
    }

    @Test
    fun itLetsOutOfAnAnswerWhatEveryClientLetsOut() {
        for (one in (fixture("answers")["cases"] as List<*>).map { it as Map<*, *> }) {
            val name = one["name"] as String
            val expected = one["expect"] as Map<*, *>
            val answer = runCatching { DeviceHttp.answer(one["given"] as Map<*, *>) }
            assertEquals(expected["refused"] == true, answer.exceptionOrNull() is DeviceHttp.Invalid, name)
            if (expected["refused"] == true) continue
            val given = answer.getOrThrow()
            assertEquals(expected["status"], given.status, name)
            for ((header, values) in expected["headers"] as? Map<*, *> ?: emptyMap<Any, Any>()) {
                assertEquals(values, given.headers.filter { it.first == header }.map { it.second }, "$name: $header")
            }
            for (header in expected["without"] as? List<*> ?: emptyList<Any>()) assertEquals(emptyList<Pair<String, String>>(), given.headers.filter { it.first == header }, "$name: $header")
            assertContentEquals(Base64.getDecoder().decode(expected["body"] as String), given.body, name)
        }
        assertFails { DeviceHttp.answer(mapOf("status" to 200, "body" to "a".repeat(DeviceHttp.MAX_ANSWER + 1))) }
    }

    /** The status of what a sender wrote; null while more of it has to come. */
    private fun status(sent: ByteArray, step: Int = sent.size): Int? {
        val head = DeviceHttpHead()
        for (start in sent.indices step maxOf(step, 1)) {
            when (val read = head.read(sent.copyOfRange(start, minOf(start + step, sent.size)))) {
                DeviceHttpHead.Read.More -> continue
                is DeviceHttpHead.Read.Refused -> return read.status
                is DeviceHttpHead.Read.Whole ->
                    return try {
                        DeviceHttp.judge(read.head, DeviceHttp.Address(DeviceHttpIp(192, 168, 1, 7), 8421), DeviceHttp.Access.OPEN, "key")
                        200
                    } catch (refused: DeviceHttp.Refused) {
                        refused.status
                    }
            }
        }
        return null
    }

    /** Lengths no number holds, bytes that are no text, and whatever else a sender makes up: it is refused, or waited for, and nothing stops. */
    @Test
    fun whateverComesInIsReadOrRefused() {
        val head = "Host: 192.168.1.7:8421\r\n"
        for ((request, expected) in
            listOf(
                "POST / HTTP/1.1\r\n${head}Content-Length: 9223372036854775808\r\n\r\n" to 413,
                "POST / HTTP/1.1\r\n${head}Content-Length: 99999999999999999999999\r\n\r\n" to 400,
                "GET / HTTP/1.0\r\n$head\r\n" to 200,
                "GET / HTTP/2.0\r\n$head\r\n" to 400,
                "GET / HTTP/0.9\r\n$head\r\n" to 400,
                "GET / RTSP/1.0\r\n$head\r\n" to 400,
                "SOURCE / ICE/1.0\r\n$head\r\n" to 400,
                "GET /é HTTP/1.1\r\n$head\r\n" to 400,
                "GET /a\u0000b HTTP/1.1\r\n$head\r\n" to 400,
                "GET / HTTP/1.1\r\n${head}X: a\r\n b\r\n\r\n" to 400,
                "GET / HTTP/1.1\r\n${head}X : a\r\n\r\n" to 400,
                "GET / HTTP/1.1\r\n${head}X: a\rb\r\n\r\n" to 400,
                "FOO / HTTP/1.1\r\n$head\r\n" to 400,
                "GET  / HTTP/1.1\r\n$head\r\n" to 400,
                "POST / HTTP/1.1\r\n${head}Content-Length: 3\r\nContent-Length: 3\r\n\r\nabc" to 400,
                "POST / HTTP/1.1\r\n${head}Content-Length: 3\r\nTransfer-Encoding: chunked\r\n\r\nabc" to 411,
                "POST / HTTP/1.1\r\n${head}Transfer-Encoding: chunked\r\nContent-Length: 3\r\n\r\nabc" to 411,
                "GET / HTTP/1.1\n$head\r\n" to 400,
                // The spaces after a value are no part of it.
                "GET / HTTP/1.1\r\nHost: 192.168.1.7:8421 \t\r\n\r\n" to 200,
                "\u0016\u0003\u0001" to 400,
                "\r\n\r\n" to null,
                "G" to null,
                "\r\n".repeat(20_000) to 431,
            )) {
            for (step in listOf(request.toByteArray().size, 1)) assertEquals(expected, status(request.toByteArray(), step), "$step: " + request.take(80))
        }

        val random = Random(7)
        val whole = "POST /a?key=k&b=1 HTTP/1.1\r\n${head}Cookie: a=1; b\r\nContent-Length: 3\r\n\r\nabc".toByteArray().toList()
        repeat(20_000) {
            val bytes = whole.toMutableList()
            repeat(random.nextInt(1, 7)) {
                val at = random.nextInt(bytes.size)
                when (random.nextInt(3)) {
                    0 -> bytes[at] = random.nextInt().toByte()
                    1 -> bytes.removeAt(at)
                    else -> bytes.addAll(at, bytes.drop(at).take(20))
                }
            }
            val sent = bytes.toByteArray()
            assertEquals(status(sent), status(sent, 7), String(sent))
        }
    }
}
