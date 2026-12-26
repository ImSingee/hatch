package dev.hatch.shell

import dev.hatch.app.core.Alarm
import dev.hatch.app.core.AlarmRecord
import dev.hatch.app.core.AppScope
import dev.hatch.app.core.AppStorage
import dev.hatch.app.core.HostBridge
import dev.hatch.app.core.Json
import dev.hatch.app.core.NativeCapabilityHandler
import dev.hatch.app.core.PlatformException
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.time.ZoneId
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/** Whose device data it is: a [user] of the instance [origin]. */
data class DeviceAccount(val origin: String, val user: String)

/** Names one alarm on the device. */
data class AlarmKey(val account: DeviceAccount, val appId: String, val id: String)

/** An App's alarm and what is said of the App as it rings. */
data class KeptAlarm(val appId: String, val appName: String, val slug: String, val record: AlarmRecord)

/** Whether an alarm set now would ring, and why not as the user expects ([reasons], in `docs/alarms.md`). */
data class AlarmReadiness(val state: State, val reasons: List<String> = emptyList()) {
    enum class State(val wire: String) {
        READY("ready"),

        /** It rings, but not as the user expects. */
        LIMITED("limited"),

        /** The system asks the user as the first alarm is set. */
        UNASKED("unasked"),

        /** It would not ring. */
        DENIED("denied"),
    }
}

/** The device's alarms. Calls come on the host's thread. */
interface AlarmSystem {
    enum class Outcome {
        SET,

        /** The user does not let the app set alarms. */
        DENIED,

        /** The system keeps no more of them. */
        FULL,
    }

    /** Has the system call [AlarmHost.fired] at [at], in place of an earlier time for the same [key]. */
    fun set(key: AlarmKey, at: Long): Outcome

    fun cancel(key: AlarmKey)

    /** [asking]: the system's question may show, over the App that sets one. */
    suspend fun ready(asking: Boolean): AlarmReadiness

    fun ring(key: AlarmKey, alarm: KeptAlarm)

    /** Whether a process started later would know of all of [account] that ring now; writes it down where that failed before. */
    fun remembers(account: DeviceAccount): Boolean

    /** Nothing could ring it at [at]: the user is told, without a sound. */
    fun missed(key: AlarmKey, alarm: KeptAlarm, at: Long)

    /** Those that ring, or were said to be missed. They may not be kept any more. */
    fun shown(): Set<AlarmKey>

    /** Ends its ringing, and takes back what was said of it. */
    fun silence(key: AlarmKey)
}

/**
 * Where an account's alarms are kept: `alarms.json` in the directory of
 * what its Apps save (`AppStorage`), under [apps], every instance's. Blocks.
 */
class AlarmFiles(private val apps: File) {
    data class Book(val account: DeviceAccount, val alarms: List<KeptAlarm>)

    private fun file(account: DeviceAccount) =
        File(AppStorage.accountDirectory(File(apps, InstanceKeys.of(account.origin)), AppStorage.accountKey(account.user)), FILE)

    /** Of every instance and account; not what a sign-out moved aside. One that cannot be read is [failed], and left out. */
    fun readAll(failed: (Exception) -> Unit): List<Book> =
        apps.listFiles(File::isDirectory).orEmpty()
            .flatMap { File(it, "accounts").listFiles(File::isDirectory).orEmpty().toList() }
            .mapNotNull { directory ->
                val file = File(directory, FILE).takeIf(File::exists) ?: return@mapNotNull null
                try {
                    // A file under another account's or instance's name is nobody's.
                    read(Json.parse(file.readText()) as Map<*, *>).takeIf { file(it.account) == file }
                } catch (error: Exception) {
                    failed(IOException("The alarms in $file cannot be read.", error))
                    null
                }
            }

    private fun read(map: Map<*, *>): Book =
        Book(
            DeviceAccount(map["origin"] as String, map["user"] as String),
            (map["alarms"] as List<*>).mapNotNull { entry ->
                val alarm = entry as? Map<*, *> ?: return@mapNotNull null
                KeptAlarm(
                    (alarm["app"] as? String)?.takeIf(AppScope::isAppId) ?: return@mapNotNull null,
                    alarm["appName"] as? String ?: "",
                    alarm["slug"] as? String ?: "",
                    AlarmRecord.from(alarm["record"]) ?: return@mapNotNull null,
                )
            },
        )

    fun write(book: Book) {
        val file = file(book.account)
        if (book.alarms.isEmpty()) {
            if (file.exists() && !file.delete()) throw IOException("Could not delete the account's alarms.")
            return
        }
        val text =
            Json.stringify(
                mapOf(
                    "origin" to book.account.origin,
                    "user" to book.account.user,
                    "alarms" to book.alarms.map { mapOf("app" to it.appId, "appName" to it.appName, "slug" to it.slug, "record" to it.record.json()) },
                )
            )
        replace(file, text)
    }

    companion object {
        private const val FILE = "alarms.json"

        /** Puts [text] in [file], whole or not at all. Blocks. */
        fun replace(file: File, text: String) {
            val parent = file.parentFile!!
            if (!parent.isDirectory && !parent.mkdirs()) throw IOException("Could not make $parent.")
            val partial = File(parent, "${file.name}.partial")
            FileOutputStream(partial).use {
                it.write(text.toByteArray())
                // The only record of the alarms: the name must not reach the disk before what is in it.
                it.fd.sync()
            }
            if (!partial.renameTo(file)) throw IOException("Could not write $file.")
        }
    }
}

/**
 * The Apps' alarms on this device (`docs/alarms.md`), of every instance.
 * What is kept here is the truth: Android tells nobody which alarms it
 * holds and forgets them as the device restarts, so all are set again at
 * the app's start and when the clock, the zone or a permission changed
 * ([settle]), and one the system calls for that is not kept does not ring.
 *
 * An alarm outlives an expired session, for the same account, but not a
 * sign-out, another account's sign-in, or the end of the App's grant or of
 * the user's consent.
 *
 * Not thread-safe: everything runs on [scope]'s single thread (the main
 * thread in the app).
 */
class AlarmHost(
    private val files: AlarmFiles,
    private val scope: CoroutineScope,
    private val session: (origin: String) -> Pair<String, HostUser>?,
    /** Whether the user's consent stands; null when that cannot be read now. Blocks. */
    private val consented: (DeviceAccount, appId: String) -> Boolean?,
    private val system: AlarmSystem,
    /** Whether a sign-out of the instance began and has not ended, maybe in a process before. */
    private val signingOut: (origin: String) -> Boolean = { false },
    private val now: () -> Long = System::currentTimeMillis,
    private val zone: () -> ZoneId = ZoneId::systemDefault,
    private val io: CoroutineContext = Dispatchers.IO,
    private val failed: (Exception) -> Unit = {},
    /** The first alarm was kept, or the last one went. */
    private val anyChanged: (Boolean) -> Unit = {},
    /** Whether this app is for the App at all: the one made for one App may hold what an earlier build, for another, left. */
    private val own: (origin: String, appId: String) -> Boolean = { _, _ -> true },
) {
    private val books = mutableMapOf<DeviceAccount, List<KeptAlarm>>()

    /** Accounts whose file is not what [books] says: written again at the next [settle]. */
    private val unwritten = mutableSetOf<DeviceAccount>()

    /** One change at a time, with its write and what the system is told. */
    private val turn = Mutex()

    private val loading: Deferred<Unit> =
        scope.async {
            turn.withLock {
                for (book in withContext(io) { files.readAll(failed) }) books[book.account] = book.alarms
                // Before any rings: the sign-out ends them, but waits for this.
                dropNow { signingOut(it.account.origin) || replaced(it.account) || !own(it.account.origin, it.appId) }
                dropWithoutConsent()
                settleAll()
                anyChanged(any)
            }
        }

    /** The consent ended, and the alarms could not be written then, or the process ended first. */
    private suspend fun dropWithoutConsent() {
        val held = books.flatMap { (account, alarms) -> alarms.map { it.key(account) } } + system.shown()
        val apps = held.map { it.account to it.appId }.toSet()
        val without = withContext(io) { apps.filter { (account, app) -> consented(account, app) == false } }.toSet()
        if (without.isNotEmpty()) dropNow { it.account to it.appId in without }
    }

    /** Returns once what the device kept is read, and what came due meanwhile rang. */
    suspend fun loaded() = loading.await()

    val any: Boolean
        get() = books.values.any { it.isNotEmpty() }

    /** The Apps of [account] with alarms. */
    fun apps(account: DeviceAccount): Set<String> = books[account].orEmpty().map { it.appId }.toSet()

    // What an App asks for

    /** Sets [alarm] of the App, in place of one with its id. Throws [PlatformException] with a code of `docs/alarms.md`. */
    suspend fun set(account: DeviceAccount, app: AppScope, slug: String, alarm: Alarm, asking: Boolean): AlarmRecord {
        loaded()
        // Before the user is asked anything.
        first(alarm)
        when (system.ready(asking).state) {
            AlarmReadiness.State.DENIED -> throw denied()
            // Nobody could be asked: it would not ring.
            AlarmReadiness.State.UNASKED ->
                throw PlatformException("not_in_front", message = "The system has to ask the user first, which it does while the App is on screen.")
            AlarmReadiness.State.READY, AlarmReadiness.State.LIMITED -> {}
        }
        turn.withLock {
            val kept = books[account].orEmpty()
            val others = kept.filterNot { it.appId == app.appId && it.record.alarm.id == alarm.id }
            if (others.count { it.appId == app.appId } >= PER_APP) {
                throw PlatformException("too_many", message = "An App has at most $PER_APP alarms on a device.")
            }
            if (books.values.sumOf { it.size } - kept.size + others.size >= PER_DEVICE) {
                throw PlatformException("too_many", message = "This device keeps no more alarms.")
            }
            if (withContext(io) { consented(account, app.appId) } != true) {
                throw PlatformException("not_consented", message = "The user of this device no longer allows alarms for this App.")
            }
            // Signed out while the user was asked: nothing is written for that account any more.
            if (session(account.origin)?.second?.id != account.user) throw PlatformException("unavailable", message = "The App stopped.")
            // Counted from now: the user may have taken a while.
            val record = first(alarm)
            val key = AlarmKey(account, app.appId, alarm.id)
            try {
                save(account, others + KeptAlarm(app.appId, app.appName, slug, record))
            } catch (error: IOException) {
                failed(error)
                throw PlatformException("internal", message = "The device could not keep the alarm.")
            }
            val outcome = system.set(key, record.next)
            if (outcome != AlarmSystem.Outcome.SET) {
                // The one before it, if any, is still set.
                keep(account, kept)
                throw if (outcome == AlarmSystem.Outcome.FULL) PlatformException("too_many", message = "This device keeps no more alarms.") else denied()
            }
            return record
        }
    }

    private fun first(alarm: Alarm): AlarmRecord =
        AlarmRecord.first(alarm, now(), zone()) ?: throw PlatformException("invalid_argument", message = "The alarm's time is past.")

    private fun denied() = PlatformException("system_denied", message = "This device does not let Hatch ring alarms: see status().")

    /** The App's alarms, the next one first. */
    suspend fun list(account: DeviceAccount, appId: String): List<AlarmRecord> {
        loaded()
        return books[account].orEmpty().filter { it.appId == appId }.map { it.record }.sortedBy { it.next }
    }

    /** Removes the alarm, also one that rings now. Throws [PlatformException] when it stays, since that could not be written. */
    suspend fun remove(account: DeviceAccount, appId: String, id: String) {
        val key = AlarmKey(account, appId, id)
        loaded()
        turn.withLock {
            if (key in system.shown()) system.silence(key)
            val kept = books[account].orEmpty()
            val left = kept.filterNot { it.key(account) == key }
            if (left.size == kept.size) return
            try {
                save(account, left)
            } catch (error: IOException) {
                failed(error)
                throw PlatformException("internal", message = "The device could not remove the alarm.")
            }
            system.cancel(key)
        }
    }

    suspend fun ready(): AlarmReadiness = system.ready(asking = false)

    // What ends them

    /** The App's grant or the user's consent ended. */
    suspend fun withdrawn(account: DeviceAccount, appId: String) {
        drop { it.account == account && it.appId == appId }
    }

    /** Every account of [origin], but for [except] who signed in to it now: a sign-out, or another account's sign-in. */
    suspend fun signedOut(origin: String, except: String? = null) {
        drop { it.account.origin == origin && it.account.user != except }
    }

    /** The App is called [name] now, at [slug]. */
    suspend fun renamed(account: DeviceAccount, appId: String, name: String, slug: String) {
        loaded()
        turn.withLock {
            val kept = books[account].orEmpty()
            val next = kept.map { if (it.appId == appId) it.copy(appName = name, slug = slug) else it }
            if (next != kept) keep(account, next)
        }
    }

    private suspend fun drop(gone: (AlarmKey) -> Boolean) {
        loaded()
        turn.withLock { dropNow(gone) }
    }

    private suspend fun dropNow(gone: (AlarmKey) -> Boolean) {
        // Also one that rang for the last time, and is kept no more, but maybe in a file not written since.
        system.shown().filter(gone).forEach(system::silence)
        writeUnwritten()
        for ((account, kept) in books.toMap()) {
            val (dropped, left) = kept.partition { gone(it.key(account)) }
            dropped.forEach { system.cancel(it.key(account)) }
            if (dropped.isNotEmpty()) keep(account, left)
        }
    }

    // Ringing

    /** The system says the alarm is due. */
    suspend fun fired(key: AlarmKey) {
        // Also rings it, when the app starts for it.
        loaded()
        turn.withLock {
            val kept = books[key.account].orEmpty()
            // Replaced or removed as the system called, or rung as the app started.
            if (kept.none { it.key(key.account) == key && it.record.next <= now() }) return
            settle(key.account) { it.key(key.account) == key }
        }
    }

    /** The clock, the zone or a permission changed, or the device restarted: every alarm is set again. */
    suspend fun settle() {
        loaded()
        turn.withLock { settleAll() }
    }

    /** Writes what could not be written before; false when some of it still cannot. */
    suspend fun catchUp(): Boolean {
        loaded()
        if (unwritten.isNotEmpty()) turn.withLock { writeUnwritten() }
        return unwritten.isEmpty()
    }

    private suspend fun writeUnwritten() {
        for (account in unwritten.toList()) keep(account, books[account].orEmpty())
    }

    private suspend fun settleAll() {
        writeUnwritten()
        for (account in books.keys.toList()) settle(account) { true }
    }

    private suspend fun settle(account: DeviceAccount, which: (KeptAlarm) -> Boolean) {
        // This one's no longer ring: [signedOut] drops them.
        if (replaced(account)) return
        val kept = books[account].orEmpty()
        val set = mutableListOf<KeptAlarm>()
        val next =
            kept.mapNotNull { alarm ->
                if (!which(alarm)) return@mapNotNull alarm
                val settled = alarm.record.settle(now(), zone())
                val key = alarm.key(account)
                // Before anything is written, which may fail: an alarm is late rather than lost.
                if (settled.rings) system.ring(key, alarm)
                settled.missed?.let { system.missed(key, alarm, it) }
                if (settled.keeps == null) system.cancel(key)
                settled.keeps?.let { alarm.copy(record = it) }?.also(set::add)
            }
        if (next != kept) keep(account, next)
        // Denied, or no room: it stays kept, and is set once the system lets it.
        for (alarm in set) system.set(alarm.key(account), alarm.record.next)
    }

    /** Another account is signed in to the instance now; not where none is. */
    private fun replaced(account: DeviceAccount) = session(account.origin)?.second?.id.let { it != null && it != account.user }

    private fun KeptAlarm.key(account: DeviceAccount) = AlarmKey(account, appId, record.alarm.id)

    /** [save] for a change that stands whether or not it could be written. */
    private suspend fun keep(account: DeviceAccount, alarms: List<KeptAlarm>) {
        try {
            write(account, alarms)
        } catch (error: IOException) {
            failed(error)
            unwritten += account
        }
        adopt(account, alarms)
    }

    private suspend fun save(account: DeviceAccount, alarms: List<KeptAlarm>) {
        write(account, alarms)
        adopt(account, alarms)
    }

    private suspend fun write(account: DeviceAccount, alarms: List<KeptAlarm>) {
        // Until then the file is the only record of it, and goes on saying that it is due.
        if (!system.remembers(account)) throw IOException("What rings could not be written.")
        withContext(io) { files.write(AlarmFiles.Book(account, alarms)) }
        unwritten -= account
    }

    private fun adopt(account: DeviceAccount, alarms: List<KeptAlarm>) {
        val before = any
        if (alarms.isEmpty()) books.remove(account) else books[account] = alarms
        if (any != before) anyChanged(any)
    }

    companion object {
        const val CAPABILITY = "alarm"
        const val PER_APP = 20

        /** Below the 500 Android gives an app, which all its Apps and instances share. */
        const val PER_DEVICE = 200
    }
}

/**
 * `hatch.native.alarm.*` for one run of an App of [account]
 * (`docs/alarms.md`). Its calls block, off the host's thread.
 */
class AlarmCalls(
    private val host: AlarmHost,
    private val scope: CoroutineScope,
    private val account: DeviceAccount,
    private val slug: String,
    /** Whether the system's question may show: the App has a window, and it is on screen. */
    private val asking: () -> Boolean,
    private val consented: (DeviceAccount, appId: String) -> Boolean,
) : NativeCapabilityHandler {
    override val methods = setOf("set", "list", "remove", "status")
    override val withoutConsent = setOf("list", "remove", "status")

    override fun call(method: String, args: Map<*, *>, scope: AppScope): Map<String, Any?> =
        try {
            val answer =
                when (method) {
                    "set" -> {
                        val alarm = Alarm.read(args)
                        mapOf("alarm" to shown(on { set(account, scope, slug, alarm, asking()) }))
                    }
                    "list" -> mapOf("alarms" to on { list(account, scope.appId) }.map(::shown))
                    "remove" -> {
                        val id = Alarm.id(args["id"]) ?: throw PlatformException("invalid_argument", message = "remove needs the alarm's id.")
                        on { remove(account, scope.appId, id) }
                        emptyMap()
                    }
                    else -> {
                        val ready = on { ready() }
                        mapOf("consent" to consented(account, scope.appId), "system" to ready.state.wire, "reasons" to ready.reasons)
                    }
                }
            mapOf("ok" to true) + answer
        } catch (error: PlatformException) {
            HostBridge.refuse(error.code, error.message ?: error.code)
        }

    private fun shown(record: AlarmRecord) = record.alarm.json() + ("next" to record.next)

    /** Runs [body] on the host's thread. */
    private fun <T> on(body: suspend AlarmHost.() -> T): T = runBlocking { scope.async { runCatching { host.body() } }.await().getOrThrow() }
}
