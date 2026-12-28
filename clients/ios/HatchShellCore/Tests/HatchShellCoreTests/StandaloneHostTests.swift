import Foundation
import HatchAppCore
import HatchGlanceStore
import XCTest

@testable import HatchShellCore

/// The app made for one App: its links, and what its engines may ask.
@MainActor
final class StandaloneHostTests: XCTestCase {
    static let origin = InstanceHostTests.origin
    static let app = StandaloneApp(
        reading: Data(
            #"{"version":1,"app":{"origin":"\#(origin)","id":"a1","slug":"todo","name":"To do"}}"#.utf8))!

    private var links: StandaloneLinks!
    private var left: [String] = []
    /// What this app keeps between two starts.
    private var defaults: UserDefaults!

    override func setUp() async throws {
        let suite = "StandaloneHostTests"
        UserDefaults().removePersistentDomain(forName: suite)
        defaults = UserDefaults(suiteName: suite)
        restart()
    }

    override func tearDown() async throws {
        UserDefaults().removePersistentDomain(forName: "StandaloneHostTests")
    }

    /// The app starts, made for `app`.
    private func restart(_ app: StandaloneApp = StandaloneHostTests.app) {
        links = StandaloneLinks(app: app, defaults: defaults)
        left = []
        links.leave = { [unowned self] in left.append(HatchLinks.write($0)) }
    }

    private func takes(_ link: String) throws -> Bool {
        links.takes(try XCTUnwrap(HatchLinks.parse(link), link))
    }

    func testOpensItsOwnAppAndLeavesTheRest() throws {
        for own in ["hatch://app/todo", "hatch://app/todo?instance=\(Self.origin)#/list/2", "hatch://app/todo/embed"] {
            XCTAssertTrue(try takes(own), own)
        }
        XCTAssertFalse(try takes("hatch://"))
        XCTAssertEqual(left, [])
        for other in [
            "hatch://app/notes#/n/1", "hatch://app/todo/manage", "hatch://agent/c1?x=1",
            "hatch://app/todo?instance=https://other.example",
            // Where an address in this App's own page may lead.
            "hatch:settings", "hatch:executions", "hatch:app/notes/manage#data/rows",
            "hatch:app/todo/tasks/runs?task=sync",
        ] {
            XCTAssertFalse(try takes(other), other)
        }
        // Each names its instance, and reads back as the same page.
        let read = left.compactMap { HatchLinks.parse($0) }
        XCTAssertEqual(
            read.map(\.path),
            [
                "/app/notes#/n/1", "/app/todo/manage", "/agent/c1?x=1", "/app/todo", "/settings", "/executions",
                "/app/notes/manage#data/rows", "/app/todo/tasks/runs?task=sync",
            ])
        XCTAssertEqual(
            read.map(\.instance),
            [Self.origin, Self.origin, Self.origin, "https://other.example"]
                + Array(repeating: Self.origin, count: 4))
    }

    /// The App was renamed, and another one has its old slug: a link opened
    /// before the UI said so was not this App's.
    func testALinkByAnOldSlugLeavesOnceTheAppIsKnown() throws {
        XCTAssertTrue(try takes("hatch://app/todo#/list/2"))
        links.learned(slug: "tasks")
        XCTAssertEqual(left.compactMap { HatchLinks.parse($0)?.path }, ["/app/todo#/list/2"])
        XCTAssertFalse(try takes("hatch://app/todo"))
        XCTAssertTrue(try takes("hatch://app/tasks"))
        links.learned(slug: "tasks")
        XCTAssertEqual(left.count, 2)
    }

    /// Its widget links to the slug the App has now, and iOS hands over a
    /// link that starts the app before anything else ran.
    func testOpensItsOwnLinksAtTheNextStartAfterARename() throws {
        links.learned(slug: "tasks")
        restart()
        XCTAssertTrue(try takes("hatch://app/tasks#/list/2"))
        XCTAssertFalse(try takes("hatch://app/todo"))
        XCTAssertEqual(left.count, 1)
        // Renamed again meanwhile: that link was another App's.
        links.learned(slug: "errands")
        XCTAssertEqual(
            left.compactMap { HatchLinks.parse($0)?.path }, ["/app/todo", "/app/tasks#/list/2"])
        restart()
        XCTAssertTrue(try takes("hatch://app/errands"))
    }

    /// iOS draws a widget when it likes, so a link of this app's own may have
    /// a slug from before a rename. It names the App by id.
    func testItsOwnWidgetsLinkOpensHereUnderAnySlug() throws {
        let link = try XCTUnwrap(
            GlanceLink.url(scheme: "hatch", origin: Self.origin, slug: "todo", route: "/list/2", appId: "a1")
        ).absoluteString
        // Pressed before the app heard of the rename, and after.
        XCTAssertTrue(try takes(link))
        links.learned(slug: "tasks")
        XCTAssertTrue(try takes(link))
        XCTAssertEqual(left, [])
        for other in [
            "hatch://app/todo?appId=a2", "hatch://app/todo/manage?appId=a1",
            "hatch://app/todo?appId=a1&instance=https://other.example",
        ] {
            XCTAssertFalse(try takes(other), other)
        }
    }

    /// The instance may say an App's new slug for its alarm before anything
    /// else of this app hears of the rename.
    func testItsOwnAlarmOpensHereUnderANewSlug() {
        let page = HatchLinks.appPage("tasks", id: "a1")
        XCTAssertTrue(links.takes(HatchLink(instance: Self.origin, path: page)))
        links.learned(slug: "tasks")
        XCTAssertEqual(left, [])
        XCTAssertEqual(HatchLinks.appPage("tasks"), "/app/tasks")
    }

    /// What was kept is about the App this app was made for, under the slug
    /// it had then.
    func testABuildMadeSinceGoesByItsOwnSlug() throws {
        links.learned(slug: "tasks")
        func made(id: String, slug: String, origin: String = StandaloneHostTests.origin) throws -> StandaloneApp {
            try XCTUnwrap(
                StandaloneApp(
                    reading: Data(
                        #"{"version":1,"app":{"origin":"\#(origin)","id":"\#(id)","slug":"\#(slug)","name":"N"}}"#.utf8)))
        }
        for app in [
            try made(id: "a1", slug: "errands"), try made(id: "a2", slug: "todo"),
            try made(id: "a1", slug: "todo", origin: "https://other.example"),
        ] {
            restart(app)
            XCTAssertTrue(try takes("hatch://app/\(app.slug)"))
            XCTAssertFalse(try takes("hatch://app/tasks"))
        }
    }

    func testAnAppThatOpensAnotherLeaves() {
        XCTAssertFalse(links.leaves(for: "todo", route: "/x"))
        XCTAssertTrue(links.leaves(for: "notes", route: "/n/1"))
        // No link carries this route.
        XCTAssertTrue(links.leaves(for: "notes", route: "/n 1"))
        XCTAssertEqual(left.compactMap { HatchLinks.parse($0)?.path }, ["/app/notes#/n/1", "/app/notes"])
    }

    func testItsEnginesReachOneAppOfOneInstance() async throws {
        let instances = InstanceHost(
            storage: MemoryStorage(), client: InstanceClient(transport: FakeTransport { _ in json(404, [:]) }),
            clock: VirtualClock(), allowLoopbackHTTP: false)
        func engine(_ role: HostContract.Role) -> PlatformEngineHost {
            PlatformEngineHost(
                role: role, instances: instances,
                client: InstanceClient(transport: FakeTransport { _ in json(404, [:]) }),
                events: PlatformEngineHostTests.Events(), services: PlatformEngineHostTests.Services(),
                hostVersion: "1.0", standalone: links)
        }
        let picker = engine(.picker), signedIn = engine(.signedIn(origin: Self.origin))
        for (host, listed, unlisted) in [
            (picker, ["instances", "commands"], []),
            (signedIn, ["apps.open", "links", "push", "commands"], ["instances.choose", "pages", "widgets", "notifications.deleted", "servers"]),
        ] {
            let answer = try await host.answer(.hello, ["contract": ["major": 1, "minor": 23]])
            let hello = try XCTUnwrap(answer as? [String: Any])
            XCTAssertEqual(
                hello["app"] as? [String: String],
                ["origin": Self.origin, "id": "a1", "slug": "todo", "name": "To do"])
            let capabilities = try XCTUnwrap(hello["capabilities"] as? [String])
            XCTAssertTrue(Set(listed).isSubset(of: capabilities), "\(capabilities)")
            XCTAssertTrue(Set(unlisted).isDisjoint(with: capabilities), "\(capabilities)")
        }
        XCTAssertEqual(
            Set(picker.handled).intersection([
                .instancesList, .instancesAdd, .instancesRemove, .instancesSelect, .signInBegin, .signInCancel,
            ]), [.instancesList, .signInBegin, .signInCancel])
        for call in [HostContract.Call.instancesChoose, .widgetsUnits, .serversStop] {
            XCTAssertFalse(signedIn.handled.contains(call), call.rawValue)
        }
        // Its App may have a server all the same.
        XCTAssertTrue(signedIn.offersServers)

        let other = try await signedIn.answer(.appsOpen, ["appId": "a2", "slug": "todo", "surface": "app"])
        XCTAssertEqual(((other as? [String: Any])?["error"] as? [String: Any])?["code"] as? String, "not_found")
        // Its own, whose slug the links go by from then on.
        _ = try await signedIn.answer(.appsOpen, ["appId": "a1", "slug": "tasks", "surface": "app"])
        XCTAssertTrue(try takes("hatch://app/tasks"))
    }

    /// The instance is saved before anyone signs in, and one from a build
    /// made for another address goes, with its session.
    func testKeepsItsInstanceAlone() async throws {
        let transport = FakeTransport { _ in json(200, [:]) }
        let storage = MemoryStorage()
        storage.records = try JSONEncoder().encode(
            InstanceHost.Saved(
                instances: [
                    .init(origin: "https://old.example", user: HostUser(id: "u1", name: "Avery", email: nil), expired: false)
                ], current: "https://old.example"))
        storage.tokens["https://old.example"] = "token-1"
        let instances = InstanceHost(
            storage: storage, client: InstanceClient(transport: transport), clock: VirtualClock(),
            allowLoopbackHTTP: false)
        let delegate = RecordingDelegate()
        instances.delegate = delegate
        instances.keepOnly(Self.origin)
        // At once, not when the old instance answered.
        XCTAssertEqual(instances.launchRole, .picker)
        for _ in 0..<200 where instances.origins.count > 1 { try await Task.sleep(nanoseconds: 5_000_000) }
        XCTAssertEqual(instances.origins, [Self.origin])
        XCTAssertNil(storage.tokens["https://old.example"])
        XCTAssertEqual(delegate.removed, ["https://old.example"])
        // The next launch changes nothing.
        instances.keepOnly(Self.origin)
        let saved = try JSONDecoder().decode(InstanceHost.Saved.self, from: XCTUnwrap(storage.records))
        XCTAssertEqual(saved.instances.map(\.origin), [Self.origin])
        XCTAssertEqual(saved.current, Self.origin)
    }
}
