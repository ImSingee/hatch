package dev.hatch.app.glance

import android.content.ContextWrapper
import androidx.glance.GlanceId
import androidx.glance.action.ActionParameters
import androidx.glance.action.actionParametersOf
import dev.hatch.app.core.GlanceActionDispatcher
import dev.hatch.app.core.GlanceActionRequest
import dev.hatch.app.core.GlanceActionResult
import dev.hatch.app.core.GlanceActionSource
import dev.hatch.app.core.HeadlessEngine
import dev.hatch.app.core.HeadlessEngineSpec
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield

class GlanceActionCallbackTest {
    private val glanceId = object : GlanceId {}
    private val context = ContextWrapper(null)

    private val readLock = GlanceActionCenter.deviceLocked

    @BeforeTest
    fun unlock() {
        GlanceActionCenter.deviceLocked = { false }
    }

    @AfterTest
    fun reset() {
        GlanceActionCenter.handler = null
        GlanceActionCenter.deviceLocked = readLock
    }

    private val owners = mutableListOf<String?>()

    private fun tap(parameters: ActionParameters): List<GlanceActionRequest> {
        val received = mutableListOf<GlanceActionRequest>()
        GlanceActionCenter.handler = { _, id, request, owner ->
            assertEquals(glanceId, id)
            received.add(request)
            owners.add(owner)
        }
        runBlocking { GlanceActionCallback().onAction(context, glanceId, parameters) }
        return received
    }

    /** What a button carries reaches the host app's handler as the tap's request. */
    @Test
    fun aButtonsTapReachesTheHandler() {
        val widget = GlanceActionSource.Widget("water")
        assertEquals(
            listOf(GlanceActionRequest("app1", "water.add", widget)),
            tap(GlanceActionKeys.parameters("app1", "water.add", widget)),
        )
        val activity = GlanceActionSource.Activity("01JDELIVERYACT0000000000CD")
        assertEquals(
            listOf(GlanceActionRequest("app1", "order.done", activity)),
            tap(GlanceActionKeys.parameters("app1", "order.done", activity, owner = "https://a.test user1")),
        )
        assertEquals(listOf(null, "https://a.test user1"), owners)
    }

    /** A tap runs App code as the signed-in user: not for whoever holds a locked phone. */
    @Test
    fun aTapOnALockedDeviceDoesNothing() {
        GlanceActionCenter.deviceLocked = { true }
        assertTrue(tap(GlanceActionKeys.parameters("app1", "water.add", GlanceActionSource.Widget("water"))).isEmpty())
    }

    @Test
    fun parametersThatAreNotAGlanceButtonsDoNothing() {
        assertTrue(tap(actionParametersOf()).isEmpty())
        assertTrue(tap(GlanceActionKeys.parameters("app/1", "water.add", GlanceActionSource.Widget("water"))).isEmpty())
        val unknownKind =
            actionParametersOf(
                GlanceActionKeys.appId to "app1",
                GlanceActionKeys.actionId to "water.add",
                GlanceActionKeys.sourceKind to "complication",
                GlanceActionKeys.sourceId to "water",
            )
        assertTrue(tap(unknownKind).isEmpty())
        // Without a handler a tap does nothing.
        GlanceActionCenter.handler = null
        runBlocking { GlanceActionCallback().onAction(context, glanceId, GlanceActionKeys.parameters("app1", "a", GlanceActionSource.Widget("w"))) }
    }

    @Test
    fun awaitingADispatchReturnsHowTheTapEnded() {
        val dispatcher =
            GlanceActionDispatcher(
                launcher = { spec: HeadlessEngineSpec, _, _ ->
                    val requestId = (spec.params["glanceAction"] as Map<*, *>)["requestId"]
                    spec.handlers.values.single().call(mapOf("requestId" to requestId, "ok" to true))
                    HeadlessEngine {}
                },
                timeoutMillis = 5_000,
            )
        val result = runBlocking { dispatcher.await(GlanceActionRequest("app1", "water.add", GlanceActionSource.Widget("water"))) }
        assertEquals(GlanceActionResult.Ok, result)
    }

    /** A caller that stops waiting gives the tap up: the App, still loading, never starts, and the engine stops. */
    @Test
    fun cancellingTheWaitGivesTheTapUp() {
        var runApp: ((() -> Unit) -> Boolean)? = null
        var stops = 0
        val dispatcher =
            GlanceActionDispatcher(
                launcher = { _: HeadlessEngineSpec, gate, _ ->
                    runApp = gate
                    HeadlessEngine { stops += 1 }
                },
                timeoutMillis = 5_000,
            )
        runBlocking {
            val waiting = launch { dispatcher.await(GlanceActionRequest("app1", "water.add", GlanceActionSource.Widget("water"))) }
            yield()
            waiting.cancelAndJoin()
        }
        var ran = false
        assertFalse(runApp!! { ran = true })
        assertFalse(ran)
        assertEquals(1, stops)
    }

    /**
     * The wait is tied to the tap before its engine starts: a wait cancelled
     * while the launcher is still starting the engine keeps the App from
     * starting, and the engine stops once.
     */
    @Test
    fun cancellingTheWaitWhileTheEngineStartsGivesTheTapUp() {
        lateinit var waiting: Job
        var admitted: Boolean? = null
        var ran = false
        var stops = 0
        val dispatcher =
            GlanceActionDispatcher(
                launcher = { _: HeadlessEngineSpec, runApp, _ ->
                    waiting.cancel()
                    admitted = runApp { ran = true }
                    HeadlessEngine { stops += 1 }
                },
                timeoutMillis = 5_000,
            )
        runBlocking {
            waiting = launch { dispatcher.await(GlanceActionRequest("app1", "water.add", GlanceActionSource.Widget("water"))) }
            waiting.join()
        }
        assertEquals(false, admitted)
        assertFalse(ran)
        assertEquals(1, stops)
    }
}
