import Foundation
@testable import HatchAppCore
import XCTest

@testable import HatchShellCore

/// What the player asks of the app, answered by a test.
@MainActor
final class FakeMediaApps: MediaApps {
    var accounts: [String: MediaAccount] = [:]
    var grants: [String: MediaGrant] = [:]
    /// Holds each grant's answer until it is opened.
    var gate: Gate?
    var asked: [String] = []
    var refused: [String] = []
    var loads = false

    func mediaAccount(_ origin: String) -> MediaAccount? { accounts[origin] }
    func mediaGrant(_ origin: String, appId: String) async -> MediaGrant {
        asked.append(appId)
        let (gate, grant) = (gate, grants[appId] ?? .held)
        try? await gate?.wait()
        return grant
    }
    func mediaRefused(_ origin: String, token: String) { refused.append("\(origin) \(token)") }
    func mediaLoads(_ loads: Bool) { self.loads = loads }
}

@MainActor
final class FakeMediaControls: MediaControls {
    var command: (MediaCommand) -> Void = { _ in }
    var shown: MediaShown?
    func show(_ shown: MediaShown?) { self.shown = shown }
}

@MainActor
final class MediaCenterTests: XCTestCase {
    private final class Device: MediaDevice {
        var report: (MediaReport) -> Void = { _ in }
        var calls: [String] = []
        var loaded: MediaLoad?
        var position: (seconds: Double, duration: Double?)?
        func load(_ load: MediaLoad) {
            loaded = load
            calls.append("load \(load.request.url.lastPathComponent) \(load.seconds) \(load.plays)")
        }
        func play() { calls.append("play") }
        func pause() { calls.append("pause") }
        func seek(to seconds: Double) {
            position = (seconds, position?.duration)
            calls.append("seek \(seconds)")
        }
        func setRate(_ rate: Double) { calls.append("rate \(rate)") }
        func unload() {
            loaded = nil
            position = nil
        }
        func stop() {
            unload()
            calls.append("stop")
        }
    }

    private final class Picture: MediaPicture {
        var shows = false
        func show(_ shows: Bool) { self.shows = shows }
    }

    private final class Heard {
        var states: [[String: Any]?] = []
        var last: [String: Any]? { states.last ?? nil }
        var statuses: [String?] { states.map { $0?["status"] as? String } }
    }

    private let one = "https://hatch.example", two = "https://other.example"
    private var root: URL!
    private var apps: FakeMediaApps!
    private var device: Device!
    private var controls: FakeMediaControls!
    private var transport: FakeTransport!
    private var center: MediaCenter!
    private var clock = 1_800_000_000_000
    /// Each lets one second of the player's clock pass.
    private var seconds: [CheckedContinuation<Void, Never>] = []

    override func setUp() async throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        apps = FakeMediaApps()
        device = Device()
        controls = FakeMediaControls()
        transport = FakeTransport { _ in nil }
        signIn(one, "ada")
        signIn(two, "ada")
        center = MediaCenter(
            apps: apps, device: device, controls: controls, transport: transport, now: { [unowned self] in self.clock },
            sleep: { [weak self] _ in
                await withCheckedContinuation { next in Task { @MainActor in self?.seconds.append(next) } }
                try Task.checkCancellation()
            })
    }

    override func tearDown() async throws {
        for second in seconds { second.resume() }
        seconds = []
        try? FileManager.default.removeItem(at: root)
    }

    private func directory(_ origin: String, _ account: String) -> URL {
        root.appendingPathComponent("\(URL(string: origin)!.host!)/\(account)", isDirectory: true)
    }
    private func signIn(_ origin: String, _ account: String) {
        apps.accounts[origin] = MediaAccount(token: "\(account)@\(origin)", directory: directory(origin, account))
    }

    private func engine(
        _ appId: String = "podcasts", on origin: String? = nil, surface: MediaCalls.Surface = .app(inFront: { true })
    ) -> (calls: MediaCalls, heard: Heard) {
        let origin = origin ?? one
        let heard = Heard()
        let calls = MediaCalls(
            center: center, origin: origin, token: apps.accounts[origin]!.token, appId: appId, surface: surface,
            send: { heard.states.append($0["state"] as? [String: Any]) })
        return (calls, heard)
    }

    private func call(_ calls: MediaCalls, _ method: String, _ args: [String: Any] = [:]) async -> [String: Any] {
        await calls.call(
            method, args, scope: AppScope(appId: "podcasts", deploymentId: "d", rpcMethods: [:], hasData: false)!)
    }

    private static let items: [[String: Any]] = [
        ["id": "41", "path": "/41.m4a", "title": "Episode 41", "artwork": "/41.jpg", "seconds": 1800],
        ["id": "42", "path": "/42.mp4", "title": "Episode 42", "kind": "video"],
    ]

    @discardableResult
    private func play(_ calls: MediaCalls, _ args: [String: Any] = [:]) async -> [String: Any] {
        let answer = await call(calls, "play", ["items": Self.items].merging(args) { $1 })
        if answer["ok"] as? Bool == true, apps.gate == nil { await waitUntil { self.device.loaded != nil } }
        return answer
    }

    private func waitUntil(_ condition: () -> Bool, line: UInt = #line) async {
        for _ in 0..<10_000 where !condition() { await Task.yield() }
        XCTAssertTrue(condition(), line: line)
    }

    private func passSecond() async {
        await waitUntil { !self.seconds.isEmpty }
        seconds.removeFirst().resume()
    }

    private func last(_ calls: MediaCalls) async -> [String: Any]? {
        await call(calls, "status")["last"] as? [String: Any]
    }

    private func kept(_ origin: String, _ account: String, _ appId: String) -> Bool {
        let file = directory(origin, account).appendingPathComponent("media.json")
        guard let data = try? Data(contentsOf: file) else { return false }
        return (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?[appId] != nil
    }

    // MARK: - Playing

    func testAQueuePlaysThroughAndItsAppAndTheSystemsControlsHearOfIt() async {
        let (app, heard) = engine()
        let answer = await play(app, ["start": ["seconds": 30], "rate": 1.5])
        XCTAssertEqual((answer["state"] as? [String: Any])?["status"] as? String, "loading")
        XCTAssertEqual(device.calls, ["load 41.m4a 30.0 true"])
        XCTAssertEqual(device.loaded?.request.url.absoluteString, "\(one)/api/app/podcasts/hook/41.m4a")
        XCTAssertEqual(device.loaded?.token, "ada@\(one)")
        XCTAssertTrue(apps.loads)

        device.position = (30, 1799.5)
        device.report(.moves(true))
        XCTAssertFalse(apps.loads)
        XCTAssertEqual(heard.last?["status"] as? String, "playing")
        XCTAssertEqual(heard.last?["duration"] as? Double, 1799.5)
        XCTAssertEqual(
            controls.shown,
            MediaShown(
                title: "Episode 41", artist: nil, album: nil, artwork: nil, video: false, plays: true, seconds: 30,
                duration: 1799.5, rate: 1.5, queue: true, hasNext: true))

        // The next item, once the App may still play.
        device.report(.ended)
        await waitUntil { self.device.loaded != nil }
        XCTAssertEqual(apps.asked, ["podcasts", "podcasts"])
        XCTAssertEqual(device.calls.last, "load 42.mp4 0.0 true")
        device.position = (0, 60)
        device.report(.moves(true))
        device.position = (60, 60)
        device.report(.ended)
        XCTAssertEqual(heard.last?["status"] as? String, "ended")
        XCTAssertEqual(controls.shown?.plays, false)
    }

    func testWhatIsAskedWhileTheGrantIsConfirmedIsWhatItLoadsWith() async throws {
        apps.gate = Gate()
        let (app, _) = engine()
        await play(app)
        _ = await call(app, "seek", ["seconds": 90])
        _ = await call(app, "setRate", ["rate": 2])
        _ = await call(app, "pause")
        XCTAssertEqual(device.calls, [])
        apps.gate?.open()
        await waitUntil { self.device.loaded != nil }
        XCTAssertEqual(device.calls, ["load 41.m4a 90.0 false"])
        XCTAssertEqual(device.loaded?.rate, 2)
    }

    func testMovesThroughTheQueueShareOneQuestionForTheGrant() async throws {
        let gate = Gate()
        apps.gate = gate
        let (app, _) = engine()
        await play(app)
        for _ in 0..<50 {
            _ = await call(app, "next")
            _ = await call(app, "previous")
        }
        _ = await call(app, "next")
        await waitUntil { !self.apps.asked.isEmpty }
        XCTAssertEqual(apps.asked, ["podcasts"])
        XCTAssertEqual(transport.requests.count, 0, "no artwork before the answer")
        // Another App's answer is its own.
        let (other, _) = engine("radio")
        await play(other)
        await waitUntil { self.apps.asked.count == 2 }
        XCTAssertEqual(apps.asked, ["podcasts", "radio"])
        gate.open()
        await waitUntil { self.device.loaded != nil }
        XCTAssertEqual(device.calls, ["stop", "load 41.m4a 0.0 true"])
        // The next item is asked for again.
        _ = await call(other, "next")
        await waitUntil { self.device.calls.count == 3 }
        XCTAssertEqual(apps.asked, ["podcasts", "radio", "radio"])
    }

    /// What an ended session was told says nothing of the next one.
    func testTheAnswerToAnEndedSessionIsNotTheNextOnes() async {
        let late = Gate()
        apps.gate = late
        apps.grants["podcasts"] = .gone
        await play(engine().calls)
        await waitUntil { self.apps.asked.count == 1 }
        center.ended(one, accounts: [directory(one, "ada")])
        apps.accounts[one] = MediaAccount(token: "new", directory: directory(one, "ada"))
        apps.gate = nil
        apps.grants["podcasts"] = .held
        let (app, _) = engine()
        await play(app)
        XCTAssertEqual(device.loaded?.token, "new")
        late.open()
        for _ in 0..<100 { await Task.yield() }
        let status = await call(app, "status")
        XCTAssertNotNil(status["playback"] as? [String: Any])
    }

    func testTheAppHearsEachSecondOnScreenOnlyAndWhereItIsIsSaved() async {
        let (app, heard) = engine()
        await play(app)
        device.position = (0, 1800)
        device.report(.moves(true))
        let changes = heard.states.count
        device.position = (1, 1800)
        await passSecond()
        await waitUntil { !self.seconds.isEmpty }
        XCTAssertEqual(heard.states.count, changes, "off screen it hears of changes only")
        app.onScreen = { true }
        for second in 2...10 {
            device.position = (Double(second), 1800)
            await passSecond()
        }
        await waitUntil { heard.states.count == changes + 9 }
        XCTAssertEqual(heard.last?["seconds"] as? Double, 10)
        // As if the app had ended there without a word.
        let after = MediaCenter(apps: apps, device: Device(), controls: FakeMediaControls(), transport: transport)
        let again = MediaCalls(
            center: after, origin: one, token: "ada@\(one)", appId: "podcasts", surface: .app(inFront: { true }),
            send: { _ in })
        let last = await last(again)
        XCTAssertEqual(last?["itemId"] as? String, "41")
        XCTAssertEqual(last?["seconds"] as? Double, 10)
    }

    func testOnlyTheAppInFrontStartsToPlay() async {
        for surface in [MediaCalls.Surface.app(inFront: { false }), .widget, .headless] {
            let answer = await call(engine(surface: surface).calls, "play", ["items": Self.items])
            XCTAssertEqual(answer["code"] as? String, "not_in_front")
        }
        let (app, _) = engine()
        await play(app)
        let widget = engine(surface: .widget).calls
        let headless = engine(surface: .headless).calls
        let paused = await call(widget, "pause")
        XCTAssertEqual((paused["state"] as? [String: Any])?["status"] as? String, "paused")
        for (calls, method) in [(widget, "next"), (widget, "stop"), (headless, "resume"), (headless, "stop")] {
            let answer = await call(calls, method)
            XCTAssertEqual(answer["code"] as? String, "not_in_front", method)
        }
        let status = await call(headless, "status")
        XCTAssertEqual((status["playback"] as? [String: Any])?["status"] as? String, "paused")
    }

    func testAnAppMayStartToPlay30TimesAMinute() async {
        let (app, _) = engine()
        for _ in 0..<30 { await play(app) }
        let refused = await play(app)
        XCTAssertEqual(refused["code"] as? String, "too_many")
        clock += 60_000
        let later = await play(app)
        XCTAssertEqual(later["ok"] as? Bool, true)
    }

    func testAnAppHearsAndMovesNothingOfWhatAnotherPlays() async {
        let (app, _) = engine()
        await play(app)
        let (notes, heard) = engine("notes")
        let status = await call(notes, "status")
        XCTAssertTrue(status["playback"] is NSNull)
        let paused = await call(notes, "pause")
        XCTAssertTrue(paused["state"] is NSNull)
        device.report(.moves(true))
        XCTAssertEqual(heard.states.count, 0)
        XCTAssertFalse(device.calls.contains("pause"))
    }

    func testACallPausesAndTheSystemSaysWhetherItGoesOn() async {
        let (app, heard) = engine()
        await play(app)
        device.report(.moves(true))
        device.report(.interrupted)
        XCTAssertEqual(heard.last?["status"] as? String, "paused")
        device.report(.interruptionEnded(resumes: true))
        XCTAssertEqual(device.calls.last, "play")
        // The player may stop before the system says why.
        device.report(.moves(true))
        device.report(.paused)
        device.report(.interrupted)
        device.report(.interruptionEnded(resumes: true))
        XCTAssertEqual(heard.last?["status"] as? String, "loading")
        // It may go on by itself, which is no order to play.
        device.report(.moves(true))
        device.report(.paused)
        let orders = device.calls.count
        device.report(.resumed)
        device.report(.moves(true))
        XCTAssertEqual(heard.last?["status"] as? String, "playing")
        XCTAssertEqual(device.calls.count, orders)
        // Headphones unplugged, and a call later: it stays paused.
        device.report(.moves(true))
        device.report(.paused)
        clock += 5000
        device.report(.interrupted)
        device.report(.interruptionEnded(resumes: true))
        XCTAssertEqual(heard.last?["status"] as? String, "paused")
        // The user paused it: a call that ends does not start it.
        controls.command(.play)
        device.report(.moves(true))
        controls.command(.pause)
        device.report(.interrupted)
        device.report(.interruptionEnded(resumes: true))
        XCTAssertEqual(heard.last?["status"] as? String, "paused")
    }

    /// A call holds the sound of the device, whether it has an item or not.
    func testACallThatBeginsBeforeTheItemIsLoaded() async {
        let late = Gate()
        apps.gate = late
        let (app, heard) = engine()
        await play(app)
        device.report(.interrupted)
        XCTAssertEqual(heard.last?["status"] as? String, "paused")
        late.open()
        await waitUntil { self.device.loaded != nil }
        XCTAssertEqual(device.loaded?.plays, false)
        device.report(.interruptionEnded(resumes: true))
        XCTAssertEqual(device.calls.last, "play")
    }

    func testTheSystemsControls() async {
        let (app, heard) = engine()
        await play(app, ["start": ["seconds": 100]])
        device.position = (100, 1800)
        device.report(.moves(true))
        controls.command(.skip(15))
        controls.command(.skip(-30))
        controls.command(.seek(5000))
        XCTAssertEqual(device.calls.suffix(3), ["seek 115.0", "seek 85.0", "seek 1800.0"])
        controls.command(.toggle)
        XCTAssertEqual(heard.last?["status"] as? String, "paused")
        controls.command(.toggle)
        XCTAssertEqual(device.calls.last, "play")
        controls.command(.next)
        await waitUntil { self.device.loaded != nil }
        XCTAssertEqual(heard.last?["itemId"] as? String, "42")
    }

    func testThePictureShowsForItsOwnAppsVideoOnly() async {
        let (app, _) = engine()
        let (notes, _) = engine("notes")
        let (mine, other) = (Picture(), Picture())
        app.add(mine)
        notes.add(other)
        await play(app)
        XCTAssertFalse(mine.shows, "sound has no picture")
        _ = await call(app, "next")
        XCTAssertTrue(mine.shows)
        XCTAssertFalse(other.shows)
        _ = await call(app, "stop")
        XCTAssertFalse(mine.shows)
    }

    // MARK: - Artwork

    func testArtworkGetsTheTokenWhereItMayGoOnly() async {
        let picture = Data([1, 2, 3])
        transport.answer = { request in
            switch request.url.absoluteString {
            case "https://hatch.example/api/app/podcasts/hook/41.jpg":
                return HTTPResponse(status: 302, headers: ["location": "/api/rpc/x"])
            case "https://hatch.example/api/rpc/x":
                return HTTPResponse(status: 302, headers: ["location": "/api/app/podcasts/hook/b.jpg"])
            default: return HTTPResponse(status: 200, body: picture)
            }
        }
        let (app, _) = engine()
        await play(app)
        await waitUntil { self.controls.shown?.artwork == picture }
        XCTAssertEqual(
            transport.requests.map { $0.headers["authorization"] }, ["Bearer ada@\(one)", nil, nil])
        XCTAssertEqual(transport.requests.map(\.maxBody), Array(repeating: 2 * 1024 * 1024, count: 3))
    }

    // MARK: - What ends it

    /// One that played natively may run as a web App after a rollback, and its
    /// sound goes on.
    func testClosingAnAppThatRunsWithoutAnEngineEndsItsSound() async {
        let (app, _) = engine()
        await play(app)
        app.end()
        center.closes(one, token: "ada@\(one)", appId: "radio")()
        center.closes(two, token: "ada@\(two)", appId: "podcasts")()
        center.closes(one, token: "of an ended session", appId: "podcasts")()
        XCTAssertNotNil(controls.shown, "none of them is the one that plays")
        center.closes(one, token: "ada@\(one)", appId: "podcasts")()
        XCTAssertNil(controls.shown)
        XCTAssertEqual(device.calls.last, "stop")
    }

    /// `ends` of the shared cases, but for what a file is answered with
    /// (`AVMediaDeviceTests`).
    func testWhatEndsAQueue() async throws {
        let fixture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../clients/phone-core/fixtures/media/player.json")
        let cases = try XCTUnwrap(
            (JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])?["ends"]
                as? [[String: Any]])
        var ran = 0
        for one in cases {
            let name = one["name"] as! String
            let event = one["event"] as! [String: Any]
            let expected = one["expected"] as! [String: Any]
            guard let origin = event["instance"] as? String else { continue }
            ran += 1
            try await tearDown()
            try await setUp()
            let account = event["account"] as! String
            let appId = event["app"] as? String ?? ""
            let (app, heard) = engine()
            await play(app, ["start": ["seconds": 30]])
            device.position = (31, 1800)
            device.report(.moves(true))
            let before = heard.states.count
            switch event["kind"] as! String {
            case "offScreen": app.onScreen = { false }
            case "engineEnded": app.end()
            case "appClosed": engine(appId, on: origin).calls.userCloses()
            case "played": await play(engine(appId, on: origin).calls)
            case "signedOut", "sessionEnded":
                center.ended(origin, accounts: [directory(origin, account)])
            case "notAllowed", "grantUnknown":
                apps.grants[appId] = event["kind"] as! String == "notAllowed" ? .gone : .unknown
                device.report(.ended)
                await waitUntil { self.apps.asked.count == 2 }
                for _ in 0..<100 { await Task.yield() }
            case "deployed": break
            default: XCTFail("\(name): an unknown event")
            }
            let stops = expected["playback"] as? String == "stops"
            XCTAssertEqual(kept(self.one, "ada", "podcasts"), expected["last"] as? String == "kept", name)
            if stops {
                XCTAssertEqual(heard.states.last.map { $0 == nil }, true, name)
                let told = heard.states.dropFirst(before).dropLast().compactMap { $0?["error"] as? String }
                XCTAssertEqual(told, [expected["error"] as? String].compactMap { $0 }, name)
                XCTAssertTrue(device.calls.contains("stop"), name)
            } else {
                XCTAssertFalse(device.calls.contains("stop"), name)
                XCTAssertNotNil(controls.shown, name)
            }
        }
        XCTAssertGreaterThan(ran, 10)
    }

    func testALastPlaceIsKeptUntilTheAppPlaysAgain() async {
        let (app, _) = engine()
        await play(app)
        device.position = (77, 1800)
        _ = await call(app, "stop")
        let stopped = await last(app)
        XCTAssertEqual(stopped?["seconds"] as? Double, 77)
        XCTAssertEqual(stopped?["at"] as? Int, clock)
        await play(app)
        let playing = await last(app)
        XCTAssertNil(playing)
    }

    func testWhatAnInstanceSaysOfTheGrant() async {
        func app(_ grants: [String], archived: Bool = false) -> AppDescription {
            var app = AppDescription(
                appId: "a1", slug: "a", name: "A", runtime: "native", packageBuild: 1, deploymentId: "d", rpcMethods: [:],
                hasData: false)
            app.archived = archived
            app.nativeGrants = NativeGrants.parse(grants.map { ["capability": $0, "params": [String: Any]()] })
            return app
        }
        func refusal(_ code: String, _ publicCode: String? = nil, fromPlatform: Bool = true) -> PlatformError {
            PlatformError(code: code, publicCode: publicCode, message: "", fromPlatform: fromPlatform)
        }
        let answers: [(Result<AppDescription, Error>, MediaGrant)] = [
            (.success(app(["media"])), .held),
            (.success(app(["widget"])), .gone),
            (.success(app(["media"], archived: true)), .gone),
            (.failure(refusal("not_found")), .gone),
            (.failure(refusal("failed_precondition", "APP_ARCHIVED")), .gone),
            (.failure(refusal("not_found", fromPlatform: false)), .unknown),
            (.failure(refusal("unauthenticated")), .unknown),
            (.failure(URLError(.notConnectedToInternet)), .unknown),
        ]
        var refused = 0
        for (answer, expected) in answers {
            let grant = await MediaGrant.ask(within: 5, refused: { refused += 1 }) { try answer.get() }
            XCTAssertEqual(grant, expected, "\(answer)")
        }
        XCTAssertEqual(refused, 1)
    }

    func testAnEngineOfAnEndedSessionMovesNothing() async {
        let (app, _) = engine()
        apps.accounts[one] = MediaAccount(token: "new", directory: directory(one, "ada"))
        let answer = await call(app, "play", ["items": Self.items])
        XCTAssertEqual(answer["code"] as? String, "unauthenticated")
    }
}
