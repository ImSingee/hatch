package dev.hatch.shell

import dev.hatch.app.core.Json
import dev.hatch.shell.WebSurface.Decision
import dev.hatch.shell.WebSurface.NavigationType
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class InstancePagesTest {
    private val origin = "https://hatch.example"

    /**
     * `packages/hatch-platform-ui/page-vectors.json`, which the platform UI
     * and every host run: they agree on which addresses show in a page's
     * view, however they are written.
     */
    @Test
    fun placesEveryVectorAsThePlatformUiDoes() {
        val json = Json.parse(Repo.file("packages/hatch-platform-ui/page-vectors.json").readText()) as Map<*, *>
        val origin = json["origin"] as String
        val addresses = json["addresses"] as List<*>
        assertTrue(addresses.size > 100)
        for (vector in addresses) {
            val entry = vector as Map<*, *>
            val address = entry["address"] as String
            val place = InstancePages.place(address, origin)
            val link = (place as? InstancePages.Place.Screen)?.link
            val name =
                when (place) {
                    InstancePages.Place.Page -> "page"
                    is InstancePages.Place.Screen -> "screen"
                    InstancePages.Place.SignIn -> "signIn"
                    InstancePages.Place.Download -> "download"
                    InstancePages.Place.Refused -> "refused"
                    InstancePages.Place.Elsewhere -> "elsewhere"
                }
            assertEquals(entry["place"], name, address)
            assertEquals(entry["link"], link, address)
            // The app opens the link, with all it asks for: the platform UI has its screen.
            if (link != null) {
                val path = HatchLinks.parse(link)!!.path
                assertTrue(HatchLinks.hasScreen(path), link)
                assertEquals("/" + link.removePrefix("hatch:"), path)
            }
        }
        for (vector in json["paths"] as List<*>) {
            val entry = vector as Map<*, *>
            val path = entry["path"] as String
            assertEquals(entry["opens"], InstancePages.opens(path, origin), path.take(80))
        }
        // An App's code never runs in a frame of a page; the page's own requests go on.
        for (vector in json["frames"] as List<*>) {
            val entry = vector as Map<*, *>
            val address = entry["address"] as String
            assertEquals(entry["app"], surface().decideLoad(address, false, NavigationType.Other) == Decision.Block, address)
            assertEquals(entry["app"], surface().runsApp(address), address)
        }
    }

    private fun surface(ready: Boolean = true) =
        WebSurface(origin, WebSurface.Scope.Pages, "T1cketValueThatIsLongEnough_0123", "$origin/api/auth/handoffs/complete").also {
            it.signedIn = true
            it.ready = ready
        }

    @Test
    fun aPageMovesBetweenTheInstancesPagesOnly() {
        val page = surface()
        val add = "$origin/passkeys/add"
        assertEquals(Decision.Load, page.decideLoad(add, true, NavigationType.Click))
        assertEquals(Decision.Load, page.decideNewWindow(add))
        assertEquals(Decision.Load, page.decideLanded(add))
        // The platform UI has these itself.
        assertEquals(
            Decision.Link("hatch:settings/users"),
            page.decideLoad("$origin/settings/users", true, NavigationType.Click),
        )
        assertEquals(Decision.Link("hatch:app/notes/manage#api"), page.decideLanded("$origin/app/notes/manage#api"))
        for (url in listOf("$origin/login", "$origin/login?redirect=%2Fsettings")) {
            assertEquals(Decision.Expired, page.decideLoad(url, true, NavigationType.Other))
            assertEquals(Decision.Expired, page.decideLanded(url))
        }
        for (url in listOf("$origin/api/auth/sign-out", "$origin/cli/authorize?user_code=AB-1", "$origin/mobile")) {
            assertEquals(Decision.Block, page.decideLoad(url, true, NavigationType.Click), url)
            assertEquals(Decision.Block, page.decideNewWindow(url), url)
            assertEquals(Decision.Block, page.decideLanded(url), url)
        }
        // Another site opens in the browser once the user follows its link.
        val elsewhere = "https://elsewhere.example/"
        assertEquals(Decision.External(elsewhere), page.decideLoad(elsewhere, true, NavigationType.Click))
        assertEquals(Decision.Block, surface(ready = false).decideLoad(elsewhere, true, NavigationType.Other))
        // The popup of a sign-in elsewhere gets no window, and never the page's own.
        assertEquals(Decision.Block, page.decideNewWindow("about:blank"))
        assertEquals(Decision.Block, page.decideLoad("about:blank", true, NavigationType.Other))
        // No sign-in handoff, by any road.
        for (path in listOf("/api/auth/handoffs/consume", "/api/auth/handoffs/complete")) {
            assertEquals(Decision.Block, page.decideLoad(origin + path, true, NavigationType.Click))
            assertNull(page.externalUrl(origin + path))
        }
    }

    /** An App keeps its own surface and profile: its code never runs in the view that holds the user's session on the platform. */
    @Test
    fun anAppNeverRunsInAPagesView() {
        val page = surface()
        val app = "$origin/app/notes#/orders/7"
        val link = Decision.Link("hatch:app/notes#/orders/7")
        assertEquals(link, page.decideLoad(app, true, NavigationType.Click))
        assertEquals(link, page.decideLanded(app))
        assertEquals(link, page.decideNewWindow(app))
        // Not while the page loads: it cannot send the user away.
        assertEquals(Decision.Block, surface(ready = false).decideLoad(app, true, NavigationType.Other))
    }

    @Test
    fun aFileIsFetchedOnlyOnceThePageShows() {
        val file = "$origin/api/app/a1/download?mode=source"
        assertEquals(Decision.Download, surface().decideLoad(file, true, NavigationType.Click))
        assertEquals(Decision.Download, surface().decideNewWindow(file))
        assertEquals(Decision.Block, surface(ready = false).decideLoad(file, true, NavigationType.Other))
        assertEquals(Decision.Block, surface().decideLanded(file))
    }
}
