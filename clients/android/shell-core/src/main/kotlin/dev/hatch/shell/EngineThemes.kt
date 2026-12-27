package dev.hatch.shell

import dev.hatch.app.core.AppScope
import dev.hatch.app.core.Json
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/** A theme as an instance answers it (`GET /api/theme/native`). */
class NativeTheme
private constructor(
    /** The answer, as it is kept for the next start. */
    internal val answer: String,
    /** Another one whenever the theme is. */
    val key: String,
    /** As NSH draws it (`cssVars`). */
    val nsh: Map<String, Any?>,
    val ground: ThemeGround,
) {
    override fun equals(other: Any?): Boolean = other is NativeTheme && other.key == key

    override fun hashCode(): Int = key.hashCode()

    companion object {
        /** Null for an answer with no usable theme. */
        fun of(answer: String): NativeTheme? {
            val answered = runCatching { Json.parse(answer) as? Map<*, *> }.getOrNull() ?: return null
            val key = answered["key"] as? String ?: return null
            val theme = answered["theme"] as? Map<*, *> ?: return null
            val colors = (theme["cssVars"] as? Map<*, *>)?.get("light") as? Map<*, *> ?: return null
            @Suppress("UNCHECKED_CAST")
            return NativeTheme(
                answer,
                key,
                theme as Map<String, Any?>,
                ThemeGround.of(colors["background"] as? String, isDark = answered["appearance"] == "dark"),
            )
        }
    }
}

/**
 * What a theme is drawn on where nothing is drawn yet ([color], `0xRRGGBB`),
 * and whether what the system draws over it, its bars, is light.
 */
data class ThemeGround(val color: Int, val isDark: Boolean) {
    /** [color], opaque, as a view takes it. */
    val argb: Int
        get() = color or (0xFF shl 24)

    companion object {
        /** The built-in theme's: the picker's, and an instance's whose theme was not read. */
        val BUILT_IN = ThemeGround(0xEDEBE6, isDark = false)

        /** The built-in color for a [background] that is not `#RRGGBB`. */
        fun of(background: String?, isDark: Boolean) =
            ThemeGround(background?.takeIf(HEX::matches)?.drop(1)?.toInt(16) ?: BUILT_IN.color, isDark)

        private val HEX = Regex("#[0-9a-fA-F]{6}")
    }
}

/**
 * The themes one signed-in engine and its App sessions are drawn in
 * (`docs/app-native-runtime.md`, "Themes in the native hosts"): the user's
 * own, and that of each native App, which is the user's own until they give
 * the App another.
 *
 * Runs on [scope]'s single thread, as [PlatformEngineHost] does.
 */
class EngineThemes(
    private val origin: String,
    /** The App the platform UI is drawn as: in the app made for one App. */
    private val own: String?,
    private val client: InstanceClient,
    /** The account's own directory, which a sign-out takes away. */
    private val directory: File?,
    private val scope: CoroutineScope,
    private val token: () -> String?,
    /** The platform UI's theme was read. */
    private val ownRead: (NativeTheme) -> Unit,
    /** The theme of an App changed. */
    private val appChanged: (appId: String, NativeTheme) -> Unit,
    /** What the status bar lies on, and what shows until something is drawn; and what the navigation bar lies on. */
    private val groundRead: (ThemeGround, below: ThemeGround) -> Unit,
) {
    /** What is known of one theme. */
    private class Entry {
        var theme: NativeTheme? = null

        /** The read [theme] came from, and the newest one, by their numbers. */
        var kept = 0
        var newest = 0

        /** The newest read, and how many are under way. */
        var read: Job? = null
        var underWay = 0
    }

    /** By App id; null for the user's own. */
    private val entries = mutableMapOf<String?, Entry>()

    /** How many reads began: a higher number is a later one, whatever it reads. */
    private var reads = 0

    /** The App that has the whole screen, as the platform UI says. */
    private var shown: String? = null
    private var stopped = false

    /** The theme read last for [appId] (null: the user's own), by this engine or for an App by one before it. */
    fun current(appId: String?): NativeTheme? {
        entries[appId]?.theme?.let { return it }
        if (stopped) return null
        val theme = file(appId)?.let { runCatching { it.readText() }.getOrNull() }?.let(NativeTheme::of) ?: return null
        entry(appId).theme = theme
        return theme
    }

    /** The theme an App starts in: its own as far as it is known, else the user's. */
    fun starting(appId: String): NativeTheme? = current(appId) ?: current(own)

    /**
     * The theme of an App: the one read last at once, which is why an App
     * that starts begins a read of its own ([startsApp]), else the first one.
     * An App whose theme does not read is drawn in the user's.
     */
    suspend fun theme(appId: String): NativeTheme? {
        current(appId)?.let { return it }
        if (entries[appId]?.read == null) read(appId)
        entries[appId]?.read?.join()
        return current(appId) ?: ownTheme()
    }

    /** The platform UI's, once the newest read of it ended. */
    suspend fun ownTheme(): NativeTheme? {
        entries[own]?.read?.join()
        return current(own)
    }

    /** An App starts: its theme is read while its package is checked, once for all its widgets that start together. */
    fun startsApp(appId: String) {
        if ((entries[appId]?.underWay ?: 0) == 0) read(appId)
    }

    /** The App that has the whole screen, or none: what the system draws over it goes with it. */
    fun shows(appId: String?) {
        shown = appId
        tellGround()
        if (appId != null && current(appId) == null) startsApp(appId)
    }

    /** Reads the platform UI's theme, and after it those of [apps] and of the App that shows. The platform UI hears of its own even if it is the same ([always]): it asked. */
    fun refresh(apps: Set<String>, always: Boolean) {
        read(own, always)
        for (app in apps + setOfNotNull(shown)) if (app != own) read(app)
    }

    fun stop() {
        stopped = true
        for (entry in entries.values) entry.read?.cancel()
    }

    private fun entry(appId: String?) = entries.getOrPut(appId, ::Entry)

    /**
     * Keeps and tells what it reads, unless a read begun after it was kept
     * or its session ended. A read that brings none ends with the ones
     * before it: who waits for the newest gets what they bring.
     */
    private fun read(appId: String?, always: Boolean = false) {
        if (stopped) return
        val token = token() ?: return
        val entry = entry(appId)
        reads += 1
        val read = reads
        entry.newest = read
        entry.underWay += 1
        val previous = entry.read
        entry.read =
            scope.launch(CallScope.none) {
                val fetched = client.theme(origin, token, appId)
                entry.underWay -= 1
                if (fetched == null) {
                    previous?.join()
                } else if (!stopped && this@EngineThemes.token() == token && read > entry.kept) {
                    entry.kept = read
                    val had = entry.theme
                    if (appId == own && had != null) if (had == fetched) readIdle(read) else forgetIdle(read)
                    keep(appId, fetched, always)
                }
            }
    }

    private fun keep(appId: String?, theme: NativeTheme, always: Boolean) {
        val changed = current(appId) != theme
        entry(appId).theme = theme
        if (changed) save(appId, theme)
        if (appId == own || appId == shown) tellGround()
        if (appId == own && (changed || always)) ownRead(theme)
        if (appId != null && changed) appChanged(appId, theme)
    }

    /** The Apps a theme is kept for and not read since the read [before]: a change reads those that run at once. */
    private fun idle(before: Int): Set<String> {
        val files = directory?.let { File(it, DIRECTORY).listFiles() }.orEmpty()
        val kept = files.filter { it.extension == "json" }.map { it.nameWithoutExtension } + entries.keys.filterNotNull()
        return kept.filterTo(mutableSetOf()) { it != own && (entries[it]?.newest ?: 0) < before }
    }

    /** One of them may have been given a theme, or the one it has was edited. */
    private fun readIdle(before: Int) {
        for (appId in idle(before)) if (current(appId) != null) read(appId)
    }

    /**
     * The user has another theme, and so has each App they gave none: what
     * was read of the Apps before is not what they start in now. The one that
     * shows is read again, as is one that is being read.
     */
    private fun forgetIdle(before: Int) {
        for (appId in idle(before)) {
            file(appId)?.delete()
            val entry = entries[appId] ?: continue
            entry.theme = null
            entry.kept = before
            if (entry.underWay > 0 || appId == shown) read(appId) else entry.read = null
        }
    }

    /**
     * Tells what the bars lie on now, if a theme says. An App has the screen
     * only down to the platform UI's bottom bar: wherever that has no such
     * bar, it has its sections beside the App, and tells of none.
     */
    internal fun tellGround() {
        val whole = current(own)
        (shown?.let(::current) ?: whole)?.let { groundRead(it.ground, whole?.ground ?: ThemeGround.BUILT_IN) }
    }

    private fun file(appId: String?): File? =
        if (appId == null || directory == null || !AppScope.isAppId(appId)) null else File(directory, "$DIRECTORY/$appId.json")

    private fun save(appId: String?, theme: NativeTheme) {
        val file = file(appId) ?: return
        // Without the file, the next start waits for its first read.
        runCatching {
            file.parentFile?.mkdirs()
            val next = File(file.path + ".new")
            next.writeText(theme.answer)
            next.renameTo(file)
        }
    }

    private companion object {
        const val DIRECTORY = ".themes"
    }
}
