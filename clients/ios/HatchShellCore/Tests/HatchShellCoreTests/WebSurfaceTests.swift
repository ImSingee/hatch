import Foundation
import XCTest

@testable import HatchShellCore

/// The Mobile app's vectors (`mobile/src/core/surface-navigation.test.ts`,
/// `core.test.ts`) for a web App's view, which routes to no Hatch page.
final class WebSurfaceTests: XCTestCase {
    static let origin = "https://hatch.example"
    static let ticket = "T1cketValueThatIsLongEnough_0123"

    func surface(origin: String = origin, signedIn: Bool = true, ready: Bool = true) -> WebSurface {
        var surface = WebSurface(
            origin: origin, target: "/app/notes/embed/", ticket: Self.ticket,
            completionUrl: "\(origin)/api/auth/handoffs/complete")
        surface.signedIn = signedIn
        surface.ready = ready
        return surface
    }

    func testTakesOnlyTheInstancesOwnFreshHandoff() {
        let origin = "https://hatch.example.test"
        func handoff(
            url: String = "\(origin)/api/auth/handoffs/consume", ticket: String = String(repeating: "a", count: 43),
            expires: Date = Date().addingTimeInterval(60), completion: String = "\(origin)/api/auth/handoffs/complete"
        ) -> WebHandoff? {
            let formatter = ISO8601DateFormatter()
            formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            return WebHandoff(
                origin: origin, url: url, ticket: ticket, expiresAt: formatter.string(from: expires),
                completionUrl: completion)
        }
        XCTAssertNotNil(handoff())
        for refused in [
            handoff(url: "\(origin)/api/auth/handoffs/consume?x=1"),
            handoff(url: "https://other.example/api/auth/handoffs/consume"),
            handoff(url: "https://user@hatch.example.test/api/auth/handoffs/consume"),
            handoff(completion: "\(origin)/api/auth/handoffs/complete#x"),
            handoff(completion: "\(origin)/app/notes/"),
            handoff(ticket: "short"),
            handoff(ticket: String(repeating: "a", count: 40) + "+/="),
            handoff(expires: Date().addingTimeInterval(-1)),
        ] {
            XCTAssertNil(refused)
        }
        XCTAssertEqual(
            String(decoding: handoff()!.body, as: UTF8.self), "ticket=\(String(repeating: "a", count: 43))")
    }

    func testOpensTheAppsPageAtItsRoute() {
        let page = WebSurface.appPage(origin: Self.origin, slug: "notes", route: "/detail/7")
        XCTAssertEqual(page?.target, "/app/notes/embed/")
        XCTAssertEqual(page?.address, "\(Self.origin)/app/notes/embed/?platform=ios#/detail/7")
        XCTAssertEqual(
            WebSurface.appPage(origin: Self.origin, slug: "notes", route: "")?.address,
            "\(Self.origin)/app/notes/embed/?platform=ios")
        // The route goes after the `#` as it is, as on the web Desk: one
        // that starts with `#` keeps it, so `#notes` and `notes` differ.
        XCTAssertEqual(
            WebSurface.appPage(origin: Self.origin, slug: "notes", route: "#notes")?.address,
            "\(Self.origin)/app/notes/embed/?platform=ios##notes")
        for slug in ["", "../x", "a/b", "a b", String(repeating: "a", count: 192)] {
            XCTAssertNil(WebSurface.appPage(origin: Self.origin, slug: slug, route: ""))
        }
    }

    func testKeepsTheSignInHandshakeInsideTheViewAndLetsNothingElseOut() {
        let signingIn = surface(signedIn: false, ready: false)
        let origin = Self.origin
        XCTAssertEqual(signingIn.decideLoad("\(origin)/api/auth/handoffs/consume", isTopFrame: true, type: .other), .load)
        XCTAssertEqual(signingIn.decideLoad("\(origin)/api/auth/handoffs/complete", isTopFrame: true, type: .other), .load)
        XCTAssertEqual(signingIn.decideLoad("\(origin)/app/notes/embed/", isTopFrame: true, type: .other), .block)
        XCTAssertEqual(signingIn.decideLoad("https://elsewhere.example/", isTopFrame: true, type: .click), .block)
        XCTAssertEqual(signingIn.decideNewWindow("https://elsewhere.example/"), .block)
    }

    func testKeepsTheAppsOwnPagesAndNoOtherPageOfTheInstance() {
        let app = surface()
        let origin = Self.origin
        XCTAssertEqual(app.decideLoad("\(origin)/app/notes/embed/#/detail", isTopFrame: true, type: .click), .load)
        XCTAssertEqual(app.decideLoad("\(origin)/app/notes/embed/page.html?x=1", isTopFrame: true, type: .click), .load)
        // A path that climbs out of the App's page is resolved first, however
        // its dots and slashes are written.
        for climbed in ["/app/notes/embed/../../../settings", "/settings?t=\(Self.ticket)"] {
            XCTAssertEqual(
                app.decideLoad(origin + climbed, isTopFrame: true, type: .click), .link("hatch:settings"), climbed)
            XCTAssertEqual(app.decideLoad(origin + climbed, isTopFrame: true, type: .other), .block, climbed)
        }
        // Longer than a link may be: the browser has it.
        let long = "\(origin)/app/notes/manage#" + String(repeating: "a", count: 2049)
        XCTAssertEqual(app.decideLoad(long, isTopFrame: true, type: .click), .external(long))
        XCTAssertEqual(app.decideLoad(long, isTopFrame: true, type: .other), .block)
        for escaped in ["/app/notes/embed/%2e%2e/%2E%2E/%2e%2e/settings",
            "/app/notes/embed/..%2f..%2f..%2fsettings", "/app/notes/embed%2F..%2F..%2F..%2Fsettings", "/app/notes/embed/%252e%252e/x"]
        {
            XCTAssertEqual(app.decideLoad("\(origin)\(escaped)", isTopFrame: true, type: .click), .block, escaped)
        }
        XCTAssertEqual(app.decideLoad("\(origin)/app/notes/embed/a/../b", isTopFrame: true, type: .click), .load)
        XCTAssertEqual(app.decideLoad("\(origin)/app/notes/embed/%2e%2e/%2e%2e/%2e%2e/login", isTopFrame: true, type: .click), .expired)
        // Another page of the instance opens in the app when the user follows
        // its link; a page that sends itself there stays.
        for (page, link) in [
            "/app/reading#/books/7": "hatch:app/reading#/books/7", "/agent/s1": "hatch:agent/s1", "/dashboard": "hatch:dashboard",
            "/settings/members?tab=2#top": "hatch:/settings/members?tab=2#top",
        ] {
            XCTAssertEqual(app.decideLoad(origin + page, isTopFrame: true, type: .click), .link(link), page)
            XCTAssertEqual(app.decideLoad(origin + page, isTopFrame: true, type: .other), .block, page)
            XCTAssertEqual(surface(signedIn: false).decideLoad(origin + page, isTopFrame: true, type: .click), .block, page)
        }
        for page in ["/api/rpc", "/cli/login", "/passkeys/add?t=\(Self.ticket)"] {
            XCTAssertEqual(app.decideLoad(origin + page, isTopFrame: true, type: .click), .block, page)
        }
        XCTAssertEqual(app.decideLoad("\(origin)/login", isTopFrame: true, type: .click), .expired)
        // The page's own routing.
        XCTAssertEqual(app.decideLanded("\(origin)/app/notes/embed/#/x"), .load)
        XCTAssertEqual(app.decideLanded("\(origin)/login"), .expired)
        XCTAssertEqual(app.decideLanded("\(origin)/settings"), .block)
        XCTAssertEqual(app.decideLanded("https://elsewhere.example/"), .load)
    }

    func testARefusedLoadEndsTheOpenUntilTheAppsPageIsInTheView() {
        let elsewhere = "https://sso.example/login"
        func ends(_ surface: WebSurface, _ url: String = elsewhere, isTopFrame: Bool = true) -> Bool {
            surface.refusalEndsOpen(
                surface.decideLoad(url, isTopFrame: isTopFrame, type: .other), isTopFrame: isTopFrame)
        }
        // The sign-in, then the App's page, answered by another site.
        var app = surface(signedIn: false, ready: false)
        XCTAssertTrue(ends(app))
        XCTAssertFalse(ends(app, "\(Self.origin)/api/auth/handoffs/complete"))
        app.committed("\(Self.origin)/api/auth/handoffs/complete")
        app.signedIn = true
        XCTAssertTrue(ends(app))
        XCTAssertTrue(ends(app, "\(Self.origin)/settings"))
        XCTAssertFalse(ends(app, "\(Self.origin)/app/notes/embed/"))
        XCTAssertFalse(ends(app, isTopFrame: false))
        // In the view and still loading: its script cannot leave, and the
        // page stays.
        app.committed("\(Self.origin)/app/notes/embed/")
        XCTAssertFalse(ends(app))
    }

    /// Only a load a newer one replaced is no failure: a page the view
    /// refuses to be sent on to leaves the App's page unfinished, and
    /// WebKit's error is all that tells.
    func testTellsARefusedLoadFromAReplacedOne() {
        XCTAssertEqual(WebSurface.LoadError(domain: "NSURLErrorDomain", code: -999), .replaced)
        XCTAssertEqual(WebSurface.LoadError(domain: "WebKitErrorDomain", code: 102), .refused)
        XCTAssertEqual(WebSurface.LoadError(domain: "NSURLErrorDomain", code: -1004), .failed)
        XCTAssertEqual(WebSurface.LoadError(domain: "NSURLErrorDomain", code: 102), .failed)
    }

    func testAPageSavesItsOwnFilesAndTheInstances() {
        let page = surface()
        for saved in [
            "blob:\(Self.origin)/1f0e", "blob:null/1f0e", "data:text/csv,a%2Cb",
            "\(Self.origin)/app/notes/embed/report.csv", "\(Self.origin)/api/agent/attachments/at_1",
        ] {
            XCTAssertEqual(page.decideDownload(saved), .download, saved)
        }
        for blocked in [
            "blob:https://elsewhere.example/1f0e", "file:///etc/passwd", "javascript:alert(1)",
            "\(Self.origin)\(WebHandoff.consumePath)", "\(Self.origin)/api/auth/%2568andoffs/complete",
            "\(Self.origin)/%25252525252568",
        ] {
            XCTAssertEqual(page.decideDownload(blocked), .block, blocked)
        }
        XCTAssertEqual(
            page.decideDownload("https://elsewhere.example/a.zip"), .external("https://elsewhere.example/a.zip"))
        let shown = "\(Self.origin)/app/notes/embed/report"
        func answer(_ status: Int, attachment: Bool, shows: Bool) -> WebSurface.Answer {
            page.answer(
                shown, isTopFrame: true, status: status, disposition: attachment ? "attachment" : nil, type: "text/csv",
                shows: shows)
        }
        XCTAssertEqual(answer(200, attachment: true, shows: true), .save)
        XCTAssertEqual(answer(200, attachment: false, shows: false), .save)
        XCTAssertEqual(answer(200, attachment: false, shows: true), .show)
        XCTAssertEqual(answer(404, attachment: true, shows: true), .show)
        // While the App opens, an answer that is no page is a failure.
        let opening = surface(ready: false)
        XCTAssertEqual(opening.decideDownload("blob:\(Self.origin)/1f0e"), .block)
        XCTAssertEqual(
            opening.answer(shown, isTopFrame: true, status: 200, disposition: "attachment", type: nil, shows: false), .show)
    }

    /// A webhook takes the cookie only from a load, so its download is one;
    /// what the page asked to save is saved whatever its type.
    func testAWebhooksDownloadIsLoadedAndSaved() {
        let page = surface()
        let hook = "\(Self.origin)/api/app/a1/hook/export"
        XCTAssertTrue(page.loadsDownload(hook))
        XCTAssertTrue(page.loadsDownload("\(Self.origin)/api/app/a1/hook"))
        for other in ["/api/app/a1/app/hook", "/api/app/a1/hooks", "/hook"] {
            XCTAssertFalse(page.loadsDownload(Self.origin + other), other)
        }
        XCTAssertFalse(page.loadsDownload("https://elsewhere.example/api/app/a1/hook"))
        XCTAssertFalse(surface(ready: false).loadsDownload(hook))
        func answer(_ status: Int, asked: Bool) -> WebSurface.Answer {
            page.answer(
                hook, isTopFrame: true, status: status, disposition: nil, type: "application/json", shows: true,
                asked: asked)
        }
        XCTAssertEqual(answer(200, asked: true), .save)
        XCTAssertEqual(answer(200, asked: false), .drop)
        XCTAssertEqual(answer(204, asked: true), .drop)
    }

    /// `<a href="/api/app/…">` without `download`: only the answer says
    /// whether it is a file, and nothing else replaces the App's page.
    func testALinkToTheAppsBackendSavesAFileOrLeavesThePage() {
        let page = surface()
        let file = "\(Self.origin)/api/app/a1/app/export"
        XCTAssertTrue(page.awaitsFile(file))
        XCTAssertFalse(page.awaitsFile("\(Self.origin)/app/notes/embed/"))
        XCTAssertFalse(surface(ready: false).awaitsFile(file))
        XCTAssertEqual(page.decideLoad(file, isTopFrame: true, type: .click), .load)
        func answer(_ status: Int, _ disposition: String?, _ type: String) -> WebSurface.Answer {
            page.answer(file, isTopFrame: true, status: status, disposition: disposition, type: type, shows: true)
        }
        XCTAssertEqual(answer(200, "attachment; filename=a.json", "application/json"), .save)
        XCTAssertEqual(answer(200, nil, "text/csv"), .save)
        XCTAssertEqual(answer(404, nil, "application/json"), .save, "it says why not")
        XCTAssertEqual(answer(200, nil, "application/json"), .drop)
        XCTAssertEqual(answer(204, nil, "application/pdf"), .drop)
        // A new window always leaves for the browser, a webhook's page among them.
        for address in [file, "\(Self.origin)/api/app/a1/hook/page"] {
            XCTAssertEqual(page.decideNewWindow(address), .external(address))
        }
        // A frame inside the page shows what it loads.
        XCTAssertEqual(
            page.answer(file, isTopFrame: false, status: 200, disposition: nil, type: "text/csv", shows: true), .show)
        for blocked in ["/api/auth/x", "/api/app/../auth/x"] {
            XCTAssertEqual(page.decideLoad(Self.origin + blocked, isTopFrame: true, type: .click), .block, blocked)
        }
        XCTAssertEqual(surface(ready: false).decideLoad(file, isTopFrame: true, type: .click), .block)
        // An address the page only wrote for itself loads nothing.
        XCTAssertEqual(page.decideLanded(file), .block)
    }

    func testAPageOfTheInstanceSavesFilesAndStays() {
        var page = WebSurface(
            origin: Self.origin, scope: .pages, ticket: Self.ticket,
            completionUrl: "\(Self.origin)/api/auth/handoffs/complete")
        page.signedIn = true
        page.ready = true
        let source = "\(Self.origin)/api/app/a1/download?mode=source"
        XCTAssertEqual(page.decideDownload(source), .download)
        XCTAssertEqual(page.decideDownload("blob:\(Self.origin)/1f0e"), .download)
        for blocked in ["/api/rpc/x", "/dashboard", "/api/app/a1%2Fdownload"] {
            XCTAssertEqual(page.decideDownload(Self.origin + blocked), .block, blocked)
        }
        XCTAssertEqual(page.decideLoad(source, isTopFrame: true, type: .click), .load)
        XCTAssertEqual(page.decideLanded(source), .block)
        func answer(_ url: String, _ status: Int, _ type: String) -> WebSurface.Answer {
            page.answer(url, isTopFrame: true, status: status, disposition: nil, type: type, shows: true)
        }
        XCTAssertEqual(answer(source, 200, "application/zip"), .save)
        XCTAssertEqual(answer(source, 200, "text/html"), .drop)
        XCTAssertEqual(answer(source, 404, "application/json"), .save)
        // A page the instance has not: the web says so.
        XCTAssertEqual(answer("\(Self.origin)/not-a-page", 404, "text/html"), .show)
        page.ready = false
        XCTAssertEqual(page.decideLoad(source, isTopFrame: true, type: .click), .block)
    }

    /// Only a page the user sees, or one that opens for them, leads away.
    func testAPageOffScreenLeadsNowhere() {
        for (scope, ready, leads) in [
            (WebSurface.Scope.app(target: "/app/notes/embed/"), true, false),
            (.app(target: "/app/notes/embed/"), false, false), (.pages, true, false), (.pages, false, true),
        ] {
            var view = WebSurface(
                origin: Self.origin, scope: scope, ticket: Self.ticket,
                completionUrl: "\(Self.origin)/api/auth/handoffs/complete")
            view.signedIn = true
            view.ready = ready
            XCTAssertEqual(view.leadsAway(isOnScreen: false), leads, "\(scope) \(ready)")
            XCTAssertTrue(view.leadsAway(isOnScreen: true))
        }
    }

    func testOpensHatchLinksInTheApp() {
        let app = surface()
        for link in [
            "hatch://app/reading?instance=other.example#/books", "HATCH://agent/s1", "hatch://settings/members?tab=2",
        ] {
            XCTAssertEqual(app.decideNewWindow(link), .link(link))
            XCTAssertEqual(app.decideLoad(link, isTopFrame: true, type: .click), .link(link))
            XCTAssertEqual(surface(signedIn: false).decideLoad(link, isTopFrame: true, type: .click), .block)
            // Not while the page loads, as for any address leaving the view.
            XCTAssertEqual(surface(ready: false).decideLoad(link, isTopFrame: true, type: .other), .block)
        }
        // Never one that carries the sign-in ticket, nor one to what is no
        // page.
        XCTAssertEqual(app.decideNewWindow("hatch://agent/\(Self.ticket)"), .block)
        for link in ["hatch://mobile/settings", "hatch://app/reading/other?instance=other.example", "hatch://api/rpc"] {
            XCTAssertEqual(app.decideNewWindow(link), .block, link)
            XCTAssertEqual(app.decideLoad(link, isTopFrame: true, type: .click), .block, link)
        }
    }

    func testSendsFollowedCrossSiteLinksToTheSystemNeverWhileLoading() {
        let url = "https://docs.example/a?b=1#c"
        XCTAssertEqual(surface().decideLoad(url, isTopFrame: true, type: .click), .external(url))
        XCTAssertEqual(surface().decideLoad(url, isTopFrame: true, type: .other), .external(url))
        XCTAssertEqual(surface(ready: false).decideLoad(url, isTopFrame: true, type: .other), .block)
        XCTAssertEqual(surface().decideLoad(url, isTopFrame: true, type: .formSubmit), .block)
    }

    func testOpensALinkFollowedInAFrameButNeverAFrameThatLoadsItself() {
        let app = surface()
        XCTAssertEqual(app.decideLoad("https://maps.example/embed", isTopFrame: false, type: .other), .block)
        XCTAssertEqual(
            app.decideLoad("https://maps.example/place", isTopFrame: false, type: .click),
            .external("https://maps.example/place"))
        XCTAssertEqual(app.decideLoad("\(Self.origin)/app/notes/embed/frame.html", isTopFrame: false, type: .other), .load)
        XCTAssertEqual(app.decideLoad("about:srcdoc", isTopFrame: false, type: .other), .load)
        XCTAssertEqual(app.decideLoad("about:srcdoc", isTopFrame: true, type: .other), .block)
    }

    func testOpensEveryNewWindowOutsideEvenTheAppsOwnPages() {
        for url in [
            "\(Self.origin)/app/notes/embed/?from=x#/y", "\(Self.origin)/executions", "http://lan.example:8080/x",
        ] {
            XCTAssertEqual(surface().decideNewWindow(url), .external(url))
        }
    }

    func testHandsAnyOtherSchemeToTheAppThatOwnsItUnderTheSameRules() {
        for url in ["someapp://open/item?id=1", "mailto:a@example.com", "tel:+15550100", "vnc://user:secret@host.example/"] {
            XCTAssertEqual(surface().decideNewWindow(url), .external(url))
            XCTAssertEqual(surface().decideLoad(url, isTopFrame: true, type: .click), .external(url))
            XCTAssertEqual(surface().decideLoad(url, isTopFrame: false, type: .click), .external(url))
            XCTAssertEqual(surface().decideLoad(url, isTopFrame: false, type: .other), .block)
            XCTAssertEqual(surface(ready: false).decideLoad(url, isTopFrame: true, type: .other), .block)
            XCTAssertEqual(surface(signedIn: false, ready: false).decideNewWindow(url), .block)
        }
        for url in ["someapp://open?t=\(Self.ticket)", "someapp://open?t=%54\(Self.ticket.dropFirst())"] {
            XCTAssertEqual(surface().decideNewWindow(url), .block)
        }
    }

    func testNeverLetsCredentialsHandoffPagesTheTicketOrDocumentSchemesLeave() {
        let ticket = Self.ticket
        let encoded = (ticket.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ticket)
            .replacingOccurrences(of: "T", with: "%54")
        for url in [
            "javascript:alert(1)", "data:text/html,<h1>x</h1>", "file:///etc/hosts", "blob:https://hatch.example/1",
            "about:blank", "not a url", "https://user:secret@docs.example/", "https://user@docs.example/",
            "\(Self.origin)/api/auth/handoffs/complete", "\(Self.origin)/api/auth/handoffs/consume?ticket=\(ticket)",
            "https://docs.example/?t=\(ticket)", "https://docs.example/?t=\(encoded)",
        ] {
            XCTAssertEqual(surface().decideNewWindow(url), .block, url)
            if case .external = surface().decideLoad(url, isTopFrame: true, type: .click) { XCTFail(url) }
        }
    }

    func testKeepsPartiallyEncodedTicketsPrivateEvenBesideMalformedEscapes() {
        let escaped = "%54\(Self.ticket.dropFirst())"
        for value in [
            "https://docs.example/?ticket=\(escaped)&bad=%ZZ", "https://docs.example/?bad=%FF#\(escaped)",
            "https://docs.example/?ticket=%2554\(Self.ticket.dropFirst())",
        ] {
            XCTAssertNil(surface().externalUrl(value), value)
            XCTAssertEqual(surface().decideNewWindow(value), .block)
        }
    }

    func testBlocksEncodedHandoffPaths() {
        for path in [
            "/api/auth/%68andoffs/consume?ticket=another-ticket", "/api%2fauth%2fhandoffs%2fcomplete",
            "/api/auth/%2568andoffs/consume", "/api/elsewhere/%2e%2e/auth/%68andoffs/consume",
            "/api/auth%5chandoffs%5cconsume", "/api/auth/%68andoffs",
        ] {
            XCTAssertNil(surface().externalUrl("\(Self.origin)\(path)"), path)
        }
        XCTAssertEqual(
            surface().externalUrl("https://docs.example/help%20page?price=100%25"),
            "https://docs.example/help%20page?price=100%25")
    }

    func testBlocksTheHandoffOnTheInstanceHoweverItsAddressAndPathAreWritten() {
        let cases: [(String, [String])] = [
            (
                Self.origin,
                [
                    "https://hatch.example./api/auth/handoffs/complete", "http://hatch.example/api/auth/handoffs/consume",
                    "https://HATCH.Example:8443/api/auth/handoffs/complete", "\(Self.origin)/API/Auth/Handoffs/complete",
                    "\(Self.origin)//api//auth/handoffs/consume", "\(Self.origin)/api/auth//handoffs",
                ]
            ),
            (
                "https://127.0.0.1",
                [
                    "https://[::ffff:127.0.0.1]/api/auth/handoffs/complete",
                    "https://[0:0:0:0:0:ffff:7f00:1]:8443/api/auth/handoffs/consume",
                    "http://127.0.0.1./api/auth/handoffs/consume",
                ]
            ),
        ]
        for (origin, links) in cases {
            for link in links { XCTAssertNil(surface(origin: origin).externalUrl(link), link) }
        }
        XCTAssertEqual(
            surface().externalUrl("https://hatch.example.org/api/auth/handoffs/x"),
            "https://hatch.example.org/api/auth/handoffs/x")
    }

    func testAllowsBlankInitializationAndSubframesWithoutBlankingASignedInView() {
        XCTAssertEqual(surface(signedIn: false, ready: false).decideLoad("about:blank", isTopFrame: true, type: .other), .load)
        XCTAssertEqual(surface().decideLoad("about:blank", isTopFrame: false, type: .other), .load)
        XCTAssertEqual(surface().decideLoad("about:blank", isTopFrame: true, type: .other), .block)
    }
}
