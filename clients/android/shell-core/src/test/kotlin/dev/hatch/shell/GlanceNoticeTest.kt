package dev.hatch.shell

import dev.hatch.app.core.Json
import dev.hatch.app.core.glance.GlanceColor
import dev.hatch.app.core.glance.GlanceDocument
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class GlanceNoticeTest {
    private fun fixture(name: String) =
        Json.parse(File(System.getProperty("hatch.repo"), "clients/phone-core/fixtures/glance/$name.json").readText()) as Map<*, *>

    @Test
    fun `an activity's lock layout becomes the notification`() {
        val state = (fixture("activity-push-start")["aps"] as Map<*, *>)["content-state"]
        val notice = GlanceNotice.of(GlanceDocument.from(state), "Orders")!!
        val data = (state as Map<*, *>)["data"] as Map<*, *>
        assertEquals(data["title"], notice.title)
        assertEquals("${data["eta"]} · On its way", notice.text)
        assertEquals((data["progress"] as Number).toDouble(), notice.progress)
        assertEquals("truck", notice.icon)
        assertEquals(GlanceColor.PRIMARY, notice.color)
        assertEquals(listOf("driver.call", "order.done"), notice.buttons.map { it.action })
    }

    @Test
    fun `a document without a lock layout or from a newer format shows nothing`() {
        assertNull(GlanceNotice.of(GlanceDocument.parse("""{"v":1,"layouts":{"small":{"type":"text","text":"a"}}}"""), "A"))
        assertNull(GlanceNotice.of(GlanceDocument.parse("""{"v":2,"layouts":{"lock":{"type":"text","text":"a"}}}"""), "A"))
        assertEquals("Orders", GlanceNotice.of(GlanceDocument.parse("""{"layouts":{"lock":{"type":"image","icon":"truck"}}}"""), "Orders")?.title)
    }

    @Test
    fun `an App opens at the document's route`() {
        assertEquals("/app/orders?appId=a1#/orders/1042", GlanceHost.appPath("a1", "orders", "/orders/1042"))
        assertEquals("/app/orders?appId=a1", GlanceHost.appPath("a1", "orders", null))
        assertEquals("/app/orders?appId=a1", GlanceHost.appPath("a1", "orders", "/a b"))
        assertNull(GlanceHost.appPath("a1", "", "/x"))
    }
}
