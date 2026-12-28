package dev.hatch.app.glance

import android.app.KeyguardManager
import android.content.Context
import android.util.Log
import androidx.glance.GlanceId
import androidx.glance.action.ActionParameters
import androidx.glance.action.actionParametersOf
import androidx.glance.appwidget.action.ActionCallback
import dev.hatch.app.core.GlanceActionDispatcher
import dev.hatch.app.core.GlanceActionRequest
import dev.hatch.app.core.GlanceActionResult
import dev.hatch.app.core.GlanceActionSource
import kotlin.coroutines.resume
import kotlinx.coroutines.suspendCancellableCoroutine

/** What a glance button carries to [GlanceActionCallback]. */
object GlanceActionKeys {
    val appId = ActionParameters.Key<String>("hatch.glance.appId")
    val actionId = ActionParameters.Key<String>("hatch.glance.actionId")
    val sourceKind = ActionParameters.Key<String>("hatch.glance.sourceKind")
    val sourceId = ActionParameters.Key<String>("hatch.glance.sourceId")
    val owner = ActionParameters.Key<String>("hatch.glance.owner")

    /** The parameters of a button with `actionId` in `appId`'s glance at `source`, drawn for `owner` if the host app names one. */
    fun parameters(appId: String, actionId: String, source: GlanceActionSource, owner: String? = null): ActionParameters =
        actionParametersOf(
            *listOfNotNull(
                this.appId to appId,
                this.actionId to actionId,
                sourceKind to source.kind,
                sourceId to source.id,
                owner?.let { this.owner to it },
            ).toTypedArray()
        )

    /** The tap the parameters describe; null when they are not a glance button's. */
    fun request(parameters: ActionParameters): GlanceActionRequest? {
        val appId = parameters[appId] ?: return null
        val actionId = parameters[actionId] ?: return null
        val kind = parameters[sourceKind] ?: return null
        val id = parameters[sourceId] ?: return null
        return GlanceActionRequest.of(appId, actionId, kind, id)
    }
}

/**
 * Where a glance tap goes: the host app sets [handler] at startup (usually
 * to [await] a `GlanceActionDispatcher` with the runtime's headless launcher).
 * Without a handler a tap does nothing.
 */
object GlanceActionCenter {
    /**
     * Runs a tap on the widget placed as `glanceId`, which tells the host
     * app whose widget it is (an App id alone does not name its instance),
     * for the `owner` its content was drawn for ([GlanceContent]), the host
     * app's own text for the instance and account: a tap can come late, when
     * another's widget is in that place.
     * Glance 1.2.0 calls it in one of two places, and the handler must work
     * in both:
     *
     * - Usually inside its action broadcast receiver, which Glance holds
     *   open (`goAsync`) until the handler returns.
     * - On some devices (vivo below API 35, where a receiver's `goAsync` is
     *   cut short) in a WorkManager worker (`AsyncRequestWorker`, not
     *   expedited), which runs until the handler returns; such a tap may
     *   start late, when WorkManager gets to it.
     *
     * Either one is what keeps a process started for the tap from being
     * cached or frozen while the App's engine runs. So the handler either
     * waits for the tap to end (awaiting the dispatcher, at most its 25 s
     * timeout) or hands the tap to a component that keeps the process
     * running in its place, such as expedited WorkManager work, and returns.
     * It never returns before the tap ends without such an owner (a coroutine
     * launched in a scope of its own, say): nothing would keep the process
     * running, and the tap could stop halfway without a word.
     *
     * Android stops a receiver that runs too long, and how long it allows
     * depends on the system version and on how the broadcast was sent
     * (Glance marks its tap broadcasts neither foreground nor background).
     * A host app that cannot rely on 25 s fitting uses the hand-off; a
     * worker has minutes.
     */
    @Volatile var handler: (suspend (context: Context, glanceId: GlanceId, request: GlanceActionRequest, owner: String?) -> Unit)? = null

    /**
     * Whether the device is locked, when a tap reaches the callback. A tap
     * runs App code with the signed-in user's credentials, so one from a
     * widget on the lock screen of a locked device is dropped. A device
     * whose lock state cannot be read counts as locked.
     */
    internal var deviceLocked: (Context) -> Boolean = { context ->
        context.getSystemService(KeyguardManager::class.java)?.isDeviceLocked ?: true
    }
}

/**
 * A glance button's tap, in the app process. Glance runs it in a broadcast
 * receiver kept open (`goAsync`) or, on some devices, in a WorkManager
 * worker, until [GlanceActionCenter.handler] returns; see there for what
 * that means for a handler. Nothing runs while the device is locked: the
 * App would act as the signed-in user for whoever holds the phone.
 */
class GlanceActionCallback : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        val request = GlanceActionKeys.request(parameters) ?: return
        if (GlanceActionCenter.deviceLocked(context)) {
            Log.i("HatchGlance", "Ignored the glance action ${request.actionId} of App ${request.appId}: the device is locked.")
            return
        }
        GlanceActionCenter.handler?.invoke(context, glanceId, request, parameters[GlanceActionKeys.owner])
    }
}

/**
 * Runs `request` and waits for how it ended. Cancelling the wait gives the
 * tap up: its App does not start if it has not yet, and its engine stops.
 * The wait is tied to the tap before its engine starts, so a cancel while
 * the launcher is still starting it counts too.
 */
suspend fun GlanceActionDispatcher.await(request: GlanceActionRequest): GlanceActionResult =
    suspendCancellableCoroutine { continuation ->
        dispatch(request, ready = { giveUp -> continuation.invokeOnCancellation { giveUp() } }) { result ->
            if (continuation.isActive) continuation.resume(result)
        }
    }
