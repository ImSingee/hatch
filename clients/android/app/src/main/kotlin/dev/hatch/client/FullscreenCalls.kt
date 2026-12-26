package dev.hatch.client

import android.accessibilityservice.AccessibilityServiceInfo
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.accessibility.AccessibilityManager
import dev.hatch.app.core.AppScope
import dev.hatch.app.core.FullscreenRule
import dev.hatch.app.core.HostBridge
import dev.hatch.app.core.NativeCapabilityHandler
import java.util.concurrent.CompletableFuture

/**
 * `hatch.native.fullscreen.*` for one run of an App: answered once the
 * screen shows it. Everything but [call] on the main thread.
 */
class FullscreenCalls(
    private val runner: ShownRunner,
    /** Whether the user looks at the App itself. */
    private val onScreen: () -> Boolean,
    private val changed: (active: Boolean) -> Unit,
) : NativeCapabilityHandler {
    private val main = Handler(Looper.getMainLooper())
    private val rule = FullscreenRule(SystemClock::elapsedRealtime)

    /** Counts the calls to leave: one ends an [enter] that still waits. */
    private var exits = 0
    private val root: ShellRoot?
        get() = generateSequence(runner.view.parent) { it.parent }.filterIsInstance<ShellRoot>().firstOrNull()

    override val methods = setOf("enter", "exit")

    override fun call(method: String, args: Map<*, *>, scope: AppScope): Map<String, Any?> {
        val answer = CompletableFuture<Map<String, Any?>>()
        main.post {
            if (method == "enter") enter(scope.appName, SystemClock.elapsedRealtime() + CLOSING_MILLIS, exits, answer)
            else {
                exit()
                answer.complete(DONE)
            }
        }
        return answer.get()
    }

    fun touched() = rule.touched()

    fun exit() {
        exits += 1
        root?.takeIf { it.isFullscreen(runner) }?.exitFullscreen()
    }

    /** The focus may still be on its way back from a dialog the App just closed: waits for it, [until] then. */
    private fun enter(name: String, until: Long, since: Int, answer: CompletableFuture<Map<String, Any?>>) {
        if (exits != since) {
            answer.complete(HostBridge.refuse("failed", "The App left full screen before it was in it."))
            return
        }
        val covered = root?.let { !it.isFullscreen(runner) && !it.hasWindowFocus() } == true
        if (covered && onScreen() && SystemClock.elapsedRealtime() < until) main.postDelayed({ enter(name, until, since, answer) }, FOCUS_CHECK_MILLIS)
        else answer.complete(enter(name))
    }

    private fun enter(name: String): Map<String, Any?> {
        val root = root?.takeIf { onScreen() } ?: return notInFront()
        if (root.isFullscreen(runner)) return DONE
        if (!rule.mayEnter(screenReader())) return HostBridge.refuse("needs_touch", "An App enters full screen only as the user touches it.")
        val entered =
            root.enterFullscreen(runner, name) { active ->
                if (!active) rule.left()
                changed(active)
            }
        return if (entered) DONE else notInFront()
    }

    /**
     * Whether one runs. It presses a button in an App without a touch, a key
     * or an accessibility event: NSH runs the press inside its own view.
     */
    private fun screenReader(): Boolean {
        val manager = runner.view.context.getSystemService(AccessibilityManager::class.java) ?: return false
        val spoken = AccessibilityServiceInfo.FEEDBACK_SPOKEN or AccessibilityServiceInfo.FEEDBACK_BRAILLE
        return manager.isTouchExplorationEnabled || manager.getEnabledAccessibilityServiceList(spoken).isNotEmpty()
    }

    private fun notInFront() = HostBridge.refuse("not_in_front", "The App is not on screen, or a dialog is open.")

    private companion object {
        val DONE = mapOf<String, Any?>("ok" to true)

        /** How long a dialog may take to go, with its animation. */
        const val CLOSING_MILLIS = 1_000L
        const val FOCUS_CHECK_MILLIS = 30L
    }
}
