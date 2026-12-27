package dev.hatch.shell

import dev.hatch.app.core.AppAction
import dev.hatch.app.core.AppActions
import dev.hatch.app.core.AppScope
import dev.hatch.app.core.AppStorage
import dev.hatch.app.core.HttpRequest
import dev.hatch.app.core.HttpTransport
import dev.hatch.app.core.Json
import dev.hatch.app.core.PlatformClient
import dev.hatch.app.core.PlatformException
import dev.hatch.app.core.cancelledBy
import java.io.File
import java.io.IOException
import java.text.Collator
import java.util.concurrent.Executor
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/** An action of an App, as a shortcut keeps it: `<instance origin>#<App id>#<action name>`. */
data class ActionId(val origin: String, val appId: String, val name: String) {
    override fun toString() = "$origin#$appId#$name"

    companion object {
        private val NAME = Regex("^[a-z][a-z0-9-]{0,39}$")

        /** Null for a text that is none: a shortcut's comes from outside. */
        fun parse(text: String): ActionId? {
            val parts = text.split('#')
            if (parts.size != 3 || parts[0].isEmpty() || !AppScope.isAppId(parts[1]) || !NAME.matches(parts[2])) return null
            return ActionId(parts[0], parts[1], parts[2])
        }
    }
}

/** What a signed-in instance says of its Apps' actions. Each call throws [PlatformException] or an IO error. */
interface AppActionSource {
    /** What every App offers now, or [appId] alone: none when that is nothing. Never a part of it. */
    suspend fun offers(appId: String? = null): List<AppActions>

    /** The App's icon at [path], a PNG; null when there is none to be had. */
    suspend fun icon(path: String): ByteArray?
}

/** [AppActionSource] over the public platform RPCs, with the session [token]. */
class InstanceActionSource(
    private val origin: String,
    private val token: String,
    private val transport: HttpTransport,
    private val executor: Executor,
    private val answerMillis: Long = 20_000,
) : AppActionSource {
    override suspend fun offers(appId: String?): List<AppActions> {
        val out = mutableListOf<AppActions>()
        var cursor: String? = null
        repeat(MAX_PAGES) {
            val body = mapOf("limit" to PAGE, "id" to appId, "cursor" to cursor).filterValues { it != null }
            val answer =
                blocking(executor, answerMillis) { cancellation ->
                    PlatformClient(origin, { token }, transport.cancelledBy(cancellation)).unary("hatch.platform.v1.AppService", "ListAppActions", body, PAGE_BYTES)
                }
            out += (answer["apps"] as? List<*>).orEmpty().mapNotNull(AppActions::read)
            cursor = (answer["nextCursor"] as? String)?.takeIf { it.isNotEmpty() } ?: return out
        }
        throw PlatformException("internal", message = "The instance lists its Apps' actions without an end.")
    }

    override suspend fun icon(path: String): ByteArray? {
        // A path, not another host's address.
        if (!path.startsWith("/") || path.startsWith("//")) return null
        val request = HttpRequest("GET", "$origin$path&size=128", mapOf("authorization" to "Bearer $token"), maxBodyBytes = MAX_ICON)
        val answer =
            try {
                blocking(executor, answerMillis) { transport.cancelledBy(it).send(request) }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                return null
            }
        return answer.body.takeIf { answer.status == 200 && it.size > PNG.size && it.copyOf(PNG.size).contentEquals(PNG) }
    }

    private companion object {
        const val PAGE = 100
        const val MAX_PAGES = 50

        /** 100 Apps of 20 actions each, with their texts and options. */
        const val PAGE_BYTES = 8L * 1024 * 1024
        const val MAX_ICON = 512L * 1024
        val PNG = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47)
    }
}

/** What an account's Apps offer, as its instance said last. */
data class AppActionList(
    /** The Apps that offer actions; null: never read whole. */
    val offers: List<AppActions>? = null,
    /** When the user opened an App on this device last, in Unix milliseconds. */
    val opened: Map<String, Long> = emptyMap(),
    /** The icons on the device: the path each was read from, by App. */
    val icons: Map<String, String> = emptyMap(),
) {
    fun offer(appId: String): AppActions? = offers?.find { it.appId == appId }

    /** The App was opened at [at]. Of those opened long ago, nothing is kept. */
    fun opened(appId: String, at: Long): AppActionList = copy(opened = (opened + (appId to at)).entries.sortedByDescending { it.value }.take(MOST_OPENED).associate { it.key to it.value })

    val json: Map<String, Any?>
        get() = mapOf("offers" to offers?.map(AppActions::json), "opened" to opened, "icons" to icons)

    companion object {
        private const val MOST_OPENED = 100

        fun read(value: Any?): AppActionList {
            val map = value as? Map<*, *> ?: return AppActionList()
            fun <T : Any> byApp(field: Any?, read: (Any?) -> T?): Map<String, T> =
                (field as? Map<*, *>).orEmpty().entries.mapNotNull { (app, value) -> (app as? String)?.takeIf(AppScope::isAppId)?.let { id -> read(value)?.let { id to it } } }.toMap()
            return AppActionList(
                (map["offers"] as? List<*>)?.mapNotNull(AppActions::read),
                byApp(map["opened"]) { (it as? Number)?.toLong() },
                byApp(map["icons"]) { it as? String },
            )
        }
    }
}

/**
 * Keeps [AppActionList]s with what an account's Apps save ([AppStorage]),
 * under [apps], every instance's: a sign-out moves them away with that.
 * What is asked for is done in that order. Blocks nobody.
 */
class AppActionFiles(private val apps: File, private val io: CoroutineContext, private val failed: (Exception) -> Unit) {
    /** Lets them pass in the order they came. */
    private val turn = Mutex()

    private fun directory(account: DeviceAccount) = AppStorage.accountDirectory(File(apps, InstanceKeys.of(account.origin)), AppStorage.accountKey(account.user))

    private fun icons(account: DeviceAccount) = File(directory(account), "app-icons")

    /** The App's icon, where the account's list says there is one. */
    fun icon(account: DeviceAccount, appId: String) = File(icons(account), "$appId.png")

    /** An empty one for a file that is damaged or not there. */
    suspend fun read(account: DeviceAccount): AppActionList =
        turn.withLock { withContext(io) { AppActionList.read(runCatching { Json.parse(File(directory(account), FILE).readText()) }.getOrNull()) } }

    /** Writes [list] if it is still [wanted] when its turn comes. */
    suspend fun write(account: DeviceAccount, list: AppActionList, wanted: () -> Boolean) = change(wanted) { AlarmFiles.replace(File(directory(account), FILE), Json.stringify(list.json)) }

    /** Null [png]: takes it away. Answers whether that was done. */
    suspend fun writeIcon(account: DeviceAccount, appId: String, png: ByteArray?, wanted: () -> Boolean): Boolean =
        change(wanted) {
            val file = icon(account, appId)
            if (png == null) {
                if (file.exists() && !file.delete()) throw IOException("Could not delete $file.")
            } else {
                file.parentFile!!.mkdirs()
                val partial = File(file.parentFile, "$appId.partial")
                partial.writeBytes(png)
                if (!partial.renameTo(file)) throw IOException("Could not write $file.")
            }
        }

    /** What every account on [origin] but [except] has here goes. */
    suspend fun forget(origin: String, except: String?) {
        val kept = except?.let(AppStorage::accountKey)
        change({ true }) {
            for (account in File(File(apps, InstanceKeys.of(origin)), "accounts").listFiles(File::isDirectory).orEmpty()) {
                if (account.name == kept) continue
                val left = listOf(File(account, FILE), File(account, "app-icons")).filterNot(File::deleteRecursively)
                if (left.isNotEmpty()) throw IOException("Could not delete $left.")
            }
        }
    }

    private suspend fun change(wanted: () -> Boolean, body: () -> Unit): Boolean =
        turn.withLock {
            if (!wanted()) return@withLock false
            try {
                withContext(io) { body() }
                true
            } catch (error: IOException) {
                failed(error)
                false
            }
        }

    private companion object {
        const val FILE = "app-actions.json"
    }
}

/** An action as a shortcut of the launcher shows it. */
data class ActionShortcut(
    val id: ActionId,
    val title: String,
    /** The App's name, and what tells it from others of that name; null in the app made for one App, whose name says it. */
    val app: String?,
    /** One of the glance icons. */
    val icon: String?,
    /** The App's icon, a PNG on this device. */
    val image: File?,
)

/** The lists of every account, put together: what the launcher shows of them. */
class ActionShortcuts(private val accounts: List<Account>, private val onlyApp: Boolean) {
    class Account(val origin: String, val list: AppActionList, val image: (appId: String) -> File)

    /** Those of the icon: of the Apps opened last, a few of each, in its own order. */
    fun onIcon(): List<ActionShortcut> {
        val names = Collator.getInstance()
        return accounts
            .flatMap { account -> account.list.offers.orEmpty().map { account to it } }
            .sortedWith(
                compareByDescending<Pair<Account, AppActions>> { (account, app) -> account.list.opened[app.appId] ?: 0L }
                    .thenComparing({ it.second.name }, names)
                    .thenBy { (account, app) -> "${account.origin}#${app.appId}" }
            )
            .flatMap { (account, app) -> app.actions.take(MOST_OF_APP).map { shortcut(account, app, it) } }
            .take(MOST)
    }

    /** Those of [pinned] that are on the home screen alone. One that is behind the icon too is changed there: changed again, it would go to the icon's front. */
    fun onHomeScreenAlone(pinned: List<ActionId>): List<ActionShortcut> {
        val onIcon = onIcon().map { it.id }.toSet()
        return pinned.filterNot { it in onIcon }.mapNotNull(::find)
    }

    /** The action of [id] as it is offered now; null when it is not. */
    fun find(id: ActionId): ActionShortcut? {
        val account = accounts.find { it.origin == id.origin } ?: return null
        val app = account.list.offer(id.appId) ?: return null
        return app.actions.find { it.name == id.name }?.let { shortcut(account, app, it) }
    }

    /** Whether [id]'s instance said what it offers, and that is not among it. */
    fun isGone(id: ActionId): Boolean = accounts.any { it.origin == id.origin && it.list.offers != null } && find(id) == null

    private fun shortcut(account: Account, app: AppActions, action: AppAction) =
        ActionShortcut(
            ActionId(account.origin, app.appId, action.name),
            action.title,
            if (onlyApp) null else name(account, app),
            action.icon,
            if (app.appId in account.list.icons) account.image(app.appId) else null,
        )

    /** With the slug among Apps of one name on an instance, and the host among instances. */
    private fun name(account: Account, app: AppActions): String {
        fun same(of: Account) = of.list.offers.orEmpty().count { it.name == app.name }
        return listOfNotNull(
                app.name,
                app.slug.takeIf { same(account) > 1 },
                InstanceOrigin.displayName(account.origin).takeIf { accounts.any { it !== account && same(it) > 0 } },
            )
            .joinToString(" · ")
    }

    companion object {
        /** A launcher shows no more. */
        const val MOST = 4
        const val MOST_OF_APP = 2
    }
}
