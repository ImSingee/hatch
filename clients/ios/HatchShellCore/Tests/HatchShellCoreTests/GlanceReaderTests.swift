import Foundation
import HatchAppCore
import HatchGlance
import XCTest

@testable import HatchGlanceStore
@testable import HatchShellCore

/// How the widget extension reads a widget, and what it shares with the app.
final class GlanceReaderTests: XCTestCase {
    private let origin = "https://one.example"
    private let store = MemoryGlanceStore()
    private var id: GlanceWidgetID { GlanceWidgetID(origin: origin, appId: "app1", widgetId: "today") }
    private var old: GlanceStoredWidget { GlanceStoredWidget(document: glanceDocument("old"), updatedAt: "1") }

    override func setUpWithError() throws {
        try store.setInstance(GlanceInstance(origin: origin, token: "t1"))
        try store.setWidget(old, for: id)
    }

    private func widget(_ name: String) -> [String: Any] {
        ["widgetId": name, "updatedAt": "2", "document": ["v": 1, "layouts": ["small": ["type": "text", "text": name]]]]
    }

    private func reader(_ answer: @escaping @Sendable (URLRequest) throws -> (Int, Any)) -> GlanceReader {
        GlanceReader(store: store) { request in
            let (status, object) = try answer(request)
            return (status, try JSONSerialization.data(withJSONObject: object))
        }
    }

    func testAWidgetIsReadWithTheSharedSessionAndKept() async throws {
        let pages: [[String: Any]] = [
            ["widgets": [widget("other")], "nextCursor": "c"], ["widgets": [widget("today")]],
        ]
        let requests = Requests()
        let state = await reader { request in (200, pages[requests.add(request) - 1]) }.read(id)
        guard case .document(let read, let instance) = state else { return XCTFail("\(state)") }
        XCTAssertEqual(read.document, glanceDocument("today"))
        XCTAssertEqual(instance.token, "t1")
        XCTAssertEqual(store.widget(id), read)
        let sent = requests.all
        XCTAssertEqual(sent.count, 2)
        XCTAssertEqual(sent[0].url?.absoluteString, "\(origin)/api/rpc/hatch.platform.v1.AppService/ListAppGlanceWidgets")
        XCTAssertEqual(sent[0].value(forHTTPHeaderField: "authorization"), "Bearer t1")
        XCTAssertTrue(String(decoding: sent[1].httpBody ?? Data(), as: UTF8.self).contains("\"cursor\":\"c\""))
    }

    func testARevokedGrantAnArchivedAppAndADeletedOneAreGone() async throws {
        // The platform lists nothing for the first two.
        var state = await reader { _ in (200, [String: Any]()) }.read(id)
        XCTAssertEqual(state, .gone)
        XCTAssertNil(store.widget(id))
        try store.setWidget(old, for: id)
        state = await reader { _ in (404, ["code": "not_found"]) }.read(id)
        XCTAssertEqual(state, .gone)
        XCTAssertNil(store.widget(id))
    }

    /// A proxy that wants its own sign-in says nothing of the session.
    func testAProxysUnauthorizedKeepsTheLastCopy() async {
        let state = await reader { _ in (401, ["error": "Unauthorized"]) }.read(id)
        XCTAssertEqual(state, .document(old, store.instance(origin)!))
        XCTAssertEqual(store.widget(id), old)
    }

    /// "No such widget" is older than a copy kept while it was on its way.
    func testAnOlderAnswerRemovesNoNewerCopy() async throws {
        let app = GlanceApp(id: "app1", slug: "one", name: "One", widgets: ["today"])
        try store.setInstance(GlanceInstance(origin: origin, token: "t1", apps: [app]))
        let newer = GlanceStoredWidget(document: glanceDocument("new"), updatedAt: "3")
        let (store, id) = (store, id)
        let state = await reader { _ in
            try store.setWidget(newer, for: id)
            return (200, [String: Any]())
        }.read(id)
        XCTAssertEqual(state, .document(newer, store.instance(origin)!))
        XCTAssertEqual(store.widget(id), newer)
    }

    func testAnInstanceThatDoesNotAnswerKeepsTheLastCopy() async {
        let instance = store.instance(origin)!
        let answers: [(Int, [String: Any])] = [
            (500, ["code": "internal"]), (404, ["error": "a proxy"]), (200, ["widgets": "no"]),
        ]
        for answer in answers {
            let state = await reader { _ in answer }.read(id)
            XCTAssertEqual(state, .document(old, instance), "\(answer)")
        }
        let state = await reader { _ in throw URLError(.notConnectedToInternet) }.read(id)
        XCTAssertEqual(state, .document(old, instance))
    }

    /// The app read the App meanwhile and found the grant revoked, the App
    /// archived or the widget deleted: the older answer brings nothing back.
    func testAnAnswerOlderThanTheAppsOwnReadIsDropped() async throws {
        let app = GlanceApp(id: "app1", slug: "one", name: "One", widgets: ["today"])
        for later in [[], [GlanceApp(id: "app1", slug: "one", name: "One", widgets: ["other"])]] {
            try store.setInstance(GlanceInstance(origin: origin, token: "t1", apps: [app]))
            try store.setWidget(old, for: id)
            let (store, id, origin, page) = (store, id, origin, ["widgets": [widget("today")]])
            let state = await reader { _ in
                store.removeWidget(id)
                try store.setInstance(GlanceInstance(origin: origin, token: "t1", apps: later))
                return (200, page)
            }.read(id)
            XCTAssertEqual(state, .gone)
            XCTAssertNil(store.widget(id))
        }
    }

    /// The app read a newer document while this answer was on its way.
    func testAnOlderDocumentReplacesNoNewerOne() async throws {
        let newer = GlanceStoredWidget(document: glanceDocument("new"), updatedAt: "3")
        let page = ["widgets": [widget("today")]]
        let (store, id) = (store, id)
        let state = await reader { _ in
            try store.setWidget(newer, for: id)
            return (200, page)
        }.read(id)
        XCTAssertEqual(state, .document(newer, store.instance(origin)!))
        XCTAssertEqual(store.widget(id), newer)
        // One that was there before gives way: the instance may have been
        // restored to an earlier state.
        let restored = await reader { _ in (200, page) }.read(id)
        XCTAssertEqual(store.widget(id)?.updatedAt, "2", "\(restored)")
    }

    /// "No such widget" to the session before this one, or to the App before
    /// it was granted again, says nothing of what is kept now.
    func testAnOlderAnswerRemovesNothingNewer() async throws {
        let app = GlanceApp(id: "app1", slug: "one", name: "One", widgets: ["today"])
        for token in ["t2", "t1"] {
            try store.setInstance(GlanceInstance(origin: origin, token: "t1"))
            store.removeWidget(id)
            let now = GlanceInstance(origin: origin, token: token, apps: [app])
            let (store, id, old) = (store, id, old)
            let state = await reader { _ in
                try store.setInstance(now)
                try store.setWidget(old, for: id)
                return (404, ["code": "not_found"])
            }.read(id)
            XCTAssertEqual(state, .document(old, now))
            XCTAssertEqual(store.widget(id), old)
        }
    }

    func testAnEndedSessionShowsNothing() async throws {
        var state = await reader { _ in (401, ["code": "unauthenticated"]) }.read(id)
        XCTAssertEqual(state, .signedOut)
        XCTAssertNil(store.widget(id))
        // Signed out while the instance answered: a late answer is dropped.
        let today = widget("today")
        state = await reader { [store, origin] _ in
            store.removeInstance(origin)
            return (200, ["widgets": [today]] as [String: Any])
        }.read(id)
        XCTAssertEqual(state, .signedOut)
        XCTAssertNil(store.widget(id))
    }

    /// iOS asks for the default at every reload, not once per placement.
    func testAPlacementWithNoChoiceKeepsTheWidgetItShowed() throws {
        func list(_ widgets: [String: [String]], on origin: String) throws {
            let apps = widgets.map { GlanceApp(id: $0.key, slug: $0.key, name: $0.key, widgets: $0.value) }
            try store.setInstance(GlanceInstance(origin: origin, token: "t1", apps: apps))
        }
        XCTAssertNil(store.unchosenWidget())
        try list(["app1": ["today", "week"]], on: origin)
        XCTAssertNil(store.unchosenWidget(), "several, and none shown yet: the user chooses")

        try list(["app1": ["today"]], on: origin)
        XCTAssertEqual(store.unchosenWidget(), id)
        // Another App gets a widget: the placement does not go empty.
        try list(["app1": ["today"], "app2": ["next"]], on: origin)
        XCTAssertEqual(store.unchosenWidget(), id)
        // Its own goes: with several others it says so, a single one is shown.
        try list(["app2": ["next", "later"]], on: origin)
        XCTAssertEqual(store.unchosenWidget(), id)
        let other = "https://two.example"
        try list([:], on: origin)
        try list(["app1": ["today"]], on: other)
        XCTAssertEqual(store.unchosenWidget()?.origin, other)

        store.removeInstance(other)
        XCTAssertNil(store.defaultWidget(), "it goes with its instance")
    }

    func testAPlacementsIdAndItsLinkNameTheInstance() throws {
        let local = GlanceWidgetID(origin: "http://127.0.0.1:3000", appId: "a_1", widgetId: "to-day")
        XCTAssertEqual(GlanceWidgetID(string: local.string), local)
        XCTAssertNil(GlanceWidgetID(string: "a|b"))
        XCTAssertNil(GlanceWidgetID(string: "a||c"))
        let url = try XCTUnwrap(
            GlanceLink.url(scheme: "hatch", origin: origin, slug: "water", route: "/today?day=2 5&x=%2F"))
        XCTAssertEqual(
            HatchLinks.parse(url.absoluteString),
            HatchLink(instance: origin, path: "/app/water#/today?day=2%205&x=%2F"))
        let home = try XCTUnwrap(GlanceLink.url(scheme: "hatch", origin: origin, slug: "water", route: ""))
        XCTAssertEqual(HatchLinks.parse(home.absoluteString), HatchLink(instance: origin, path: "/app/water"))
    }

    func testTheInstancesAnswersAreReadAsThePlatformWritesThem() async throws {
        let transport = FakeTransport { request in
            switch request.url.lastPathComponent {
            case "ListApps":
                func app(_ id: String, _ status: String, _ has: [String]) -> [String: Any] {
                    ["id": id, "slug": "slug-\(id)", "view": ["status": status, "capabilities": has, "currentVersion": 3]]
                }
                return json(
                    200,
                    [
                        "resources": [
                            app("a", "ready", ["frontend", "backend"]), app("b", "archived", ["frontend", "backend"]),
                            app("c", "ready", ["backend"]),
                        ]
                    ])
            case "ListNativeGrants":
                return json(
                    200,
                    [
                        "grants": [
                            "native": true,
                            "capabilities": [
                                ["capability": "widget", "state": "ungranted", "declared": true],
                                ["capability": "health", "state": "granted", "declared": true],
                                ["capability": "live-activity", "state": "undeclared"],
                            ],
                        ]
                    ])
            case "ListAppLiveActivities":
                return json(
                    200,
                    [
                        "activities": [
                            [
                                "id": "x", "document": ["v": 1, "layouts": ["lock": ["type": "text", "text": "hi"]]],
                                "relevance": 0.5, "staleAt": "2026-12-25T02:00:00Z",
                            ]
                        ]
                    ])
            case "GetTheme": return json(200, [String: Any]())
            case "ListAppThemes": return json(200, ["themes": [["appId": "a"], ["appId": "b"]]])
            // An App whose live version is a web App takes no theme.
            case "GetAppTheme": return json(409, ["code": "aborted", "message": "It is a web App."])
            default: return json(200, [String: Any]())
            }
        }
        let account = PlatformGlanceAccount(origin: URL(string: origin)!, token: "t", transport: transport)
        let listed = try await account.listed()
        XCTAssertEqual(listed, [GlanceListedApp(id: "a", slug: "slug-a", version: 3)])
        let declared = try await account.declared("a")
        XCTAssertEqual(declared, ["widget"], "declared, granted or not")
        let activity = try await account.activities("a").first
        XCTAssertEqual(activity?.activityId, "x")
        XCTAssertEqual(activity?.relevance, 0.5)
        XCTAssertEqual(activity?.staleAt, Date(timeIntervalSince1970: 1_798_164_000))
        let widgets = try await account.widgets("a")
        XCTAssertTrue(widgets.isEmpty)
        let theme = try await account.theme()
        XCTAssertNil(theme)
        let themed = try await account.themedApps()
        XCTAssertEqual(themed, ["a", "b"])
        let appTheme = try await account.theme(of: "b")
        XCTAssertNil(appTheme)
    }

    /// iOS drops content dated before the last push, whose time runs ahead of
    /// the clock when an App changes an activity several times in a second.
    func testAnActivityIsDatedNoEarlierThanItsLastPush() async throws {
        let changed = "2026-12-25T01:02:03.500Z"
        let lastPush = "2026-12-25T01:02:06.500Z"
        // An instance without the field leaves it out.
        for (pushAt, expected) in [(lastPush, 1_798_160_526.5), ("", 1_798_160_523.5), (nil, 1_798_160_523.5)] {
            var entry: [String: Any] = [
                "id": "x", "document": ["v": 1, "layouts": ["lock": ["type": "text", "text": "hi"]]], "updatedAt": changed,
            ]
            entry["pushAt"] = pushAt
            let answer = json(200, ["activities": [entry]])
            let account = PlatformGlanceAccount(
                origin: URL(string: origin)!, token: "t", transport: FakeTransport { _ in answer })
            let activity = try await account.activities("a").first
            XCTAssertEqual(activity?.orderedAt, Date(timeIntervalSince1970: expected))
        }
    }

    private final class Requests: @unchecked Sendable {
        private let lock = NSLock()
        private var sent: [URLRequest] = []
        var all: [URLRequest] { lock.withLock { sent } }
        func add(_ request: URLRequest) -> Int {
            lock.withLock {
                sent.append(request)
                return sent.count
            }
        }
    }
}
