package dev.hatch.shell

import dev.hatch.app.core.GlanceActionRequest
import dev.hatch.app.core.PlatformException
import dev.hatch.app.core.glance.GlanceDocument
import java.io.IOException
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/** What a placed home-screen widget draws. */
sealed class GlanceWidgetView {
    /** The session of the instance it shows ended: signing in again brings it back. */
    data class SignedOut(val origin: String) : GlanceWidgetView()

    /** The App may not show widgets: archived, deleted, or without the grant. */
    data object Refused : GlanceWidgetView()

    /** Nothing to draw yet: not read, or the App has no layout under this id. */
    data class Empty(val origin: String, val appId: String, val slug: String, val name: String) : GlanceWidgetView()

    data class Shown(
        val origin: String,
        /** The user it is drawn for: a tap on it runs for that account only. */
        val account: String,
        val appId: String,
        val slug: String,
        val name: String,
        val widgetId: String,
        val document: Map<*, *>,
        /** Null: the built-in theme. */
        val surface: GlanceSurface?,
    ) : GlanceWidgetView() {
        /** What its buttons carry, for [GlanceHost.tapped]. */
        val owner: String
            get() = GlanceHost.owner(origin, account)
    }
}

/**
 * A widget the user can place: an App's, on an instance [account] is signed
 * in to. [asked] orders it with the syncs: one that ended later knows better.
 */
data class GlanceChoice(val origin: String, val account: String, val app: GlanceApp, val widget: GlanceWidget, val asked: Int)

/** One instance's choices; [failed] when it did not answer. */
data class GlanceChoices(val origin: String, val choices: List<GlanceChoice>, val failed: Boolean) {
    /** What [choice] says under its App's name: the widget, and the App's slug where another App here has that name. */
    fun detail(choice: GlanceChoice): String =
        if (choices.none { it.app.id != choice.app.id && it.app.name.trim() == choice.app.name.trim() }) choice.widget.id
        else "${choice.widget.id} · ${choice.app.slug}"
}

/** What the system shows for [GlanceHost]. */
interface GlanceSystem {
    /** Every widget on the home screen, with something chosen or not. */
    fun widgets(): Set<Int>

    /** Draws these placed widgets again, from [GlanceHost.views]. */
    fun widgetsChanged(ids: Set<Int>)

    /** Shows [notification] or updates the one of the same activity; [alert]: it just started. */
    fun show(origin: String, notification: GlanceNotification, surface: GlanceSurface?, alert: Boolean)

    fun cancel(origin: String, activityId: String)

    /** The activities whose notification is up now, out of [origin]'s. */
    fun shown(origin: String): Set<String>

    /** Whether anything has to be read again while the app is closed. */
    fun refreshNeeded(needed: Boolean)
}

/** How a sync ended. */
enum class GlanceSync {
    Done,

    /** Some of it could not be read: what the device kept for that stays, to be tried again. */
    Incomplete,
}

/**
 * The home-screen widgets and Live Activity notifications of every instance
 * signed in to. Android gets no push (`docs/glance.md`, "Android"), so what
 * they show is read from the instance ([sync]) and kept on the device.
 *
 * What may be shown is decided here, from what the instance says about each
 * App: only an App that holds the capability's grant, is not archived and
 * whose session and account are still the ones it was read with. An instance
 * that does not answer changes nothing, nor does a proxy that answers for it
 * ([PlatformException.guessed]).
 *
 * Not thread-safe: everything runs on [scope]'s single thread (the main
 * thread in the app), but for [views], which any thread reads.
 */
class GlanceHost(
    private val files: GlanceFiles,
    private val scope: CoroutineScope,
    /** An instance's session: its token and user, while it has one. */
    private val session: (origin: String) -> Pair<String, HostUser>?,
    private val source: (origin: String, token: String) -> GlanceSource,
    private val system: GlanceSystem,
    /** The instance refused the session's token. */
    private val refused: (origin: String, token: String) -> Unit,
    private val now: () -> Long = System::currentTimeMillis,
    private val io: CoroutineContext = Dispatchers.IO,
    private val failed: (origin: String, error: Exception) -> Unit = { _, _ -> },
    /** Whether this app is for the App at all: the one made for one App may hold what an earlier build, for another, left. */
    private val own: (origin: String, appId: String) -> Boolean = { _, _ -> true },
) {
    /** One instance's glances. */
    private class Line {
        var state: GlanceState? = null

        /** Bumped when what is kept is cleared: a sync that began before writes nothing. */
        var generation = 0

        /** Whether the last sync read all of it. */
        var complete = false

        /** The Apps a sync found gone, archived or without the widget grant, and when ([clock]) it last did. */
        val withdrawn = mutableMapOf<String, Int>()

        /** The Apps the last sync listed, and when it asked: one that is not among them was deleted, also one no sync had seen. */
        var listed = 0 to emptySet<String>()

        /** One sync at a time; one asked for meanwhile waits, and those asked for after it share that one. */
        val turn = Mutex()
        var waiting: Deferred<GlanceSync>? = null

        /** Writes take turns, and each writes what is kept by then. */
        val writing = Mutex()

        /** The last write did not end, or failed: the device may still hold what was there before. */
        var unsaved = false
    }

    private val lines = mutableMapOf<String, Line>()

    /** Counts what is read, to tell which of two answers is the later one. */
    private var clock = 0

    /** One choice or removal at a time: a widget moves between instances in several steps. */
    private val placing = Mutex()
    private val mutableViews = MutableStateFlow<Map<Int, GlanceWidgetView>>(emptyMap())
    private val loading: Deferred<Unit> =
        scope.async {
            val kept = withContext(io) { files.readAll() }
            // Only [expired] comes before this: the rest waits for it. A session may also have ended with the last
            // process, before that one cleared what it showed.
            val (ended, going) = kept.partition { line(it.origin).generation > 0 || session(it.origin) == null }
            val changed = ended.toMutableList()
            for (state in going) {
                val left = state.only { own(state.origin, it) }
                line(state.origin).state = left
                if (left == state) continue
                changed += state
                (system.shown(state.origin) - left.notifications.keys).forEach { system.cancel(state.origin, it) }
            }
            for (state in ended) {
                line(state.origin).state = state.emptied().only { own(state.origin, it) }
                system.shown(state.origin).forEach { system.cancel(state.origin, it) }
            }
            publish()
            // The last process may have ended before a cleared widget was drawn again.
            (system.widgets() - views.value.keys).takeIf { it.isNotEmpty() }?.let(system::widgetsChanged)
            for (state in changed) saveSoon(state.origin)
        }

    /** What every placed widget draws, by the system's widget id; a widget that is absent has nothing chosen. */
    val views: StateFlow<Map<Int, GlanceWidgetView>> = mutableViews.asStateFlow()

    /** Returns once what the device kept is read. */
    suspend fun loaded() = loading.await()

    private fun line(origin: String) = lines.getOrPut(origin) { Line() }

    // Widgets

    /** Which instance and App's widget the placed widget [id] shows. */
    fun placement(id: Int): Pair<String, GlancePlacement>? =
        lines.entries.firstNotNullOfOrNull { (origin, line) -> line.state?.placements?.get(id)?.let { origin to it } }

    /**
     * The instance and the account a tap of [request] on the placed widget
     * [id] runs for: those its button was drawn for ([owner]), or null when
     * the widget shows something else by now. Two instances may hold the same
     * ids (one is a copy of the other), so [owner] names the instance too.
     */
    fun tapped(id: Int, request: GlanceActionRequest, owner: String?): Pair<String, String>? {
        val (origin, at) = placement(id) ?: return null
        val account = owner?.removePrefix(owner(origin, ""))?.takeIf { it != owner } ?: return null
        return (origin to account).takeIf { at.appId == request.appId && at.widgetId == request.source.id }
    }

    /**
     * Whose activity [activityId] is shown: a tap on it runs for that
     * account only, also when another signs in before it does
     * ([GlanceTaps.session]).
     */
    fun account(origin: String, activityId: String): String? = lines[origin]?.state?.takeIf { activityId in it.notifications }?.user

    /** What the user can place, read now from every instance of [origins] with a session. */
    suspend fun choices(origins: List<String>): List<GlanceChoices> {
        loaded()
        return coroutineScope {
            origins.mapNotNull { origin -> session(origin)?.let { origin to it } }
                .map { (origin, session) -> async { choices(origin, session.first, session.second.id) } }
                .awaitAll()
        }
    }

    private suspend fun choices(origin: String, token: String, account: String): GlanceChoices {
        val source = source(origin, token)
        val asked = ++clock
        return try {
            val apps = source.apps().filter { !it.archived && it.version != null }
            val found =
                each(apps) { app ->
                    if (GlanceCapability.WIDGET !in declaredOr(origin, app) { source.grants(app.id).declared }) emptyList()
                    // Empty for an App without the grant.
                    else source.widgets(app.id).map { GlanceChoice(origin, account, app, it, asked) }
                }
            GlanceChoices(origin, found.flatten().sortedWith(compareBy({ it.app.name.lowercase() }, { it.app.slug })), failed = false)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            refusedBy(origin, token, error)
            failed(origin, error)
            GlanceChoices(origin, emptyList(), failed = true)
        }
    }

    private suspend fun declaredOr(origin: String, app: GlanceApp, read: suspend () -> Set<String>): Set<String> =
        line(origin).state?.declared?.get(app.id)?.takeIf { it.version == app.version }?.capabilities ?: read()

    /**
     * The user chose [choice] for the placed widget [id]. False when it does
     * not hold any more: the account it was read for is not signed in, or
     * its App was withdrawn since.
     */
    suspend fun place(id: Int, choice: GlanceChoice): Boolean {
        loaded()
        return placing.withLock {
            val user = choice.account
            if (!holds(choice)) return@withLock false
            // Taken from the instance it leaves first, on the device too: one stopped half way is nobody's, never two instances'.
            for ((origin, line) in lines.toMap() - choice.origin) {
                val here = line.state?.placements?.containsKey(id) == true
                if (here) change(origin) { it.without(setOf(id)) }
                if (here || line.unsaved) save(origin)
            }
            if (!holds(choice)) return@withLock false
            change(choice.origin) { kept ->
                val state = kept.takeIf { it.user == user } ?: GlanceState(choice.origin, user)
                val content = state.apps[choice.app.id]
                state.copy(
                    placements = state.placements + (id to GlancePlacement(choice.app.id, choice.widget.id)),
                    apps =
                        state.apps +
                            (choice.app.id to
                                GlanceAppContent(
                                    choice.app.name,
                                    choice.app.slug,
                                    content?.documents.orEmpty() + (choice.widget.id to choice.widget.document),
                                )),
                    refused = state.refused - choice.app.id,
                )
            }
            save(choice.origin)
            // The theme, and anything that changed while the user chose.
            scope.launch { sync(choice.origin) }
            true
        }
    }

    private fun holds(choice: GlanceChoice): Boolean {
        val line = line(choice.origin)
        val (at, apps) = line.listed
        return session(choice.origin)?.second?.id == choice.account &&
            (line.withdrawn[choice.app.id] ?: 0) < choice.asked &&
            (choice.app.id in apps || at < choice.asked)
    }

    /** The user took these widgets off the home screen. */
    suspend fun remove(ids: Set<Int>) {
        loaded()
        placing.withLock {
            for ((origin, line) in lines.toMap()) {
                val state = line.state ?: continue
                if (state.placements.keys.none { it in ids }) continue
                change(origin) { it.without(ids) }
                save(origin)
            }
        }
    }

    private fun GlanceState.without(ids: Set<Int>): GlanceState {
        val left = placements - ids
        val placed = left.values.map { it.appId }.toSet()
        return copy(placements = left, apps = apps.filterKeys { it in placed }, refused = refused.intersect(placed))
    }

    // Activities

    /** The user swiped the activity's notification away: it does not come back. */
    suspend fun dismissed(origin: String, activityId: String) {
        loaded()
        if (line(origin).state?.notifications?.containsKey(activityId) != true) return
        change(origin) { state ->
            val notification = state.notifications[activityId] ?: return@change state
            state.copy(notifications = state.notifications + (activityId to notification.copy(dismissed = true)))
        }
        save(origin)
    }

    // Reading

    /** Reads what [origin]'s widgets and activities show now. Without a session it does nothing. */
    suspend fun sync(origin: String): GlanceSync {
        val line = line(origin)
        val waiting =
            line.waiting
                ?: scope.async {
                    line.turn.withLock {
                        line.waiting = null
                        line.complete = false
                        read(origin, line).also { line.complete = it == GlanceSync.Done }
                    }
                }.also { line.waiting = it }
        return waiting.await()
    }

    /** Whether [origin] is still to be read whole: its last sync was not complete, or this process did none. */
    fun unfinished(origin: String): Boolean = lines[origin]?.complete != true

    /** What the instance said about one App. */
    private sealed class Found {
        /** Not asked: it has no activities, and nothing of it was placed. What is placed since stays as it is. */
        data object Skipped : Found()

        /** It did not answer: what is kept stays. */
        data object Unknown : Found()

        /** The capabilities it holds; of what it sent, null is not read, so what is kept of a capability it holds stays. */
        class Known(val held: Set<String>, val widgets: List<GlanceWidget>?, val activities: List<GlanceActivity>?) : Found()
    }

    private suspend fun read(origin: String, line: Line): GlanceSync {
        loaded()
        val (token, user) = session(origin) ?: return GlanceSync.Done
        // Another account signed in: nothing of the one before is shown or kept.
        if (line.state?.user.let { it != null && it != user.id }) clear(origin)
        val generation = line.generation
        val source = source(origin, token)
        val declared = mutableMapOf<String, GlanceState.Declared>()
        val found = mutableMapOf<String, Found>()
        val apps: Map<String, GlanceApp>
        var surface: GlanceSurface? = null
        var themeRead = false
        // Kept for an App whose theme does not read.
        var appSurfaces = line.state?.appSurfaces.orEmpty()
        var complete = true
        // The connection failed: nothing more is asked, and what was read so far counts.
        var stopped = false
        val asked = ++clock
        fun missed(error: Exception) {
            if ((error as? PlatformException)?.says("unauthenticated") == true) throw error
            if (error !is PlatformException) stopped = true
            complete = false
            failed(origin, error)
        }
        // A grant that was read counts whether or not what the App sent can be read too.
        suspend fun <T> sent(held: Boolean, read: suspend () -> List<T>): List<T>? {
            if (!held || stopped) return null
            return try {
                read()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                if ((error as? PlatformException)?.says("not_found") == true) throw error
                missed(error)
                null
            }
        }
        try {
            apps = source.apps().associateBy { it.id }
            val live = apps.values.filter { !it.archived && it.version != null }
            each(live) { app ->
                val known = line.state?.declared?.get(app.id)?.takeIf { it.version == app.version }
                val placed = line.state?.placements?.values?.any { it.appId == app.id } == true
                if (stopped) {
                    known?.let { declared[app.id] = it }
                    found[app.id] = Found.Unknown
                    return@each
                }
                if (known != null && !wanted(known.capabilities, placed)) {
                    declared[app.id] = known
                    found[app.id] = Found.Skipped
                    return@each
                }
                try {
                    val grants = source.grants(app.id)
                    declared[app.id] = GlanceState.Declared(app.version!!, grants.declared)
                    found[app.id] =
                        Found.Known(
                            grants.held,
                            sent(placed && GlanceCapability.WIDGET in grants.held) { source.widgets(app.id) },
                            sent(GlanceCapability.LIVE_ACTIVITY in grants.held) { source.activities(app.id) },
                        )
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (error: Exception) {
                    // Deleted since it was listed.
                    if ((error as? PlatformException)?.says("not_found") == true) return@each
                    missed(error)
                    known?.let { declared[app.id] = it }
                    found[app.id] = Found.Unknown
                }
            }
            val drawn =
                line.state?.placements?.values.orEmpty().mapTo(mutableSetOf()) { it.appId } +
                    // Those of an App that did not answer stay up.
                    line.state?.notifications?.values.orEmpty().map { it.appId } +
                    found.filterValues { (it as? Found.Known)?.activities?.isNotEmpty() == true }.keys
            if (drawn.isNotEmpty() && !stopped) {
                try {
                    surface = source.theme()
                    themeRead = true
                    val themed = source.themedApps() intersect drawn
                    appSurfaces = appSurfaces.filterKeys(themed::contains)
                    for (appId in themed) {
                        val given = source.theme(appId)
                        appSurfaces = if (given == null) appSurfaces - appId else appSurfaces + (appId to given)
                    }
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (error: Exception) {
                    missed(error)
                }
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            // Its Apps are not known, or the session ended: nothing is taken from it.
            refusedBy(origin, token, error)
            failed(origin, error)
            return GlanceSync.Incomplete
        }
        // Signed out, expired or signed in to another account since it began.
        val current = session(origin)
        if (line.generation != generation || current?.first != token || current.second.id != user.id) return GlanceSync.Done
        line.listed = asked to apps.keys
        val ended = ++clock
        for (appId in apps.keys + line.state?.declared?.keys.orEmpty()) {
            val known = found[appId]
            // An App that was not asked, or did not answer, was not withdrawn. One that is not live was not asked either.
            if (known == null || (known is Found.Known && GlanceCapability.WIDGET !in known.held)) line.withdrawn[appId] = ended
        }
        change(origin) { kept -> (kept.takeIf { it.user == user.id } ?: GlanceState(origin, user.id)).with(apps, found, declared, if (themeRead) surface else kept.surface, appSurfaces) }
        try {
            save(origin)
        } catch (error: IOException) {
            // It shows what was read; the next sync keeps it.
            failed(origin, error)
            return GlanceSync.Incomplete
        }
        return if (complete) GlanceSync.Done else GlanceSync.Incomplete
    }

    private fun wanted(declared: Set<String>, placed: Boolean) =
        GlanceCapability.LIVE_ACTIVITY in declared || (placed && GlanceCapability.WIDGET in declared)

    /** What is kept once the instance answered: [found] for each live App, nothing for one that is archived or gone. */
    private fun GlanceState.with(
        apps: Map<String, GlanceApp>,
        found: Map<String, Found>,
        declared: Map<String, GlanceState.Declared>,
        surface: GlanceSurface?,
        appSurfaces: Map<String, GlanceSurface>,
    ): GlanceState {
        val contents = mutableMapOf<String, GlanceAppContent>()
        val refused = mutableSetOf<String>()
        for (appId in placements.values.map { it.appId }.toSet()) {
            val known = found[appId]
            val app = apps[appId]
            when {
                known is Found.Known && app != null && GlanceCapability.WIDGET in known.held ->
                    // Not read, or placed since the Apps were asked: what is kept, until the next sync.
                    contents[appId] =
                        known.widgets?.let { GlanceAppContent(app.name, app.slug, it.associate { widget -> widget.id to widget.document }) }
                            ?: this.apps[appId]
                            ?: continue
                known == Found.Unknown || known == Found.Skipped -> {
                    this.apps[appId]?.let { contents[appId] = it }
                    if (appId in this.refused) refused += appId
                }
                else -> refused += appId
            }
        }
        val shown = mutableMapOf<String, GlanceNotification>()
        for ((appId, known) in found) {
            val app = apps[appId] ?: continue
            val held = known is Found.Known && GlanceCapability.LIVE_ACTIVITY in known.held
            val read = (known as? Found.Known)?.activities
            when {
                known == Found.Unknown || (held && read == null) ->
                    notifications.values.filter { it.appId == appId }.associateByTo(shown) { it.activity.id }
                else ->
                    for (activity in read.orEmpty()) {
                        if (!onScreen(activity)) continue
                        shown[activity.id] =
                            GlanceNotification(
                                appId,
                                app.name,
                                app.slug,
                                activity,
                                dismissed = notifications[activity.id]?.dismissed == true,
                                stale = activity.active && activity.staleAt != null && activity.staleAt <= now(),
                            )
                    }
            }
        }
        val holders =
            found.filter { (appId, known) ->
                if (known is Found.Known) GlanceCapability.LIVE_ACTIVITY in known.held else appId in activityApps
            }.keys.toSet()
        return copy(
            apps = contents,
            refused = refused,
            notifications = shown,
            activityApps = holders,
            declared = declared,
            surface = surface,
            appSurfaces = appSurfaces,
        )
    }

    /** Until [endsAt]. */
    private fun onScreen(activity: GlanceActivity): Boolean = endsAt(activity) > now()

    // The session

    /** The account signs out, or the instance is removed: nothing of it stays, its placements included. */
    suspend fun signedOut(origin: String) {
        loaded()
        clear(origin)
        save(origin)
    }

    /** The session ended without a sign-out: what the Apps sent goes, and the placements wait for the same account. */
    fun expired(origin: String) {
        val line = line(origin)
        line.generation += 1
        // Nothing kept, or not read yet: then only the placements are taken from it ([loading]).
        if (line.state == null) return system.shown(origin).forEach { system.cancel(origin, it) }
        change(origin) { it.emptied() }
        saveSoon(origin)
    }

    private fun saveSoon(origin: String) {
        scope.launch {
            try {
                save(origin)
            } catch (error: IOException) {
                failed(origin, error)
            }
        }
    }

    private fun clear(origin: String) {
        val line = line(origin)
        line.generation += 1
        val before = line.state
        line.state = null
        // Its notifications, also those of an earlier process this one knows nothing of.
        for (id in before?.notifications.orEmpty().keys + system.shown(origin)) system.cancel(origin, id)
        publish()
    }

    // Keeping and showing

    /** Changes what is kept for [origin] at once, and shows it. */
    private fun change(origin: String, next: (GlanceState) -> GlanceState) {
        val line = line(origin)
        val before = line.state
        val after = next(before ?: GlanceState(origin, session(origin)?.second?.id ?: return))
        line.state = after
        val up = system.shown(origin)
        for (id in before?.notifications.orEmpty().keys + up) if (id !in after.notifications) system.cancel(origin, id)
        for ((id, notification) in after.notifications) {
            val old = before?.notifications?.get(id)
            if (notification.dismissed) {
                // A sync between the swipe and the system's word of it put it back.
                if (id in up || old?.dismissed == false) system.cancel(origin, id)
                continue
            }
            // Up again too after a restart of the device, which drops every notification.
            if (old == notification && before.surfaceOf(old.appId) == after.surfaceOf(old.appId) && id in up) continue
            // Sounds for one that starts, not for one that was over before this device heard of it.
            system.show(origin, notification, after.surfaceOf(notification.appId), alert = old == null && notification.activity.active)
        }
        publish()
    }

    private suspend fun save(origin: String) {
        val line = line(origin)
        line.writing.withLock {
            val state = line.state
            line.unsaved = true
            withContext(io) { if (state == null) files.delete(origin) else files.write(state) }
            line.unsaved = false
        }
    }

    /** Works out what every placed widget shows, and has those that changed drawn again. */
    private fun publish() {
        val next = mutableMapOf<Int, GlanceWidgetView>()
        for (line in lines.values) {
            val state = line.state ?: continue
            val user = session(state.origin)?.second?.id
            // Another account's: read afresh by the sync its sign-in starts.
            if (user != null && user != state.user) continue
            for ((id, at) in state.placements) {
                val app = state.apps[at.appId]
                val document = app?.documents?.get(at.widgetId)
                next[id] =
                    when {
                        user == null -> GlanceWidgetView.SignedOut(state.origin)
                        at.appId in state.refused -> GlanceWidgetView.Refused
                        app == null || document == null -> GlanceWidgetView.Empty(state.origin, at.appId, app?.slug ?: "", app?.name ?: "")
                        else -> GlanceWidgetView.Shown(state.origin, state.user, at.appId, app.slug, app.name, at.widgetId, document, state.surfaceOf(at.appId))
                    }
            }
        }
        val before = mutableViews.value
        mutableViews.value = next
        val changed = (before.keys + next.keys).filter { before[it] != next[it] }.toSet()
        if (changed.isNotEmpty()) system.widgetsChanged(changed)
        system.refreshNeeded(refreshNeeded)
    }

    /** Whether anything shown, or an App that may start an activity, has to be read again. */
    val refreshNeeded: Boolean
        get() = lines.values.any { line -> line.state?.let { it.needsRefresh && session(it.origin) != null } == true }

    private fun refusedBy(origin: String, token: String, error: Exception) {
        if ((error as? PlatformException)?.says("unauthenticated") == true) refused(origin, token)
    }

    /** [work] for each of [items], a few at a time; the first failure ends it. */
    private suspend fun <T, R> each(items: Collection<T>, work: suspend (T) -> R): List<R> =
        items.chunked(AT_ONCE).flatMap { chunk -> coroutineScope { chunk.map { async { work(it) } }.awaitAll() } }

    companion object {
        private const val AT_ONCE = 4

        /** An origin has no space. */
        internal fun owner(origin: String, account: String) = "$origin $account"

        /** How long iOS shows an activity; the platform ends it then. */
        const val ACTIVITY_MILLIS = 8 * 60 * 60 * 1000L

        /**
         * The longest an activity is on the screen from its start, whatever
         * time its App named: iOS shows an ended one for up to 4 hours more.
         * Ended ones are read as far back as this ([InstanceGlanceSource]).
         */
        const val LONGEST_MILLIS = ACTIVITY_MILLIS + 4 * 60 * 60 * 1000L

        /** How long an ended activity shows what it ended with, when its App named no time. */
        const val ENDED_MILLIS = 15 * 60 * 1000L

        /**
         * When [activity] leaves the screen if nothing changes it: within 8
         * hours of its start (iOS's own limit), or at the time its App named
         * to dismiss it, within [LONGEST_MILLIS].
         */
        fun endsAt(activity: GlanceActivity): Long =
            (activity.startedAt + ACTIVITY_MILLIS).let { limit ->
                when {
                    activity.active -> limit
                    activity.dismissAt != null -> minOf(activity.dismissAt, activity.startedAt + LONGEST_MILLIS)
                    else -> minOf(activity.updatedAt + ENDED_MILLIS, limit)
                }
            }

        /** The document of a widget view, null when this app cannot read it. */
        fun document(value: Map<*, *>): GlanceDocument? = runCatching { GlanceDocument.from(value) }.getOrNull()

        /**
         * The page that opens the App on its instance at the document's
         * [route] (`docs/platform-ui-host.md`, "Links"). It names the App by
         * id too: the app made for one App then opens it whatever the App's
         * slug is by now ([StandaloneLinks]).
         */
        fun appPath(appId: String, slug: String, route: String?): String? {
            if (slug.isEmpty()) return null
            val path = "/app/$slug?appId=$appId"
            // A route a link cannot carry opens the App at its start.
            val fragment = route?.takeIf { it.length <= HatchLinks.MAX_FRAGMENT && !HatchLinks.hasForbidden(it) }?.trimStart('/')
            return if (fragment.isNullOrEmpty()) path else "$path#/$fragment"
        }
    }
}
