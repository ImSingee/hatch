package dev.hatch.shell

import dev.hatch.app.core.AppScope
import dev.hatch.app.core.Json

/**
 * The App an app of its own is made for: `app` of the `hatch-app.json` that
 * `scripts/prepare-app.ts` puts in the assets. Hatch itself has no such file.
 * `packages/hatch-platform-api/standalone-app-vectors.json` holds the cases
 * every reader runs.
 */
data class StandaloneApp(
    /** The instance's origin, as [InstanceOrigin] writes it. */
    val origin: String,
    /** The App's id there, which a rename leaves as it is. */
    val id: String,
    /** Its slug and name when the app was built. */
    val slug: String,
    val name: String,
) {
    val json: Map<String, Any?>
        get() = mapOf("origin" to origin, "id" to id, "slug" to slug, "name" to name)

    /** Whether [appId] on [origin] is this App: a build for another one may have run under the same application id before. */
    fun isOwn(origin: String, appId: String) = origin == this.origin && appId == id

    /**
     * Whether [link] opens in this app: this App, under [slug], or named by
     * its id, as this app's own widgets, activities and alarms do
     * ([GlanceHost.appPath]): one may be from before the App was renamed.
     */
    internal fun opens(link: HatchLink, slug: String): Boolean {
        if (link.instance != null && link.instance != origin) return false
        val linked = HatchLinks.appSlug(link.path) ?: return false
        return linked == slug || HatchLinks.appId(link.path) == id
    }

    companion object {
        /** Null when [file] is not one the build takes. */
        fun read(file: ByteArray): StandaloneApp? {
            val root = runCatching { Json.parse(String(file)) }.getOrNull() as? Map<*, *> ?: return null
            if ((root["version"] as? Number)?.toDouble() != 1.0) return null
            val app = root["app"] as? Map<*, *> ?: return null
            return StandaloneApp(
                origin = (app["origin"] as? String)?.takeIf { InstanceOrigin.normalize(it) == it } ?: return null,
                id = (app["id"] as? String)?.takeIf(AppScope::isAppId) ?: return null,
                slug = (app["slug"] as? String)?.takeIf(AppScope::isAppId) ?: return null,
                name = (app["name"] as? String)?.takeIf { it.isNotBlank() } ?: return null,
            )
        }

        /**
         * The instance picker's calls that change or leave the one instance
         * this app has. Its sign-in stays.
         */
        internal val REFUSED = setOf(HostCall.InstancesAdd, HostCall.InstancesRemove, HostCall.InstancesSelect)

        /**
         * What this app implements, out of what Hatch does: nothing that
         * shows another App, a page of the instance, a list of Apps or
         * another instance, and the commands of its icon's shortcuts.
         */
        internal fun capabilities(implemented: Set<Capability>): Set<Capability> =
            implemented -
                setOf(Capability.InstancesChoose, Capability.Pages, Capability.Widgets, Capability.NotificationsDeleted, Capability.AppThemes, Capability.Servers) +
                Capability.Commands
    }
}
