import Foundation
import XCTest

@testable import HatchShellCore

final class InstancePagesTests: XCTestCase {
    static let origin = "https://hatch.example"

    /// `packages/hatch-platform-ui/page-vectors.json`, which the platform
    /// UI and every host run: they agree on which addresses show in a page's
    /// view, however they are written.
    func testPlacesEveryVectorAsThePlatformUiDoes() throws {
        let file = try Repo.file("packages/hatch-platform-ui/page-vectors.json")
        let json = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as! [String: Any]
        let origin = json["origin"] as! String
        let addresses = json["addresses"] as! [[String: String]]
        XCTAssertGreaterThan(addresses.count, 100)
        for vector in addresses {
            let address = vector["address"]!
            let place = InstancePages.place(address, origin: origin)
            let (name, link): (String, String?) =
                switch place {
                case .page: ("page", nil)
                case .screen(let link): ("screen", link)
                case .signIn: ("signIn", nil)
                case .download: ("download", nil)
                case .refused: ("refused", nil)
                case .elsewhere: ("elsewhere", nil)
                }
            XCTAssertEqual(name, vector["place"], address)
            XCTAssertEqual(link, vector["link"], address)
            // The app opens the link: the platform UI has its screen.
            if let link { XCTAssertTrue(HatchLinks.parse(link).map { HatchLinks.hasScreen($0.path) } == true, link) }
        }
        for vector in json["paths"] as! [[String: Any]] {
            let path = vector["path"] as! String
            XCTAssertEqual(InstancePages.opens(path, origin: origin), vector["opens"] as? Bool, "\(path.prefix(80))")
        }
    }

    private func surface(ready: Bool = true) -> WebSurface {
        var surface = WebSurface(
            origin: Self.origin, scope: .pages, ticket: "T1cketValueThatIsLongEnough_0123",
            completionUrl: "\(Self.origin)/api/auth/handoffs/complete")
        surface.signedIn = true
        surface.ready = ready
        return surface
    }

    func testAPageMovesBetweenTheInstancesPagesOnly() {
        let page = surface()
        let origin = Self.origin
        XCTAssertEqual(page.decideLoad("\(origin)/app/notes/manage", isTopFrame: true, type: .click), .load)
        XCTAssertEqual(page.decideNewWindow("\(origin)/settings/users"), .load)
        XCTAssertEqual(page.decideLanded("\(origin)/settings/users"), .load)
        for url in ["\(origin)/login", "\(origin)/login?redirect=%2Fsettings"] {
            XCTAssertEqual(page.decideLoad(url, isTopFrame: true, type: .other), .expired)
            XCTAssertEqual(page.decideLanded(url), .expired)
        }
        for url in ["\(origin)/api/auth/sign-out", "\(origin)/cli/authorize?user_code=AB-1", "\(origin)/mobile"] {
            XCTAssertEqual(page.decideLoad(url, isTopFrame: true, type: .click), .block, url)
            XCTAssertEqual(page.decideNewWindow(url), .block, url)
            XCTAssertEqual(page.decideLanded(url), .block, url)
        }
        // Another site opens in the browser once the user follows its link.
        XCTAssertEqual(
            page.decideLoad("https://elsewhere.example/", isTopFrame: true, type: .click), .external("https://elsewhere.example/"))
        XCTAssertEqual(surface(ready: false).decideLoad("https://elsewhere.example/", isTopFrame: true, type: .other), .block)
        // The popup of a sign-in elsewhere gets no window, and never the page's own.
        XCTAssertEqual(page.decideNewWindow("about:blank"), .block)
        XCTAssertEqual(page.decideLoad("about:blank", isTopFrame: true, type: .other), .block)
        // No sign-in handoff, by any road.
        for path in ["/api/auth/handoffs/consume", "/api/auth/handoffs/complete"] {
            XCTAssertEqual(page.decideLoad(origin + path, isTopFrame: true, type: .click), .block)
            XCTAssertNil(page.externalUrl(origin + path))
        }
    }

    /// An App keeps its own surface and cookie store: its code never runs
    /// in the view that holds the user's session on the platform.
    func testAnAppNeverRunsInAPagesView() {
        let page = surface()
        let origin = Self.origin
        let app = "\(origin)/app/notes#/orders/7"
        XCTAssertEqual(page.decideLoad(app, isTopFrame: true, type: .click), .link("hatch:app/notes#/orders/7"))
        XCTAssertEqual(page.decideLanded(app), .link("hatch:app/notes#/orders/7"))
        XCTAssertEqual(page.decideNewWindow(app), .link("hatch:app/notes#/orders/7"))
        for path in [
            "/app/notes/embed/", "/app/notes/embed/index.html", "/APP/notes/%45mbed/x",
            // However the escapes would lead elsewhere, the instance answers the App's page.
            "/app/notes/embed/%252e%252e%252f%252e%252e%252fsettings",
            "/app/notes/%45mbed/..%2f..%2fsettings", "/app%2Fnotes%2Fembed%2Fx",
        ] {
            XCTAssertEqual(page.decideLoad(origin + path, isTopFrame: false, type: .other), .block, path)
        }
        // A page's own frames go on, an escaped slash in one too.
        for path in ["/settings", "/api/images/a%2Fb.png"] {
            XCTAssertEqual(page.decideLoad(origin + path, isTopFrame: false, type: .other), .load, path)
        }
        // Not while the page loads: it cannot send the user away.
        XCTAssertEqual(surface(ready: false).decideLoad(app, isTopFrame: true, type: .other), .block)
    }

    func testAFileIsOfferedToTheBrowserOnlyWhenTheUserAsksForIt() {
        let file = "\(Self.origin)/api/app/a1/download?mode=source"
        XCTAssertEqual(surface().decideLoad(file, isTopFrame: true, type: .click), .download)
        XCTAssertEqual(surface().decideNewWindow(file), .download)
        XCTAssertEqual(surface(ready: false).decideLoad(file, isTopFrame: true, type: .other), .block)
        XCTAssertEqual(surface().decideLanded(file), .block)
    }
}
