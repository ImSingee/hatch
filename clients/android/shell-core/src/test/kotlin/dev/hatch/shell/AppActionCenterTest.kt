package dev.hatch.shell

import dev.hatch.app.core.AppAction
import dev.hatch.app.core.AppActionFailure
import dev.hatch.app.core.AppActions
import dev.hatch.app.core.AppAnswer
import dev.hatch.app.core.AppRequest
import dev.hatch.app.core.AppRequestOutcome
import dev.hatch.app.core.PlatformException
import java.io.File
import java.io.IOException
import java.time.ZoneId
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest

@OptIn(ExperimentalCoroutinesApi::class)
class AppActionCenterTest {
    private class Ran(val origin: String, val account: String, val request: AppRequest, val at: Long)

    /** The app around the center: its instances, sessions and Apps. */
    private class Played : AppActionCenter.Shell {
        val sessions = linkedMapOf(ONE to ("t1" to HostUser("u1", "Avery", null)), TWO to ("t2" to HostUser("u1", "Avery", null)))
        val expired = mutableSetOf<String>()
        val offers = mutableMapOf<String, suspend () -> List<AppActions>>()
        val icons = mutableMapOf<String, ByteArray>()
        var iconsHeld: CompletableDeferred<Unit>? = null
        val asked = mutableListOf<String>()
        val ran = mutableListOf<Ran>()
        val refused = mutableListOf<String>()
        var changes = 0
        var outcome: suspend () -> AppRequestOutcome = { AppRequestOutcome.Answered(AppAnswer(true, mapOf("say" to "Logged.")), open = false) }

        override val origins
            get() = listOf(ONE, TWO)

        override fun session(origin: String) = sessions[origin]

        override fun isExpired(origin: String) = origin in expired

        override fun source(origin: String, token: String) =
            object : AppActionSource {
                override suspend fun offers(appId: String?): List<AppActions> {
                    asked += "$origin ${appId ?: "*"}"
                    return (offers[origin]?.invoke() ?: emptyList()).filter { appId == null || it.appId == appId }
                }

                override suspend fun icon(path: String): ByteArray? {
                    iconsHeld?.await()
                    return icons[path]
                }
            }

        override suspend fun run(origin: String, account: String, request: AppRequest, at: Long): AppRequestOutcome {
            ran += Ran(origin, account, request, at)
            return outcome()
        }

        override fun refused(origin: String, token: String) {
            refused += token
            sessions -= origin
            expired += origin
        }

        override fun changed() {
            changes += 1
        }
    }

    private companion object {
        const val ONE = "https://one.example"
        const val TWO = "https://two.example:8443"
    }

    private val folder = File.createTempFile("actions", "").apply { delete() }
    private val shell = Played()
    private val water =
        AppAction(
            "log-water",
            "Log water",
            "droplet",
            listOf(
                AppAction.Input("amount", AppAction.Kind.NUMBER, "Amount", "How many millilitres?"),
                AppAction.Input("drink", AppAction.Kind.CHOICE, "Drink", options = listOf("Water", "Tea"), fallback = "Water"),
            ),
        )

    @AfterTest
    fun clean() {
        folder.deleteRecursively()
    }

    private fun TestScope.center(only: String? = null) =
        AppActionCenter(
            folder,
            shell,
            backgroundScope,
            own = { _, app -> only == null || app == only },
            onlyApp = only,
            io = StandardTestDispatcher(testScheduler),
            now = { currentTime },
            failed = { throw it },
        )

    private fun app(id: String, name: String, vararg actions: AppAction = arrayOf(water), icon: String? = null) = AppActions(id, "$id-slug", name, icon, actions.toList())

    private fun offers(origin: String, vararg apps: AppActions) {
        shell.offers[origin] = { apps.toList() }
    }

    private fun id(app: String = "garden", action: String = "log-water", origin: String = ONE) = ActionId(origin, app, action)

    private fun titles(shortcuts: List<ActionShortcut>) = shortcuts.map { "${it.title} | ${it.app}" }

    @Test
    fun `ids are read as they are written`() {
        assertEquals("$TWO#garden#log-water", id(origin = TWO).toString())
        assertEquals(id(origin = TWO), ActionId.parse("$TWO#garden#log-water"))
        for (bad in listOf("", "#", "$ONE#garden", "#garden#log", "$ONE#../x#log", "a#garden#", "a#garden#Log", "$ONE#garden#log#more")) assertNull(ActionId.parse(bad), bad)
    }

    /** Four in all and two of an App; a name that several Apps have says which one it is. */
    @Test
    fun `the icon shows what was opened last`() = runTest {
        val more = arrayOf(water, AppAction("next", "When next?"), AppAction("third", "Third"))
        offers(ONE, app("atlas", "Atlas"), app("garden", "Garden", *more), app("garden2", "Garden"))
        offers(TWO, app("garden", "Garden"), app("zoo", "Zoo"))
        val center = center()
        center.refresh()
        assertEquals(listOf("Log water | Atlas"), titles(center.shortcuts().onIcon()).take(1))
        delay(1)
        center.opened(TWO, "zoo")
        delay(1)
        center.opened(ONE, "garden")
        assertEquals(
            listOf(
                "Log water | Garden · garden-slug · one.example",
                "When next? | Garden · garden-slug · one.example",
                "Log water | Zoo",
                "Log water | Atlas",
            ),
            titles(center.shortcuts().onIcon()),
        )
        // Of those on the home screen, too, the icon keeps its order: they are not changed a second time.
        val pinned = listOf(id("zoo", origin = TWO), id("garden", "third"), id("atlas"), id("gone"))
        assertEquals(listOf(id("garden", "third")), center.shortcuts().onHomeScreenAlone(pinned).map { it.id })
        // Signed out of, or refused: nothing of that instance.
        shell.sessions -= ONE
        assertEquals(listOf("Log water | Zoo", "Log water | Garden"), titles(center.shortcuts().onIcon()))
    }

    @Test
    fun `a pinned action is gone only where its instance says so`() = runTest {
        offers(ONE, app("garden", "Garden"))
        val center = center()
        // Nothing is known yet.
        assertFalse(center.shortcuts().isGone(id()))
        assertFalse(center.shortcuts().isGone(id("gone")))
        center.read(ONE)
        assertEquals("Log water", center.shortcuts().find(id())?.title)
        assertTrue(center.shortcuts().isGone(id("gone")))
        assertTrue(center.shortcuts().isGone(id(action = "gone")))
        assertFalse(center.shortcuts().isGone(id("gone", origin = TWO)))
        assertFalse(center.shortcuts().isGone(id("gone", origin = "https://removed.example")))
        // An instance that does not answer, or not for all, takes nothing away.
        shell.offers[ONE] = { throw IOException("no way there") }
        center.read(ONE)
        assertFalse(center.shortcuts().isGone(id()))
        shell.sessions -= ONE
        assertFalse(center.shortcuts().isGone(id("gone")))
    }

    @Test
    fun `the app of one App has nothing of another`() = runTest {
        offers(ONE, app("atlas", "Atlas"), app("garden", "Garden"))
        center().read(ONE)
        val center = center(only = "garden")
        assertEquals(listOf("Log water | null"), titles(center.shortcuts().onIcon()))
        assertTrue(center.shortcuts().isGone(id("atlas")))
        assertEquals(AppActionFailure.Gone, assertFailsWith<AppActionException> { center.run(id("atlas")) }.failure)
        shell.asked.clear()
        center.read(ONE)
        assertEquals(listOf("$ONE garden"), shell.asked)
    }

    @Test
    fun `lists and icons are kept for their account`() = runTest {
        val png = byteArrayOf(1, 2, 3)
        shell.icons["/icon?v=1"] = png
        offers(ONE, app("garden", "Garden", icon = "/icon?v=1"))
        center().read(ONE)
        runCurrent()
        shell.offers[ONE] = { throw IOException("offline") }
        // Another process.
        val kept = center()
        val shortcut = kept.shortcuts().find(id())!!
        assertTrue(png.contentEquals(shortcut.image!!.readBytes()))
        // Another account on the instance sees nothing of it, and the first account's goes as that one signs in.
        shell.sessions[ONE] = "t3" to HostUser("u2", "Blake", null)
        assertNull(center().shortcuts().find(id()))
        kept.signedOut(ONE, except = "u2")
        assertFalse(shortcut.image!!.exists())
        shell.sessions[ONE] = "t1" to HostUser("u1", "Avery", null)
        assertNull(center().shortcuts().find(id()))
    }

    /** Icons can take minutes on a slow way: a list read meanwhile is a new one, and its icons follow. */
    @Test
    fun `a list is read while icons load`() = runTest {
        val held = CompletableDeferred<Unit>()
        shell.iconsHeld = held
        shell.icons += mapOf("/a" to byteArrayOf(1), "/b" to byteArrayOf(2))
        offers(ONE, app("garden", "Garden", icon = "/a"))
        val center = center()
        backgroundScope.launch { center.read(ONE) }
        runCurrent()
        offers(ONE, app("garden", "Garden", icon = "/a"), app("atlas", "Atlas", AppAction("next", "When next?"), icon = "/b"))
        backgroundScope.launch { center.read(ONE) }
        runCurrent()
        assertEquals(setOf("Log water | Garden", "When next? | Atlas"), titles(center.shortcuts().onIcon()).toSet())
        held.complete(Unit)
        runCurrent()
        assertEquals(setOf(1, 2), center.shortcuts().onIcon().map { it.image!!.readBytes().single().toInt() }.toSet())
    }

    @Test
    fun `an icon that is gone is not shown`() = runTest {
        shell.icons["/icon?v=1"] = byteArrayOf(1)
        offers(ONE, app("garden", "Garden", icon = "/icon?v=1"))
        val center = center()
        center.read(ONE)
        runCurrent()
        val file = center.shortcuts().find(id())!!.image!!
        offers(ONE, app("garden", "Garden"))
        center.read(ONE)
        runCurrent()
        assertNull(center.shortcuts().find(id())!!.image)
        assertFalse(file.exists())
    }

    /** An answer that comes after a sign-out, to whom it was for or not, changes nothing. */
    @Test
    fun `only an answer to the session there is now counts`() = runTest {
        val center = center()
        val answer = CompletableDeferred<Unit>()
        shell.offers[ONE] = { answer.await(); listOf(app("garden", "Garden")) }
        val reading = launch { center.read(ONE) }
        runCurrent()
        shell.sessions -= ONE
        center.signedOut(ONE)
        shell.sessions[ONE] = "t9" to HostUser("u1", "Avery", null)
        answer.complete(Unit)
        reading.join()
        assertNull(center.shortcuts().find(id()))
        assertFalse(File(folder, InstanceKeys.of(ONE)).walk().any { it.isFile })
    }

    @Test
    fun `lists are read at most every 30 seconds`() = runTest {
        val center = center()
        center.refresh()
        center.refresh()
        assertEquals(2, shell.asked.size)
        delay(AppActionCenter.INTERVAL_MILLIS)
        center.refresh()
        assertEquals(4, shell.asked.size)
        // A new session does not wait, and joins a read under way.
        listOf(async { center.read(ONE) }, async { center.read(ONE) }).forEach { it.await() }
        assertEquals(5, shell.asked.size)
    }

    @Test
    fun `a run asks for what is missing and then runs once`() = runTest {
        offers(ONE, app("garden", "Garden"))
        val center = center()
        val ask = assertIs<ActionRun.Ask>(center.run(id()))
        assertEquals(listOf("amount"), ask.inputs.map { it.name })
        assertEquals("Garden", ask.app)
        assertTrue(shell.ran.isEmpty())
        // The time counts from the answer.
        delay(60_000)
        val done = assertIs<ActionRun.Done>(center.run(id(), AppAction.Fields(number = 250.0), ask.account))
        assertEquals("Logged.", done.say)
        val ran = shell.ran.single()
        assertEquals(60_000, ran.at)
        assertEquals(ONE to "u1", ran.origin to ran.account)
        assertEquals(mapOf("amount" to 250.0, "drink" to "Water"), ran.request.payload("r1")["values"])
    }

    /** What was asked for may have changed by the time the user answers. */
    @Test
    fun `a run is checked again after its questions`() = runTest {
        offers(ONE, app("garden", "Garden"))
        val center = center()
        val ask = assertIs<ActionRun.Ask>(center.run(id()))
        val fields = AppAction.Fields(number = 250.0)
        offers(ONE, app("garden", "Garden", water.copy(inputs = water.inputs + AppAction.Input("note", AppAction.Kind.TEXT, "Note"))))
        assertEquals(listOf("note"), assertIs<ActionRun.Ask>(center.run(id(), fields, ask.account)).inputs.map { it.name })
        offers(ONE)
        assertEquals(AppActionFailure.Gone, assertFailsWith<AppActionException> { center.run(id(), fields, ask.account) }.failure)
        // Another account answers for nobody.
        offers(ONE, app("garden", "Garden"))
        shell.sessions[ONE] = "t3" to HostUser("u2", "Blake", null)
        assertEquals(AppActionFailure.SignedOut, assertFailsWith<AppActionException> { center.run(id(), fields, ask.account) }.failure)
        assertTrue(shell.ran.isEmpty())
    }

    /** What a run learns of its App, the shortcuts follow. */
    @Test
    fun `a run renews what is shown`() = runTest {
        offers(ONE, app("garden", "Garden"))
        val center = center()
        center.read(ONE)
        offers(ONE)
        val gone = assertFailsWith<AppActionException> { center.run(id()) }
        assertEquals("Garden", gone.app)
        assertTrue(center.shortcuts().isGone(id()))
        offers(ONE, app("garden", "Yard"))
        center.run(id(), AppAction.Fields(number = 1.0))
        assertEquals("Yard", center.shortcuts().find(id())?.app)
    }

    /** For the App's page: what a home screen may be asked for. */
    @Test
    fun `an App's actions are read for its page`() = runTest {
        offers(ONE, app("garden", "Garden"))
        val center = center()
        val account = DeviceAccount(ONE, "u1")
        assertEquals(listOf("log-water"), center.offered(account, "garden").map { it.name })
        assertEquals(emptyList(), center.offered(account, "atlas"))
        shell.offers[ONE] = { throw IOException("offline") }
        assertFailsWith<IOException> { center.offered(account, "garden") }
        assertFailsWith<IOException> { center.offered(DeviceAccount(ONE, "u2"), "garden") }
        assertEquals(emptyList(), center(only = "atlas").offered(account, "garden"))
    }

    /** On a new device the App's page may answer first, or the whole list not at all. */
    @Test
    fun `an action can be pinned before the whole list was read`() = runTest {
        shell.offers[ONE] = { throw IOException("too slow for all of them") }
        val center = center()
        center.read(ONE)
        assertNull(center.toPin(id()).find(id()), "it cannot be learnt")
        offers(ONE, app("garden", "Garden"))
        assertEquals("Garden", center.toPin(id()).find(id())?.app)
        assertNull(center.toPin(id(action = "gone")).find(id(action = "gone")))
        assertNull(center.toPin(id("atlas")).find(id("atlas")))
        assertFalse(center.shortcuts().isGone(id("atlas")), "the others are still not known")
        // With the whole list, nothing is asked for again.
        center.read(ONE)
        shell.asked.clear()
        assertEquals("Log water", center.toPin(id()).find(id())?.title)
        assertNull(center.toPin(id("atlas")).find(id("atlas")))
        assertEquals(emptyList(), shell.asked)
    }

    @Test
    fun `the user hears why a run failed`() = runTest {
        offers(ONE, app("garden", "Garden", water.copy(inputs = emptyList())))
        val center = center()
        suspend fun failure(): AppActionFailure = assertFailsWith<AppActionException> { center.run(id()) }.failure
        for ((outcome, expected) in
            listOf(
                AppRequestOutcome.TimedOut to AppActionFailure.TooLong,
                AppRequestOutcome.Failed("app_error", "x is not a function") to AppActionFailure.CouldNot,
                AppRequestOutcome.Answered(AppAnswer(false, mapOf("error" to mapOf("code" to "unknown_action"))), open = true) to AppActionFailure.Reopen,
                AppRequestOutcome.Failed("x", "x", IOException("no way there")) to AppActionFailure.Unreachable,
                AppRequestOutcome.Failed("x", "x", PlatformException("permission_denied", message = "no")) to AppActionFailure.Gone,
                AppRequestOutcome.Failed("x", "x", PlatformException("failed_precondition", "APP_ARCHIVED", "no")) to AppActionFailure.Gone,
                AppRequestOutcome.Failed("x", "x", PlatformException("permission_denied", message = "a proxy", guessed = true)) to AppActionFailure.Unreachable,
                AppRequestOutcome.Failed("x", "x", AppOpenFailure(AppOpenFailure.UNTRUSTED_PACKAGE, "no")) to AppActionFailure.CouldNot,
                AppRequestOutcome.Failed("x", "x", AppOpenFailure(AppOpenFailure.NOT_DEPLOYED, "no")) to AppActionFailure.Gone,
            )) {
            shell.outcome = { outcome }
            assertEquals(expected, failure())
        }
        // Signed out while it ran.
        shell.outcome = { shell.sessions -= ONE; AppRequestOutcome.Failed("unauthenticated", "The session ended.") }
        assertEquals(AppActionFailure.SignedOut, failure())
        assertEquals(AppActionFailure.SignedOut, failure())
        shell.sessions[ONE] = "t1" to HostUser("u1", "Avery", null)
        // The instance is asked first, and refuses the session.
        shell.offers[ONE] = { throw PlatformException("unauthenticated", message = "no", guessed = true) }
        assertEquals(AppActionFailure.Unreachable, failure())
        shell.offers[ONE] = { delay(60_000); emptyList() }
        assertEquals(AppActionFailure.Unreachable, failure())
        assertTrue(shell.refused.isEmpty())
        shell.offers[ONE] = { throw PlatformException("unauthenticated", message = "no") }
        assertEquals(AppActionFailure.Expired, failure())
        assertEquals(listOf("t1"), shell.refused)
        assertEquals("one.example", assertFailsWith<AppActionException> { center.run(id()) }.host)
    }

    // A press

    private class Card : ActionPress.Host {
        val left = mutableListOf<ActionEnd>()

        override fun words(failure: AppActionException) = "${failure.failure}"

        override fun done(title: String) = "$title is done."

        override fun unanswered(title: String) = "$title needs an answer."

        override fun began(run: Job) = Unit

        override suspend fun left(end: ActionEnd) {
            left += end
        }
    }

    /** A run starts later than the press: two on the form's button in one stall of the main thread are one. */
    @Test
    fun `a form that is sent twice runs its action once`() = runTest {
        offers(ONE, app("garden", "Garden"))
        val press = ActionPress(id(), center(), backgroundScope, Card())
        press.run()
        press.run()
        runCurrent()
        assertIs<ActionPress.State.Asking>(press.state.value)
        assertEquals(1, shell.asked.size)
        press.fields = AppAction.Fields(number = 250.0)
        press.run()
        press.run()
        runCurrent()
        assertEquals("Logged.", assertIs<ActionPress.State.Ended>(press.state.value).text)
        press.run()
        runCurrent()
        assertEquals(1, shell.ran.size)
    }

    @Test
    fun `an answer leaves the card by itself and a failure does not`() = runTest {
        offers(ONE, app("garden", "Garden", AppAction("next", "When next?")))
        val center = center()
        suspend fun end() = ActionPress(id(action = "next"), center, backgroundScope, Card()).also { it.run() }.state.first { it is ActionPress.State.Ended } as ActionPress.State.Ended
        val short = end().shownMillis!!
        shell.outcome = { AppRequestOutcome.Answered(AppAnswer(true, mapOf("say" to "On Friday, if it does not rain before.")), open = false) }
        assertTrue(end().shownMillis!! > short)
        shell.outcome = { AppRequestOutcome.TimedOut }
        assertNull(end().shownMillis)
    }

    @Test
    fun `the user is told of the end of a run whose card they left`() = runTest {
        offers(ONE, app("garden", "Garden", water, AppAction("next", "When next?")))
        val center = center()
        val card = Card()
        fun press(action: String) =
            ActionPress(id(action = action), center, backgroundScope, card, now = { currentTime }).also {
                it.run()
                it.watched = false
            }
        press("next")
        runCurrent()
        assertEquals(ActionEnd(ONE, "u1", "When next?", "Garden", "Logged.", 0), card.left.single())
        // Nothing ran, and nobody could be asked.
        press("log-water")
        runCurrent()
        assertEquals(1, shell.ran.size)
        assertEquals("Log water needs an answer.", card.left.last().text)
        // Left to another account: it reads nothing of this one's.
        shell.outcome = {
            shell.sessions[ONE] = "t3" to HostUser("u2", "Blake", null)
            AppRequestOutcome.Answered(AppAnswer(true, mapOf("say" to "Private.")), open = false)
        }
        press("next")
        runCurrent()
        assertEquals(2, card.left.size)
        // Pressed while nobody is signed in.
        shell.sessions -= ONE
        press("next")
        runCurrent()
        assertEquals("SignedOut" to null, card.left.last().let { it.text to it.user })
    }

    @Test
    fun `ends are kept for their account until they are seen`() = runTest {
        val file = File(folder, "ends.json")
        fun ends() = ActionEnds(file, StandardTestDispatcher(testScheduler)) { throw it }
        val mine = ActionEnd(ONE, "u1", "Log water", "Garden", "Logged.", 1)
        val nobodys = ActionEnd(ONE, null, null, null, "Sign in to one.example in Hatch.", 2)
        val there = ActionEnd(TWO, "u1", "Next", null, "On Friday.", 3)
        ends().run {
            for (end in listOf(mine, nobodys, there)) add(end)
        }
        val ends = ends()
        ends.load()
        assertEquals(listOf(mine, nobodys, there), ends.kept.value)
        assertEquals(listOf("Log water · Garden", "", "Next"), ends.kept.value.map { it.name })
        ends.signedOut(ONE, except = "u1")
        assertEquals(listOf(mine, there), ends.kept.value)
        ends.seen(there)
        ends.signedOut(ONE)
        assertEquals(emptyList(), ends().run { load(); kept.value })
    }

    /** The clocks change between the two days: the offset of the first is not that of the second. */
    @Test
    fun `a date that was entered keeps the device's zone`() {
        val zone = ZoneId.of("Europe/Berlin")
        val entered = ActionPress.moment("2026-10-24T09:00:00+02:00", zone)!!
        assertEquals("2026-10-26T09:00:00+01:00", AppAction.stamp(entered.plusDays(2)))
        assertNull(ActionPress.moment(null, zone))
        assertNull(ActionPress.moment("soon", zone))
    }
}
