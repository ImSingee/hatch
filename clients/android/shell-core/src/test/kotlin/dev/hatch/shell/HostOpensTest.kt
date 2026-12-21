package dev.hatch.shell

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

/**
 * Where a link or an opened push goes (`deliveryPlan` in
 * `mobile/src/core/deep-link.ts`), and the one open that waits for a
 * signed-in engine to listen.
 */
class HostOpensTest {
    private val a = "https://a.example"
    private val b = "https://b.example"

    @Test
    fun plansAnOpenByTheInstanceItNames() {
        val held = { origin: String -> origin in setOf(a, b) }
        assertEquals(OpenPlan.Deliver(a), OpenPlan.of(null, trusted = false, shown = a, signedIn = held))
        assertEquals(OpenPlan.Hold, OpenPlan.of(null, trusted = false, shown = null, signedIn = held))
        assertEquals(OpenPlan.Deliver(a), OpenPlan.of(a, trusted = false, shown = a, signedIn = held))
        // Leaving the instance shown: a link asks first, the instance's own push does not.
        assertEquals(OpenPlan.SwitchTo(b, confirm = true), OpenPlan.of(b, trusted = false, shown = a, signedIn = held))
        assertEquals(OpenPlan.SwitchTo(b, confirm = false), OpenPlan.of(b, trusted = true, shown = a, signedIn = held))
        assertEquals(OpenPlan.SwitchTo(b, confirm = true), OpenPlan.of(b, trusted = false, shown = null, signedIn = held))
        // An instance this device holds no session for opens nothing.
        val c = "https://c.example"
        assertEquals(OpenPlan.Unavailable(c), OpenPlan.of(c, trusted = true, shown = a, signedIn = held))
    }

    @Test
    fun oneOpenWaitsForItsInstanceAndNotForever() {
        var now = 1_000_000L
        val pending = PendingOpens { now }
        pending.put(HostOpen.Link("/agent/c1"), b)
        assertNull(pending.take(a))
        assertEquals(HostOpen.Link("/agent/c1"), pending.take(b))
        assertNull(pending.take(b))

        // Null waits for the next signed-in engine, whichever it is.
        pending.put(HostOpen.Push("n1"), null)
        assertEquals(HostOpen.Push("n1"), pending.take(a))

        // A newer open replaces it.
        pending.put(HostOpen.Link("/one"), a)
        pending.put(HostOpen.Link("/two"), a)
        assertEquals(HostOpen.Link("/two"), pending.take(a))

        pending.put(HostOpen.Link("/late"), a)
        now += PendingOpens.LIFETIME_MILLIS + 1
        assertNull(pending.take(a))

        pending.put(HostOpen.Link("/declined"), b)
        pending.drop(b)
        assertNull(pending.take(b))
    }

    @Test
    fun eachOpenGoesAsItsOwnEventUnderItsCapability() {
        val link = HostOpen.Link("/agent")
        assertEquals(HostEvent.LinkOpen, link.event)
        assertEquals(mapOf("path" to "/agent"), link.data)
        assertEquals(Capability.Links, link.capability)
        val push = HostOpen.Push("n1")
        assertEquals(HostEvent.PushOpened, push.event)
        assertEquals(mapOf("notificationId" to "n1"), push.data)
        assertEquals(Capability.Push, push.capability)
    }
}
