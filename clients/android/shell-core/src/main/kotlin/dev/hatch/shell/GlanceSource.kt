package dev.hatch.shell

import dev.hatch.app.core.AppScope
import dev.hatch.app.core.HttpRequest
import dev.hatch.app.core.HttpTransport
import dev.hatch.app.core.PlatformClient
import dev.hatch.app.core.PlatformException
import dev.hatch.app.core.cancelledBy
import java.time.Instant
import java.util.concurrent.Executor

/** The native capabilities behind glances, by catalog id. */
object GlanceCapability {
    const val WIDGET = "widget"
    const val LIVE_ACTIVITY = "live-activity"
}

/** An App as the instance lists it. */
data class GlanceApp(
    val id: String,
    val slug: String,
    val name: String,
    /** The live deployment's version; null before the first. */
    val version: Int?,
    val archived: Boolean,
)

/** The glance capabilities the App's live deployment declares, and those of them in effect ([held]). */
data class GlanceGrants(val declared: Set<String>, val held: Set<String>)

/** One of an App's widgets: its id and its glance document (`docs/glance.md`), as decoded JSON. */
data class GlanceWidget(val id: String, val document: Map<*, *>)

/** One of an App's Live Activities. Times are milliseconds since the epoch. */
data class GlanceActivity(
    val id: String,
    val document: Map<*, *>,
    val active: Boolean,
    val startedAt: Long,
    val updatedAt: Long,
    val staleAt: Long?,
    /** When an ended activity leaves the screen; null: a while after it ended ([GlanceHost.endsAt]). */
    val dismissAt: Long?,
)

/** What a signed-in instance says about its Apps' glances now. Each call throws [PlatformException] or an IO error. */
interface GlanceSource {
    suspend fun apps(): List<GlanceApp>

    suspend fun grants(appId: String): GlanceGrants

    /** The App's widgets: none while it is archived or does not hold `widget`. */
    suspend fun widgets(appId: String): List<GlanceWidget>

    /** The App's activities. Not gated by the platform: the caller checks that the App holds `live-activity`. */
    suspend fun activities(appId: String): List<GlanceActivity>

    /** The user's theme; null for one a glance cannot be drawn in. */
    suspend fun theme(): GlanceSurface?

    /** The Apps the user gave a theme or an accent of their own. */
    suspend fun themedApps(): Set<String>

    /** What such an App is drawn in; null for a theme a glance cannot be drawn in, and an App that takes none now. */
    suspend fun theme(appId: String): GlanceSurface?
}

/** [GlanceSource] over the public platform RPCs, with the session [token]. */
class InstanceGlanceSource(
    private val origin: String,
    private val token: String,
    private val transport: HttpTransport,
    private val executor: Executor,
    private val answerMillis: Long = 20_000,
) : GlanceSource {
    private suspend fun unary(service: String, method: String, body: Map<String, Any?> = emptyMap(), longest: Long = PAGE_BYTES): Map<*, *> =
        blocking(executor, answerMillis) { cancellation ->
            PlatformClient(origin, { token }, transport.cancelledBy(cancellation)).unary("hatch.platform.v1.$service", method, body, longest)
        }

    override suspend fun apps(): List<GlanceApp> =
        objects(unary("AppService", "ListApps", longest = HttpRequest.MAX_BODY)["resources"]).mapNotNull(::app)

    private fun app(resource: Map<*, *>): GlanceApp? {
        // The summary is nested as GetApp nests its detail.
        val view = resource["view"] as? Map<*, *> ?: resource
        val id = view["id"] as? String ?: return null
        if (!AppScope.isAppId(id)) return null
        return GlanceApp(
            id,
            view["slug"] as? String ?: "",
            view["name"] as? String ?: "",
            (view["currentVersion"] as? Number)?.toInt(),
            view["status"] == "archived",
        )
    }

    override suspend fun grants(appId: String): GlanceGrants {
        val grants = unary("AppService", "ListNativeGrants", mapOf("id" to appId))["grants"] as? Map<*, *>
        val capabilities = objects(grants?.get("capabilities"))
        fun ids(keep: (Map<*, *>) -> Boolean) = capabilities.filter(keep).mapNotNull { it["capability"] as? String }.filter { it in GLANCES }.toSet()
        // `granted`: declared by the live deployment and granted; a lapsed or undeclared grant is not in effect.
        return GlanceGrants(ids { it["declared"] == true }, ids { it["state"] == "granted" })
    }

    override suspend fun widgets(appId: String): List<GlanceWidget> =
        pages("ListAppGlanceWidgets", "widgets", appId) { entry ->
            val id = entry["widgetId"] as? String ?: return@pages null
            GlanceWidget(id, entry["document"] as? Map<*, *> ?: return@pages null)
        }

    override suspend fun activities(appId: String): List<GlanceActivity> =
        // The platform keeps the ended ones, newest first: those that started too long ago to show ([GlanceHost.endsAt]) are not read.
        activities(appId, "active") { true } +
            (System.currentTimeMillis() - GlanceHost.LONGEST_MILLIS).let { oldest -> activities(appId, "ended") { it.startedAt >= oldest } }

    private suspend fun activities(appId: String, state: String, further: (GlanceActivity) -> Boolean): List<GlanceActivity> =
        pages("ListAppLiveActivities", "activities", appId, mapOf("state" to state), further) { entry ->
            val id = entry["id"] as? String ?: return@pages null
            val started = time(entry["startedAt"]) ?: return@pages null
            GlanceActivity(
                id,
                entry["document"] as? Map<*, *> ?: return@pages null,
                active = entry["state"] == "active",
                startedAt = started,
                updatedAt = time(entry["updatedAt"]) ?: started,
                staleAt = time(entry["staleAt"]),
                dismissAt = time(entry["dismissAt"]),
            )
        }

    override suspend fun theme(): GlanceSurface? =
        GlanceSurface.of(unary("ThemeService", "GetTheme", mapOf("resolve" to true))["resolved"] as? Map<*, *>)

    // Every one in a single answer.
    override suspend fun themedApps(): Set<String> =
        objects(unary("ThemeService", "ListAppThemes")["themes"]).mapNotNullTo(mutableSetOf()) { it["appId"] as? String }

    override suspend fun theme(appId: String): GlanceSurface? =
        try {
            GlanceSurface.of(unary("ThemeService", "GetAppTheme", mapOf("app" to appId, "resolve" to true))["resolved"] as? Map<*, *>)
        } catch (refusal: PlatformException) {
            // Its live version is no native App any more.
            if (refusal.says("aborted")) null else throw refusal
        }

    /**
     * Every entry of a list, or those up to the first page whose last entry
     * is not worth reading [further] from. What is missing from the answer
     * counts as gone, so a list that cannot be read whole throws.
     */
    private suspend fun <T : Any> pages(
        method: String,
        field: String,
        appId: String,
        filter: Map<String, Any?> = emptyMap(),
        further: (T) -> Boolean = { true },
        read: (Map<*, *>) -> T?,
    ): List<T> {
        val out = mutableListOf<T>()
        var cursor: String? = null
        while (true) {
            val body = mapOf("id" to appId, "limit" to PAGE) + filter + (cursor?.let { mapOf("cursor" to it) } ?: emptyMap())
            val answer = unary("AppService", method, body)
            val page = objects(answer[field]).mapNotNull(read)
            out += page
            val next = answer["nextCursor"] as? String ?: return out
            if (next == cursor) throw PlatformException("internal", message = "The instance's list does not go on.")
            if (page.isNotEmpty() && !further(page.last())) return out
            cursor = next
        }
    }

    private fun objects(value: Any?): List<Map<*, *>> = (value as? List<*>).orEmpty().mapNotNull { it as? Map<*, *> }

    private fun time(value: Any?): Long? = (value as? String)?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() }

    private companion object {
        val GLANCES = setOf(GlanceCapability.WIDGET, GlanceCapability.LIVE_ACTIVITY)
        const val PAGE = 50

        /** A page of [PAGE] documents of 16 KiB, and what is around them. */
        const val PAGE_BYTES = 2L * 1024 * 1024
    }
}
