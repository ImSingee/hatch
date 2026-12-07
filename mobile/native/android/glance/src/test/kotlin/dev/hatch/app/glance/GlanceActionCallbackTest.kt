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
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlinx.coroutines.runBlocking

class GlanceActionCallbackTest {
    private val glanceId = object : GlanceId {}
    private val context = ContextWrapper(null)

    @AfterTest
    fun reset() {
        GlanceActionCenter.handler = null
    }

    private fun tap(parameters: ActionParameters): List<GlanceActionRequest> {
        val received = mutableListOf<GlanceActionRequest>()
        GlanceActionCenter.handler = { _, request -> received.add(request) }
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
            tap(GlanceActionKeys.parameters("app1", "order.done", activity)),
        )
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
}
