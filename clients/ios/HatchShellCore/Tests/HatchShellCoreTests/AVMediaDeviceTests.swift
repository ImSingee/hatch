import AVFoundation
import CoreAudio
import Foundation
import HatchAppCore
import XCTest

@testable import HatchShellCore

/// The player on a real `AVPlayer`, muted, against a server that wants the
/// session's token.
@MainActor
final class AVMediaDeviceTests: XCTestCase {
    private static let token = "Bearer secret"
    private static let hook = "/api/app/podcasts/hook"

    private var server: MediaServer!
    private var origin = ""
    private var root: URL!
    private var apps: FakeMediaApps!
    private var controls: FakeMediaControls!
    private var device: AVMediaDevice!
    private var center: MediaCenter!
    private var app: MediaCalls!
    private var states: [[String: Any]] = []

    override func setUp() async throws {
        try XCTSkipUnless(Self.hasOutput, "this Mac has no sound output, so nothing plays")
        server = try MediaServer()
        origin = "http://127.0.0.1:\(await server.start())"
        root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        apps = FakeMediaApps()
        apps.accounts[origin] = MediaAccount(token: "secret", directory: root)
        controls = FakeMediaControls()
        device = AVMediaDevice(retryAfter: 0.05, stillness: 1)
        device.player.isMuted = true
        center = MediaCenter(apps: apps, device: device, controls: controls, transport: URLSessionTransport())
        states = []
        app = MediaCalls(
            center: center, origin: origin, token: "secret", appId: "podcasts", surface: .app(inFront: { true }),
            send: { [unowned self] in
                if let state = $0["state"] as? [String: Any] { self.states.append(state) }
            })
    }

    override func tearDown() async throws {
        device?.stop()
        server?.stop()
        if let root { try? FileManager.default.removeItem(at: root) }
    }

    private static let hasOutput: Bool = {
        var address = AudioObjectPropertyAddress(
            mSelector: kAudioHardwarePropertyDefaultOutputDevice, mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain)
        var device = AudioDeviceID(kAudioObjectUnknown)
        var size = UInt32(MemoryLayout<AudioDeviceID>.size)
        let status = AudioObjectGetPropertyData(
            AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &device)
        return status == noErr && device != kAudioObjectUnknown
    }()

    @discardableResult
    private func call(_ method: String, _ args: [String: Any] = [:]) async -> [String: Any] {
        await app.call(
            method, args, scope: AppScope(appId: "podcasts", deploymentId: "d", rpcMethods: [:], hasData: false)!)
    }

    private func play(_ paths: String..., from seconds: Double = 0) async {
        let items = paths.map { ["id": $0, "path": $0, "title": $0] }
        await call("play", ["items": items, "start": ["seconds": seconds], "rate": 2])
    }

    private func state() async -> [String: Any] {
        await call("status")["playback"] as? [String: Any] ?? [:]
    }

    private func waitFor(
        _ status: String, item: String? = nil, within seconds: Double = 10, line: UInt = #line,
        _ also: ([String: Any]) -> Bool = { _ in true }
    ) async {
        let end = Date().addingTimeInterval(seconds)
        var now: [String: Any] = [:]
        while Date() < end {
            now = await state()
            if now["status"] as? String == status, item == nil || now["itemId"] as? String == item, also(now) { return }
            try? await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTFail("still \(now), not \(status)", line: line)
    }

    /// Serves `file` with the token only, at `pace`.
    private func serve(_ file: Data, pace: Int? = nil) {
        server.answer = { request in
            guard request.token == Self.token else { return .init(status: 401) }
            var answer = MediaServer.ranged(file, request)
            answer.pace = pace
            return answer
        }
    }

    func testAFilePlaysToItsEndAndTheNextFollows() async {
        serve(MediaServer.silence(seconds: 1.5))
        await play("/a.wav", "/b.wav")
        await waitFor("playing", item: "/a.wav")
        await waitFor("playing", item: "/b.wav")
        await waitFor("ended") { abs(($0["seconds"] as? Double ?? 0) - 1.5) < 0.1 }
        XCTAssertTrue(server.requests.allSatisfy { $0.token == Self.token })
        XCTAssertEqual(states.compactMap { $0["error"] as? String }, [])
    }

    func testItPlaysWhileItStillLoadsAndASeekAsksForThatPlaceOnly() async {
        // 600 s take two minutes to load at five times the sound's own rate,
        // and a busy machine does not get to their end.
        serve(MediaServer.silence(seconds: 600), pace: 80_000)
        await play("/a.wav", from: 40)
        await waitFor("playing") { ($0["seconds"] as? Double ?? 0) >= 40 }
        await call("seek", ["seconds": 80])
        await waitFor("playing") { ($0["seconds"] as? Double ?? 0) > 80 }
        let starts = server.requests.compactMap { $0.headers["range"] }.compactMap {
            Int($0.dropFirst("bytes=".count).split(separator: "-")[0])
        }
        XCTAssertTrue(starts.contains { $0 >= 79 * 16000 }, "\(starts)")
    }

    func testAPauseHoldsAndRateAndPlaceAreKept() async {
        serve(MediaServer.silence(seconds: 600))
        await play("/a.wav")
        await waitFor("playing") { ($0["seconds"] as? Double ?? 0) > 0.2 }
        await call("pause")
        // A busy machine stops some seconds later, and then stands still.
        var last = -1.0
        for _ in 0..<100 {
            let now = await state()["seconds"] as? Double ?? 0
            if now == last { break }
            last = now
            try? await Task.sleep(nanoseconds: 200_000_000)
        }
        let still = await state()
        XCTAssertEqual(still["status"] as? String, "paused")
        XCTAssertEqual(still["seconds"] as? Double, last, "still plays")
        await call("setRate", ["rate": 0.5])
        XCTAssertEqual(device.player.rate, 0, "a rate does not end a pause")
        await call("resume")
        await waitFor("playing")
        XCTAssertEqual(device.player.rate, 0.5)
    }

    /// Told to go on right after a pause, `AVPlayer` says once more that it is
    /// paused.
    func testAPauseAndAResumeAtOnceGoOnPlaying() async {
        serve(MediaServer.silence(seconds: 60))
        await play("/a.wav")
        await waitFor("playing") { ($0["seconds"] as? Double ?? 0) > 0.2 }
        for _ in 0..<5 {
            device.pause()
            device.play()
            try? await Task.sleep(nanoseconds: 100_000_000)
        }
        await waitFor("playing")
        XCTAssertFalse(states.contains { $0["status"] as? String == "paused" })
    }

    /// The system may go on by itself with what it paused.
    func testAPauseByTheSystemThatItEnds() async {
        serve(MediaServer.silence(seconds: 60))
        await play("/a.wav")
        await waitFor("playing") { ($0["seconds"] as? Double ?? 0) > 0.2 }
        device.player.pause()
        await waitFor("paused")
        device.player.rate = 0.5
        await waitFor("playing")
        await call("pause")
        await waitFor("paused")
        XCTAssertEqual(device.player.rate, 0)
    }

    func testAServerWithoutRanges() async {
        let file = MediaServer.silence(seconds: 5)
        server.answer = { _ in .init(headers: ["content-type": "application/octet-stream"], body: file) }
        await play("/a.wav", from: 2)
        await waitFor("playing") { ($0["seconds"] as? Double ?? 0) >= 2 }
    }

    func testALostConnectionGoesOnFromTheLastByte() async {
        let file = MediaServer.silence(seconds: 4)
        let lost = Flag()
        server.answer = { request in
            var answer = MediaServer.ranged(file, request)
            if answer.body.count > 40_000, lost.set() { answer.dropsAfter = 30_000 }
            return answer
        }
        await play("/a.wav")
        await waitFor("ended")
        let ranges = server.requests.compactMap { $0.headers["range"] }
        XCTAssertTrue(ranges.contains { $0.hasPrefix("bytes=30000-") }, "\(ranges)")
    }

    /// The system may not tell that a server reset the connection right after
    /// it sent bytes: the answer only stands still.
    func testAnAnswerThatStandsStillIsAskedForAnew() async {
        let file = MediaServer.silence(seconds: 120)
        server.answer = { request in
            var answer = MediaServer.ranged(file, request)
            // Less than two seconds of it.
            if answer.body.count > 30_000 { answer.standsAfter = 30_000 }
            return answer
        }
        await play("/a.wav")
        await waitFor("playing") { ($0["seconds"] as? Double ?? 0) > 6 }
    }

    /// A server may answer less than the range it was asked for, and say how
    /// long the file is only once.
    func testAServerThatSendsRangesInPartsIsAskedForTheRest() async {
        let file = MediaServer.silence(seconds: 4)
        for saysOnce in [false, true] {
            server.answer = { request in
                let start = Int(request.headers["range"]!.dropFirst("bytes=".count).split(separator: "-")[0])!
                guard start < file.count else { return .init(status: 416) }
                var answer = MediaServer.ranged(file, request)
                answer.body = Data(answer.body.prefix(20_000))
                let isFirst = request.headers["range"] == "bytes=0-1"
                let length = isFirst || !saysOnce ? "\(file.count)" : "*"
                answer.headers["content-range"] = "bytes \(start)-\(start + answer.body.count - 1)/\(length)"
                return answer
            }
            let before = server.requests.count
            await play("/a.wav")
            await waitFor("ended") { abs(($0["seconds"] as? Double ?? 0) - 4) < 0.1 }
            let ranges = server.requests.dropFirst(before).compactMap { $0.headers["range"] }
            XCTAssertTrue(ranges.contains { $0.hasPrefix("bytes=20000-") }, "\(saysOnce): \(ranges)")
        }
        XCTAssertEqual(states.compactMap { $0["error"] as? String }, [])
    }

    /// Bytes of two files make no sound: the rest is asked for with the
    /// first one's version, and the item fails when it is another file.
    func testAFileThatChangesWhileItLoadsFails() async {
        let (old, new) = (MediaServer.silence(seconds: 4), MediaServer.silence(seconds: 5))
        for (name, honoursIfRange, headers, next) in [
            ("a server that checks", true, { ["etag": $0 ? "\"b\"" : "\"a\""] }, old),
            ("another ETag", false, { ["etag": $0 ? "\"b\"" : "\"a\""] }, old),
            ("another date", false, { ["etag": "W/\"a\"", "last-modified": $0 ? "today" : "yesterday"] }, old),
            ("another length", false, { _ in [:] }, new),
        ] as [(String, Bool, (Bool) -> [String: String], Data)] {
            let changed = Flag()
            server.answer = { request in
                let isNew = changed.isSet
                var answer =
                    isNew && honoursIfRange && request.headers["if-range"] != nil
                    ? .init(headers: ["content-type": "audio/wav"], body: next)
                    : MediaServer.ranged(isNew ? next : old, request)
                answer.headers.merge(headers(isNew)) { $1 }
                if answer.body.count > 40_000, changed.set() { answer.dropsAfter = 30_000 }
                return answer
            }
            let before = server.requests.count
            await play("/a.wav")
            await waitFor("failed") { $0["error"] as? String == "failed" }
            let place = await state()["seconds"] as? Double ?? 0
            XCTAssertLessThan(place, 2, name)
            let asked = server.requests.dropFirst(before).compactMap { $0.headers["if-range"] }
            XCTAssertEqual(
                Set(asked), Set([headers(false)["last-modified"] ?? headers(false)["etag"]].compactMap { $0 }), name)
            // Tried again it is the new file.
            await call("resume")
            await waitFor("ended")
        }
    }

    /// An `AVPlayer` that lost the system's media services is of no use.
    func testAnotherPlayerGoesOnWhereABrokenOneStopped() async {
        serve(MediaServer.silence(seconds: 60))
        await play("/a.wav")
        await waitFor("playing") { ($0["seconds"] as? Double ?? 0) > 0.5 }
        let broken = device.player
        device.replacePlayer()
        await waitFor("failed") { $0["error"] as? String == "failed" && ($0["seconds"] as? Double ?? 0) > 0.5 }
        XCTAssertFalse(device.player === broken)
        XCTAssertNil(broken.currentItem)
        device.player.isMuted = true
        await call("resume")
        await waitFor("playing") { ($0["seconds"] as? Double ?? 0) > 0.6 }
    }

    func testAnItemThatWaitsAtASavedPlaceTellsHowLongItIs() async {
        serve(MediaServer.silence(seconds: 10))
        await play("/a.wav", from: 4)
        await call("pause")
        let end = Date().addingTimeInterval(10)
        while Date() < end, !(states.last?["duration"] is Double) { try? await Task.sleep(nanoseconds: 10_000_000) }
        XCTAssertEqual(states.last?["duration"] as? Double ?? 0, 10, accuracy: 0.1)
        XCTAssertEqual(states.last?["seconds"] as? Double ?? 0, 4, accuracy: 0.1)
    }

    /// The system may pause it in its last moment, which is not its end.
    func testAPauseByTheSystemJustBeforeTheEnd() async {
        serve(MediaServer.silence(seconds: 3))
        await play("/a.wav")
        await call("setRate", ["rate": 0.5])
        await waitFor("playing") { ($0["seconds"] as? Double ?? 0) > 2.6 }
        device.player.pause()
        await waitFor("paused")
        await call("resume")
        await waitFor("ended")
    }

    /// Without ranges a retry gets the same beginning again, which is no
    /// reason to try once more.
    func testAServerWithoutRangesThatKeepsBreakingOffIsGivenUp() async {
        let file = MediaServer.silence(seconds: 60)
        server.answer = { _ in .init(headers: ["content-type": "audio/wav"], body: file, dropsAfter: 30_000) }
        await play("/a.wav")
        await waitFor("failed") { $0["error"] as? String == "network" }
        XCTAssertLessThanOrEqual(server.requests.count, 6)
    }

    func testAServerThatStaysAwayFailsWhenNothingIsLeftToPlay() async {
        let file = MediaServer.silence(seconds: 120)
        // Five times as fast as it plays.
        serve(file, pace: 160_000)
        await play("/a.wav")
        await waitFor("playing") { ($0["seconds"] as? Double ?? 0) > 1 }
        server.answer = { _ in .init(body: Data(count: 10), dropsAfter: 0) }
        server.drop()
        let loaded = await state()["seconds"] as! Double
        await waitFor("failed") { $0["error"] as? String == "network" }
        let left = await state()["seconds"] as! Double
        XCTAssertGreaterThan(left, loaded + 1, "what it had still played")
        // Back again: it goes on from there.
        serve(file)
        await call("resume")
        await waitFor("playing") { ($0["seconds"] as? Double ?? 0) > left }
    }

    func testAPauseOutlastsALostConnection() async {
        let file = MediaServer.silence(seconds: 120)
        serve(file, pace: 160_000)
        await play("/a.wav")
        await waitFor("playing") { ($0["seconds"] as? Double ?? 0) > 1 }
        await call("pause")
        server.answer = { _ in .init(body: Data(count: 10), dropsAfter: 0) }
        server.drop()
        try? await Task.sleep(nanoseconds: 300_000_000)
        await waitFor("paused")
        serve(file)
        await call("seek", ["seconds": 90])
        await waitFor("paused") { $0["seconds"] as? Double == 90 }
        await call("resume")
        await waitFor("playing") { ($0["seconds"] as? Double ?? 0) > 90 }
        XCTAssertEqual(states.compactMap { $0["error"] as? String }, [])
    }

    /// `ends` of the shared cases: what a file is answered with.
    func testWhatAFileIsAnsweredWith() async throws {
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
            guard event["instance"] == nil else { continue }
            ran += 1
            switch event["kind"] as! String {
            case "answered":
                let status = event["status"] as! Int
                server.answer = { _ in .init(status: status) }
            case "redirectRefused":
                server.answer = { _ in .init(status: 302, headers: ["location": "http://elsewhere.example/a.wav"]) }
            case "noAnswer": server.answer = { _ in .init(body: Data(count: 10), dropsAfter: 0) }
            case "notPlayable":
                server.answer = { MediaServer.ranged(Data(repeating: 7, count: 5000), $0) }
            default: XCTFail("\(name): an unknown event")
            }
            apps.refused = []
            await play("/a.wav", "/b.wav")
            await waitFor("failed")
            let state = await state()
            XCTAssertEqual(state["error"] as? String, expected["error"] as? String, name)
            XCTAssertEqual(state["itemId"] as? String, "/a.wav", "\(name): the queue stays there")
            XCTAssertEqual(!apps.refused.isEmpty, expected["checksSession"] as? Bool ?? false, name)
        }
        XCTAssertEqual(ran, 9)
    }

    /// A name without an ending may lead to a file whose name says what it is.
    func testTheAddressAFileCameFromSaysItsType() async {
        let file = MediaServer.silence(seconds: 1)
        server.answer = { request in
            request.path == "\(Self.hook)/latest"
                ? .init(status: 302, headers: ["location": "\(Self.hook)/episode.wav"])
                : MediaServer.ranged(file, request, type: "application/octet-stream")
        }
        await play("/latest")
        await waitFor("ended")
    }

    func testAWebPageIsNoSound() async {
        server.answer = { _ in .init(headers: ["content-type": "text/html"], body: Data("<p>Sign in".utf8)) }
        await play("/a")
        await waitFor("failed") { $0["error"] as? String == "unsupported_source" }
    }

    /// The token stays with this App's webhook, also for a hop on the same
    /// server; elsewhere only `https:` is followed.
    func testARedirectOutOfTheWebhookIsNotFollowedOverHTTP() async {
        let file = MediaServer.silence(seconds: 1)
        server.answer = { request in
            switch request.path {
            case "\(Self.hook)/a.wav": return .init(status: 307, headers: ["location": "\(Self.hook)/b.wav"])
            case "\(Self.hook)/b.wav": return MediaServer.ranged(file, request)
            default: return .init(status: 302, headers: ["location": "/api/rpc/hatch.platform.v1.AppService/GetApp"])
            }
        }
        await play("/a.wav")
        await waitFor("ended")
        XCTAssertTrue(server.requests.allSatisfy { $0.token == Self.token })
        let before = server.requests.count
        await play("/c.wav")
        await waitFor("failed") { $0["error"] as? String == "not_allowed" }
        XCTAssertEqual(server.requests.dropFirst(before).map(\.path).filter { !$0.hasPrefix(Self.hook) }, [])
    }

    private final class Flag: @unchecked Sendable {
        private let lock = NSLock()
        private var value = false
        var isSet: Bool { lock.withLock { value } }
        /// Whether this call was the first.
        func set() -> Bool {
            lock.withLock {
                defer { value = true }
                return !value
            }
        }
    }
}
