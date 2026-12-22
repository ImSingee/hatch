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
        for escaped in ["/app/notes/embed/../../../settings", "/app/notes/embed/%2e%2e/%2E%2E/%2e%2e/settings",
            "/app/notes/embed/..%2f..%2f..%2fsettings", "/app/notes/embed%2F..%2F..%2F..%2Fsettings", "/app/notes/embed/%252e%252e/x"]
        {
            XCTAssertEqual(app.decideLoad("\(origin)\(escaped)", isTopFrame: true, type: .click), .block, escaped)
        }
        XCTAssertEqual(app.decideLoad("\(origin)/app/notes/embed/a/../b", isTopFrame: true, type: .click), .load)
        XCTAssertEqual(app.decideLoad("\(origin)/app/notes/embed/%2e%2e/%2e%2e/%2e%2e/login", isTopFrame: true, type: .click), .expired)
        for page in ["\(origin)/app/reading#/books/7", "\(origin)/agent/s1", "\(origin)/api/rpc", "\(origin)/dashboard"] {
            XCTAssertEqual(app.decideLoad(page, isTopFrame: true, type: .click), .block, page)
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

    func testOpensHatchLinksInTheApp() {
        let app = surface()
        for link in ["hatch://app/reading?instance=other.example#/books", "HATCH://agent/s1"] {
            XCTAssertEqual(app.decideNewWindow(link), .link(link))
            XCTAssertEqual(app.decideLoad(link, isTopFrame: true, type: .click), .link(link))
            XCTAssertEqual(surface(signedIn: false).decideLoad(link, isTopFrame: true, type: .click), .block)
            // Not while the page loads, as for any address leaving the view.
            XCTAssertEqual(surface(ready: false).decideLoad(link, isTopFrame: true, type: .other), .block)
        }
        // Never one that carries the sign-in ticket, nor one to a page the
        // app has no screen for, which the system browser could not show.
        XCTAssertEqual(app.decideNewWindow("hatch://agent/\(Self.ticket)"), .block)
        for link in ["hatch://settings", "hatch://app/reading/other?instance=other.example", "hatch://api/rpc"] {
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
