package dev.hatch.shell

import dev.hatch.app.core.AppAction
import dev.hatch.app.core.AppActionFailure
import dev.hatch.app.core.AppActionResult
import dev.hatch.app.core.AppActions
import dev.hatch.app.core.AppRequest
import dev.hatch.app.core.AppRequestOutcome
import dev.hatch.app.core.PlatformException
import java.io.File
import java.io.IOException
import java.time.Instant
import java.time.ZoneId
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/** Why an action did not do what the user asked for, with what its words name. */
class AppActionException(
    val failure: AppActionFailure,
    /** The App's name, where this device knows it. */
    val app: String?,
    val host: String,
) : Exception("$failure")

/** What came of a press on an action's shortcut. */
sealed class ActionRun {
    abstract val app: String
    abstract val action: AppAction

    /** Nothing ran: the user is asked for [inputs] first, for [account]'s run. */
    class Ask(override val app: String, override val action: AppAction, val inputs: List<AppAction.Input>, val account: String) : ActionRun()

    /** [say]: the App's words, where it has some. */
    class Done(override val app: String, override val action: AppAction, val say: String?) : ActionRun()
}

/**
 * The actions the signed-in instances' Apps offer the launcher
 * (`docs/app-actions.md`): one list per account, read again when the app
 * starts, comes to the front or gets a session, and the runs. On one thread.
 */
class AppActionCenter(
    apps: File,
    private val shell: Shell,
    private val scope: CoroutineScope,
    /** Whether this app is for the App at all; false for all but one in the app made for it, [onlyApp]. */
    private val own: (origin: String, appId: String) -> Boolean = { _, _ -> true },
    private val onlyApp: String? = null,
    io: CoroutineContext = Dispatchers.IO,
    private val now: () -> Long = System::currentTimeMillis,
    failed: (Exception) -> Unit = {},
) {
    /** What the app does for it. */
    interface Shell {
        /** The saved instances, in the order the app shows them. */
        val origins: List<String>

        /** The instance's session now: its token and account. */
        fun session(origin: String): Pair<String, HostUser>?

        /** Whether the instance's last session ended without a sign-out. */
        fun isExpired(origin: String): Boolean

        fun source(origin: String, token: String): AppActionSource

        /** Runs an App for [account], from [at] on. */
        suspend fun run(origin: String, account: String, request: AppRequest, at: Long): AppRequestOutcome

        /** The instance refused the session's [token]. */
        fun refused(origin: String, token: String)

        /** What the launcher shows is another than before. */
        fun changed()
    }

    private val files = AppActionFiles(apps, io, failed)
    private val lists = mutableMapOf<DeviceAccount, AppActionList>()

    /** The reads under way, by instance: a second one under the same session is that one. */
    private val reading = mutableMapOf<String, Pair<String, Deferred<Unit>>>()
    private var lastRead: Long? = null

    /** The icons under way, by instance, for the session that reads them. */
    private val readingIcons = mutableMapOf<String, Pair<String, Job>>()

    /** The instances whose list was read since their icons were. */
    private val iconsDue = mutableSetOf<String>()

    /** Names of Apps that offer nothing any more, for the words of their last runs. */
    private val names = mutableMapOf<Pair<String, String>, String>()

    // The lists

    /** What the launcher shows, of every signed-in instance. */
    suspend fun shortcuts(): ActionShortcuts = shortcuts(null)

    /** [asked]: what the instance named said of one App, where its whole list was never read. */
    private suspend fun shortcuts(asked: Pair<String, AppActions>?): ActionShortcuts =
        ActionShortcuts(
            shell.origins.mapNotNull { origin ->
                val account = account(origin) ?: return@mapNotNull null
                val list = list(account).let { if (it.offers == null && asked?.first == origin) it.copy(offers = listOf(asked.second)) else it }
                ActionShortcuts.Account(origin, list.copy(offers = list.offers?.filter { own(origin, it.appId) })) { files.icon(account, it) }
            },
            onlyApp != null,
        )

    /** [shortcuts], to find [id] in for the home screen: its App is asked for alone where the whole list was never read. */
    suspend fun toPin(id: ActionId): ActionShortcuts {
        val (token, user) = shell.session(id.origin) ?: return shortcuts()
        val account = DeviceAccount(id.origin, user.id)
        if (!own(id.origin, id.appId) || list(account).offers != null) return shortcuts()
        val offer =
            try {
                offer(id, account, token)
            } catch (_: AppActionException) {
                null
            }
        return shortcuts(offer?.takeIf { isCurrent(id.origin, token) }?.let { id.origin to it })
    }

    /** What the App offers [account] now, which the shortcuts follow. Throws [IOException] where that cannot be learnt. */
    suspend fun offered(account: DeviceAccount, appId: String): List<AppAction> {
        if (!own(account.origin, appId)) return emptyList()
        val token = shell.session(account.origin)?.takeIf { it.second.id == account.user }?.first ?: throw IOException("Not signed in.")
        return try {
            offer(ActionId(account.origin, appId, ""), account, token)?.actions.orEmpty()
        } catch (failure: AppActionException) {
            if (failure.failure == AppActionFailure.Gone) emptyList() else throw IOException("The App's actions cannot be read.", failure)
        }
    }

    /** The user opened the App. */
    suspend fun opened(origin: String, appId: String) {
        val account = account(origin) ?: return
        val at = now()
        change(account) { it.opened(appId, at) }
    }

    /** Reads every signed-in instance, unless that was just done. */
    suspend fun refresh() {
        val at = now()
        // Not where the clock was set back since.
        if (lastRead?.let { at - it in 0 until INTERVAL_MILLIS } == true) return
        lastRead = at
        shell.origins.map { origin -> scope.async { read(origin) } }.awaitAll()
    }

    /** Reads what the instance's Apps offer now. One that does not answer for all of them changes nothing. */
    suspend fun read(origin: String) {
        val (token, user) = shell.session(origin) ?: return
        val under = reading[origin]?.takeIf { it.first == token && !it.second.isCompleted } ?: (token to scope.async { read(DeviceAccount(origin, user.id), token) }).also { reading[origin] = it }
        try {
            under.second.await()
        } finally {
            if (reading[origin] === under && under.second.isCompleted) reading -= origin
        }
    }

    private suspend fun read(account: DeviceAccount, token: String) {
        val source = shell.source(account.origin, token)
        val offers =
            try {
                source.offers(onlyApp).filter { own(account.origin, it.appId) }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                if (isRefused(error) && isCurrent(account.origin, token)) shell.refused(account.origin, token)
                return
            }
        if (!isCurrent(account.origin, token)) return
        change(account) { it.copy(offers = offers) }
        readIcons(account, token, source)
    }

    /** Reads the icons the list names. That can take minutes, so nothing that reads a list waits for it; icons under way are finished first. */
    private fun readIcons(account: DeviceAccount, token: String, source: AppActionSource) {
        val origin = account.origin
        iconsDue += origin
        if (readingIcons[origin]?.let { it.first == token && it.second.isActive } == true) return
        readingIcons[origin] =
            token to
                scope.launch {
                    while (isCurrent(origin, token) && iconsDue.remove(origin)) readIcons(account, token, source, list(account).offers.orEmpty())
                }
    }

    private suspend fun readIcons(account: DeviceAccount, token: String, source: AppActionSource, offers: List<AppActions>) {
        val current = { isCurrent(account.origin, token) }
        val paths = offers.mapNotNull { app -> app.iconPath?.let { app.appId to it } }.toMap()
        for (appId in list(account).icons.keys - paths.keys) {
            if (files.writeIcon(account, appId, null, current)) change(account) { it.copy(icons = it.icons - appId) }
        }
        for ((appId, path) in paths) {
            if (!current()) return
            if (list(account).icons[appId] == path) continue
            val png = source.icon(path) ?: continue
            if (files.writeIcon(account, appId, png, current)) change(account) { it.copy(icons = it.icons + (appId to path)) }
        }
    }

    /** The lists of every account on [origin] but [except] go. */
    suspend fun signedOut(origin: String, except: String? = null) {
        val left = lists.keys.filter { it.origin == origin && it.user != except }
        lists -= left.toSet()
        if (reading[origin]?.first != shell.session(origin)?.first) reading -= origin
        files.forget(origin, except)
        shell.changed()
    }

    /** Who is signed in to the instance now. */
    internal fun account(origin: String): DeviceAccount? = shell.session(origin)?.let { DeviceAccount(origin, it.second.id) }

    /** Whether the account is signed in, or was until its session ended without a sign-out. */
    internal fun isKept(account: DeviceAccount): Boolean = account(account.origin).let { if (it == null) shell.isExpired(account.origin) else it == account }

    private fun isCurrent(origin: String, token: String) = shell.session(origin)?.first == token

    private suspend fun list(account: DeviceAccount): AppActionList {
        lists[account]?.let { return it }
        val read = files.read(account)
        // Signed out meanwhile: nothing of it is kept.
        if (account(account.origin) != account) return AppActionList()
        return lists.getOrPut(account) { read }
    }

    private suspend fun change(account: DeviceAccount, change: (AppActionList) -> AppActionList) {
        list(account)
        val before = lists[account] ?: return
        val after = change(before)
        if (after == before) return
        lists[account] = after
        shell.changed()
        files.write(account, after) { lists[account] === after }
    }

    // A run

    /**
     * Runs the action with [fields], or says what the user has to be asked
     * first: then this is called again with their answers and that question's
     * [account]. Every question comes before the App starts, and the time
     * counts from the last one. Throws [AppActionException].
     */
    suspend fun run(id: ActionId, fields: AppAction.Fields = AppAction.Fields(), account: String? = null): ActionRun {
        if (!own(id.origin, id.appId)) throw failure(AppActionFailure.Gone, id)
        val user = account ?: shell.session(id.origin)?.second?.id ?: throw signedOut(id)
        while (true) {
            val at = now()
            // Read again after the questions, too: what they were asked for may have changed, as may who is signed in.
            val token = shell.session(id.origin)?.takeIf { it.second.id == user }?.first ?: throw signedOut(id)
            val offer = offer(id, DeviceAccount(id.origin, user), token)
            if (!isCurrent(id.origin, token)) continue
            val action = offer?.actions?.find { it.name == id.name } ?: throw failure(AppActionFailure.Gone, id, offer?.name)
            val filled = action.fill(fields, AppAction.stamp(Instant.ofEpochMilli(at).atZone(ZoneId.systemDefault())))
            if (filled.ask.isNotEmpty()) return ActionRun.Ask(offer.name, action, filled.ask, user)
            when (val outcome = shell.run(id.origin, user, action.request(id.appId, filled.values), at)) {
                is AppRequestOutcome.Answered ->
                    when (val result = AppActionResult.of(outcome.answer, outcome.open)) {
                        is AppActionResult.Done -> return ActionRun.Done(offer.name, action, result.say)
                        is AppActionResult.Failed -> throw failure(result.failure, id, offer.name)
                    }
                AppRequestOutcome.TimedOut -> throw failure(AppActionFailure.TooLong, id, offer.name)
                is AppRequestOutcome.Failed -> throw outcome.cause?.let { refused(it, id, token, offer.name) }
                    // The end of the session ends its runs.
                    ?: if (isCurrent(id.origin, token)) failure(AppActionFailure.CouldNot, id, offer.name) else signedOut(id)
            }
        }
    }

    /** What the App offers now, which the launcher's shortcuts follow at once; null when that is nothing. */
    private suspend fun offer(id: ActionId, account: DeviceAccount, token: String): AppActions? {
        val offers =
            try {
                withTimeoutOrNull(ANSWER_MILLIS) { shell.source(id.origin, token).offers(id.appId) } ?: throw failure(AppActionFailure.Unreachable, id)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: AppActionException) {
                throw failure
            } catch (error: Exception) {
                throw refused(error, id, token)
            }
        val offer = offers.find { it.appId == id.appId }
        if (isCurrent(id.origin, token)) {
            if (offer == null) list(account).offer(id.appId)?.let { names[id.origin to id.appId] = it.name }
            change(account) { list ->
                val kept = list.offers ?: return@change list
                list.copy(
                    offers =
                        when {
                            offer == null -> kept.filter { it.appId != id.appId }
                            kept.any { it.appId == id.appId } -> kept.map { if (it.appId == id.appId) offer else it }
                            else -> kept + offer
                        }
                )
            }
        }
        return offer
    }

    private suspend fun refused(cause: Exception, id: ActionId, token: String, name: String? = null): AppActionException {
        val refused = isRefused(cause)
        if (refused && isCurrent(id.origin, token)) shell.refused(id.origin, token)
        // Also one that ended meanwhile, by a sign-out or another refusal.
        if (!isCurrent(id.origin, token)) return signedOut(id)
        return failure(if (refused) AppActionFailure.Unreachable else failure(cause), id, name)
    }

    private suspend fun signedOut(id: ActionId) = failure(if (shell.isExpired(id.origin)) AppActionFailure.Expired else AppActionFailure.SignedOut, id)

    private suspend fun failure(failure: AppActionFailure, id: ActionId, name: String? = null) =
        AppActionException(
            failure,
            name ?: account(id.origin)?.let { list(it).offer(id.appId)?.name } ?: names[id.origin to id.appId],
            InstanceOrigin.displayName(id.origin),
        )

    companion object {
        /** The least time between two reads of all lists as the app comes to the front. */
        const val INTERVAL_MILLIS = 30_000L

        /** How long the instance has to say what an App offers. */
        const val ANSWER_MILLIS = 10_000L

        /** A proxy that wants its own sign-in says nothing of the session. */
        private fun isRefused(error: Exception) = (error as? PlatformException)?.says("unauthenticated") == true

        internal fun failure(cause: Exception): AppActionFailure =
            when (cause) {
                is PlatformException ->
                    when {
                        // A proxy's answer is no word on the App.
                        cause.guessed -> AppActionFailure.Unreachable
                        cause.code in setOf("not_found", "permission_denied") || cause.publicCode == "APP_ARCHIVED" -> AppActionFailure.Gone
                        else -> AppActionFailure.CouldNot
                    }
                is AppOpenFailure ->
                    if (cause.code in setOf(AppOpenFailure.NOT_FOUND, AppOpenFailure.NOT_DEPLOYED, AppOpenFailure.UNSUPPORTED_RUNTIME)) AppActionFailure.Gone
                    else AppActionFailure.CouldNot
                is IOException -> AppActionFailure.Unreachable
                else -> AppActionFailure.CouldNot
            }
    }
}
