package dev.hatch.app.core

import java.io.File

/**
 * The Desk's run rules for a phone or tablet, without the engines: which
 * Apps run, which one goes first when the limit needs a place, and which
 * have waited off screen long enough to stop. A port of the web Desk's
 * `AppSessionStore` (`src/components/desk/app-sessions.tsx`), as the iOS
 * runtime's `RunLedger`:
 * - one engine per App; opening a running App shows it again;
 * - at the limit (3 on a phone, 6 on a tablet) the App shown least
 *   recently stops first (an App on screen counts as shown now);
 * - an App off screen (its page closed, or the whole app in the
 *   background) starts its background time; when it has waited the user's
 *   background minutes it stops;
 * - an App others on the network reach is held: it neither stops for being
 *   off screen nor gives its place to another, and as few as [HELD_LIMIT] are;
 * - a stopped App's route is remembered, so it reopens there.
 *
 * Times are milliseconds on any clock that only moves forward.
 */
class RunLedger(limit: Int, backgroundMinutes: Int = DEFAULT_BACKGROUND_MINUTES) {
    companion object {
        const val PHONE_LIMIT = 3
        const val TABLET_LIMIT = 6
        const val DEFAULT_BACKGROUND_MINUTES = 5

        /** Apps held at once: a phone's memory has room for few engines that nothing ends. */
        const val HELD_LIMIT = 2
    }

    var limit = maxOf(1, limit)
        private set

    /**
     * Raises the limit to [limit] (a foldable opened into a tablet), never
     * lowers it: folding back stops none of the Apps it runs, since the
     * device's memory did not change.
     */
    fun raiseLimit(limit: Int) {
        this.limit = maxOf(this.limit, limit)
    }
    var backgroundTimeoutMillis = maxOf(1, backgroundMinutes) * 60_000L
        private set

    private val runningApps = mutableListOf<String>()
    val running: List<String>
        get() = runningApps.toList()

    private val shownAt = mutableMapOf<String, Long>()
    private val hiddenAt = mutableMapOf<String, Long>()
    private val held = mutableSetOf<String>()
    private var visible = emptySet<String>()
    private val remembered = mutableMapOf<String, String>()
    private val routes = mutableMapOf<String, String>()
    private var clock = 0L

    fun setBackgroundMinutes(minutes: Int) {
        backgroundTimeoutMillis = maxOf(1, minutes) * 60_000L
    }

    private fun tick() = ++clock

    fun isRunning(app: String) = app in runningApps

    /** The route an App reopens at: its live one while it runs, else the one it had when it stopped. */
    fun route(app: String): String? = routes[app] ?: remembered[app]

    fun setRoute(route: String, app: String) {
        if (isRunning(app)) routes[app] = route
    }

    /** Starts `app` and returns the Apps to stop for it, least recently shown first. */
    fun start(app: String, route: String, now: Long): List<String> {
        if (isRunning(app)) return emptyList()
        val victims = mutableListOf<String>()
        while (runningApps.size >= limit) {
            val victim = runningApps.filter { it !in held }.minByOrNull { rank(it) } ?: break
            victims.add(victim)
            stopped(victim)
        }
        runningApps.add(app)
        routes[app] = route
        remembered.remove(app)
        shownAt[app] = tick()
        if (app !in visible) hiddenAt[app] = now
        return victims
    }

    private fun rank(app: String): Double = if (app in visible) Double.POSITIVE_INFINITY else (shownAt[app] ?: 0L).toDouble()

    private fun stopped(app: String) {
        routes[app]?.let { remembered[app] = it }
        runningApps.remove(app)
        routes.remove(app)
        hiddenAt.remove(app)
        shownAt.remove(app)
        held.remove(app)
    }

    /** Whether [app] may be held: it is, or there is room. */
    fun mayHold(app: String) = app in held || held.size < HELD_LIMIT

    /** Holds [app] from now on, or no longer: off screen, its time there begins then. False when as many as may be are held. */
    fun hold(app: String, hold: Boolean, now: Long): Boolean {
        if (hold) return mayHold(app).also { if (it) held += app }
        if (held.remove(app)) hiddenAt.computeIfPresent(app) { _, _ -> now }
        return true
    }

    /** Stops `app` (closed, failed, or signed out) and remembers its route. */
    fun stop(app: String) {
        if (isRunning(app)) stopped(app)
    }

    /** Forgets everything (another instance or account). */
    fun reset() {
        runningApps.clear()
        shownAt.clear()
        hiddenAt.clear()
        held.clear()
        visible = emptySet()
        remembered.clear()
        routes.clear()
    }

    /** Which Apps are on screen now. */
    fun setVisible(apps: Set<String>, now: Long) {
        for (app in runningApps) {
            if (app in apps) hiddenAt.remove(app) else if (app !in hiddenAt) hiddenAt[app] = now
            if ((app in apps) != (app in visible)) shownAt[app] = tick()
        }
        visible = apps
    }

    /** Stops every App that has waited off screen for the background time; returns them and when the next is due. */
    fun stopWaiting(now: Long): Pair<List<String>, Long?> {
        fun due(app: String) = if (app in held) null else hiddenAt[app]?.let { it + backgroundTimeoutMillis }
        val expired = runningApps.filter { app -> due(app)?.let { it <= now } == true }
        expired.forEach { stopped(it) }
        val next = runningApps.mapNotNull(::due).minOrNull()
        return expired to next
    }
}

/**
 * Everything a runtime sets on an NSH view before it runs an App's package.
 * Built in one place, so every engine gets the same limits and a grant made
 * the same way: the host calls plus the App's native capabilities.
 */
data class EngineSetup(
    val heapMegabytes: Int,
    /** The capabilities document for `setGrantedCapabilities`: never null. */
    val grant: String,
    /** `host.params`: the platform, the route the App opens at, the package's build and the theme its first frame draws in. */
    val params: Map<String, Any>,
    val storageDirectory: File,
    val cacheDirectory: File,
) {
    companion object {
        /** The JS heap of one engine, as on the web Desk. */
        const val HEAP_MEGABYTES = 96

        /** The JS heap of one widget's engine: a Desk runs up to 12 of them. */
        const val WIDGET_HEAP_MEGABYTES = 32

        fun of(
            platform: String,
            route: String,
            packageBuild: Int,
            appId: String,
            /** The signed-in account's directory on this instance (`AppStorage`). */
            accountDirectory: File,
            cacheRoot: File,
            /** The native capabilities the App holds, from the description its package came with. */
            grants: NativeGrants,
            /** Set for one of the App's Desk widgets. */
            widget: WidgetSurface? = null,
            /** The NSH theme (JSON text): an App that asks for it (`hatch.theme.get`) has drawn before it hears. */
            themeJson: String? = null,
            /** The App's own session, with the calls of `device` (`HostCalls.deviceNames`). */
            device: Boolean = false,
        ): EngineSetup {
            val theme = HostBridge.theme(themeJson)?.let { mapOf("theme" to it) }.orEmpty()
            val params = mapOf("platform" to platform, "route" to route, "packageBuild" to packageBuild) + theme
            return EngineSetup(
                heapMegabytes = if (widget == null) HEAP_MEGABYTES else WIDGET_HEAP_MEGABYTES,
                grant = HostCalls.grant(grants, widget = widget != null, device = device),
                params =
                    if (widget == null) params
                    else params + mapOf("surface" to "widget:${widget.widgetId}", "units" to mapOf("w" to widget.width, "h" to widget.height)),
                // Placements are apart by the host contract: each keeps its own.
                storageDirectory =
                    if (widget == null) File(accountDirectory, "storage/$appId")
                    else File(accountDirectory, "widget-storage/$appId/${widget.placementId}"),
                cacheDirectory = File(cacheRoot, "nsh"),
            )
        }
    }
}

/**
 * One of an App's Desk widgets, run by an engine of its own
 * (`host.params.surface` `widget:<id>`, `host.params.units`).
 */
class WidgetSurface private constructor(
    /** The widget's id in the App's manifest. */
    val widgetId: String,
    /** The Desk placement: letters, digits, `_` and `-` only, as it names a directory. */
    val placementId: String,
    /** Grid units: 1 to 12 columns, 1 to 100 rows. */
    val width: Int,
    val height: Int,
) {
    companion object {
        // As long as the Desk sends (an App's manifest sets no length; `desk.ts` keeps ids to 191).
        private val NAME = Regex("[A-Za-z0-9_-]{1,191}")

        /** Null for an id or placement that is not a plain name, or units off the grid. */
        fun of(widgetId: String, placementId: String, width: Int, height: Int): WidgetSurface? =
            if (isName(widgetId) && isName(placementId) && width in 1..12 && height in 1..100) {
                WidgetSurface(widgetId, placementId, width, height)
            } else null

        fun isName(value: String): Boolean = NAME.matches(value)
    }
}

/** A stable directory name for an instance origin (FNV-1a 64, as on iOS). */
object InstanceKey {
    fun of(origin: String): String {
        var hash = -0x340d631b7bdddcdbL
        for (byte in origin.lowercase().toByteArray()) {
            hash = hash xor (byte.toLong() and 0xff)
            hash *= 0x100000001b3L
        }
        return java.lang.Long.toUnsignedString(hash, 16)
    }
}
