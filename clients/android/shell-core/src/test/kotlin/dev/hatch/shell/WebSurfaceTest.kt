package dev.hatch.shell

import dev.hatch.shell.WebSurface.Decision
import dev.hatch.shell.WebSurface.NavigationType
import java.time.Instant
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * The Mobile app's vectors (`mobile/src/core/surface-navigation.test.ts`,
 * `core.test.ts`), as the iOS client runs them, for a web App's view, which
 * routes to no Hatch page.
 */
class WebSurfaceTest {
    private val origin = "https://hatch.example"
    private val ticket = "T1cketValueThatIsLongEnough_0123"

    private fun surface(origin: String = this.origin, signedIn: Boolean = true, ready: Boolean = true) =
        WebSurface(origin, "/app/notes/embed/", ticket, "$origin/api/auth/handoffs/complete").also {
            it.signedIn = signedIn
            it.ready = ready
        }

    @Test
    fun aPageSavesItsOwnFilesAndTheInstances() {
        val page = surface()
        for (saved in
            listOf("blob:$origin/1f0e", "blob:null/1f0e", "data:text/csv,a%2Cb", "$origin/app/notes/embed/report.csv", "$origin/api/agent/attachments/at_1")) {
            assertEquals(Decision.Download, page.decideDownload(saved), saved)
        }
        for (blocked in
            listOf(
                "blob:https://elsewhere.example/1f0e",
                "file:///etc/passwd",
                "javascript:alert(1)",
                origin + WebHandoff.CONSUME_PATH,
                "$origin/api/auth/%2568andoffs/complete",
                "$origin/%25252525252568",
            )) {
            assertEquals(Decision.Block, page.decideDownload(blocked), blocked)
        }
        assertEquals(Decision.External("https://elsewhere.example/a.zip"), page.decideDownload("https://elsewhere.example/a.zip"))
        assertEquals(Decision.Block, surface(ready = false).decideDownload("blob:$origin/1f0e"))
    }

    /** `<a href="/api/app/…">` without `download`: the host asks whether it is a file, and the page stays. */
    @Test
    fun aLinkToTheAppsBackendMayBeAFile() {
        val page = surface()
        val file = "$origin/api/app/a1/app/export"
        for (type in listOf(NavigationType.Click, NavigationType.Other)) assertEquals(Decision.Download, page.decideLoad(file, true, type))
        // A new window always leaves for the browser, a webhook's page among them.
        for (address in listOf(file, "$origin/api/app/a1/hook/page")) assertEquals(Decision.External(address), page.decideNewWindow(address))
        for (blocked in listOf("/api/auth/x", "/api/app/../auth/x")) {
            assertEquals(Decision.Block, page.decideLoad(origin + blocked, true, NavigationType.Click), blocked)
        }
        assertEquals(Decision.Block, surface(ready = false).decideLoad(file, true, NavigationType.Click))
        // An address the page only wrote for itself loads nothing.
        assertEquals(Decision.Block, page.decideLanded(file))
    }

    @Test
    fun aPageOfTheInstanceSavesFilesOfItsPagesOnly() {
        val page = WebSurface(origin, WebSurface.Scope.Pages, ticket, "$origin/api/auth/handoffs/complete").also { it.signedIn = true; it.ready = true }
        for (saved in listOf("$origin/api/app/a1/download?mode=source", "blob:$origin/1f0e", "$origin/passkeys/add")) {
            assertEquals(Decision.Download, page.decideDownload(saved), saved)
        }
        for (blocked in listOf("/api/rpc/x", "/dashboard", "/settings", "/api/app/a1%2Fdownload")) {
            assertEquals(Decision.Block, page.decideDownload(origin + blocked), blocked)
        }
    }

    @Test
    fun takesOnlyTheInstancesOwnFreshHandoff() {
        val origin = "https://hatch.example.test"

        fun handoff(
            url: String = "$origin/api/auth/handoffs/consume",
            ticket: String = "a".repeat(43),
            expires: Instant = Instant.now().plusSeconds(60),
            completion: String = "$origin/api/auth/handoffs/complete",
        ) = WebHandoff.of(origin, url, ticket, expires.toString(), completion)

        assertNotNull(handoff())
        assertNotNull(WebHandoff.of(origin, "$origin/api/auth/handoffs/consume", "a".repeat(43), "2999-01-01T00:00:00.123Z", "$origin/api/auth/handoffs/complete"))
        for (refused in
            listOf(
                handoff(url = "$origin/api/auth/handoffs/consume?x=1"),
                handoff(url = "https://other.example/api/auth/handoffs/consume"),
                handoff(url = "https://user@hatch.example.test/api/auth/handoffs/consume"),
                handoff(completion = "$origin/api/auth/handoffs/complete#x"),
                handoff(completion = "$origin/app/notes/"),
                handoff(ticket = "short"),
                handoff(ticket = "a".repeat(40) + "+/="),
                handoff(expires = Instant.now().minusSeconds(1)),
            )) {
            assertNull(refused)
        }
        assertEquals("ticket=${"a".repeat(43)}", String(handoff()!!.body))
    }

    @Test
    fun opensTheAppsPageAtItsRoute() {
        val page = WebSurface.appPage(origin, "notes", "/detail/7")
        assertEquals("/app/notes/embed/", page?.first)
        assertEquals("$origin/app/notes/embed/?platform=android#/detail/7", page?.second)
        assertEquals("$origin/app/notes/embed/?platform=android", WebSurface.appPage(origin, "notes", "")?.second)
        // The route goes after the `#` as it is, as on the web Desk: one that
        // starts with `#` keeps it, so `#notes` and `notes` differ.
        assertEquals("$origin/app/notes/embed/?platform=android##notes", WebSurface.appPage(origin, "notes", "#notes")?.second)
        for (slug in listOf("", "../x", "a/b", "a b", "a".repeat(192))) assertNull(WebSurface.appPage(origin, slug, ""), slug)
    }

    @Test
    fun keepsTheSignInHandshakeInsideTheViewAndLetsNothingElseOut() {
        val signingIn = surface(signedIn = false, ready = false)
        assertEquals(Decision.Load, signingIn.decideLoad("$origin/api/auth/handoffs/consume", true, NavigationType.Other))
        assertEquals(Decision.Load, signingIn.decideLoad("$origin/api/auth/handoffs/complete", true, NavigationType.Other))
        assertEquals(Decision.Block, signingIn.decideLoad("$origin/app/notes/embed/", true, NavigationType.Other))
        assertEquals(Decision.Block, signingIn.decideLoad("https://elsewhere.example/", true, NavigationType.Click))
        assertEquals(Decision.Block, signingIn.decideNewWindow("https://elsewhere.example/"))
    }

    /** A path is read as the instance resolves it, however its dots, slashes and escapes are written. */
    @Test
    fun keepsTheAppsOwnPagesAndNoOtherPageOfTheInstance() {
        val app = surface()
        assertEquals(Decision.Load, app.decideLoad("$origin/app/notes/embed/#/detail", true, NavigationType.Click))
        assertEquals(Decision.Load, app.decideLoad("$origin/app/notes/embed/page.html?x=1", true, NavigationType.Click))
        for (climbed in listOf("/app/notes/embed/../../../settings", "/app/notes/embed\\..\\..\\..\\settings", "/settings?t=$ticket")) {
            assertEquals(Decision.Link("hatch:settings"), app.decideLoad("$origin$climbed", true, NavigationType.Click), climbed)
            assertEquals(Decision.Block, app.decideLoad("$origin$climbed", true, NavigationType.Other), climbed)
        }
        // Longer than a link may be: the browser has it.
        val long = "$origin/app/notes/manage#" + "a".repeat(2049)
        assertEquals(Decision.External(long), app.decideLoad(long, true, NavigationType.Click))
        assertEquals(Decision.Block, app.decideLoad(long, true, NavigationType.Other))
        for (escaped in
            listOf(
                "/app/notes/embed/%2e%2e/%2E%2E/%2e%2e/settings",
                "/app/notes/embed/..%2f..%2f..%2fsettings",
                "/app/notes/embed%2F..%2F..%2F..%2Fsettings",
                "/app/notes/embed/%252e%252e/x",
                "/app/notes/embed/%5c..%5c..%5c..%5csettings",
            )) {
            assertEquals(Decision.Block, app.decideLoad("$origin$escaped", true, NavigationType.Click), escaped)
        }
        assertEquals(Decision.Load, app.decideLoad("$origin/app/notes/embed/a/../b", true, NavigationType.Click))
        assertEquals(Decision.Load, app.decideLoad("$origin/app//notes/./embed/x", true, NavigationType.Click))
        assertEquals(Decision.Expired, app.decideLoad("$origin/app/notes/embed/%2e%2e/%2e%2e/%2e%2e/login", true, NavigationType.Click))
        // Another page of the instance opens in the app when the user follows
        // its link; a page that sends itself there stays.
        val pages =
            mapOf(
                "/app/reading#/books/7" to "hatch:app/reading#/books/7",
                "/agent/s1" to "hatch:agent/s1",
                "/dashboard" to "hatch:dashboard",
                "/settings/members?tab=2#top" to "hatch:/settings/members?tab=2#top",
            )
        for ((page, link) in pages) {
            assertEquals(Decision.Link(link), app.decideLoad(origin + page, true, NavigationType.Click), page)
            assertEquals(Decision.Block, app.decideLoad(origin + page, true, NavigationType.Other), page)
            assertEquals(Decision.Block, surface(signedIn = false).decideLoad(origin + page, true, NavigationType.Click), page)
        }
        for (page in listOf("/api/rpc", "/cli/login", "/passkeys/add?t=$ticket")) {
            assertEquals(Decision.Block, app.decideLoad(origin + page, true, NavigationType.Click), page)
        }
        assertEquals(Decision.Expired, app.decideLoad("$origin/login", true, NavigationType.Click))
        // Another origin, or one with credentials, is not the instance.
        assertEquals(Decision.Block, app.decideLoad("https://user@hatch.example/app/notes/embed/", true, NavigationType.Other))
        // The page's own routing.
        assertEquals(Decision.Load, app.decideLanded("$origin/app/notes/embed/#/x"))
        assertEquals(Decision.Expired, app.decideLanded("$origin/login"))
        assertEquals(Decision.Block, app.decideLanded("$origin/settings"))
        assertEquals(Decision.Block, app.decideLanded("$origin/app/notes/embed/../../settings"))
        assertEquals(Decision.Load, app.decideLanded("https://elsewhere.example/"))
    }

    /** Only a page the user sees, or one that opens for them, leads away. */
    @Test
    fun aPageOffScreenLeadsNowhere() {
        val app = WebSurface.Scope.App("/app/notes/embed/")
        for ((scope, ready, leads) in
            listOf(Triple(app, true, false), Triple(app, false, false), Triple(WebSurface.Scope.Pages, true, false), Triple(WebSurface.Scope.Pages, false, true))) {
            val view = WebSurface(origin, scope, ticket, "$origin/api/auth/handoffs/complete").also { it.signedIn = true; it.ready = ready }
            assertEquals(leads, view.leadsAway(isOnScreen = false), "$scope $ready")
            assertTrue(view.leadsAway(isOnScreen = true))
        }
    }

    /** A `hatch:` link the page follows opens in the app (`link.open`), never through the system and back. */
    @Test
    fun opensHatchLinksInTheApp() {
        val app = surface()
        // The link grammar decides, not java.net.URI's: these are links (the shared vectors) it refuses.
        val links = listOf("hatch://app/reading?instance=other.example#/books", "HATCH://agent/s1", "hatch://settings/members?tab=2", "hatch://app/demo##section", "hatch:", "hatch://")
        for (link in links) {
            assertEquals(Decision.Link(link), app.decideNewWindow(link))
            assertEquals(Decision.Link(link), app.decideLoad(link, true, NavigationType.Click))
            assertEquals(Decision.Block, surface(signedIn = false).decideLoad(link, true, NavigationType.Click))
            // Not while the page loads, as for any address leaving the view.
            assertEquals(Decision.Block, surface(ready = false).decideLoad(link, true, NavigationType.Other))
        }
        // Never one that carries the sign-in ticket, nor one to a page the
        // app has no screen for, which the system browser could not show.
        assertEquals(Decision.Block, app.decideNewWindow("hatch://agent/$ticket"))
        assertEquals(Decision.Block, app.decideNewWindow("hatch://app/demo##$ticket"))
        for (link in listOf("hatch://mobile/settings", "hatch://app/reading/other?instance=other.example", "hatch://api/rpc")) {
            assertEquals(Decision.Block, app.decideNewWindow(link), link)
            assertEquals(Decision.Block, app.decideLoad(link, true, NavigationType.Click), link)
        }
    }

    @Test
    fun sendsFollowedCrossSiteLinksToTheSystemNeverWhileLoading() {
        val url = "https://docs.example/a?b=1#c"
        assertEquals(Decision.External(url), surface().decideLoad(url, true, NavigationType.Click))
        assertEquals(Decision.External(url), surface().decideLoad(url, true, NavigationType.Other))
        assertEquals(Decision.Block, surface(ready = false).decideLoad(url, true, NavigationType.Other))
        assertEquals(Decision.Block, surface().decideLoad(url, true, NavigationType.FormSubmit))
    }

    @Test
    fun opensALinkFollowedInAFrameButNeverAFrameThatLoadsItself() {
        val app = surface()
        assertEquals(Decision.Block, app.decideLoad("https://maps.example/embed", false, NavigationType.Other))
        assertEquals(Decision.External("https://maps.example/place"), app.decideLoad("https://maps.example/place", false, NavigationType.Click))
        assertEquals(Decision.Load, app.decideLoad("$origin/app/notes/embed/frame.html", false, NavigationType.Other))
        assertEquals(Decision.Load, app.decideLoad("about:srcdoc", false, NavigationType.Other))
        assertEquals(Decision.Block, app.decideLoad("about:srcdoc", true, NavigationType.Other))
    }

    @Test
    fun opensEveryNewWindowOutsideEvenTheAppsOwnPages() {
        for (url in listOf("$origin/app/notes/embed/?from=x#/y", "$origin/executions", "http://lan.example:8080/x")) {
            assertEquals(Decision.External(url), surface().decideNewWindow(url))
        }
    }

    @Test
    fun handsAnyOtherSchemeToTheAppThatOwnsItUnderTheSameRules() {
        for (url in listOf("someapp://open/item?id=1", "mailto:a@example.com", "tel:+15550100", "vnc://user:secret@host.example/")) {
            assertEquals(Decision.External(url), surface().decideNewWindow(url), url)
            assertEquals(Decision.External(url), surface().decideLoad(url, true, NavigationType.Click))
            assertEquals(Decision.External(url), surface().decideLoad(url, false, NavigationType.Click))
            assertEquals(Decision.Block, surface().decideLoad(url, false, NavigationType.Other))
            assertEquals(Decision.Block, surface(ready = false).decideLoad(url, true, NavigationType.Other))
            assertEquals(Decision.Block, surface(signedIn = false, ready = false).decideNewWindow(url))
        }
        for (url in listOf("someapp://open?t=$ticket", "someapp://open?t=%54${ticket.drop(1)}")) {
            assertEquals(Decision.Block, surface().decideNewWindow(url), url)
        }
    }

    @Test
    fun neverLetsCredentialsHandoffPagesTheTicketOrDocumentSchemesLeave() {
        val encoded = ticket.replace("T", "%54")
        for (url in
            listOf(
                "javascript:alert(1)",
                "data:text/html,<h1>x</h1>",
                "file:///etc/hosts",
                "blob:https://hatch.example/1",
                "about:blank",
                "not a url",
                "https://user:secret@docs.example/",
                "https://user@docs.example/",
                "$origin/api/auth/handoffs/complete",
                "$origin/api/auth/handoffs/consume?ticket=$ticket",
                "https://docs.example/?t=$ticket",
                "https://docs.example/?t=$encoded",
            )) {
            assertEquals(Decision.Block, surface().decideNewWindow(url), url)
            assertTrue(surface().decideLoad(url, true, NavigationType.Click) !is Decision.External, url)
        }
    }

    @Test
    fun keepsPartiallyEncodedTicketsPrivateEvenBesideMalformedEscapes() {
        val escaped = "%54${ticket.drop(1)}"
        for (value in
            listOf(
                "https://docs.example/?ticket=$escaped&bad=%ZZ",
                "https://docs.example/?bad=%FF#$escaped",
                "https://docs.example/?ticket=%2554${ticket.drop(1)}",
            )) {
            assertNull(surface().externalUrl(value), value)
            assertEquals(Decision.Block, surface().decideNewWindow(value))
        }
    }

    @Test
    fun blocksEncodedHandoffPaths() {
        for (path in
            listOf(
                "/api/auth/%68andoffs/consume?ticket=another-ticket",
                "/api%2fauth%2fhandoffs%2fcomplete",
                "/api/auth/%2568andoffs/consume",
                "/api/elsewhere/%2e%2e/auth/%68andoffs/consume",
                "/api/auth%5chandoffs%5cconsume",
                "/api/auth/%68andoffs",
            )) {
            assertNull(surface().externalUrl("$origin$path"), path)
        }
        assertEquals("https://docs.example/help%20page?price=100%25", surface().externalUrl("https://docs.example/help%20page?price=100%25"))
    }

    @Test
    fun blocksTheHandoffOnTheInstanceHoweverItsAddressAndPathAreWritten() {
        val cases =
            listOf(
                origin to
                    listOf(
                        "https://hatch.example./api/auth/handoffs/complete",
                        "http://hatch.example/api/auth/handoffs/consume",
                        "https://HATCH.Example:8443/api/auth/handoffs/complete",
                        "$origin/API/Auth/Handoffs/complete",
                        "$origin//api//auth/handoffs/consume",
                        "$origin/api/auth//handoffs",
                    ),
                "https://127.0.0.1" to
                    listOf(
                        "https://[::ffff:127.0.0.1]/api/auth/handoffs/complete",
                        "https://[0:0:0:0:0:ffff:7f00:1]:8443/api/auth/handoffs/consume",
                        "http://127.0.0.1./api/auth/handoffs/consume",
                    ),
            )
        for ((origin, links) in cases) for (link in links) assertNull(surface(origin = origin).externalUrl(link), link)
        assertEquals("https://hatch.example.org/api/auth/handoffs/x", surface().externalUrl("https://hatch.example.org/api/auth/handoffs/x"))
    }

    @Test
    fun aRefusedLoadEndsTheOpenUntilTheAppsPageIsInTheViewAndARefusedRedirectUntilItLoaded() {
        val origin = "https://hatch.example"
        val app = surface(signedIn = false, ready = false)
        fun ends(url: String = "https://sso.example/login", isTopFrame: Boolean = true, isRedirect: Boolean = false) =
            app.refusalEndsOpen(app.decideLoad(url, isTopFrame, NavigationType.Other), isTopFrame, isRedirect)
        // The sign-in, then the App's page, answered by another site.
        assertTrue(ends())
        assertFalse(ends("$origin/api/auth/handoffs/complete"))
        app.committed("$origin/api/auth/handoffs/complete")
        app.signedIn = true
        assertTrue(ends())
        assertTrue(ends("$origin/settings"))
        assertFalse(ends("$origin/app/notes/embed/"))
        assertFalse(ends(isTopFrame = false))
        // In the view and still loading: its script cannot leave, and the page
        // stays; one sent on elsewhere from the App's own path does not come.
        app.committed("$origin/app/notes/embed/")
        assertFalse(ends())
        assertTrue(ends(isRedirect = true))
        assertTrue(ends("$origin/settings", isRedirect = true))
        assertFalse(ends("$origin/app/notes/embed/next", isRedirect = true))
        assertFalse(ends(isTopFrame = false, isRedirect = true))
        app.ready = true
        assertFalse(ends(isRedirect = true))
    }

    @Test
    fun allowsBlankInitializationAndSubframesWithoutBlankingASignedInView() {
        assertEquals(Decision.Load, surface(signedIn = false, ready = false).decideLoad("about:blank", true, NavigationType.Other))
        assertEquals(Decision.Load, surface().decideLoad("about:blank", false, NavigationType.Other))
        assertEquals(Decision.Block, surface().decideLoad("about:blank", true, NavigationType.Other))
    }
}
