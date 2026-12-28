package dev.hatch.shell

import dev.hatch.app.core.Alarm
import dev.hatch.app.core.AlarmRecord
import dev.hatch.app.core.AppDescription
import dev.hatch.app.core.AppScope
import dev.hatch.app.core.NativeConsentStore
import dev.hatch.app.core.NativeGrant
import dev.hatch.app.core.NativeGrants
import dev.hatch.app.core.PlatformException
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.time.ZoneId
import kotlin.coroutines.ContinuationInterceptor
import kotlin.coroutines.CoroutineContext
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest

@OptIn(ExperimentalCoroutinesApi::class)
class AlarmHostTest {
    private class System : AlarmSystem {
        val set = mutableMapOf<AlarmKey, Long>()
        val rang = mutableListOf<String>()
        val missed = mutableListOf<String>()
        val up = mutableSetOf<AlarmKey>()
        var outcome = AlarmSystem.Outcome.SET
        var state = AlarmReadiness.State.READY
        var asked: CompletableDeferred<Unit>? = null
        var writes = true

        override fun set(key: AlarmKey, at: Long) = outcome.also { if (it == AlarmSystem.Outcome.SET) set[key] = at }

        override fun cancel(key: AlarmKey) {
            set.remove(key)
        }

        override suspend fun ready(asking: Boolean): AlarmReadiness {
            if (asking) asked?.await()
            return AlarmReadiness(state)
        }

        override fun ring(key: AlarmKey, alarm: KeptAlarm) {
            rang += "${alarm.appName}: ${alarm.record.alarm.title}"
            up += key
        }

        override fun remembers(account: DeviceAccount) = writes || up.none { it.account == account }

        override fun missed(key: AlarmKey, alarm: KeptAlarm, at: Long) {
            missed += "${alarm.record.alarm.id} $at"
            up += key
        }

        override fun shown() = up.toSet()

        override fun silence(key: AlarmKey) {
            up -= key
        }
    }

    private val apps: File = Files.createTempDirectory("alarms").toFile()
    private val system = System()
    private var session: Pair<String, HostUser>? = "token-1" to HostUser("u1", "Avery", null)
    private var consent: Boolean? = true
    private var signingOut = false
    private var time = 1_798_192_800_000 // 2026-12-25 10:00 UTC
    private val any = mutableListOf<Boolean>()
    private val failures = mutableListOf<Exception>()
    private val avery = DeviceAccount(ORIGIN, "u1")
    private val notes = AppScope.of("notes", "dep1", emptyMap(), false, NativeGrants.NONE, "Notes")!!

    @AfterTest
    fun clean() {
        apps.walk().forEach { it.setWritable(true) }
        apps.deleteRecursively()
    }

    /** The one App this app is made for; null in Hatch. */
    private var only: String? = null

    private fun TestScope.host() =
        AlarmHost(
            AlarmFiles(apps),
            backgroundScope,
            { origin -> session.takeIf { origin == ORIGIN } },
            { _, _ -> consent },
            system,
            signingOut = { signingOut },
            now = { time },
            zone = { ZoneId.of("UTC") },
            // Apart, so that a change waits for its write as on a device.
            io = StandardTestDispatcher(testScheduler),
            failed = { failures += it },
            anyChanged = { any += it },
            own = { _, app -> only.let { it == null || it == app } },
        )

    private fun at(id: String, minutes: Int) = Alarm(id, id, time + minutes * MINUTE, null, emptyList())

    private fun key(id: String, app: String = "notes", account: DeviceAccount = avery) = AlarmKey(account, app, id)

    private suspend fun AlarmHost.set(alarm: Alarm, app: AppScope = notes) = set(avery, app, "notes", alarm, asking = true)

    private suspend fun code(body: suspend () -> Unit): String = assertFailsWith<PlatformException> { body() }.code

    @Test
    fun `an alarm is kept, set again at the next start, and rings once`() = runTest {
        val first = host()
        assertEquals(time + 5 * MINUTE, first.set(at("tea", 5)).next)
        assertEquals(mapOf(key("tea") to time + 5 * MINUTE), system.set)
        // A restart of the device forgets what the system was told.
        system.set.clear()
        val host = host()
        host.loaded()
        assertEquals(mapOf(key("tea") to time + 5 * MINUTE), system.set)
        // Called early, or for one it does not have: nothing.
        host.fired(key("tea"))
        host.fired(key("other"))
        assertEquals(emptyList(), system.rang)
        time += 5 * MINUTE
        host.fired(key("tea"))
        host.fired(key("tea"))
        assertEquals(listOf("Notes: tea"), system.rang)
        assertEquals(emptyList(), host.list(avery, "notes"))
        host().loaded()
        assertEquals(listOf("Notes: tea"), system.rang)
        // Each start says how it is; between them, only a change.
        assertEquals(listOf(false, true, true, false, false), any)
    }

    @Test
    fun `a repeating alarm rings and goes on`() = runTest {
        val host = host()
        val next = host.set(Alarm("wake", "Wake", null, "07:00", (1..7).toList())).next
        time = next
        host.fired(key("wake"))
        assertEquals(listOf("Notes: Wake"), system.rang)
        assertEquals(next + 24 * 60 * MINUTE, system.set[key("wake")])
        assertEquals(next + 24 * 60 * MINUTE, host.list(avery, "notes").single().next)
    }

    @Test
    fun `what came due while nothing could ring rings if it is recent, else is said to be missed`() = runTest {
        val first = host()
        val due = time + 5 * MINUTE
        first.set(at("tea", 5))
        first.set(at("egg", 10))
        time += 16 * MINUTE
        host().loaded()
        assertEquals(listOf("Notes: egg"), system.rang)
        assertEquals(listOf("tea $due"), system.missed)
    }

    @Test
    fun `the same id replaces, and removing one that rings ends it`() = runTest {
        val host = host()
        host.set(at("tea", 5))
        host.set(at("tea", 9))
        assertEquals(mapOf(key("tea") to time + 9 * MINUTE), system.set)
        assertEquals(1, host.list(avery, "notes").size)
        time += 9 * MINUTE
        host.fired(key("tea"))
        assertEquals(setOf(key("tea")), system.up)
        host.remove(avery, "notes", "tea")
        assertEquals(emptySet(), system.up)
        assertEquals("invalid_argument", code { host.set(Alarm("past", "Past", time, null, emptyList())) })
    }

    @Test
    fun `a repeating alarm minutes late rings, also when an earlier one was missed`() = runTest {
        val first = host().set(Alarm("wake", "Wake", null, "07:00", (1..7).toList())).next
        time = first + 24 * 60 * MINUTE + 5 * MINUTE
        val host = host()
        host.loaded()
        assertEquals(listOf("Notes: Wake"), system.rang)
        assertEquals(listOf("wake $first"), system.missed)
        assertEquals(first + 48 * 60 * MINUTE, host.list(avery, "notes").single().next)
    }

    @Test
    fun `a removal that is not written fails, and the alarm stays as the next start finds it`() = runTest {
        val host = host()
        host.set(at("tea", 5))
        host.set(at("egg", 9))
        val directory = apps.walk().single { it.name == "alarms.json" }.parentFile
        assertTrue(directory.setWritable(false))
        // It rings: that ends, whatever becomes of the rest.
        system.up += key("tea")
        assertEquals("internal", code { host.remove(avery, "notes", "tea") })
        assertEquals(emptySet(), system.up)
        directory.setWritable(true)
        assertEquals(listOf("tea", "egg"), host.list(avery, "notes").map { it.alarm.id })
        assertEquals(setOf(key("tea"), key("egg")), system.set.keys)
        host.remove(avery, "notes", "tea")
        assertEquals(setOf(key("egg")), system.set.keys)
    }

    @Test
    fun `a consent that cannot be read ends no alarm`() = runTest {
        val first = host()
        first.set(at("tea", 60))
        consent = null
        system.set.clear()
        val next = host()
        next.loaded()
        assertEquals(setOf(key("tea")), system.set.keys)
        assertEquals("not_consented", code { next.set(at("rice", 60)) })
    }

    @Test
    fun `alarms whose consent ended while they could not be written are gone at the next start`() = runTest {
        host().set(at("tea", 5))
        system.up += key("tea")
        consent = false
        val host = host()
        host.loaded()
        assertEquals(emptyMap(), system.set)
        assertEquals(emptySet(), system.up)
        assertFalse(host.any)
        consent = true
        assertFalse(host().also { it.loaded() }.any)
    }

    @Test
    fun `a record that cannot be read is said to be lost`() = runTest {
        host().set(at("tea", 5))
        apps.walk().single { it.name == "alarms.json" }.writeText("")
        assertFalse(host().also { it.loaded() }.any)
        assertEquals(1, failures.size)
    }

    @Test
    fun `an App and the device have only so many`() = runTest {
        val host = host()
        repeat(AlarmHost.PER_APP) { host.set(at("a$it", 5)) }
        assertEquals("too_many", code { host.set(at("more", 5)) })
        // In place of one it has.
        host.set(at("a0", 6))
        for (app in 1 until AlarmHost.PER_DEVICE / AlarmHost.PER_APP) {
            val scope = AppScope.of("app$app", "dep1", emptyMap(), false)!!
            repeat(AlarmHost.PER_APP) { host.set(at("a$it", 5), scope) }
        }
        assertEquals("too_many", code { host.set(at("a", 5), AppScope.of("last", "dep1", emptyMap(), false)!!) })
        assertEquals(AlarmHost.PER_DEVICE, system.set.size)
    }

    @Test
    fun `an alarm the system or the device does not take is not kept`() = runTest {
        val host = host()
        host.set(at("tea", 5))
        for ((outcome, code) in listOf(AlarmSystem.Outcome.DENIED to "system_denied", AlarmSystem.Outcome.FULL to "too_many")) {
            system.outcome = outcome
            assertEquals(code, code { host.set(at("tea", 9)) })
            assertEquals(code, code { host.set(at("egg", 9)) })
        }
        system.outcome = AlarmSystem.Outcome.SET
        system.state = AlarmReadiness.State.DENIED
        assertEquals("system_denied", code { host.set(at("egg", 9)) })
        system.state = AlarmReadiness.State.READY
        val directory = apps.walk().single { it.name == "alarms.json" }.parentFile
        assertTrue(directory.setWritable(false))
        assertEquals("internal", code { host.set(at("egg", 9)) })
        directory.setWritable(true)
        val kept = listOf(AlarmRecord(at("tea", 5), time + 5 * MINUTE))
        assertEquals(kept, host.list(avery, "notes"))
        assertEquals(mapOf(key("tea") to time + 5 * MINUTE), system.set)
        assertEquals(kept, host().also { it.loaded() }.list(avery, "notes"))
    }

    @Test
    fun `where the system never asked, an App nobody looks at sets no silent alarm`() = runTest {
        val host = host()
        system.state = AlarmReadiness.State.UNASKED
        assertEquals("not_in_front", code { host.set(avery, notes, "notes", at("tea", 5), asking = false) })
        assertEquals(emptyList(), host.list(avery, "notes"))
        assertEquals(emptyMap(), system.set)
    }

    @Test
    fun `an expired session keeps the alarms, a sign-out ends them`() = runTest {
        val host = host()
        host.set(at("tea", 5))
        host.set(at("egg", 6))
        session = null
        time += 5 * MINUTE
        host().loaded()
        assertEquals(listOf("Notes: tea"), system.rang)
        host.signedOut(ORIGIN)
        assertEquals(emptyMap(), system.set)
        // The one that rings, or was missed, goes from the screen too.
        assertEquals(emptySet(), system.up)
        assertEquals(emptyList(), apps.walk().filter { it.name == "alarms.json" }.toList())
    }

    @Test
    fun `another account's alarms neither ring nor stay`() = runTest {
        host().set(at("tea", 5))
        session = "token-2" to HostUser("u2", "Blake", null)
        time += 5 * MINUTE
        // It rang as the process ended, before the sign-in could end it: that goes on once this is loaded.
        system.up += key("egg")
        val host = host()
        host.loaded()
        assertEquals(emptySet(), system.up)
        host.fired(key("tea"))
        assertEquals(emptyList(), system.rang)
        host.signedOut(ORIGIN, except = "u2")
        assertFalse(host.any)
        assertEquals(emptyMap(), system.set)
    }

    @Test
    fun `an answer that comes after the sign-out or a withdrawal sets nothing`() = runTest {
        val host = host()
        for (end in listOf<suspend () -> Unit>({ consent = false; host.withdrawn(avery, "notes") }, { session = null; host.signedOut(ORIGIN) })) {
            consent = true
            val asked = CompletableDeferred<Unit>()
            system.asked = asked
            val set = async { runCatching { host.set(at("tea", 5)) } }
            runCurrent()
            end()
            asked.complete(Unit)
            assertTrue(set.await().isFailure)
            assertFalse(host.any)
            assertEquals(emptyMap(), system.set)
            assertEquals(emptyList(), apps.walk().filter { it.name == "alarms.json" }.toList())
        }
    }

    @Test
    fun `a sign-out during the write takes the alarm with it`() = runTest {
        val host = host()
        host.loaded()
        val set = async { runCatching { host.set(at("tea", 5)) } }
        launch {
            session = null
            host.signedOut(ORIGIN)
        }.join()
        set.await()
        assertFalse(host.any)
        assertEquals(emptyMap(), system.set)
        assertEquals(emptyList(), apps.walk().filter { it.name == "alarms.json" }.toList())
    }

    @Test
    fun `alarms set at once are all kept`() = runTest {
        val host = host()
        (1..5).map { async { host.set(at("a$it", it)) } }.awaitAll()
        assertEquals(5, host().also { it.loaded() }.list(avery, "notes").size)
    }

    @Test
    fun `a sign-out the app stopped in lets nothing ring`() = runTest {
        host().set(at("tea", 5))
        time += 5 * MINUTE
        session = null
        signingOut = true
        val host = host()
        host.loaded()
        assertEquals(emptyList(), system.rang)
        assertFalse(host.any)
        assertEquals(emptyMap(), system.set)
    }

    @Test
    fun `one that rings stays in the file until something else tells of it`() = runTest {
        val host = host()
        host.set(at("tea", 5))
        time += 5 * MINUTE
        system.writes = false
        host.fired(key("tea"))
        // Not again in this process.
        host.fired(key("tea"))
        assertEquals(listOf("Notes: tea"), system.rang)
        assertFalse(host.any)
        // Nor is it let go of by what is written next, while that is still so.
        host.settle()
        assertEquals("internal", code { host.set(at("wake", 60)) })
        // The process ended as it rang.
        system.up.clear()
        val next = host()
        next.loaded()
        assertEquals(listOf("Notes: tea", "Notes: tea"), system.rang)

        system.writes = true
        next.settle()
        host().loaded()
        assertEquals(listOf("Notes: tea", "Notes: tea"), system.rang)
    }

    @Test
    fun `one that rings and cannot be told of keeps no other from going`() = runTest {
        val host = host()
        host.set(at("tea", 5))
        time += 5 * MINUTE
        system.writes = false
        host.fired(key("tea"))
        host.signedOut(ORIGIN)
        assertEquals(emptySet(), system.shown())
        host().loaded()
        assertEquals(listOf("Notes: tea"), system.rang)
    }

    @Test
    fun `alarms whose removal could not be written do not come back with a later consent`() = runTest {
        val host = host()
        host.set(at("tea", 5))
        val directory = apps.walk().single { it.name == "alarms.json" }.parentFile
        assertTrue(directory.setWritable(false))
        host.withdrawn(avery, "notes")
        assertEquals(1, failures.size)
        directory.setWritable(true)
        host.settle()
        val next = host()
        next.loaded()
        assertFalse(next.any)
    }

    // What ends a consent

    private val live = AppDescription("notes", "memo", "Memo", "native", 1, "dep1", emptyMap(), false, false, NativeGrants(listOf(NativeGrant("alarm"))))
    private val store by lazy { NativeConsentStore(File(apps, "consents")) }

    private fun TestScope.standing(
        host: AlarmHost,
        describe: suspend () -> AppDescription,
        io: CoroutineContext = coroutineContext[ContinuationInterceptor]!!,
        refused: () -> Unit = {},
        reading: () -> Unit = {},
    ) =
        NativeStanding(
            { reading(); store },
            { session },
            { _, _, _ -> describe() },
            { host.loaded(); host.apps(it) },
            { account, app, capability -> if (capability == "alarm") host.withdrawn(account, app) },
            { account, app -> host.renamed(account, app.appId, app.name, app.slug) },
            { _, _ -> refused() },
            setOf("alarm"),
            io,
            own = { _, app -> only.let { it == null || it == app } },
        )

    @Test
    fun `only a definite answer ends the consent and the alarms`() = runTest {
        val host = host()
        val gone: List<suspend () -> AppDescription> =
            listOf(
                { live.copy(archived = true) },
                { live.copy(nativeGrants = NativeGrants.NONE) },
                { live.copy(runtime = "web") },
                { throw PlatformException("not_found", message = "") },
            )
        val unsure: List<suspend () -> AppDescription> =
            listOf(
                { live },
                { throw IOException("offline") },
                { throw PlatformException("unavailable", message = "") },
                // A proxy's 404, not the platform's word.
                { throw PlatformException("not_found", message = "", guessed = true) },
                { throw PlatformException("unauthenticated", message = "") },
            )
        for ((describe, stays) in gone.map { it to false } + unsure.map { it to true }) {
            store.record("notes", "alarm", emptyMap())
            host.set(at("tea", 5))
            standing(host, describe).check(ORIGIN)
            assertEquals(stays, store.isConsented("notes", "alarm", emptyMap()))
            assertEquals(stays, host.any)
            assertEquals(stays, system.set.isNotEmpty())
        }
    }

    @Test
    fun `the app made for one App keeps nothing of the App an earlier build was for`() = runTest {
        val todo = AppScope.of("todo", "dep1", emptyMap(), false, NativeGrants.NONE, "To do")!!
        store.record("notes", "alarm", emptyMap())
        store.record("todo", "alarm", emptyMap())
        val before = host()
        before.set(at("due", 5))
        before.set(at("later", 60))
        before.set(at("missed", 1))
        before.set(at("own", 60), todo)
        time += 2 * MINUTE
        before.fired(key("missed"))
        assertEquals(setOf(key("missed")), system.up)
        time += 4 * MINUTE
        system.rang.clear()

        only = "todo"
        val host = host()
        host.loaded()
        host.fired(key("due"))
        assertEquals(emptyList(), system.rang)
        assertEquals(emptySet(), system.up)
        assertEquals(setOf(key("own", "todo")), system.set.keys)
        // The instance is not needed for it.
        val standing = standing(host, { throw IOException("offline") })
        assertEquals(listOf("todo"), standing.consents(avery).map { it.appId })
        standing.check(ORIGIN)
        assertFalse(store.isConsented("notes", "alarm", emptyMap()))
        assertTrue(store.isConsented("todo", "alarm", emptyMap()))
        // Gone for good, also for a later build for the first App.
        only = null
        val later = host()
        later.loaded()
        assertEquals(setOf("todo"), later.apps(avery))
    }

    @Test
    fun `the user takes a consent back, with the App's alarms, and hears when that was not written`() = runTest {
        val host = host()
        store.record("notes", "alarm", emptyMap())
        store.record("tea", "alarm", emptyMap())
        host.set(at("tea", 5))
        val standing = standing(host, { live })
        assertTrue(standing.withdraw(avery, "notes", "alarm"))
        assertEquals(listOf("tea"), standing.consents(avery).map { it.appId })
        assertFalse(host.any)
        assertTrue(system.set.isEmpty())
        // Nothing can be written there any more.
        val directory = File(apps, "consents")
        assertTrue(directory.setWritable(false))
        try {
            assertFalse(standing.withdraw(avery, "tea", "alarm"))
        } finally {
            directory.setWritable(true)
        }
        assertEquals(listOf("tea"), standing.consents(avery).map { it.appId })
    }

    @Test
    fun `a withdrawal takes the alarms with it, also as whoever asked for it goes`() = runTest {
        val host = host()
        store.record("notes", "alarm", emptyMap())
        host.set(at("tea", 5))
        lateinit var asking: Job
        // The App's session ends as its consent is written.
        val standing = standing(host, { live }, StandardTestDispatcher(testScheduler)) { asking.cancel() }
        asking = launch { standing.learned(avery, live.copy(nativeGrants = NativeGrants.NONE)) }
        asking.join()
        assertFalse(store.isConsented("notes", "alarm", emptyMap()))
        assertFalse(host.any)
        assertTrue(system.set.isEmpty())
    }

    @Test
    fun `consents that cannot be read are not none, and end nothing`() = runTest {
        val host = host()
        store.record("notes", "alarm", emptyMap())
        host.set(at("tea", 5))
        val file = File(File(apps, "consents"), NativeConsentStore.FILE_NAME)
        val before = file.readText()
        file.writeText("{")
        val standing = standing(host, { live })
        assertFailsWith<IOException> { standing.consents(avery) }
        standing.check(ORIGIN)
        assertTrue(host.any)
        // It may stand again once the file can be read.
        assertFalse(standing.withdraw(avery, "notes", "alarm"))
        file.writeText(before)
        assertEquals(listOf("notes"), standing.consents(avery).map { it.appId })
    }

    @Test
    fun `an alarm rings under the App's name now`() = runTest {
        val host = host()
        host.set(at("tea", 5))
        standing(host, { live }).check(ORIGIN)
        time += 5 * MINUTE
        host.fired(key("tea"))
        assertEquals(listOf("Memo: tea"), system.rang)
    }

    private companion object {
        const val ORIGIN = "https://hatch.example.test"
        const val MINUTE = 60_000L
    }
}
