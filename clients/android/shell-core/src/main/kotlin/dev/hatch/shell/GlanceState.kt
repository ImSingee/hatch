package dev.hatch.shell

import dev.hatch.app.core.AppScope
import dev.hatch.app.core.Json
import java.io.File
import java.io.IOException

/** Which App's widget a placed home-screen widget shows. */
data class GlancePlacement(val appId: String, val widgetId: String)

/** What the device keeps to draw an App's placed widgets. */
data class GlanceAppContent(
    val name: String,
    val slug: String,
    /** The App's documents by widget id, as decoded JSON. */
    val documents: Map<String, Map<*, *>>,
)

/** A Live Activity the device shows as a notification, or that the user swiped away ([dismissed]). */
data class GlanceNotification(
    val appId: String,
    val appName: String,
    val slug: String,
    val activity: GlanceActivity,
    val dismissed: Boolean = false,
    /** Its `staleAt` had passed when it was read: shown as out of date. */
    val stale: Boolean = false,
)

/**
 * What the device keeps for one instance's glances, for the account
 * [user] signed in when it was read. Only the placements outlive the end of
 * an App's grant or of the session: everything an App sent goes with those.
 */
data class GlanceState(
    val origin: String,
    val user: String,
    /** By the system's widget id. */
    val placements: Map<Int, GlancePlacement> = emptyMap(),
    /** The placed Apps that may show widgets, by id; one that may not (any more) is absent, and in [refused]. */
    val apps: Map<String, GlanceAppContent> = emptyMap(),
    /** Placed Apps the instance said may not show widgets: archived, deleted, or without the grant. */
    val refused: Set<String> = emptySet(),
    val notifications: Map<String, GlanceNotification> = emptyMap(),
    /** Apps that may show Live Activities. */
    val activityApps: Set<String> = emptySet(),
    /** What each App's live deployment declares, by its version: read again only when that changes. */
    val declared: Map<String, Declared> = emptyMap(),
    val surface: GlanceSurface? = null,
    /** Of the Apps shown here, those the user gave a theme of their own. */
    val appSurfaces: Map<String, GlanceSurface> = emptyMap(),
) {
    data class Declared(val version: Int, val capabilities: Set<String>)

    /** What an App's glances are drawn in; null for the built-in theme. */
    fun surfaceOf(appId: String): GlanceSurface? = appSurfaces[appId] ?: surface

    /** Whether anything here can change on the instance while the app is closed. */
    val needsRefresh: Boolean
        get() = placements.isNotEmpty() || activityApps.isNotEmpty() || notifications.isNotEmpty()

    /** This without anything an App sent: what stays once the session ended without a sign-out. */
    fun emptied() = GlanceState(origin, user, placements)

    /** This without anything of an App that is not [own]. */
    fun only(own: (appId: String) -> Boolean) =
        copy(
            placements = placements.filterValues { own(it.appId) },
            apps = apps.filterKeys(own),
            refused = refused.filter(own).toSet(),
            notifications = notifications.filterValues { own(it.appId) },
            activityApps = activityApps.filter(own).toSet(),
            declared = declared.filterKeys(own),
        )

    fun json(): Map<String, Any?> =
        mapOf(
            "version" to VERSION,
            "origin" to origin,
            "user" to user,
            "placements" to placements.map { (id, at) -> mapOf("id" to id, "app" to at.appId, "widget" to at.widgetId) },
            "apps" to apps.mapValues { (_, app) -> mapOf("name" to app.name, "slug" to app.slug, "documents" to app.documents) },
            "refused" to refused.toList(),
            "notifications" to
                notifications.values.map {
                    mapOf(
                        "app" to it.appId,
                        "appName" to it.appName,
                        "slug" to it.slug,
                        "dismissed" to it.dismissed,
                        "stale" to it.stale,
                        "id" to it.activity.id,
                        "document" to it.activity.document,
                        "active" to it.activity.active,
                        "startedAt" to it.activity.startedAt,
                        "updatedAt" to it.activity.updatedAt,
                        "staleAt" to it.activity.staleAt,
                        "dismissAt" to it.activity.dismissAt,
                    )
                },
            "activityApps" to activityApps.toList(),
            "declared" to declared.mapValues { (_, at) -> mapOf("version" to at.version, "capabilities" to at.capabilities.toList()) },
            "surface" to surface?.json(),
            "appSurfaces" to appSurfaces.mapValues { (_, surface) -> surface.json() },
        )

    companion object {
        private const val VERSION = 1

        /** Null for anything this build did not write: the next sync reads it all again, but for the placements. */
        fun from(value: Any?): GlanceState? {
            val map = value as? Map<*, *> ?: return null
            if ((map["version"] as? Number)?.toInt() != VERSION) return null
            fun strings(value: Any?) = (value as? List<*>).orEmpty().filterIsInstance<String>().toSet()
            return GlanceState(
                map["origin"] as? String ?: return null,
                map["user"] as? String ?: return null,
                placements =
                    maps(map["placements"]).mapNotNull { entry ->
                        val id = (entry["id"] as? Number)?.toInt() ?: return@mapNotNull null
                        val app = (entry["app"] as? String)?.takeIf(AppScope::isAppId) ?: return@mapNotNull null
                        id to GlancePlacement(app, entry["widget"] as? String ?: return@mapNotNull null)
                    }.toMap(),
                apps =
                    entries(map["apps"]).mapNotNull { (id, app) ->
                        val documents = entries(app["documents"]).associate { (widget, document) -> widget to document }
                        id to GlanceAppContent(app["name"] as? String ?: "", app["slug"] as? String ?: "", documents)
                    }.toMap(),
                refused = strings(map["refused"]),
                notifications = maps(map["notifications"]).mapNotNull(::notification).associateBy { it.activity.id },
                activityApps = strings(map["activityApps"]),
                declared =
                    entries(map["declared"]).mapNotNull { (id, at) ->
                        id to Declared((at["version"] as? Number)?.toInt() ?: return@mapNotNull null, strings(at["capabilities"]))
                    }.toMap(),
                surface = GlanceSurface.from(map["surface"]),
                appSurfaces =
                    entries(map["appSurfaces"]).mapNotNull { (id, surface) -> GlanceSurface.from(surface)?.let { id to it } }.toMap(),
            )
        }

        private fun notification(entry: Map<*, *>): GlanceNotification? {
            fun time(name: String) = (entry[name] as? Number)?.toLong()
            val started = time("startedAt") ?: return null
            return GlanceNotification(
                entry["app"] as? String ?: return null,
                entry["appName"] as? String ?: "",
                entry["slug"] as? String ?: "",
                GlanceActivity(
                    entry["id"] as? String ?: return null,
                    entry["document"] as? Map<*, *> ?: return null,
                    entry["active"] == true,
                    started,
                    time("updatedAt") ?: started,
                    time("staleAt"),
                    time("dismissAt"),
                ),
                entry["dismissed"] == true,
                entry["stale"] == true,
            )
        }

        private fun maps(value: Any?) = (value as? List<*>).orEmpty().mapNotNull { it as? Map<*, *> }

        private fun entries(value: Any?): List<Pair<String, Map<*, *>>> =
            (value as? Map<*, *>).orEmpty().mapNotNull { (key, item) -> (item as? Map<*, *>)?.let { key.toString() to it } }
    }
}

/** Where each instance's [GlanceState] is kept: one file in a directory of the instance's own. Blocks. */
class GlanceFiles(private val directory: File) {
    private fun file(origin: String) = File(File(directory, InstanceKeys.of(origin)), FILE)

    fun readAll(): List<GlanceState> =
        directory.listFiles(File::isDirectory).orEmpty().mapNotNull { instance ->
            val state = runCatching { GlanceState.from(Json.parse(File(instance, FILE).readText())) }.getOrNull()
            // A file under another instance's name is nobody's.
            state?.takeIf { InstanceKeys.of(it.origin) == instance.name }
        }

    fun write(state: GlanceState) {
        val file = file(state.origin)
        val parent = file.parentFile!!
        if (!parent.isDirectory && !parent.mkdirs()) throw IOException("Could not make the instance's glance directory.")
        val partial = File(parent, "$FILE.partial")
        partial.writeText(Json.stringify(state.json()))
        if (!partial.renameTo(file)) throw IOException("Could not keep the instance's glances.")
    }

    fun delete(origin: String) {
        if (!file(origin).parentFile!!.deleteRecursively()) throw IOException("Some of the instance's glances are still on the device.")
    }

    private companion object {
        const val FILE = "glances.json"
    }
}
