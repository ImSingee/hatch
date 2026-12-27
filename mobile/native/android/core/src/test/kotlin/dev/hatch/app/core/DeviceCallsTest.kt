package dev.hatch.app.core

import java.io.File
import java.util.Base64
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import org.json.JSONObject

class DeviceCallsTest {
    private val calls = mutableListOf<DeviceCall>()

    private fun bridge(device: DeviceCallHandler?) =
        HostBridge("https://hatch.example", AppScope.of("a1", "d1", emptyMap(), false)!!, { "t" }, FakeTransport(), null, device = device)

    private val bridge = bridge {
        calls += it
        mapOf("ok" to true)
    }

    private fun fixture(name: String) = JSONObject(File("../../fixtures/$name.json").readText())

    @Test
    fun onlyAnAppsOwnSessionHasTheCalls() {
        fun host(grant: String) = Json.toJava(JSONObject(grant).getJSONArray("host")) as List<*>
        assertEquals<List<*>>(HostCalls.names + HostCalls.deviceNames, host(HostCalls.grant(NativeGrants.NONE, device = true)))
        for (less in listOf(HostCalls.grant(NativeGrants.NONE), HostCalls.grant(NativeGrants.NONE, widget = true))) {
            assertTrue(host(less).none { it in HostCalls.deviceNames })
        }
        assertEquals(HostCalls.names + HostCalls.deviceNames, bridge.hostCalls)
        assertEquals(listOf("files", "links", "clipboard", "share"), bridge.call("hatch.native.supports", null)["device"])
        val without = bridge(null)
        assertEquals(HostCalls.names, without.hostCalls)
        assertEquals(emptyList<String>(), without.call("hatch.native.supports", null)["device"])
        assertEquals("unimplemented", without.call("hatch.clipboard.write", mapOf("text" to "a"))["code"])
    }

    @Test
    fun aCallThatAsksForSomethingElseIsRefused() {
        val refused =
            listOf(
                "pick" to mapOf(),
                "pick" to mapOf("source" to "camera"),
                "pick" to mapOf("source" to "files", "multiple" to "yes"),
                "pick" to mapOf("source" to "files", "types" to listOf("csv")),
                "pick" to mapOf("source" to "files", "types" to listOf("*/*")),
                "pick" to mapOf("source" to "files", "types" to List(DeviceCall.MAX_TYPES + 1) { ".a" }),
                "read" to mapOf(),
                "upload" to mapOf("transfer" to "t", "id" to "f", "path" to "/a", "method" to "GET"),
                "upload" to mapOf("transfer" to "x".repeat(DeviceCall.MAX_ID + 1), "id" to "f", "path" to "/a", "method" to "PUT"),
                "save" to mapOf("transfer" to "t"),
                "save" to mapOf("transfer" to "t", "content" to ""),
                "save" to mapOf("transfer" to "t", "name" to "", "path" to "/a"),
                "save" to mapOf("transfer" to "t", "name" to "a", "path" to "/a", "content" to ""),
                "save" to mapOf("transfer" to "t", "name" to "a", "content" to "no base64!"),
                "cancel" to mapOf(),
                "release" to mapOf("ids" to "f"),
            )
        for ((name, arguments) in refused) {
            assertEquals("invalid_argument", bridge.call("hatch.files.$name", arguments)["code"], "$name $arguments")
        }
        assertEquals(emptyList(), calls)
        bridge.call("hatch.files.pick", mapOf("source" to "photos", "types" to null, "videos" to true))
        assertEquals<List<DeviceCall>>(listOf(DeviceCall.Pick(DevicePick(true, listOf("image/*", "video/*"), false))), calls)
    }

    @Test
    fun whatAnAppShares() {
        fun share(vararg arguments: Pair<String, Any?>) = bridge.call("hatch.share.open", mapOf(*arguments))
        val link = "https://example.com/a"
        share("text" to "a", "url" to link)
        share("text" to null, "url" to link)
        share("transfer" to "t", "id" to "f")
        share("transfer" to "t", "path" to "/a")
        assertEquals(
            listOf(DeviceCall.Share("a", link), DeviceCall.Share(null, link), DeviceCall.SharePicked("t", "f"), DeviceCall.ShareFrom("t", "/a", null)),
            calls.toList(),
        )
        share("transfer" to "t", "name" to "report", "type" to "application/pdf", "content" to "YQ==")
        val made = calls.last() as DeviceCall.ShareContent
        assertEquals(listOf("report", "application/pdf", "a"), listOf(made.name, made.type, String(made.content)))
        bridge.call("hatch.files.save", mapOf("transfer" to "t", "name" to "report", "type" to "application/pdf", "content" to "YQ=="))
        assertEquals("application/pdf", (calls.removeAt(calls.lastIndex) as DeviceCall.SaveContent).type)
        val refused =
            listOf(
                share() to "invalid_argument",
                share("text" to "") to "invalid_argument",
                share("id" to "f") to "invalid_argument",
                share("text" to "a", "transfer" to "t", "id" to "f") to "invalid_argument",
                share("transfer" to "t", "id" to "f", "path" to "/a") to "invalid_argument",
                share("transfer" to "t", "content" to "") to "invalid_argument",
                share("url" to "mailto:a@example.com") to "not_allowed",
                share("url" to "file:///a") to "not_allowed",
                share("text" to "a".repeat(DeviceCall.MAX_TEXT + 1)) to "too_large",
            )
        for ((answer, code) in refused) assertEquals(code, answer["code"])
        assertEquals(5, calls.size)
    }

    @Test
    fun whatIsTooLargeIsRefused() {
        fun content(size: Int) = mapOf("transfer" to "t", "name" to "a", "content" to Base64.getEncoder().encodeToString(ByteArray(size)))
        val text = "é".repeat(DeviceCall.MAX_TEXT)
        assertEquals(true, bridge.call("hatch.files.save", content(DeviceCall.MAX_CONTENT))["ok"])
        assertEquals("too_large", bridge.call("hatch.files.save", content(DeviceCall.MAX_CONTENT + 1))["code"])
        assertEquals(true, bridge.call("hatch.clipboard.write", mapOf("text" to text))["ok"])
        assertEquals("too_large", bridge.call("hatch.clipboard.write", mapOf("text" to text + "a"))["code"])
    }

    @Test
    fun webMailAndPhoneLinksOpenOnly() {
        val links = fixture("device/links")
        for ((key, opens) in listOf("opens" to true, "refused" to false)) {
            val urls = links.getJSONArray(key)
            assertTrue(urls.length() > 0)
            for (url in urls) assertEquals(opens, DeviceCall.isLink(url as String), url)
        }
        val start = "https://example.com/"
        val edge = start + "a".repeat(DeviceCall.MAX_LINK - start.length)
        assertTrue(DeviceCall.isLink(edge))
        assertFalse(DeviceCall.isLink(edge + "a"))
    }

    @Test
    fun filesGoToTheAppsOwnWebhookOnly() {
        val uploads =
            fixture("media/addresses").getJSONArray("addresses").map { it as JSONObject }.filter { "upload" in it.getJSONArray("use").toList() }
        assertTrue(uploads.size > 40)
        for (case in uploads) {
            val origin = case.optString("instance").ifEmpty { "https://hatch.example" }
            val value = case.getString("value")
            val expected = "$origin/api/app/podcasts/hook$value".takeIf { case.getString("expected") == "token" }
            assertEquals(expected, WebhookAddress.of(origin, "podcasts", value), case.getString("name"))
        }
    }
}
