package dev.hatch.shell

import dev.hatch.app.core.Json
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** The host's view of the contract stays the UI's, and the picker's calls reach only the picker. */
class HostContractTest {
    private val signedIn = Role.SignedIn("https://a.test")

    /** The string literals of one `export const NAME = …;` block of `app/host/contract.ts`. */
    private fun literals(source: String, start: String, end: String): List<String> {
        val from = source.indexOf(start).also { check(it >= 0) { start } } + start.length
        val to = source.indexOf(end, from).also { check(it >= 0) { end } }
        // Comments may hold apostrophes: drop them before reading literals.
        val block = source.substring(from, to).replace(Regex("""/\*[\s\S]*?\*/|//[^\n]*"""), "")
        return Regex("'([^']+)'").findAll(block).map { it.groupValues[1] }.toList()
    }

    @Test
    fun knowsEveryCallAndCapabilityTheUiDefines() {
        val source = Repo.file("packages/hatch-platform-ui/app/host/contract.ts").readText()
        val calls =
            literals(source, "export const HOST_CALLS = {", "} as const;") +
                literals(source, "export const LIBRARY_HOST_CALLS = [", "] as const;")
        assertEquals(calls.toSet(), HostCall.entries.map { it.wire }.toSet())
        assertEquals(
            literals(source, "const CAPABILITIES: readonly HostCapability[] = [", "];"),
            Capability.entries.map { it.wire },
        )
        assertTrue(source.contains("export const HOST_CONTRACT_MAJOR = ${HostContract.MAJOR};"))
    }

    /** An App's `hatch.nav.open` answers ok only for a route the platform UI's `apps.navigate` reader keeps. */
    @Test
    fun opensAppsOnlyWithRoutesTheUiReads() {
        val source = Repo.file("packages/hatch-platform-ui/app/host/contract.ts").readText()
        val reader = source.substringAfter("export function readAppsNavigate(").substringBefore("\n}\n")
        val limit = Regex("""route\.length > (\d+)""").find(reader)?.groupValues?.get(1)?.toInt()
        assertEquals(limit, HostContract.APPS_NAVIGATE_MAX_ROUTE)
        assertTrue(HostContract.navigable("r".repeat(limit!!)))
        assertFalse(HostContract.navigable("r".repeat(limit + 1)))
    }

    /** The built-in copy's grant names every call the host knows, and no other. */
    @Test
    fun knowsEveryCallTheBuiltInGrantNames() {
        val grant = Json.parse(Repo.platformUi("capabilities.json").readText()) as Map<*, *>
        assertEquals((grant["host"] as List<*>).toSet(), HostCall.entries.map { it.wire }.toSet())
    }

    @Test
    fun onlyThePickerGetsThePickersCalls() {
        val all = Capability.entries.toSet()
        val picker = HostContract.capabilities(Role.Picker, all)
        val signedInCaps = HostContract.capabilities(signedIn, all)
        assertTrue("instances" in picker)
        assertFalse("instances.choose" in picker)
        assertFalse("session.signOut" in picker)
        assertFalse("instances" in signedInCaps)
        assertTrue("instances.choose" in signedInCaps)
        // A link opens a page of an instance: only a signed-in engine gets it.
        assertFalse("links" in picker)
        assertTrue("links" in signedInCaps)
        // A page opens signed in: the picker has no session.
        assertFalse("pages" in picker)
        assertTrue("pages" in signedInCaps)
        for (call in HostCall.entries.filter { it.pickerOnly }) {
            assertTrue(HostContract.allows(call, Role.Picker, all), call.wire)
            assertFalse(HostContract.allows(call, signedIn, all), call.wire)
        }
        // A capability the host does not implement is neither listed nor answered.
        assertFalse(HostContract.allows(HostCall.UrlOpen, Role.Picker, emptySet()))
        assertTrue(HostContract.allows(HostCall.Hello, Role.Picker, emptySet()))
    }

    @Test
    fun helloAnswersTheMajorItServesAndTheRolesCapabilities() {
        val hello =
            HostContract.hello(Role.Picker, setOf(Capability.UrlOpen, Capability.Instances, Capability.Language), "Hatch", "1.0")
        assertEquals(mapOf("min" to 1, "max" to 1), hello["contract"])
        assertEquals("android", (hello["host"] as Map<*, *>)["platform"])
        assertEquals(listOf("url.open", "language", "instances"), hello["capabilities"])
    }

    @Test
    fun tokensArePrintableAsciiOfAtMost8KiB() {
        assertTrue(SessionToken.isValid("a".repeat(8192)))
        assertFalse(SessionToken.isValid("a".repeat(8193)))
        assertFalse(SessionToken.isValid(""))
        assertFalse(SessionToken.isValid("a b"))
        assertFalse(SessionToken.isValid("é"))
    }

    @Test
    fun takesOnlyTheInstancesOwnSignInPage() {
        val origin = "https://hatch.example.test"
        assertNotNull(SignInPage.check(origin, "$origin/cli/authorize?user_code=AB-1", "AB-1"))
        // The instance's own origin however it is spelled, and nothing else.
        assertNotNull(SignInPage.check(origin, "HTTPS://Hatch.Example.test:443/cli/authorize?user_code=AB-1", "AB-1"))
        for (page in listOf(
            "$origin/cli/authorize?user_code=AB-1 ",
            "$origin/cli/authorize?user_code=AB%2D1",
            "$origin\\cli/authorize?user_code=AB-1",
            "$origin:8443/cli/authorize?user_code=AB-1",
            "http://hatch.example.test/cli/authorize?user_code=AB-1",
            "$origin/cli/authorize?user_code=AB-1#x",
            "$origin/cli/authorize?user_code=AB-1&x=1",
            "https://user@hatch.example.test/cli/authorize?user_code=AB-1",
            "$origin/cli/authorize/?user_code=AB-1",
        )) {
            assertNull(SignInPage.check(origin, page, "AB-1"), page)
        }
        assertNull(SignInPage.check(origin, "$origin/cli/authorize?user_code=a%20b", "a b"))
        // An internationalized name, as the origin writes it.
        val idn = "https://xn--bcher-kva.example"
        assertNotNull(SignInPage.check(idn, "$idn/cli/authorize?user_code=AB-1", "AB-1"))
    }
}
