package dev.hatch.client

import android.app.AlertDialog
import android.content.DialogInterface
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.lifecycle.Lifecycle
import dev.hatch.app.core.Health
import dev.hatch.app.core.NativeConsentAnswer
import dev.hatch.app.core.NativeConsentPrompt
import dev.hatch.shell.AlarmHost
import dev.hatch.shell.AppName
import dev.hatch.shell.DeviceHttp
import dev.hatch.shell.InstanceOrigin
import dev.hatch.shell.SteadyFocus
import java.util.concurrent.CompletableFuture

/**
 * Asks the device's user whether an App may use a sensitive capability
 * (`docs/app-native-runtime.md`, "Device consent"): in the host's own
 * dialog, which names the App, over the App they look at, one at a time. It
 * goes unanswered with the App, and takes an answer only once the user had
 * it before them for a moment ([SteadyFocus]): the App says when it appears,
 * and could cover it.
 * On the main thread, but for [Run.ask].
 */
class ConsentQuestions(private val shell: Shell, private val now: () -> Long = SystemClock::uptimeMillis) {
    private inner class Question(val run: Run, val dialog: AlertDialog, val answer: CompletableFuture<NativeConsentAnswer>) {
        val focus = SteadyFocus(now)
    }

    private val main = Handler(Looper.getMainLooper())
    private var open: Question? = null

    /** The questions of one run of an App of [origin]; [onScreen]: the user looks at it. */
    inner class Run(private val origin: String, private val onScreen: () -> Boolean) : NativeConsentPrompt {
        private var ended = false

        override fun ask(appName: String, capability: String, scope: Map<String, List<String>>, answer: CompletableFuture<NativeConsentAnswer>) {
            main.post {
                if (ended || open != null || !onScreen() || !show(this, origin, appName, capability, scope, answer)) {
                    answer.complete(NativeConsentAnswer.UNANSWERED)
                }
            }
        }

        /** The App ended: its question goes unanswered, before anything else happens to what the device keeps of it. */
        fun end() {
            ended = true
            left()
        }

        /** The App is not on screen any more. */
        fun left() {
            open?.takeIf { it.run === this }?.let {
                // First: a tap on the dialog the system still delivers changes nothing any more.
                it.answer.complete(NativeConsentAnswer.UNANSWERED)
                it.dialog.dismiss()
            }
        }

        val stays: Boolean
            get() = !ended && onScreen()
    }

    private fun show(
        run: Run, origin: String, appName: String, capability: String, scope: Map<String, List<String>>, answer: CompletableFuture<NativeConsentAnswer>,
    ): Boolean {
        val screen = shell.shownScreen?.takeIf { it.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) } ?: return false
        val (title, message) =
            when (capability) {
                AlarmHost.CAPABILITY -> R.string.consent_alarm_title to HostText.get(screen, R.string.consent_alarm, HostText.appName(screen))
                DeviceHttp.CAPABILITY -> Servers.question(screen, scope)
                Health.CAPABILITY -> R.string.consent_health_title to HealthText.scope(screen, scope)
                else -> return false
            }
        val name = AppName.plain(appName).ifEmpty { HostText.get(screen, R.string.this_app) }
        val from = if (shell.instances.origins.size > 1) "\n\n" + HostText.get(screen, R.string.consent_instance, name, InstanceOrigin.displayName(origin)) else ""
        val dialog =
            AlertDialog.Builder(screen)
                .setTitle(HostText.get(screen, title, name))
                .setMessage(message + from)
                .setNegativeButton(HostText.get(screen, R.string.consent_no)) { _, _ -> answer.complete(NativeConsentAnswer.NO) }
                .setPositiveButton(HostText.get(screen, R.string.consent_yes)) { _, _ -> answer.complete(NativeConsentAnswer.YES) }
                // Back is a no, so that the App may not ask again at once; but none before the user can have seen the question.
                .setOnCancelListener { answer.complete(if (open?.focus?.steady == true) NativeConsentAnswer.NO else NativeConsentAnswer.UNANSWERED) }
                .create()
        dialog.setCanceledOnTouchOutside(false)
        dialog.setOnDismissListener {
            open = null
            answer.complete(NativeConsentAnswer.UNANSWERED)
        }
        val question = Question(run, dialog, answer)
        open = question
        screen.exitFullscreen()
        dialog.show()
        dialog.window?.decorView?.let {
            // No tap counts while another app draws over it.
            it.filterTouchesWhenObscured = true
            it.viewTreeObserver.addOnWindowFocusChangeListener { focused ->
                question.focus.changed(focused)
                arm(question)
            }
        }
        watch(question)
        return true
    }

    /** Lets the user answer once they can have seen the question, and closes it as the App leaves the screen. */
    private fun watch(question: Question) {
        if (open !== question) return
        if (!question.run.stays) return question.run.left()
        arm(question)
        main.postDelayed({ watch(question) }, CHECK_MILLIS)
    }

    private fun arm(question: Question) {
        for (button in listOf(DialogInterface.BUTTON_NEGATIVE, DialogInterface.BUTTON_POSITIVE)) question.dialog.getButton(button)?.isEnabled = question.focus.steady
    }

    private companion object {
        const val CHECK_MILLIS = 100L
    }
}
