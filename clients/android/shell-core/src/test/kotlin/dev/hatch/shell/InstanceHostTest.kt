package dev.hatch.shell

import dev.hatch.app.core.HttpResponse
import dev.hatch.app.core.Json
import dev.hatch.app.core.PlatformClient
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest

/**
 * The picker's calls against a played instance: which addresses are
 * instances, every way a sign-in ends, and what a session leaves behind.
 */
class InstanceHostTest {
    private val origin = PlayedInstance.ORIGIN
    private val instance = PlayedInstance()
    private val http = FakeHttp { instance.answer(it) }
    private val storage = MemoryStorage()
    private val clock = VirtualClock()
    private val delegate = RecordingDelegate()

    private fun CoroutineScope.host(allowLoopbackHttp: Boolean = false): InstanceHost =
        InstanceHost(storage, InstanceClient(http), this, clock, allowLoopbackHttp).also { it.delegate = delegate }

    /** Runs a sign-in to its end: the outcome the picker hears. */
    private suspend fun signIn(host: InstanceHost, to: String = origin): Pair<Map<String, Any?>, String> {
        val before = delegate.ended.size
        val attempt = host.beginSignIn(to)
        assertNull(attempt.errorCode(), "$attempt")
        host.settled()
        assertEquals(before + 1, delegate.ended.size, "the sign-in ended once")
        return attempt to delegate.ended.last().second
    }

    private fun TestScope.listed(host: InstanceHost): List<Map<String, Any?>> =
        (host.list()["instances"] as List<*>).map { it.obj() }

    /** The host's own calls to an instance expect small JSON answers: none is read past 1 MiB, whatever the instance sends. */
    @Test
    fun everyCallReadsASmallAnswerAtMost() = runTest {
        val client = InstanceClient(http)
        val origin = PlayedInstance.ORIGIN
        client.probe(origin)
        client.requestDeviceCode(origin)
        client.poll(origin, "code")
        client.checkSession(origin, "token")
        client.platformUiMajor(origin, "token")
        client.theme(origin, "token", null)
        client.revoke(origin, "token")
        assertEquals(7, http.requests.size)
        assertEquals(listOf(PlatformClient.MAX_SMALL_BODY), http.requests.map { it.maxBodyBytes }.distinct())
    }

    @Test
    fun addsOnlyAnAddressWhoseAnonymousStatusIsRefused() = runTest {
        val host = host()
        // Not an instance address, or plain HTTP where the token would cross a network.
        for (typed in listOf("https://hatch.example.test/app", "http://hatch.example.test", "ftp://x.test")) {
            assertEquals("invalid_origin", host.add(typed).errorCode(), typed)
        }
        // Loopback HTTP only in development builds.
        assertEquals("invalid_origin", host.add("http://localhost:3000").errorCode())
        val added = host.add("https://Hatch.Example.test:443/")
        assertEquals(origin, added["instance"].obj()["origin"])
        assertEquals(listOf("/api/rpc/hatch.platform.v1.AuthService/GetStatus"), http.paths())
        assertNull(http.requests[0].headers["authorization"])
        // Saved already: answered unchecked.
        host.add(origin)
        assertEquals(1, http.requests.size)

        val probes: List<Pair<HttpResponse?, String>> =
            listOf(
                json(200, mapOf("session" to null)) to "not_hatch",
                // A redirect is an answer the host cannot use: never followed.
                HttpResponse(302, mapOf("location" to "https://elsewhere.test/")) to "not_hatch",
                json(401, mapOf("code" to "permission_denied")) to "not_hatch",
                null to "unreachable",
            )
        for ((probe, code) in probes) {
            http.answer = { probe }
            assertEquals(code, host.add("https://other.example.test").errorCode())
        }
        assertEquals(1, listed(host).size)
        assertEquals("invalid_origin", host(allowLoopbackHttp = true).add("http://192.168.1.2:3000").errorCode())
    }

    @Test
    fun aBuildWithoutPlainHttpDropsTheHttpInstanceAnotherSaved() = runTest {
        val development = host(allowLoopbackHttp = true)
        http.answer = { json(401, mapOf("code" to "unauthenticated")) }
        development.add("http://localhost:3000")
        storage.tokens["http://localhost:3000"] = "token-dev"
        assertEquals(1, listed(development).size)
        val release = host()
        assertEquals(0, listed(release).size)
        assertEquals(Role.Picker, release.launchRole)
    }

    @Test
    fun signsInOnApprovalAndStartsTheInstance() = runTest {
        val host = host()
        host.add(origin)
        instance.polls.addAll(
            listOf(
                json(400, mapOf("error" to "authorization_pending")),
                json(400, mapOf("error" to "slow_down")),
                // A server error is asked again, whatever its body says.
                json(503, mapOf("error" to "expired_token")),
                json(200, mapOf("access_token" to "token-1")),
            )
        )
        val (attempt, outcome) = signIn(host)
        assertEquals("signed_in", outcome)
        assertEquals(instance.verificationUrl, attempt["verificationUrl"])
        assertEquals("ABCD-EFGH", attempt["userCode"])
        assertEquals(1_800_000_000_000L + 600_000, attempt["expiresAt"])
        // 5 seconds, then 5 more after slow_down; a 5xx is asked again.
        assertEquals(listOf(5_000L, 5_000L, 10_000L, 10_000L), clock.waits)
        val code = http.requests.first { path(it) == "/api/auth/device/code" }
        assertEquals("hatch-mobile", body(code)["client_id"])
        assertEquals("token-1", storage.tokens[origin])
        assertEquals(listOf<Role>(Role.SignedIn(origin)), delegate.started)
        assertEquals(Role.SignedIn(origin), host.launchRole)
        val session = host.sessionAnswer(origin).obj()
        assertEquals("token-1", session["token"])
        assertEquals("avery@example.test", session["user"].obj()["email"])
        // The list shows who is signed in, never a token.
        val entry = listed(host)[0]
        assertEquals("Avery", entry["user"].obj()["name"])
        assertFalse("token" in entry)
        assertEquals(origin, host.list()["current"])

        // Signing in again replaces the session and revokes the old one.
        instance.polls.add(json(200, mapOf("access_token" to "token-2")))
        signIn(host)
        host.settled()
        assertEquals("token-2", storage.tokens[origin])
        assertEquals(listOf("token-1"), instance.revoked)
    }

    @Test
    fun anInstanceThatCouldNotStartIsNoLongerTheCurrentOne() = runTest {
        val host = host()
        host.add(origin)
        instance.polls.add(json(200, mapOf("access_token" to "token-1")))
        signIn(host)
        assertEquals(Role.SignedIn(origin), host.launchRole)
        host.couldNotStart(origin)
        assertNull(host.list()["current"])
        assertEquals(Role.Picker, host.launchRole)
        // Still signed in, and so after a relaunch.
        assertNotNull(host.session(origin))
        val relaunched = host()
        assertEquals(Role.Picker, relaunched.launchRole)
        assertNotNull(relaunched.session(origin))
    }

    @Test
    fun refusesASignInPageThatIsNotTheInstancesOwn() = runTest {
        val host = host()
        host.add(origin)
        for (page in listOf(
            "$origin/cli/authorize?user_code=OTHER",
            "https://elsewhere.example.test/login?user_code=ABCD-EFGH",
            "https://user@elsewhere.example.test/cli/authorize?user_code=ABCD-EFGH",
            // Not an address an instance can be saved under.
            "http://elsewhere.example.test/cli/authorize?user_code=ABCD-EFGH",
            "$origin/cli/authorize?user_code=ABCD-EFGH&next=x",
            "$origin/login?user_code=ABCD-EFGH",
            "$origin/cli/authorize?user_code=ABCD-EFGH#x",
            "https://user@hatch.example.test/cli/authorize?user_code=ABCD-EFGH",
        )) {
            instance.verificationUrl = page
            assertEquals("refused", host.beginSignIn(origin).errorCode(), page)
        }
        // Its sign-in page on another address: named so, for the UI to ask
        // to add the instance by that address. Never opened, never named.
        for (page in listOf(
            "https://elsewhere.example.test/cli/authorize?user_code=ABCD-EFGH",
            "https://elsewhere.example.test/cli/authorize?user_code=OTHER",
            "http://127.0.0.1:8443/cli/authorize?user_code=ABCD-EFGH",
            "$origin:8443/cli/authorize?user_code=ABCD-EFGH",
        )) {
            instance.verificationUrl = page
            val answer = host.beginSignIn(origin)
            assertEquals("other_origin", answer.errorCode(), page)
            assertEquals(setOf("error"), answer.keys)
            assertFalse("8443" in answer.toString() || "elsewhere" in answer.toString(), answer.toString())
        }
        assertFalse("/api/auth/device/token" in http.paths())
        assertEquals("not_found", host.beginSignIn("https://unsaved.example.test").errorCode())
        http.answer = { null }
        assertEquals("unreachable", host.beginSignIn(origin).errorCode())
    }

    /**
     * An instance in trouble (its database is away, say) is not taken for one
     * too old to know the app: only its own refusal is `refused`.
     */
    @Test
    fun tellsAnInstanceInTroubleFromOneThatRefuses() = runTest {
        val host = host()
        host.add(origin)
        for ((status, expected) in listOf(
            400 to "refused",
            404 to "refused",
            429 to "unavailable",
            500 to "unavailable",
            503 to "unavailable",
        )) {
            http.answer = { json(status, emptyMap<String, Any?>()) }
            assertEquals(expected, host.beginSignIn(origin).errorCode(), "HTTP $status")
        }
    }

    @Test
    fun endsASignInTheWayTheInstanceSays() = runTest {
        val cases =
            listOf(
                json(400, mapOf("error" to "access_denied")) to "denied",
                json(400, mapOf("error" to "expired_token")) to "expired",
                json(400, mapOf("error" to "invalid_grant")) to "failed",
                json(200, mapOf("access_token" to "has space")) to "failed",
                // A token outside an answer that grants it.
                json(400, mapOf("access_token" to "token-unearned")) to "failed",
                // A refusal it cannot read ends the sign-in instead of polling until it expires.
                HttpResponse(400, emptyMap(), "<html>Bad Request</html>".toByteArray()) to "failed",
                HttpResponse(403, emptyMap(), ByteArray(0)) to "failed",
            )
        for ((poll, outcome) in cases) {
            val host = host()
            host.add(origin)
            instance.polls.add(poll)
            assertEquals(outcome, signIn(host).second)
            assertNull(storage.tokens[origin])
        }
        // Never approved: it ends at its expiry.
        val host = host()
        host.add(origin)
        assertEquals("expired", signIn(host).second)
        assertTrue(delegate.started.isEmpty())
    }

    @Test
    fun revokesASessionApprovedForAnotherHostContractOrAfterACancel() = runTest {
        val host = host()
        host.add(origin)
        instance.uiMajor = 2
        instance.polls.add(json(200, mapOf("access_token" to "token-new")))
        assertEquals("too_new", signIn(host).second)
        instance.uiMajor = 0
        instance.polls.add(json(200, mapOf("access_token" to "token-old")))
        assertEquals("too_old", signIn(host).second)
        assertEquals(listOf("token-new", "token-old"), instance.revoked)
        assertNull(storage.tokens[origin])

        // Cancelled while the instance approves: the token is revoked, never
        // saved, and nothing more is said about the attempt.
        instance.uiMajor = 1
        val attempt = host.beginSignIn(origin)
        val id = attempt["attemptId"] as String
        instance.polls.add(json(200, mapOf("access_token" to "token-late")))
        host.cancelSignIn(id)
        host.settled()
        assertNull(storage.tokens[origin])
        assertEquals(2, delegate.ended.size)
        assertTrue(delegate.started.isEmpty())

        // A Keystore that cannot keep the token: the session is given back
        // and no signed-in engine starts without it.
        storage.tokens[origin] = "token-kept"
        storage.refusesTokens = true
        // The cancelled attempt never polled again: its approval is not waiting.
        instance.polls.clear()
        instance.polls.add(json(200, mapOf("access_token" to "token-unkept")))
        assertEquals("failed", signIn(host).second)
        // Both the new session and the one the failed write dropped.
        assertEquals(listOf("token-unkept", "token-kept"), instance.revoked.takeLast(2))
        assertTrue(delegate.started.isEmpty())
        assertEquals(Role.Picker, host.launchRole)
    }

    /** What the last user chose goes with the session, whatever becomes of the sign-in that dropped it. */
    @Test
    fun saysThatASessionIsGoneThoughTheSignInThatDroppedItIsCancelled() = runTest {
        val host = host()
        host.add(origin)
        instance.polls.add(json(200, mapOf("access_token" to "token-1")))
        signIn(host)
        storage.refusesTokens = true
        val heard = mutableListOf<Boolean>()
        delegate.onSignedOut = { heard += host.anySignedIn }
        instance.onRevoke = { host.cancelSignIn() }
        instance.polls.add(json(200, mapOf("access_token" to "token-2")))
        host.beginSignIn(origin)
        host.settled()
        assertEquals(1, delegate.ended.size, "the cancelled sign-in ends without a word")
        assertEquals(listOf(false), heard)
    }

    /**
     * An App a widget's tap runs without a window may be refused by its own
     * backend: only the instance's word counts, and only of this session.
     */
    @Test
    fun onlyTheInstanceConfirmsARefusal() = runTest {
        val host = host()
        host.add(origin)
        instance.polls.add(json(200, mapOf("access_token" to "token-1")))
        signIn(host)
        assertFalse(host.confirmsRefusal(origin, "token-1"))
        instance.statusFor["token-1"] = HttpResponse(401, body = "<html>Sign in to the proxy</html>".toByteArray())
        assertFalse(host.confirmsRefusal(origin, "token-1"))
        for (token in listOf("token-0", "token-1")) {
            instance.statusFor[token] = json(401, mapOf("code" to "unauthenticated"))
        }
        assertFalse(host.confirmsRefusal(origin, "token-0"))
        assertTrue(host.confirmsRefusal(origin, "token-1"))
        assertNotNull(host.session(origin))
    }

    @Test
    fun aSessionTheInstanceRefusedSendsThePickerAndRemovalSignsOut() = runTest {
        val host = host()
        host.add(origin)
        instance.polls.add(json(200, mapOf("access_token" to "token-1")))
        signIn(host)
        // A refusal of another token says nothing about this session.
        assertFalse(host.expire(origin, "token-0"))
        assertTrue(host.expire(origin, "token-1"))
        assertEquals(Role.Picker, host.launchRole)
        assertNull(storage.tokens[origin])
        val entry = listed(host)[0]
        assertEquals(true, entry["expired"])
        assertNull(entry["user"])
        assertEquals("signed_out", host.select(origin).errorCode())

        instance.polls.add(json(200, mapOf("access_token" to "token-2")))
        signIn(host)
        assertEquals(true, host.remove(origin)["removed"])
        assertEquals(listOf(origin), delegate.signedOut)
        assertEquals("token-2", instance.revoked.last())
        assertEquals(listOf(origin), delegate.removed)
        assertNull(storage.tokens[origin])
        assertNull(host.list()["current"])
        assertEquals(false, host.remove(origin)["removed"])

        // What it saved comes back on the next launch, and nothing it dropped.
        assertEquals(0, listed(host()).size)
    }

    @Test
    fun keepsTheInstancesAcrossLaunches() = runTest {
        val host = host()
        host.add(origin)
        instance.polls.add(json(200, mapOf("access_token" to "token-1")))
        signIn(host)
        assertEquals(Role.SignedIn(origin), host().launchRole)
        // A list written by hand with a bad or repeated origin keeps the rest.
        storage.records =
            """{"version":1,"instances":[{"origin":"https://Bad.test","expired":false},{"origin":"https://hatch.example.test","expired":false},{"origin":"https://hatch.example.test","expired":true}],"current":"https://hatch.example.test"}"""
                .toByteArray()
        assertEquals(1, listed(host()).size)
        // An unreadable list starts empty, and is not thrown at.
        storage.records = "{".toByteArray()
        assertEquals(0, listed(host()).size)
    }

    @Test
    fun aReplacedSessionIsRevokedOnceTheInstanceAnswers() = runTest {
        val host = host()
        host.add(origin)
        instance.polls.add(json(200, mapOf("access_token" to "token-1")))
        signIn(host)
        // The instance approves the new session, then does not answer the
        // revocation of the old one: it is kept until it is revoked.
        val answer = http.answer
        http.answer = { if (path(it) == "/api/auth/sign-out") null else answer(it) }
        instance.polls.add(json(200, mapOf("access_token" to "token-2")))
        signIn(host)
        host.settled()
        assertEquals("token-2", storage.tokens[origin])
        assertTrue(instance.revoked.isEmpty())
        assertEquals("token-1", storage.retired[origin])
        // The next launch tries again.
        http.answer = answer
        host().settled()
        assertEquals(listOf("token-1"), instance.revoked)
        assertNull(storage.retired[origin])
        assertEquals("token-2", storage.tokens[origin])

        // A device that cannot keep the old session aside keeps it in place
        // and gives the new one back.
        storage.refusesRetired = true
        instance.polls.add(json(200, mapOf("access_token" to "token-3")))
        assertEquals("failed", signIn(host()).second)
        assertEquals("token-2", storage.tokens[origin])
        assertEquals("token-3", instance.revoked.last())
    }

    @Test
    fun aReplacementWaitsUntilTheInstanceRevokedTheOlderSessionSetAside() = runTest {
        val host = host()
        host.add(origin)
        instance.polls.add(json(200, mapOf("access_token" to "token-1")))
        signIn(host)
        storage.retired[origin] = "token-0"
        val answer = http.answer
        http.answer = { if (path(it) == "/api/auth/sign-out" && it.headers["authorization"] == "Bearer token-0") null else answer(it) }
        // The session in use is never revoked to make room: the new one is given back instead.
        instance.polls.add(json(200, mapOf("access_token" to "token-2")))
        assertEquals("failed", signIn(host).second)
        host.settled()
        assertEquals(listOf("token-2"), instance.revoked)
        assertEquals("token-1", storage.tokens[origin])
        assertEquals("token-0", storage.retired[origin])
        // Once the instance revokes it, the next sign-in replaces the session as usual.
        http.answer = answer
        instance.polls.add(json(200, mapOf("access_token" to "token-3")))
        assertEquals("signed_in", signIn(host).second)
        host.settled()
        assertEquals(listOf("token-2", "token-0", "token-1"), instance.revoked)
        assertEquals("token-3", storage.tokens[origin])
        assertNull(storage.retired[origin])
    }

    @Test
    fun aSignInGivenUpWhileAnOlderSessionIsRevokedSavesNothing() = runTest {
        val host = host()
        host.add(origin)
        instance.polls.add(json(200, mapOf("access_token" to "token-1")))
        signIn(host)
        storage.retired[origin] = "token-0"
        val answer = http.answer
        http.answer = {
            // The picker gives the sign-in up while the instance revokes the older session.
            if (path(it) == "/api/auth/sign-out" && it.headers["authorization"] == "Bearer token-0") host.cancelSignIn()
            answer(it)
        }
        val started = delegate.started.size
        val ended = delegate.ended.size
        assertNull(host.beginSignIn(origin).errorCode())
        instance.polls.add(json(200, mapOf("access_token" to "token-2")))
        host.settled()
        assertEquals("token-1", storage.tokens[origin])
        assertEquals(listOf("token-0", "token-2"), instance.revoked)
        assertNull(storage.retired[origin])
        assertEquals(started, delegate.started.size)
        assertEquals(ended, delegate.ended.size)
    }

    @Test
    fun theSessionInUseIsNeverRevokedAsAReplacedOne() = runTest {
        val host = host()
        host.add(origin)
        instance.polls.add(json(200, mapOf("access_token" to "token-1")))
        signIn(host)
        // Cut short between setting the session aside and saving the new one.
        storage.retired[origin] = "token-1"
        host().settled()
        assertTrue(instance.revoked.isEmpty())
        assertNull(storage.retired[origin])
        assertEquals("token-1", storage.tokens[origin])
    }

    @Test
    fun aListItCannotReadIsSetAsideNotWrittenOver() = runTest {
        http.answer = { json(401, mapOf("code" to "unauthenticated")) }
        val unreadable =
            listOf(
                "{",
                """{"instances":[]}""",
                """{"version":2,"instances":[{"origin":"https://hatch.example.test"}]}""",
            )
        for (text in unreadable) {
            storage.records = text.toByteArray()
            storage.aside = null
            val host = host()
            assertEquals(0, listed(host).size, text)
            // Nothing is written until the list changes; then it is kept under another name first.
            assertEquals(text, String(storage.records!!))
            host.add("https://other.example.test")
            assertEquals(text, String(storage.aside!!))
            assertEquals(1, listed(host()).size, text)
        }
        // There, but not read: kept as well.
        storage.records = "x".toByteArray()
        storage.unreadable = true
        host().add("https://other.example.test")
        assertEquals("x", String(storage.aside!!))
        assertEquals(1, listed(host()).size)
        // Where it cannot be set aside, nothing is written over it, and the instance is not said to be saved.
        storage.records = "{".toByteArray()
        storage.refusesSetAside = true
        val refused = host()
        assertEquals("not_saved", refused.add("https://other.example.test").errorCode())
        assertEquals(0, listed(refused).size)
        assertEquals("{", String(storage.records!!))

        // An entry it cannot read is kept as it was.
        storage.refusesSetAside = false
        storage.records =
            """{"version":1,"instances":[{"origin":"https://hatch.example.test","expired":false},{"address":"https://next.example.test","kind":7}]}"""
                .toByteArray()
        host().add("https://other.example.test")
        val saved = (Json.parse(String(storage.records!!)) as Map<*, *>)["instances"] as List<*>
        assertEquals(listOf("https://other.example.test", "https://hatch.example.test"), saved.take(2).map { (it as Map<*, *>)["origin"] })
        assertEquals("https://next.example.test", (saved[2] as Map<*, *>)["address"])
        assertEquals(7L, ((saved[2] as Map<*, *>)["kind"] as Number).toLong())
        assertEquals(2, listed(host()).size)
    }

    @Test
    fun aSignInWhoseInstanceCannotBeSavedIsGivenBack() = runTest {
        val host = host()
        host.add(origin)
        storage.refusesRecords = true
        instance.polls.add(json(200, mapOf("access_token" to "token-1")))
        assertEquals("failed", signIn(host).second)
        assertEquals(listOf("token-1"), instance.revoked)
        assertNull(storage.tokens[origin])
        assertTrue(delegate.started.isEmpty())
        assertEquals("not_saved", host.add("https://other.example.test").errorCode())
    }

    @Test
    fun aSavedDuplicateGoesWithItsInstance() = runTest {
        storage.records =
            """{"version":1,"instances":[{"origin":"https://hatch.example.test","expired":false},{"origin":"https://hatch.example.test","expired":true}],"current":null}"""
                .toByteArray()
        val host = host()
        assertEquals(1, listed(host).size)
        assertEquals(true, host.remove(origin)["removed"])
        assertEquals(0, listed(host()).size)
    }

    @Test
    fun knowsWhetherAnySavedInstanceIsSignedIn() = runTest {
        val host = host()
        val other = "https://other.example.test"
        assertFalse(host.anySignedIn)
        for ((at, token) in listOf(origin to "token-1", other to "token-2")) {
            host.add(at)
            instance.polls.add(json(200, mapOf("access_token" to token)))
            instance.verificationUrl = "$at/cli/authorize?user_code=ABCD-EFGH"
            signIn(host, at)
        }
        assertTrue(host.expire(other, "token-2"))
        assertTrue(host.anySignedIn)
        val heard = mutableListOf<Boolean>()
        delegate.onSignedOut = { heard += host.anySignedIn }
        host.signOut(origin)
        assertEquals(listOf(false), heard)
    }

    /**
     * A sign-in begun while a sign-out deletes what the Apps kept waits for
     * the sign-out: no App of the new session writes before the data went,
     * and no engine gets the old session meanwhile.
     */
    @Test
    fun aSignInBegunWhileASignOutCleansUpWaitsForIt() = runTest {
        val host = host()
        host.add(origin)
        instance.polls.add(json(200, mapOf("access_token" to "token-1")))
        signIn(host)
        val cleanup = CompletableDeferred<Unit>()
        val signingOut = async { host.signOut(origin) { cleanup.await() } }
        runCurrent()
        assertNull(host.session(origin), "an engine could start with the session signed out of")
        assertEquals(Role.Picker, host.launchRole)
        val begun = async { host.beginSignIn(origin) }
        runCurrent()
        assertFalse(begun.isCompleted, "a sign-in began while the Apps' data went")
        cleanup.complete(Unit)
        signingOut.await()
        instance.polls.add(json(200, mapOf("access_token" to "token-2")))
        assertNull(begun.await().errorCode())
        host.settled()
        assertEquals("token-2", storage.tokens[origin])
    }

    /**
     * An app that stops after the sign-out began moving the Apps' data aside
     * comes back signed out, never signed in with that data gone: the start
     * is saved first, and the launch ends the sign-out.
     */
    @Test
    fun aSignOutTheAppStoppedInComesBackSignedOutAndEndsAtLaunch() = runTest {
        val host = host()
        host.add(origin)
        instance.polls.add(json(200, mapOf("access_token" to "token-1")))
        signIn(host)
        // The app stops while the Apps' data is being moved aside.
        val signingOut = launch { host.signOut(origin) { CompletableDeferred<Unit>().await() } }
        runCurrent()
        signingOut.cancel()

        val launched = host()
        assertNull(launched.session(origin))
        assertEquals(Role.Picker, launched.launchRole)
        assertNull(listed(launched).single()["user"])
        assertEquals(listOf(origin), launched.interruptedSignOuts)
        assertEquals(emptyList<String>(), instance.revoked)

        var cleanedUp = false
        launched.signOut(origin) { cleanedUp = true }
        assertTrue(cleanedUp)
        assertEquals(listOf("token-1"), instance.revoked)
        assertNull(storage.tokens[origin])
        assertEquals(emptyList<String>(), host().interruptedSignOuts)
    }

    /**
     * What the app does as a session is signed out of (its push
     * registration, what waited for the instance) never keeps the session,
     * and happens even for a session the device cannot read now.
     */
    @Test
    fun aSignOutTellsTheAppAndAFailureThereKeepsNothing() = runTest {
        val host = host()
        host.add(origin)
        instance.polls.add(json(200, mapOf("access_token" to "token-1")))
        signIn(host)
        delegate.onWillSignOut = { throw java.io.IOException("The push provider failed.") }
        host.signOut(origin)
        assertEquals(listOf("token-1"), instance.revoked)
        assertNull(storage.tokens[origin])
        assertNull(host.session(origin))

        instance.polls.add(json(200, mapOf("access_token" to "token-2")))
        signIn(host)
        var told: String? = "not told"
        delegate.onWillSignOut = { told = it }
        storage.unreadableTokens = true
        host.signOut(origin)
        assertNull(told, "the app was not told of a sign-out whose session it cannot read")
    }

    /**
     * A sign-out whose start cannot be saved moves nothing aside: an app
     * stopped before the forget would come back signed in without it.
     */
    @Test
    fun aSignOutWhoseStartCannotBeSavedMovesNothingAside() = runTest {
        val host = host()
        host.add(origin)
        instance.polls.add(json(200, mapOf("access_token" to "token-1")))
        signIn(host)
        storage.refusesRecords = true
        var moveAside: Boolean? = null
        host.signOut(origin) { moveAside = it }
        assertEquals(false, moveAside)
        assertEquals(listOf("token-1"), instance.revoked)
        assertNull(host.session(origin))
        storage.refusesRecords = false
        instance.polls.add(json(200, mapOf("access_token" to "token-2")))
        signIn(host)
        var moved: Boolean? = null
        host.signOut(origin) { moved = it }
        assertEquals(true, moved)
    }

    /**
     * A sign-out that ended without finishing (its scope stopped, its
     * clean-up failed) leaves the instance signed out; signing in again
     * brings a session that works now and at the next launch.
     */
    @Test
    fun aSignInAfterAStoppedSignOutIsKept() = runTest {
        val host = host()
        host.add(origin)
        instance.polls.add(json(200, mapOf("access_token" to "token-1")))
        signIn(host)
        val signingOut = launch { host.signOut(origin) { CompletableDeferred<Unit>().await() } }
        runCurrent()
        signingOut.cancel()
        runCurrent()
        assertFailsWith<java.io.IOException> { host.signOut(origin) { throw java.io.IOException("disk") } }

        instance.polls.add(json(200, mapOf("access_token" to "token-2")))
        signIn(host)
        assertEquals("token-2", host.session(origin)?.first)
        assertEquals(emptyList<String>(), host.interruptedSignOuts)
        val launched = host()
        assertEquals("token-2", launched.session(origin)?.first)
        assertEquals(emptyList<String>(), launched.interruptedSignOuts)
    }

    /**
     * A sign-in under way when a sign-out begins (kept across a screen
     * rebuilt meanwhile) is given up before the sign-out's start is saved:
     * its approval, arriving while the Apps' data moves aside, never clears
     * that mark, so an app that stops then comes back signed out.
     */
    @Test
    fun aSignInApprovedWhileTheAppsDataMovesAsideKeepsTheSignOutsMark() = runTest {
        val host = host()
        host.add(origin)
        instance.polls.add(json(200, mapOf("access_token" to "token-1")))
        signIn(host)
        val polled = CompletableDeferred<Unit>()
        http.hold = { if (path(it) == "/api/auth/device/token") polled.await() }
        assertNull(host.beginSignIn(origin).errorCode())
        runCurrent()
        instance.polls.add(json(200, mapOf("access_token" to "token-2")))
        val moved = CompletableDeferred<Unit>()
        val signingOut = launch { host.signOut(origin) { moved.await() } }
        runCurrent()
        polled.complete(Unit)
        runCurrent()
        assertEquals(listOf(origin), host().interruptedSignOuts, "the approval cleared the sign-out's mark")
        moved.complete(Unit)
        signingOut.join()
        assertNull(host.session(origin))
        assertTrue("token-2" in instance.revoked, "${instance.revoked}")
    }

    private fun holdRevoking(token: String): CompletableDeferred<Unit> {
        val gate = CompletableDeferred<Unit>()
        http.hold = { if (path(it) == "/api/auth/sign-out" && it.headers["authorization"] == "Bearer $token") gate.await() }
        return gate
    }

    @Test
    fun aSignInApprovedWhileTheInstanceSignsOutIsGivenBack() = runTest {
        val host = host()
        host.add(origin)
        instance.polls.add(json(200, mapOf("access_token" to "token-1")))
        signIn(host)
        val started = delegate.started.size
        // Another sign-in to the instance is under way when the user signs out,
        // and the instance approves it while it revokes the session signed out of.
        assertNull(host.beginSignIn(origin).errorCode())
        val gate = holdRevoking("token-1")
        val signingOut = launch { host.signOut(origin) }
        instance.polls.add(json(200, mapOf("access_token" to "token-2")))
        advanceUntilIdle()
        gate.complete(Unit)
        signingOut.join()
        host.settled()
        assertNull(storage.tokens[origin])
        assertNull(listed(host)[0]["user"])
        assertEquals(started, delegate.started.size)
        assertEquals(Role.Picker, host().launchRole)
        // A session the instance issued meanwhile is not left behind.
        assertTrue(instance.polls.isNotEmpty() || "token-2" in instance.revoked)
    }

    @Test
    fun aSessionSavedWhileTheInstanceSignsOutIsRevokedToo() = runTest {
        val host = host()
        host.add(origin)
        instance.polls.add(json(200, mapOf("access_token" to "token-1")))
        signIn(host)
        val gate = holdRevoking("token-1")
        val signingOut = launch { host.signOut(origin) }
        advanceUntilIdle()
        // Saved by a sign-in past its last check, while the instance revokes the old session.
        storage.tokens[origin] = "token-2"
        gate.complete(Unit)
        signingOut.join()
        host.settled()
        assertNull(storage.tokens[origin])
        assertEquals(listOf("token-1", "token-2"), instance.revoked)
    }

    @Test
    fun anInstanceBeingRemovedNeitherSignsInNorStarts() = runTest {
        val host = host()
        host.add(origin)
        instance.polls.add(json(200, mapOf("access_token" to "token-1")))
        signIn(host)
        val started = delegate.started.size
        val gate = holdRevoking("token-1")
        val removing = async { host.remove(origin) }
        advanceUntilIdle()
        // The picker asks for it while the instance revokes its session.
        assertEquals("not_found", host.beginSignIn(origin).errorCode())
        assertEquals("not_found", host.select(origin).errorCode())
        gate.complete(Unit)
        assertEquals(true, removing.await()["removed"])
        host.settled()
        assertEquals(started, delegate.started.size)
        assertEquals(listOf(origin), delegate.removed)
        assertNull(storage.tokens[origin])
    }

    /**
     * A sign-in to the instance begun while it signs out starts once the
     * sign-out ended: the session it brings is kept, not revoked as one saved
     * during the sign-out.
     */
    @Test
    fun aSignInBegunWhileTheInstanceSignsOutStartsOnceItSignedOut() = runTest {
        val host = host()
        host.add(origin)
        instance.polls.add(json(200, mapOf("access_token" to "token-1")))
        signIn(host)
        val gate = holdRevoking("token-1")
        val signingOut = launch { host.signOut(origin) }
        advanceUntilIdle()
        val begun = async { host.beginSignIn(origin) }
        instance.polls.add(json(200, mapOf("access_token" to "token-2")))
        advanceUntilIdle()
        assertFalse(begun.isCompleted, "the sign-in began during the sign-out")
        gate.complete(Unit)
        signingOut.join()
        assertNull(begun.await().errorCode())
        host.settled()
        assertEquals("token-2", storage.tokens[origin])
        assertEquals(listOf("token-1"), instance.revoked)
    }

    /** Files the device could not delete keep the instance listed, signed out, so removing it again finishes the job. */
    @Test
    fun anInstanceWhoseFilesStayIsKeptToBeRemovedAgain() = runTest {
        val host = host()
        host.add(origin)
        instance.polls.add(json(200, mapOf("access_token" to "token-1")))
        signIn(host)
        delegate.onRemoved = { throw java.io.IOException("Some of the instance's files are still on the device.") }
        assertFailsWith<PlatformEngineHost.Refusal> { host.remove(origin) }
        val entry = listed(host).single()
        assertEquals(origin, entry["origin"])
        assertNull(entry["user"])
        assertNull(storage.tokens[origin])
        delegate.onRemoved = {}
        assertEquals(true, host.remove(origin)["removed"])
        assertEquals(0, listed(host).size)
    }

    /** An instance added again while it is removed is saved afresh once the removal ended, its files kept. */
    @Test
    fun anInstanceAddedAgainWhileItIsRemovedIsSavedAfresh() = runTest {
        val host = host()
        host.add(origin)
        instance.polls.add(json(200, mapOf("access_token" to "token-1")))
        signIn(host)
        val gate = holdRevoking("token-1")
        val removing = async { host.remove(origin) }
        advanceUntilIdle()
        val added = async { host.add(origin) }
        // Its files go before it is saved again.
        delegate.onRemoved = { assertFalse(added.isCompleted, "saved again before its files went") }
        advanceUntilIdle()
        assertFalse(added.isCompleted, "added while it was removed")
        gate.complete(Unit)
        assertEquals(true, removing.await()["removed"])
        assertEquals(origin, added.await()["instance"].obj()["origin"])
        assertEquals(listOf(origin), delegate.removed)
        assertEquals(listOf(origin), listed(host).map { it["origin"] })
        assertNull(listed(host)[0]["user"])
    }

    /** A removal that overlaps a sign-out keeps an address added meanwhile waiting until it ended, not only the sign-out. */
    @Test
    fun anInstanceAddedWhileARemovalOverlapsASignOutWaitsForTheRemoval() = runTest {
        val host = host()
        host.add(origin)
        instance.polls.add(json(200, mapOf("access_token" to "token-1")))
        signIn(host)
        val revoking = holdRevoking("token-1")
        val signingOut = launch { host.signOut(origin) }
        advanceUntilIdle()
        val deleting = CompletableDeferred<Unit>()
        delegate.onRemoved = { deleting.await() }
        val removing = async { host.remove(origin) }
        advanceUntilIdle()
        // The sign-out ends while the removal still deletes the files.
        revoking.complete(Unit)
        signingOut.join()
        val added = async { host.add(origin) }
        advanceUntilIdle()
        assertFalse(added.isCompleted, "added while it was removed")
        deleting.complete(Unit)
        assertEquals(true, removing.await()["removed"])
        assertEquals(origin, added.await()["instance"].obj()["origin"])
        assertEquals(listOf(origin), listed(host).map { it["origin"] })
    }

    /** A sign-in that waited for a sign-out does not start once its picker gave it up meanwhile. */
    @Test
    fun aSignInGivenUpWhileItWaitsForASignOutDoesNotStart() = runTest {
        val host = host()
        host.add(origin)
        instance.polls.add(json(200, mapOf("access_token" to "token-1")))
        signIn(host)
        val revoking = holdRevoking("token-1")
        val signingOut = launch { host.signOut(origin) }
        advanceUntilIdle()
        val begun = async { host.beginSignIn(origin) }
        advanceUntilIdle()
        // The picker that asked stopped.
        host.cancelSignIn()
        revoking.complete(Unit)
        signingOut.join()
        assertEquals("cancelled", begun.await().errorCode())
        host.settled()
        assertNull(storage.tokens[origin])
    }

    @Test
    fun aSessionTheDeviceCannotReadIsSignedOutAllTheSame() = runTest {
        val host = host()
        host.add(origin)
        instance.polls.add(json(200, mapOf("access_token" to "token-1")))
        signIn(host)
        // The Keystore fails for a moment as the user signs out.
        storage.unreadableTokens = true
        host.signOut(origin)
        storage.unreadableTokens = false
        assertNull(storage.tokens[origin])
        assertNull(listed(host)[0]["user"])
        assertEquals(Role.Picker, host().launchRole)
    }
}
