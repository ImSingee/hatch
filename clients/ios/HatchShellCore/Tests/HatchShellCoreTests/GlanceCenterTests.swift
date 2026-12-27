import Foundation
import HatchAppCore
import HatchGlance
import XCTest

@testable import HatchGlanceStore
@testable import HatchShellCore

/// What this device keeps and shows for Apps with `widget` and
/// `live-activity`, and when it goes (`docs/glance.md`, "The iOS client").
@MainActor
final class GlanceCenterTests: XCTestCase {
    private let one = "https://one.example"
    private let two = "https://two.example"
    private let store = MemoryGlanceStore()
    private let device = FakeGlanceDevice()
    private let sessions = FakeGlanceSessions()
    private lazy var center = GlanceCenter(store: store, device: device, sessions: sessions, settle: 0)

    private func activity(_ id: String, _ app: String, _ text: String = "On the way") -> GlanceActivity {
        GlanceActivity(activityId: id, appId: app, document: glanceDocument(text))
    }

    private func stored(_ text: String) -> GlanceStoredWidget {
        GlanceStoredWidget(document: glanceDocument(text), updatedAt: "2026-12-25T00:00:00Z")
    }

    @discardableResult
    private func signIn(_ origin: String, _ apps: [String: FakeGlanceInstance.App]) -> FakeGlanceInstance {
        let instance = FakeGlanceInstance()
        instance.apps = apps
        sessions.instances[origin] = instance
        sessions.signedIn[origin] = "token-\(origin)"
        return instance
    }

    private var both: FakeGlanceInstance.App {
        FakeGlanceInstance.App(
            grants: ["widget", "live-activity"], widgets: ["today": stored("5 of 8")], activities: [activity("a1", "app1")])
    }

    private func id(_ origin: String, _ app: String = "app1", _ widget: String = "today") -> GlanceWidgetID {
        GlanceWidgetID(origin: origin, appId: app, widgetId: widget)
    }

    // MARK: - Grants

    func testOnlyWhatAGrantCoversIsReadAndShown() async {
        let instance = signIn(
            one,
            [
                "app1": both,
                "app2": .init(grants: ["widget"], widgets: ["w": stored("w")], activities: [activity("a2", "app2")]),
                "app3": .init(grants: [], widgets: ["w": stored("w")], activities: [activity("a3", "app3")]),
            ])
        await center.launch()
        XCTAssertEqual(Set(store.widgetIDs()), [id(one), id(one, "app2", "w")])
        XCTAssertEqual(device.shown.map(\.activityId), ["a1"])
        XCTAssertEqual(store.instance(one)?.apps.map(\.id), ["app1", "app2"])
        XCTAssertFalse(instance.calls.contains("widgets app3"))
        XCTAssertFalse(instance.calls.contains { $0.hasPrefix("activities app2") || $0.hasPrefix("activities app3") })
    }

    /// An App its user gave a theme is drawn in it here too, until they take
    /// it back; an instance that does not say changes nothing.
    func testAGlanceIsDrawnInTheThemeOfItsApp() async {
        func theme(_ background: String) -> GlanceUserTheme? {
            let names = ["foreground", "card", "muted", "muted-foreground", "destructive-text"]
            let colors = Dictionary(uniqueKeysWithValues: names.map { ($0, "#eeeeee") })
            let ramps = Dictionary(
                uniqueKeysWithValues: GlanceColor.allCases.map { ($0.rawValue, Array(repeating: "#111111", count: 10)) })
            return GlanceUserTheme(
                colors: colors.merging(["background": background]) { $1 }, ramps: ramps, isDark: false)
        }
        let paper = theme("#fdf6e3")
        XCTAssertNotNil(paper)
        let instance = signIn(one, ["app1": both, "app2": both])
        instance.apps["app2"]?.theme = paper
        await center.launch()
        XCTAssertEqual(store.instance(one)?.theme(of: "app2"), paper)
        XCTAssertNil(store.instance(one)?.theme(of: "app1"))
        XCTAssertFalse(instance.calls.contains("theme app1"))

        instance.apps["app2"]?.theme = theme("#eef4ff")
        instance.themesFail = true
        await center.sync(one)
        await center.syncApp(one, "app2")
        XCTAssertEqual(store.instance(one)?.theme(of: "app2"), paper)

        let drawn = device.reloads
        instance.themesFail = false
        instance.apps["app2"]?.theme = nil
        await center.sync(one)
        XCTAssertNil(store.instance(one)?.theme(of: "app2"))
        XCTAssertGreaterThan(device.reloads, drawn)

        // One App read alone, as after its backend wrote a widget.
        instance.apps["app2"]?.theme = theme("#eef4ff")
        instance.userTheme = theme("#101418")
        await center.syncApp(one, "app2")
        XCTAssertEqual(store.instance(one)?.theme(of: "app2"), theme("#eef4ff"))
        instance.apps["app2"]?.theme = nil
        await center.syncApp(one, "app2")
        XCTAssertNil(store.instance(one)?.apps.first { $0.id == "app2" }?.theme)
        XCTAssertEqual(store.instance(one)?.theme, theme("#101418"))
    }

    /// Coming to the front asks nothing of Apps that declare no widget and
    /// no Live Activity, until they have another version.
    func testAnAppMadeForOneAppHasThatAppsAlone() async {
        let instance = signIn(one, ["app1": .init(grants: ["widget"], widgets: ["w": stored("w")]), "app2": both])
        // Its slug is known before a widget links to it.
        var slugs: [String] = [], kept: [String?] = []
        let center = GlanceCenter(
            store: store, device: device, sessions: sessions, onlyApp: "app1",
            slugListed: { [store, one] in
                slugs.append($0)
                kept.append(store.instance(one)?.apps.first?.slug)
            }, settle: 0)
        await center.launch()
        XCTAssertEqual(slugs, ["slug-app1"])
        XCTAssertEqual(kept, [nil])
        XCTAssertEqual(store.instance(one)?.apps.map(\.id), ["app1"])
        XCTAssertEqual(store.widgetIDs(), [id(one, "app1", "w")])
        XCTAssertTrue(device.shown.isEmpty)
        // Another App's Live Activities start none here.
        XCTAssertFalse(instance.tokens.contains { $0.hasPrefix("token start") })
        // Neither does a tap run one, as on a widget left from an earlier build.
        for (appId, runs) in [("app1", one), ("app2", nil)] {
            let found = await center.instance(
                for: .init(appId: appId, actionId: "add", source: .widget("w"), instance: one))
            XCTAssertEqual(found, runs, appId)
        }
    }

    func testAnAppThatDeclaresNoGlanceIsAskedOncePerVersion() async {
        let instance = signIn(one, ["app1": both, "plain": .init(grants: [], declares: [])])
        await center.launch()
        XCTAssertEqual(instance.calls.filter { $0.hasSuffix(" plain") }, ["declared plain"])
        XCTAssertEqual(store.widgetIDs(), [id(one)])
        let first = instance.calls.count
        await center.sync(one)
        let again = instance.calls.dropFirst(first)
        XCTAssertFalse(again.contains { $0.hasSuffix(" plain") || $0 == "declared app1" }, "\(again)")
        XCTAssertTrue(again.contains("describe app1"), "a grant changes without a deployment")

        instance.apps["plain"] = .init(
            grants: ["widget"], version: 2, declares: ["widget"], widgets: ["today": stored("new")])
        await center.sync(one)
        XCTAssertEqual(store.instance(one)?.apps.map(\.id), ["app1", "plain"])
        // The next version dropped it.
        instance.apps["plain"] = .init(grants: ["widget"], version: 3, declares: [])
        await center.sync(one)
        XCTAssertEqual(store.instance(one)?.apps.map(\.id), ["app1"])
        XCTAssertEqual(store.widgetIDs(), [id(one)])
    }

    /// Without that answer the App is asked as if it declared one.
    func testAnAppWhoseDeclarationsDoNotComeIsAsked() async {
        let instance = signIn(one, ["app1": both])
        instance.declaresFails = true
        await center.launch()
        XCTAssertEqual(store.widgetIDs(), [id(one)])
        instance.declaresFails = false
        instance.apps["app1"]?.declares = []
        instance.apps["app1"]?.grants = []
        await center.sync(one)
        XCTAssertEqual(store.widgetIDs(), [])
    }

    /// What an App's description fails with when `answer` comes.
    private func refusal(_ answer: HTTPResponse) async -> Error? {
        let account = PlatformGlanceAccount(
            origin: URL(string: one)!, token: "t", transport: FakeTransport { _ in answer })
        do { _ = try await account.describe("app1") } catch { return error }
        return nil
    }

    /// A proxy that asks for its own sign-in ends no session.
    func testAProxysUnauthorizedSignsNobodyOut() async {
        let instance = signIn(one, ["app1": both])
        await center.launch()
        instance.describeFailure = await refusal(HTTPResponse(status: 401, body: Data("Unauthorized".utf8)))
        await center.sync(one)
        XCTAssertEqual(sessions.refused, [])
        XCTAssertEqual(store.widgetIDs(), [id(one)])
        instance.describeFailure = await refusal(json(401, ["code": "unauthenticated", "message": "Sign in."]))
        await center.sync(one)
        XCTAssertEqual(sessions.refused, [one])
    }

    /// While an instance restarts, the proxy before it answers 404 too.
    func testAProxysNotFoundRemovesNothing() async {
        let instance = signIn(one, ["app1": both])
        await center.launch()
        instance.describeFailure = await refusal(HTTPResponse(status: 404, body: Data("404 page not found".utf8)))
        await center.sync(one)
        await center.syncApp(one, "app1")
        XCTAssertEqual(store.widgetIDs(), [id(one)])
        XCTAssertEqual(device.shown.count, 1)
        instance.describeFailure = await refusal(json(404, ["code": "not_found", "message": "No App."]))
        await center.syncApp(one, "app1")
        XCTAssertEqual(store.widgetIDs(), [])
        XCTAssertEqual(device.shown.count, 0)
    }

    func testARevokedGrantTakesOnlyItsOwn() async {
        let instance = signIn(one, ["app1": both])
        await center.pushToStartChanged("aa")
        await center.launch()
        await center.activityToken("local-1", "a1", appId: "app1", "bb")
        XCTAssertEqual(instance.tokens, ["token start aa", "token a1 bb"])

        instance.apps["app1"]?.grants = ["widget"]
        await center.sync(one)
        XCTAssertEqual(store.widgetIDs(), [id(one)])
        XCTAssertTrue(device.shown.isEmpty)
        XCTAssertNil(device.ended.last?.last, "it leaves the screen at once")
        XCTAssertEqual(instance.tokens.suffix(2), ["token a1 ", "token start "])
        XCTAssertEqual(store.instance(one)?.activities, [:])

        instance.apps["app1"]?.grants = ["live-activity"]
        await center.sync(one)
        XCTAssertEqual(store.widgetIDs(), [])
        XCTAssertEqual(device.shown.map(\.activityId), ["a1"], "granted again, it is new again")
    }

    func testAnAppRevokedWhileTheAppWasNotRunningGivesItsTokenBack() async {
        let instance = signIn(one, ["app1": both])
        await center.pushToStartChanged("aa")
        await center.launch()
        instance.apps["app1"]?.grants = []
        let next = GlanceCenter(store: store, device: device, sessions: sessions, settle: 0)
        await next.launch()
        XCTAssertEqual(instance.tokens.last, "token start ")
        XCTAssertEqual(store.instance(one)?.apps, [])
        XCTAssertTrue(device.shown.isEmpty)
    }

    func testAnArchivedOrDeletedAppIsCleared() async {
        let instance = signIn(one, ["app1": both, "app2": .init(grants: ["widget"], widgets: ["w": stored("w")])])
        await center.launch()
        instance.apps["app1"]?.archived = true
        await center.syncApp(one, "app1")
        XCTAssertEqual(store.widgetIDs(), [id(one, "app2", "w")])
        XCTAssertTrue(device.shown.isEmpty)
        // Deleted: the App's own read answers `not_found`.
        instance.apps["app2"] = nil
        await center.syncApp(one, "app2")
        XCTAssertEqual(store.widgetIDs(), [])
        XCTAssertEqual(store.instance(one)?.apps, [])
    }

    func testAnAnswerThatDidNotComeClearsNothing() async {
        let instance = signIn(one, ["app1": both, "app2": .init(grants: ["widget"], widgets: ["w": stored("w")])])
        await center.launch()
        instance.silent = ["app1"]
        await center.syncAll()
        XCTAssertEqual(store.widgetIDs().count, 2)
        instance.refusal = "unavailable"
        await center.syncAll()
        await center.syncApp(one, "app1")
        XCTAssertEqual(store.widgetIDs().count, 2)
        XCTAssertEqual(device.shown.count, 1)
        // A session that cannot be read now (before the first unlock).
        instance.refusal = nil
        sessions.signedIn[one] = ""
        await center.launch()
        XCTAssertEqual(store.widgetIDs().count, 2)
        XCTAssertEqual(device.shown.count, 1)
        XCTAssertEqual(sessions.refused, [])
    }

    /// What a list left out would be taken for removed.
    func testAListWithTooManyPagesIsNoAnswer() async throws {
        let transport = FakeTransport { request in
            let page = Int(body(request)["cursor"] as? String ?? "0")! + 1
            return json(200, ["widgets": [], "nextCursor": "\(page)"])
        }
        let account = PlatformGlanceAccount(origin: URL(string: one)!, token: "t", transport: transport)
        do {
            _ = try await account.widgets("app1")
            XCTFail("took a part for the whole list")
        } catch {}
    }

    /// The platform keeps every ended activity, the last started first: one
    /// that ran for hours is behind all that started after it.
    func testAnEndedActivityIsFoundFarDownTheList() async throws {
        let transport = FakeTransport { request in
            let page = Int(body(request)["cursor"] as? String ?? "0")! + 1
            let entry: [String: Any] = [
                "id": "act\(page)", "document": ["v": 1, "layouts": ["lock": ["type": "text", "text": "Done"]]],
            ]
            return json(200, ["activities": [entry], "nextCursor": "\(page)"])
        }
        let account = PlatformGlanceAccount(origin: URL(string: one)!, token: "t", transport: transport)
        let ended = try await account.endedActivities("app1", ["act1", "act3"])
        XCTAssertEqual(ended.map(\.activityId), ["act1", "act3"])
        XCTAssertEqual(transport.requests.count, 3, "no further than the last one asked for")
    }

    func testARefusedSessionIsReported() async {
        signIn(one, ["app1": both]).refusal = "unauthenticated"
        await center.launch()
        XCTAssertEqual(sessions.refused, [one])
    }

    // MARK: - Sessions

    func testASessionThatEndsTakesItsInstancesOnly() async {
        signIn(one, ["app1": both])
        signIn(two, ["app9": .init(grants: ["widget", "live-activity"], widgets: ["w": stored("w")], activities: [activity("b1", "app9")])])
        await center.launch()
        XCTAssertEqual(device.shown.count, 2)
        sessions.signedIn[one] = nil
        let reloads = device.reloads
        await center.clear(one)
        XCTAssertNil(store.instance(one))
        XCTAssertEqual(store.widgetIDs(), [id(two, "app9", "w")])
        XCTAssertEqual(device.shown.map(\.activityId), ["b1"])
        XCTAssertGreaterThan(device.reloads, reloads)
    }

    func testAReadUnderWayWritesNothingAfterTheSessionEnded() async throws {
        for held in [\FakeGlanceInstance.gate, \.describing] {
            let instance = signIn(one, ["app1": both])
            let gate = Gate()
            instance[keyPath: held] = gate
            let read = Task { await center.sync(one) }
            await gate.waiting()
            sessions.signedIn[one] = nil
            await center.clear(one)
            // Signed in again, with another session, before the answer.
            sessions.signedIn[one] = "another"
            gate.open()
            let answered = await read.value
            XCTAssertFalse(answered)
            XCTAssertNil(store.instance(one))
            XCTAssertEqual(store.widgetIDs(), [])
            XCTAssertTrue(device.shown.isEmpty)
        }
    }

    /// iOS keeps an ended activity on the Lock Screen for hours: it goes with
    /// its App's grant and with the session, not with another instance's.
    func testAnEndedActivityStillShownIsClearedToo() async {
        for clearing in ["grant", "sign-out"] {
            let instance = signIn(one, ["app1": both])
            signIn(two, ["app2": .init(grants: ["live-activity"], activities: [activity("b1", "app2")])])
            await center.launch()
            instance.apps["app1"]!.ended = instance.apps["app1"]!.activities
            instance.apps["app1"]!.activities = []
            await center.syncAll()
            XCTAssertEqual(device.lingering.map(\.activityId), ["a1"])
            await center.clear(two)
            XCTAssertEqual(device.lingering.map(\.activityId), ["a1"])
            if clearing == "grant" {
                instance.apps["app1"]!.grants = ["widget"]
                await center.sync(one)
            } else {
                await center.clear(one)
            }
            XCTAssertEqual(device.lingering, [], clearing)
            await center.clear(one)
        }
    }

    /// The extension read a newer document while the app read an older one.
    func testAnOlderReadKeepsTheNewerWidget() async throws {
        let instance = signIn(one, ["app1": both])
        await center.launch()
        let gate = Gate()
        instance.apps["app1"]!.widgets["today"] = GlanceStoredWidget(
            document: glanceDocument("6 of 8"), updatedAt: "2026-12-25T00:00:01.000Z")
        instance.listing = gate
        let read = Task { await center.sync(one) }
        await gate.waiting()
        let newer = GlanceStoredWidget(document: glanceDocument("7 of 8"), updatedAt: "2026-12-25T00:00:02.000Z")
        try store.setWidget(newer, for: id(one))
        gate.open()
        _ = await read.value
        XCTAssertEqual(store.widget(id(one)), newer)
    }

    /// The instance said it ended, but not how: it stays until it does.
    func testAnActivityWaitsForItsLastState() async {
        let instance = signIn(one, ["app1": both])
        await center.launch()
        instance.apps["app1"]!.ended = [activity("a1", "app1", "Delivered")]
        instance.apps["app1"]!.activities = []
        instance.endedFails = true
        await center.sync(one)
        XCTAssertEqual(device.shown.map(\.activityId), ["a1"])
        instance.endedFails = false
        await center.sync(one)
        XCTAssertTrue(device.shown.isEmpty)
        XCTAssertEqual(device.ended.last?.last?.document, glanceDocument("Delivered"))
    }

    func testASignOutWhileAnActivityUpdatesStartsNoOther() async {
        let instance = signIn(one, ["app1": both])
        await center.launch()
        instance.apps["app1"]!.activities = [activity("a1", "app1", "Closer"), activity("a2", "app1")]
        let gate = Gate()
        device.updating = gate
        let read = Task { await center.sync(one) }
        await gate.waiting()
        sessions.signedIn[one] = nil
        await center.clear(one)
        gate.open()
        _ = await read.value
        XCTAssertEqual(device.shown, [])
    }

    func testALaunchRemovesWhatAnInstanceNoLongerSignedInLeft() async throws {
        // An uninstall keeps Keychain items, documents without a record too.
        try store.setInstance(GlanceInstance(origin: two, token: "old", apps: [GlanceApp(id: "x", slug: "x", name: "x", liveActivities: true)]))
        try store.setWidget(stored("old"), for: id("https://three.example"))
        device.show(activity("old", "x"), systemId: "s")
        signIn(one, ["app1": both])
        await center.launch()
        XCTAssertEqual(store.instanceOrigins(), [one])
        XCTAssertEqual(store.widgetIDs(), [id(one)])
        XCTAssertEqual(device.shown.map(\.activityId), ["a1"])
    }

    // MARK: - Live Activities

    func testActivitiesFollowTheInstance() async {
        let instance = signIn(one, ["app1": both])
        await center.launch()
        instance.apps["app1"]?.activities = [activity("a1", "app1", "At the door")]
        await center.sync(one)
        XCTAssertEqual(device.shown.first?.document, glanceDocument("At the door"))
        XCTAssertEqual(device.updated.count, 1)
        await center.sync(one)
        XCTAssertEqual(device.updated.count, 1, "nothing changed")
        // Ended: with its last state, as the instance has it.
        instance.apps["app1"]?.activities = []
        instance.apps["app1"]?.ended = [activity("a1", "app1", "Delivered")]
        await center.sync(one)
        XCTAssertTrue(device.shown.isEmpty)
        XCTAssertEqual(device.ended.last?.last?.document, glanceDocument("Delivered"))
    }

    func testOneTheUserDismissedIsNotStartedAgain() async {
        signIn(one, ["app1": both])
        await center.launch()
        device.shown = []
        await center.syncAll()
        XCTAssertTrue(device.shown.isEmpty)
    }

    /// Its instance answered before it was started, so names it nowhere.
    func testAnActivityPushedDuringTheReadStays() async {
        let instance = signIn(one, ["app1": .init(grants: ["live-activity"])])
        await center.launch()
        device.show(activity("stray", "app1"), systemId: "old")
        let gate = Gate()
        instance.gate = gate
        let read = Task { await center.syncAll() }
        await gate.waiting()
        device.show(activity("a7", "app1"), systemId: "pushed")
        gate.open()
        await read.value
        XCTAssertEqual(device.shown.map(\.systemId), ["pushed"])
    }

    func testOneRefusedByTheSystemIsStartedLater() async {
        signIn(one, ["app1": both])
        device.refusesStarts = true
        await center.launch()
        device.refusesStarts = false
        await center.syncAll()
        XCTAssertEqual(device.shown.count, 1)
    }

    /// A sign-in approved in Safari reads the instance behind it, where iOS
    /// starts no activity: coming back starts it, however soon.
    func testOneRefusedBehindAnotherAppStartsOnceInFront() async {
        let instance = signIn(one, ["app1": both])
        instance.apps["app1"]!.activities = []
        let start = Date()
        await center.launch(now: start)
        instance.apps["app1"]!.activities = [activity("act1", "app1")]
        await center.foreground(now: start.addingTimeInterval(5))
        XCTAssertEqual(device.shown, [], "its Apps were just read")

        device.refusesStarts = true
        await center.sync(one)
        device.refusesStarts = false
        await center.foreground(now: start.addingTimeInterval(6))
        XCTAssertEqual(device.shown.map(\.activityId), ["act1"])

        instance.apps["app1"]!.activities.append(activity("act2", "app1"))
        await center.foreground(now: start.addingTimeInterval(7))
        XCTAssertEqual(device.shown.map(\.activityId), ["act1"], "nothing waits any more")
    }

    func testTheSameActivityStartedTwiceIsShownOnce() async {
        signIn(one, ["app1": both])
        await center.launch()
        device.show(activity("a1", "app1"), systemId: "pushed")
        await center.sync(one)
        XCTAssertEqual(device.shown.map(\.systemId), ["local-1"])
    }

    func testOneNoInstanceClaimsEndsOnlyWhenAllAnswered() async {
        signIn(one, ["app1": both])
        let other = signIn(two, [:])
        device.show(activity("stray", "gone"), systemId: "s")
        other.refusal = "unavailable"
        await center.syncAll()
        XCTAssertEqual(Set(device.shown.map(\.activityId)), ["stray", "a1"])
        other.refusal = nil
        await center.syncAll()
        XCTAssertEqual(device.shown.map(\.activityId), ["a1"])
    }

    // MARK: - Tokens

    func testTokensGoOnlyWhereTheyAreNeededAndOnce() async {
        let instance = signIn(one, ["app1": both])
        let other = signIn(two, ["app2": .init(grants: ["widget"])])
        await center.launch()
        await center.pushToStartChanged("aa")
        await center.pushToStartChanged("aa")
        await center.activityToken("local-1", "a1", appId: "app1", "bb")
        await center.activityToken("local-1", "a1", appId: "app1", "cc")
        await center.syncAll()
        XCTAssertEqual(instance.tokens, ["token start aa", "token a1 bb", "token a1 cc"])
        XCTAssertEqual(other.tokens, [])
    }

    func testARegisteredDeviceGetsItsTokensSentAgain() async {
        let instance = signIn(one, ["app1": both])
        instance.unknownDevice = true
        await center.launch()
        await center.pushToStartChanged("aa")
        instance.unknownDevice = false
        await center.deviceRegistered(one)
        XCTAssertEqual(instance.tokens, ["token start aa", "token start aa"])
        await center.syncAll()
        XCTAssertEqual(instance.tokens.count, 2)
        // Turned off and on again: a new registration, without its tokens.
        await center.deviceRegistered(one)
        XCTAssertEqual(instance.tokens.count, 3)
    }

    func testAnActivityAPushStartedIsClaimedAndItsTokenSent() async {
        let instance = signIn(one, ["app1": .init(grants: ["live-activity"])])
        await center.launch()
        instance.apps["app1"]?.activities = [activity("a7", "app1")]
        device.show(activity("a7", "app1"), systemId: "pushed")
        await center.activityToken("pushed", "a7", appId: "app1", "dd")
        XCTAssertEqual(store.instance(one)?.activities, ["a7": "app1"])
        XCTAssertEqual(device.shown.map(\.systemId), ["pushed"])
        XCTAssertEqual(instance.tokens, ["token a7 dd"])
    }

    /// A late push-to-start shows a second one of what the app had started:
    /// the platform keeps one token for both, that of the one that stays.
    /// A start push may come long after the app started the activity itself.
    func testACopyAPushStartsLateEndsAtOnce() async {
        let instance = signIn(one, ["app1": both])
        await center.launch()
        await center.activityToken("local-1", "a1", appId: "app1", "kept")
        let calls = instance.calls.count
        device.show(activity("a1", "app1"), systemId: "pushed")
        await center.activityAppeared("a1", appId: "app1")
        XCTAssertEqual(device.shown.map(\.systemId), ["local-1"])

        device.show(activity("a1", "app1"), systemId: "pushed-2")
        await center.activityToken("pushed-2", "a1", appId: "app1", "late")
        XCTAssertEqual(device.shown.map(\.systemId), ["local-1"])
        XCTAssertEqual(instance.tokens.last, "token a1 kept")
        XCTAssertEqual(instance.calls.count, calls, "no read of the instance is needed")

        // iOS says nothing of the order it lists them in.
        device.show(activity("a1", "app1"), systemId: "pushed-3", listedFirst: true)
        await center.activityToken("pushed-3", "a1", appId: "app1", "late")
        XCTAssertEqual(device.shown.map(\.systemId), ["local-1"])
        device.show(activity("a1", "app1"), systemId: "pushed-4", listedFirst: true)
        await center.sync(one)
        XCTAssertEqual(device.shown.map(\.systemId), ["local-1"])
        XCTAssertEqual(instance.tokens.last, "token a1 kept")
    }

    /// iOS may say nothing of the tokens it has since an earlier launch.
    func testTokensIOSTellsNobodyOfAreAskedFor() async {
        let instance = signIn(one, ["app1": .init(grants: ["widget"])])
        device.pushToStartToken = "aa"
        await center.launch()
        XCTAssertEqual(instance.tokens, [])
        instance.apps["app1"] = both
        device.updateTokens["local-1"] = "bb"
        await center.sync(one)
        XCTAssertEqual(instance.tokens, ["token start aa", "token a1 bb"])
        // One iOS did tell of is newer.
        await center.pushToStartChanged("cc")
        XCTAssertEqual(instance.tokens.last, "token start cc")
    }

    // MARK: - Taps

    /// Finding whose activity was tapped can wait for the instances: a
    /// session that began meanwhile is not the one the tap was made under.
    func testATapDoesNotMoveToTheNextSession() async {
        let instance = signIn(one, ["app1": .init(grants: ["live-activity"], activities: [activity("a1", "app1")])])
        await center.launch()
        try? store.setInstance(GlanceInstance(origin: one, token: sessions.signedIn[one]!))
        let gate = Gate()
        instance.gate = gate
        let tap = Task { await center.instance(for: .init(appId: "app1", actionId: "add", source: .activity("a1"))) }
        await gate.waiting()
        sessions.signedIn[one] = "next"
        // As a read under the new session keeps it.
        try? store.setInstance(GlanceInstance(origin: one, token: "next", activities: ["a1": "app1"]))
        gate.open()
        let found = await tap.value
        XCTAssertNil(found)
    }

    func testATapRunsOnlyOnTheInstanceItIsFor() async {
        signIn(one, ["app1": both])
        signIn(two, ["app1": .init(grants: ["widget", "live-activity"], widgets: ["today": stored("copy")])])
        await center.launch()
        func tap(_ source: GlanceActionSource, _ instance: String? = nil) async -> String? {
            await center.instance(
                for: GlanceActionRequest(appId: "app1", actionId: "add", source: source, instance: instance))
        }
        // A copy of an instance has its App ids: the widget says which.
        var found = await tap(.widget("today"), two)
        XCTAssertEqual(found, two)
        found = await tap(.widget("today"))
        XCTAssertNil(found)
        found = await tap(.activity("a1"))
        XCTAssertEqual(found, one)
        found = await tap(.activity("unknown"))
        XCTAssertNil(found)
        sessions.instances[two]?.apps["app1"]?.activities = [activity("a1", "app1")]
        await center.sync(two)
        found = await tap(.activity("a1"))
        XCTAssertNil(found, "two instances list it: neither is guessed")
        sessions.signedIn[two] = nil
        found = await tap(.widget("today"), two)
        XCTAssertNil(found, "signed out")
    }

    func testAnAppsCallReadsItAgainOnceItSettled() async throws {
        let instance = signIn(one, ["app1": both, "app2": .init(grants: ["widget"])])
        await center.launch()
        instance.apps["app1"]?.widgets["today"] = stored("6 of 8")
        center.appActed(one, "app1")
        center.appActed(one, "app1")
        let deadline = Date().addingTimeInterval(5)
        while store.widget(id(one)) != stored("6 of 8"), Date() < deadline { try await Task.sleep(nanoseconds: 5_000_000) }
        XCTAssertEqual(store.widget(id(one)), stored("6 of 8"))
        XCTAssertEqual(instance.calls.filter { $0 == "describe app1" }.count, 2)
        XCTAssertEqual(instance.calls.filter { $0 == "describe app2" }.count, 1)
    }

    // MARK: - A build or device without it

    func testABuildThatSharesNothingOffersAndDoesNothing() async {
        let instance = signIn(one, ["app1": both])
        store.usable = false
        await center.launch()
        await center.pushToStartChanged("aa")
        await center.deviceRegistered(one)
        XCTAssertEqual(center.offered, [])
        XCTAssertEqual(instance.calls, [])
        XCTAssertTrue(device.shown.isEmpty)
        let found = await center.instance(
            for: GlanceActionRequest(appId: "app1", actionId: "add", source: .widget("today"), instance: one))
        XCTAssertNil(found)
    }

    func testTheOfferFollowsTheDevice() async {
        let instance = signIn(one, ["app1": both])
        device.available = ["widget"]
        XCTAssertEqual(center.offered, ["widget"])
        await center.launch()
        await center.pushToStartChanged("aa")
        XCTAssertTrue(device.shown.isEmpty)
        XCTAssertEqual(instance.tokens, [])
        XCTAssertEqual(store.widgetIDs(), [id(one)])
    }
}
