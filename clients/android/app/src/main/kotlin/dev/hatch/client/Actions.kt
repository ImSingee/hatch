package dev.hatch.client

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.os.Build
import android.util.Log
import android.widget.Toast
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import androidx.work.CoroutineWorker
import androidx.work.Data
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import dev.hatch.app.core.AppAction
import dev.hatch.app.core.AppActionFailure
import dev.hatch.app.core.AppRequest
import dev.hatch.app.glance.GlanceBitmaps
import dev.hatch.shell.ActionId
import dev.hatch.shell.ActionRun
import dev.hatch.shell.ActionShortcut
import dev.hatch.shell.ActionShortcuts
import dev.hatch.shell.AppActionCenter
import dev.hatch.shell.AppActionException
import dev.hatch.shell.InstanceActionSource
import java.io.File
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * The Apps' actions in the launcher (`docs/app-actions.md`, "The Android
 * client"): the shortcuts of the icon and those the user pinned, and what a
 * press on one does ([Press], shown by [ActionActivity]). On the main thread.
 */
class Actions(private val app: HatchApplication, private val shell: Shell) : AppActionCenter.Shell {
    val center =
        AppActionCenter(
            File(app.filesDir, "apps"),
            this,
            shell.scope,
            own = shell.own,
            onlyApp = shell.standalone?.links?.app?.id,
            failed = { Log.e(TAG, "what the device keeps of the Apps' actions is not up to date", it) },
        )

    private var publishing: Job? = null

    /** What the launcher was given last. */
    private var published: Any? = null

    /** The runs under way: what keeps the process for each ([ActionWorker]) waits for it. */
    private val running = ConcurrentHashMap<String, Job>()

    /** The app came to the front. */
    fun inFront() {
        shell.scope.launch { center.refresh() }
        // What the system refused in the background it takes now.
        changed()
    }

    // AppActionCenter.Shell

    override val origins: List<String>
        get() = shell.instances.origins

    override fun session(origin: String) = shell.instances.session(origin)

    override fun isExpired(origin: String) = shell.instances.isExpired(origin)

    override fun source(origin: String, token: String) = InstanceActionSource(origin, token, shell.transport, shell.network)

    override suspend fun run(origin: String, account: String, request: AppRequest, at: Long) =
        // An App may change what its glances show.
        shell.glances.run(origin, account, request, at).also { shell.glances.appCalled(origin) }

    override fun refused(origin: String, token: String) = shell.sessionRefused(origin, token)

    /** Gives the launcher what is offered now; changes that come together, once. */
    override fun changed() {
        publishing?.cancel()
        publishing =
            shell.scope.launch {
                delay(SETTLE_MILLIS)
                publish(center.shortcuts())
            }
    }

    // The launcher

    private suspend fun publish(shortcuts: ActionShortcuts) {
        val onIcon = shortcuts.onIcon()
        val commands = shell.standalone?.shortcuts().orEmpty()
        withContext(Dispatchers.IO) {
            try {
                val pinned = ShortcutManagerCompat.getShortcuts(app, ShortcutManagerCompat.FLAG_MATCH_PINNED).mapNotNull { info -> ActionId.parse(info.id)?.let { it to info } }
                val kept = pinned.mapNotNull { (id) -> shortcuts.find(id) }
                val gone = pinned.filter { (id, info) -> info.isEnabled && shortcuts.isGone(id) }.map { (id) -> id.toString() }
                val state = listOf(onIcon, kept, (onIcon + kept).map { it.image?.lastModified() }, HostText.languages.value ?: app.resources.configuration.locales, pinned.map { it.second.isEnabled })
                if (state == published && gone.isEmpty()) return@withContext
                val alike = alike(onIcon + kept)
                // The one place that sets the icon's: each call replaces them all.
                if (gone.isNotEmpty()) ShortcutManagerCompat.disableShortcuts(app, gone, HostText.get(app, R.string.action_unavailable))
                val back = kept.filter { one -> pinned.any { (id, info) -> id == one.id && !info.isEnabled } }
                if (back.isNotEmpty()) ShortcutManagerCompat.enableShortcuts(app, back.map { info(it, alike) })
                var taken = ShortcutManagerCompat.setDynamicShortcuts(app, onIcon.mapIndexed { rank, one -> info(one, alike, rank) } + commands)
                if (kept.isNotEmpty()) taken = ShortcutManagerCompat.updateShortcuts(app, kept.map { info(it, alike) }) && taken
                published = state.takeIf { taken }
                // Too many changes from the background: the next time the app is in front.
                if (!taken) Log.w(TAG, "the launcher's shortcuts were not changed")
            } catch (error: IllegalStateException) {
                Log.w(TAG, "the launcher's shortcuts were not changed", error)
            }
        }
    }

    /** The titles that several of them have. */
    private fun alike(shown: List<ActionShortcut>): Set<String> = shown.distinctBy { it.id }.groupingBy { it.title }.eachCount().filterValues { it > 1 }.keys

    /** [alike]: titles that several of them have, which say their App also where a launcher shows only the short label. */
    private fun info(shortcut: ActionShortcut, alike: Set<String>, rank: Int = 0): ShortcutInfoCompat {
        val full = listOfNotNull(shortcut.title, shortcut.app).joinToString(" · ")
        return ShortcutInfoCompat.Builder(app, shortcut.id.toString())
            .setShortLabel(if (shortcut.title in alike) full else shortcut.title)
            .setLongLabel(full)
            .setIcon(icon(shortcut))
            .setRank(rank)
            .setIntent(ActionActivity.intent(app, shortcut.id))
            .build()
    }

    /** Whether the launcher takes one that the app offers. */
    val takesPins: Boolean
        get() = ShortcutManagerCompat.isRequestPinShortcutSupported(app)

    /** Asks the launcher to put the action on the home screen; false when it does not take it, or the action is gone. */
    suspend fun pin(id: ActionId): Boolean {
        val shortcuts = center.shortcuts()
        val shortcut = shortcuts.find(id) ?: return false
        return withContext(Dispatchers.IO) {
            try {
                val info = info(shortcut, alike(shortcuts.onIcon() + shortcut))
                // One that is on the home screen already and was turned off cannot be asked for.
                ShortcutManagerCompat.enableShortcuts(app, listOf(info))
                ShortcutManagerCompat.requestPinShortcut(app, info, null)
            } catch (error: IllegalStateException) {
                Log.w(TAG, "the launcher was not asked for a shortcut", error)
                false
            }
        }
    }

    /** The action's own icon, or its App's, on the plate the launcher cuts to its shape. */
    private fun icon(shortcut: ActionShortcut): IconCompat {
        val density = app.resources.displayMetrics.density
        val size = (PLATE_DP * density).toInt()
        val plate = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(plate)
        canvas.drawColor(app.getColor(R.color.shortcut_plate))
        val image = if (shortcut.icon == null) shortcut.image?.let { BitmapFactory.decodeFile(it.path) } else null
        val (picture, dp) =
            if (image != null) image to IMAGE_DP
            else (GlanceBitmaps.iconBitmap(shortcut.icon ?: "", app.getColor(R.color.shortcut_glyph), GLYPH_DP) ?: GlanceBitmaps.iconBitmap("bolt", app.getColor(R.color.shortcut_glyph), GLYPH_DP)!!) to GLYPH_DP
        val inset = (PLATE_DP - dp) / 2 * density
        canvas.drawBitmap(picture, null, RectF(inset, inset, size - inset, size - inset), Paint(Paint.FILTER_BITMAP_FLAG))
        return IconCompat.createWithAdaptiveBitmap(plate)
    }

    // A press

    /** One press on a shortcut: what the user is asked, and what came of it. It goes on when nobody watches. */
    inner class Press(private val id: ActionId) {
        private val mutableState = MutableStateFlow<State>(State.Running(null, null))
        val state: StateFlow<State> = mutableState.asStateFlow()

        /** What the user entered so far. */
        var fields = AppAction.Fields()

        /** Whether [ActionActivity] shows [state]; where it does not, the end of the run is said in a toast. */
        var watched = true

        /** Runs the action with [fields], as far as the user's next answer. */
        fun run() {
            val asked = mutableState.value as? State.Asking
            val key = UUID.randomUUID().toString()
            val job =
                shell.scope.launch {
                    val known = asked?.let { it.app to it.action.title } ?: center.shortcuts().find(id)?.let { it.app to it.title }
                    mutableState.value = State.Running(known?.first, known?.second)
                    val state =
                        try {
                            when (val run = center.run(id, if (asked == null) AppAction.Fields() else fields, asked?.account)) {
                                is ActionRun.Ask -> State.Asking(run.app, run.action, run.inputs, run.account)
                                is ActionRun.Done -> State.Ended(run.app, run.action.title, run.say?.takeIf { it.isNotBlank() } ?: HostText.get(app, R.string.action_done, run.action.title), failed = false)
                            }
                        } catch (error: AppActionException) {
                            State.Ended(known?.first, known?.second, words(error), failed = true)
                        }
                    mutableState.value = state
                    if (!watched && state is State.Ended) {
                        val what = listOfNotNull(state.title, state.app).joinToString(" · ")
                        Toast.makeText(app, listOf(what, state.text).filter { it.isNotEmpty() }.joinToString("\n"), Toast.LENGTH_LONG).show()
                    }
                }
            running[key] = job
            job.invokeOnCompletion { running -= key }
            // Before the user can leave: a process without a screen may be stopped at any moment.
            ActionWorker.enqueue(app, key)
        }
    }

    sealed class State {
        abstract val app: String?
        abstract val title: String?

        /** [title]: the action's, where this device knows it. */
        class Running(override val app: String?, override val title: String?) : State()

        class Asking(override val app: String, val action: AppAction, val inputs: List<AppAction.Input>, val account: String) : State() {
            override val title: String
                get() = action.title
        }

        class Ended(override val app: String?, override val title: String?, val text: String, val failed: Boolean) : State()
    }

    /** Returns once the run ended; at once in a process started since, where there is none. */
    suspend fun join(key: String) {
        running[key]?.join()
    }

    private fun words(error: AppActionException): String {
        val name = error.app ?: error.host
        val hatch = HostText.appName(app)
        return when (val failure = error.failure) {
            is AppActionFailure.Said -> failure.message
            AppActionFailure.CouldNot -> HostText.get(app, R.string.action_could_not, name)
            AppActionFailure.TooMuch -> HostText.get(app, R.string.action_too_much, name)
            AppActionFailure.Reopen -> HostText.get(app, R.string.action_reopen, name)
            AppActionFailure.TooLong -> HostText.get(app, R.string.action_too_long, name)
            AppActionFailure.Gone -> HostText.get(app, R.string.action_gone, name)
            AppActionFailure.SignedOut -> HostText.get(app, R.string.action_signed_out, error.host, hatch)
            AppActionFailure.Expired -> HostText.get(app, R.string.action_expired, hatch)
            AppActionFailure.Unreachable -> HostText.get(app, R.string.action_unreachable, hatch)
        }
    }

    private companion object {
        const val TAG = "HatchActions"
        const val SETTLE_MILLIS = 300L

        /** An adaptive icon; the launcher shows its inner 72 dp at most. */
        const val PLATE_DP = 108
        const val GLYPH_DP = 34
        const val IMAGE_DP = 72
    }
}

/**
 * Keeps the process while an action runs, whose user may have left the
 * screen. It holds nothing of the run: what the user entered is not stored,
 * and a run whose process ended is never made again.
 */
class ActionWorker(context: Context, parameters: WorkerParameters) : CoroutineWorker(context, parameters) {
    override suspend fun doWork(): Result {
        val shell = (applicationContext as HatchApplication).shell
        withContext(Dispatchers.Main) { shell.actions.join(inputData.getString(KEY) ?: "") }
        return Result.success()
    }

    companion object {
        private const val KEY = "key"

        fun enqueue(context: Context, key: String) {
            val work = OneTimeWorkRequestBuilder<ActionWorker>().setInputData(Data.Builder().putString(KEY, key).build())
            // Expedited work before Android 12 would show a notification of its own.
            if (Build.VERSION.SDK_INT >= 31) work.setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
            WorkManager.getInstance(context).enqueue(work.build())
        }
    }
}
