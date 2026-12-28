package dev.hatch.shell

/** Where the app made for one App keeps the slug it learned last. */
interface SlugStore {
    fun read(): String?

    fun write(value: String)
}

/**
 * Where the links go in the app made for one App: to that App here, and to
 * Hatch for everything else of an instance. The same rules as
 * `StandaloneHost.swift` and the desktop's `standalone.rs`
 * (`docs/platform-ui-host.md`, "The application of one App").
 *
 * Runs on the host's single thread.
 */
class StandaloneLinks(val app: StandaloneApp, private val store: SlugStore) {
    /**
     * The App a learned slug is kept for. One kept by an earlier build that
     * was made for another App, or for this one under another slug, says
     * nothing in this build.
     */
    private val made = "${app.origin}\n${app.id}\n${app.slug}\n"

    /** The slug the App has: the one learned last, at an earlier start perhaps, or else the one it had when the app was built. */
    private var slug = store.read()?.takeIf { it.startsWith(made) }?.removePrefix(made) ?: app.slug

    /** Whether it was learned since this start. Until then the App may have another one, and [slug] may be another App's. */
    private var known = false

    /** A link taken for this App before that. */
    private var guessed: HatchLink? = null

    /** Opens a link that is not this App's. */
    var leave: (HatchLink) -> Unit = {}

    /** Whether [link] opens in this app; any other goes to [leave]. `/`, which only brings an app to the front, opens nothing. */
    fun takes(link: HatchLink): Boolean {
        if (app.opens(link, slug)) {
            if (!known) guessed = link
            return true
        }
        if (link.path != "/") hand(link)
        return false
    }

    /**
     * The App's slug is [now]: the UI opens it, or the instance listed it,
     * which may come first after a rename. It is kept, as a link to it may
     * start the app. A link that was taken for the App under the slug it had
     * before may turn out to be another App's, which has that slug since:
     * that one leaves, and the UI leaves its route alone.
     */
    fun learned(now: String) {
        if (now != slug) store.write(made + now)
        slug = now
        known = true
        guessed?.takeUnless { app.opens(it, now) }?.let(::hand)
        guessed = null
    }

    /** The App asked to open the App [slug] at [route]: whether that is another one, which leaves. */
    fun leaves(slug: String, route: String): Boolean {
        val home = HatchLink(app.origin, "/app/$slug")
        if (app.opens(home, this.slug)) return false
        val there = HatchLink(app.origin, if (route.isEmpty()) home.path else "${home.path}#$route")
        // A route no link can carry gives way to the App's home.
        hand(if (HatchLinks.parse(HatchLinks.write(there), allowLoopbackHttp = true) != null) there else home)
        return true
    }

    private fun hand(link: HatchLink) = leave(link.copy(instance = link.instance ?: app.origin))
}

/** [source] with this app's App alone, whose slug the [links] go by. */
class StandaloneGlanceSource(private val source: GlanceSource, private val links: StandaloneLinks) : GlanceSource by source {
    override suspend fun apps(): List<GlanceApp> =
        source.apps().filter { it.id == links.app.id }.onEach { if (it.slug.isNotEmpty()) links.learned(it.slug) }
}
