package dev.hatch.client

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.util.Log
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import dev.hatch.shell.HatchLink
import dev.hatch.shell.HatchLinks
import dev.hatch.shell.HostEvent
import dev.hatch.shell.HostOpen
import dev.hatch.shell.SlugStore
import dev.hatch.shell.StandaloneApp
import dev.hatch.shell.StandaloneLinks
import java.io.FileNotFoundException

/**
 * What this app does when it is made for one App (`hatch-app.json` in the
 * assets, `docs/standalone-android.md`): it hands what is not that App's to
 * Hatch, and its icon has shortcuts, as a phone has no menu.
 */
class StandaloneShell private constructor(private val context: Context, app: StandaloneApp) {
    /** The icon's shortcuts, by the command the platform UI gets. */
    private enum class Command(val wire: String, val title: Int, val icon: Int) {
        Reload("reload", R.string.reload, R.drawable.ic_shortcut_reload),
        Settings("settings", R.string.settings, R.drawable.ic_shortcut_settings),
    }

    val links = StandaloneLinks(app, Slug(context)).apply { leave = ::openInHatch }

    /** Settings, asked for before an engine listened. */
    private var waiting: Command? = null

    /** In the Hatch of this build type, or on the web when this device has none. */
    private fun openInHatch(link: HatchLink) {
        for (address in listOf(HatchLinks.write(link, BuildConfig.HATCH_SCHEME), "${link.instance}${link.path}")) {
            val intent =
                Intent(Intent.ACTION_VIEW, Uri.parse(address)).addCategory(Intent.CATEGORY_BROWSABLE).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            try {
                return context.startActivity(intent)
            } catch (_: ActivityNotFoundException) {
                continue
            }
        }
        Log.w(TAG, "nothing on this device opens a page of the instance")
    }

    /** Whether the engine shows [open]: a page of this App. */
    fun takes(open: HostOpen, instance: String?): Boolean = open is HostOpen.Link && links.takes(HatchLink(instance, open.path))

    /** The icon's shortcuts, in the language the app shows now. */
    fun offerShortcuts() {
        val shortcuts =
            Command.entries.mapIndexed { rank, command ->
                ShortcutInfoCompat.Builder(context, command.wire)
                    .setShortLabel(HostText.get(context, command.title))
                    .setIcon(IconCompat.createWithResource(context, command.icon))
                    .setRank(rank)
                    .setIntent(Intent(context, ShortcutActivity::class.java).setAction(command.wire))
                    .build()
            }
        // The system keeps those it has when it refuses new ones (too many changes from the background).
        if (!ShortcutManagerCompat.setDynamicShortcuts(context, shortcuts)) Log.w(TAG, "the icon's shortcuts were not changed")
    }

    /**
     * Runs the shortcut [command] in [engine], the one that listens now. One
     * that started the app waits for the engine; a reload does not, as the
     * App starts then anyway.
     */
    fun perform(command: String?, engine: PlatformEngine?) {
        val chosen = Command.entries.find { it.wire == command } ?: return
        if (engine != null) send(chosen, engine) else if (chosen == Command.Settings) waiting = chosen
    }

    /** [engine] listens from now on. */
    fun listening(engine: PlatformEngine) {
        waiting?.let { send(it, engine) }
        waiting = null
    }

    private fun send(command: Command, engine: PlatformEngine) = engine.send(HostEvent.Command.wire, mapOf("command" to command.wire))

    private class Slug(context: Context) : SlugStore {
        private val kept = context.getSharedPreferences("standalone", Context.MODE_PRIVATE)

        override fun read(): String? = kept.getString(SLUG, null)

        override fun write(value: String) = kept.edit().putString(SLUG, value).apply()
    }

    companion object {
        private const val TAG = "HatchStandalone"
        private const val SLUG = "slug"

        /** Null in Hatch itself. A file the build did not check stops the app: it must never open as Hatch instead. */
        fun of(context: Context): StandaloneShell? {
            val file =
                try {
                    context.assets.open("hatch-app.json").use { it.readBytes() }
                } catch (_: FileNotFoundException) {
                    return null
                }
            return StandaloneShell(context, checkNotNull(StandaloneApp.read(file)) { "hatch-app.json in the app cannot be read" })
        }
    }
}

/** A shortcut of the icon of the app made for one App: the platform UI runs its command, on the app's screen. */
class ShortcutActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        (application as HatchApplication).shell.shortcut(intent.action)
        startActivity(Intent(this, ShellActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        finish()
    }
}
