import CryptoKit
import Foundation
import HatchAppCore
import XCTest

@testable import HatchShellCore

/// The central server's answers, checked with the vectors every client
/// shares (`packages/hatch-platform-ui/announcement-vectors.json`).
final class AnnouncementsTests: XCTestCase {
    private struct Vectors {
        let json: [String: Any]
        let server: CentralServer
        var client: String { json["client"] as! String }
    }

    private func vectors() throws -> Vectors {
        let data = try Data(contentsOf: Repo.file("packages/hatch-platform-ui/announcement-vectors.json"))
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let keys = try XCTUnwrap(json["keys"] as? [[String: String]])
        let server = try XCTUnwrap(
            CentralServer(
                url: "https://central.example", keys: keys.map { $0["public_key"]! }, allowLoopbackHTTP: false))
        XCTAssertEqual(Set(server.keys.keys), Set(keys.map { $0["id"]! }))
        return Vectors(json: json, server: server)
    }

    func testReadsEveryAnswerAsTheVectorsSay() throws {
        let vectors = try vectors()
        let cases = try XCTUnwrap(vectors.json["cases"] as? [[String: Any]])
        XCTAssertGreaterThan(cases.count, 60)
        for vector in cases {
            let name = vector["name"] as! String
            var body = Data((vector["body"] as! String).utf8)
            if let size = vector["pad_to"] as? Int { body.append(Data(repeating: 0x20, count: size - body.count)) }
            let now = (vector["now"] as! NSNumber).int64Value
            let newest = (vector["newest"] as? NSNumber)?.int64Value
            var refused: String?
            var read: AnnouncementPayload?
            do {
                read = try AnnouncementPayload.read(
                    body, client: vectors.client, server: vectors.server, now: now, newest: newest)
            } catch {
                refused = (error as? AnnouncementPayload.Refusal)?.rawValue
            }
            XCTAssertEqual(refused, vector["refused"] as? String, name)
            guard let accepted = vector["accepted"] as? [String: Any] else { continue }
            let payload = try XCTUnwrap(read, name)
            XCTAssertEqual(payload.issuedAt, (accepted["issued_at"] as! NSNumber).int64Value, name)
            XCTAssertEqual(payload.pollAfter, (accepted["poll_after_s"] as! NSNumber).int64Value, name)
            XCTAssertEqual(
                payload.shown(at: now).map(\.entry) as NSArray, accepted["shown"] as? NSArray, name)
        }
    }

    func testActionsOpenWebPagesOnly() throws {
        for link in try XCTUnwrap(vectors().json["links"] as? [[String: Any]]) {
            let url = link["url"] as! String
            XCTAssertEqual(Announcement.isWebLink(url), link["opens"] as? Bool, String(url.prefix(60)))
        }
    }

    func testTellsTheServerOnlyWhatTheProtocolNames() throws {
        let vectors = try vectors()
        for request in try XCTUnwrap(vectors.json["requests"] as? [[String: String]]) {
            let server = try XCTUnwrap(
                CentralServer(
                    url: request["server"]! + "/",
                    keys: vectors.server.keys.values.map { $0.rawRepresentation.base64EncodedString() },
                    allowLoopbackHTTP: false))
            XCTAssertEqual(
                server.announcementsAddress(
                    AnnouncementClient(
                        name: request["client"]!, version: request["version"]!, build: request["build"]!,
                        channel: request["channel"]!, osVersion: request["os_version"]!)),
                request["url"])
        }
    }

    func testABuildWithoutAServerOrAKeyAsksNobody() {
        let key = Curve25519.Signing.PrivateKey().publicKey.rawRepresentation.base64EncodedString()
        func usable(_ url: String, _ keys: [String], loopback: Bool = false) -> Bool {
            CentralServer(url: url, keys: keys, allowLoopbackHTTP: loopback) != nil
        }
        XCTAssertTrue(usable("https://central.example", [key]))
        XCTAssertFalse(usable("", [key]))
        XCTAssertFalse(usable("https://central.example", []))
        XCTAssertFalse(usable("https://central.example", ["AAAA"]))
        XCTAssertFalse(usable("http://central.example", [key], loopback: true))
        XCTAssertFalse(usable("http://127.0.0.1:4000", [key]))
        XCTAssertTrue(usable("http://127.0.0.1:4000", [key], loopback: true))
        XCTAssertFalse(usable("https://user@central.example", [key]))
        XCTAssertFalse(usable("https://central.example?a=b", [key]))
    }
}

/// When the app asks, what it keeps and what the engine hears.
@MainActor
final class AnnouncementFeedTests: XCTestCase {
    /// Time that moves only when a test moves it.
    private final class ManualTime: @unchecked Sendable {
        private let lock = NSLock()
        private var time: Int64 = 1_797_897_600_000
        private var sleepers: [Int: (at: Int64, wake: CheckedContinuation<Void, Error>)] = [:]
        private var cancelled: Set<Int> = []
        private var last = 0

        var now: Int64 {
            get { lock.withLock { time } }
            set { lock.withLock { time = newValue } }
        }
        var sleeping: Bool { lock.withLock { !sleepers.isEmpty } }

        func sleep(_ seconds: TimeInterval) async throws {
            let id = lock.withLock {
                last += 1
                return last
            }
            try await withTaskCancellationHandler {
                try await withCheckedThrowingContinuation { wake in
                    let gone = lock.withLock {
                        if cancelled.contains(id) { return true }
                        sleepers[id] = (time + Int64((seconds * 1000).rounded()), wake)
                        return false
                    }
                    if gone { wake.resume(throwing: CancellationError()) }
                }
            } onCancel: {
                let sleeper = lock.withLock {
                    cancelled.insert(id)
                    return sleepers.removeValue(forKey: id)
                }
                sleeper?.wake.resume(throwing: CancellationError())
            }
        }

        /// Wakes the next sleeper due by `end`, at its time.
        func wakeNext(by end: Int64) -> Bool {
            let sleeper = lock.withLock { () -> CheckedContinuation<Void, Error>? in
                guard let next = sleepers.min(by: { $0.value.at < $1.value.at }), next.value.at <= end else {
                    return nil
                }
                time = max(time, next.value.at)
                sleepers[next.key] = nil
                return next.value.wake
            }
            sleeper?.resume()
            return sleeper != nil
        }
    }

    /// The feed the clock moves for.
    private var running: AnnouncementFeed?

    /// Moves the clock, and lets the feed do all it does meanwhile.
    private func advance(_ milliseconds: Int64) async {
        let end = time.now + milliseconds
        repeat { await settle() } while time.wakeNext(by: end)
        time.now = end
    }

    /// Waits until the feed has no request under way and waits for its next
    /// step, if it has one.
    private func settle() async {
        while let feed = running, feed.asking != nil || (feed.timer != nil && !time.sleeping) { await Task.yield() }
    }

    private final class MemoryStore: AnnouncementStore {
        var data: Data?
        func load() -> Data? { data }
        func save(_ data: Data) { self.data = data }
    }

    /// What the server answers from now on.
    private final class Next: @unchecked Sendable {
        var answer: HTTPResponse
        init(_ answer: HTTPResponse) { self.answer = answer }
    }

    private static let key = Curve25519.Signing.PrivateKey()
    private let time = ManualTime()
    private let store = MemoryStore()

    private func entry(_ id: String, starts: Int64 = 0, ends: Int64 = 100_000_000_000_000) -> [String: Any] {
        [
            "id": id, "severity": "critical", "title": ["en": id], "body": ["en": "Text"], "starts_at": starts,
            "ends_at": ends,
        ]
    }

    private func answer(
        _ entries: [[String: Any]], issued: Int64? = nil, expires: Int64? = nil, etag: String? = "\"1\""
    ) -> HTTPResponse {
        let payload = try! JSONSerialization.data(withJSONObject: [
            "v": 1, "client": "ios", "issued_at": issued ?? time.now, "expires_at": expires ?? time.now + 30 * 86_400_000,
            "poll_after_s": 3600, "announcements": entries,
        ])
        let raw = Self.key.publicKey.rawRepresentation
        let signature = try! Self.key.signature(for: Data("hatch.announcements.v1\n".utf8) + payload)
        let body = try! JSONSerialization.data(withJSONObject: [
            "payload": payload.base64EncodedString(),
            "signatures": [["key": CentralServer.keyID(raw), "sig": signature.base64EncodedString()]],
        ])
        return HTTPResponse(status: 200, headers: etag.map { ["etag": $0] } ?? [:], body: body)
    }

    private func feed(
        _ transport: FakeTransport, version: String = "0.1.0", server: String = "https://central.example"
    ) -> AnnouncementFeed {
        let time = time
        let feed = AnnouncementFeed(
            server: CentralServer(
                url: server, keys: [Self.key.publicKey.rawRepresentation.base64EncodedString()],
                allowLoopbackHTTP: false)!,
            client: AnnouncementClient(
                name: "ios", version: version, build: "4", channel: "stable", osVersion: "18.2"),
            transport: transport, store: store, clock: { time.now }, sleep: { try await time.sleep($0) })
        running = feed
        return feed
    }

    private func ids(_ payload: [String: Any]?) -> [String]? {
        (payload?["announcements"] as? [[String: Any]])?.map { $0["id"] as! String }
    }

    func testAsksWithNothingButTheAddressAndTellsTheEngineThatListens() async {
        let first = answer([entry("a")])
        let transport = FakeTransport { _ in first }
        let feed = feed(transport)
        var heard: [[String]?] = []
        feed.onChange = { heard.append(self.ids($0)) }
        // Not before the app is in the foreground.
        await advance(1000)
        XCTAssertEqual(transport.requests.count, 0)
        feed.setActive(true)
        await advance(0)
        let request = transport.requests[0]
        XCTAssertEqual(
            request.url.absoluteString,
            "https://central.example/v1/announcements?client=ios&version=0.1.0&build=4&channel=stable&os_version=18.2")
        XCTAssertEqual(
            request.headers, ["Accept": "application/json", "Accept-Language": "*", "User-Agent": "Hatch"])
        XCTAssertEqual(request.maxBody, 262_144)
        XCTAssertEqual(request.timeout, 15)
        // An engine whose UI predates announcements hears nothing.
        XCTAssertEqual(heard.count, 0)
        XCTAssertNil(feed.hello(contractMinor: 8))
        feed.engineStopped()
        XCTAssertEqual(ids(feed.hello(contractMinor: 9)), ["a"])
    }

    func testAWithdrawalAndARefusalAndANotModified() async {
        let next = Next(answer([entry("a")]))
        let transport = FakeTransport { _ in next.answer }
        let feed = feed(transport)
        var heard: [[String]?] = []
        feed.onChange = { heard.append(self.ids($0)) }
        XCTAssertEqual(ids(feed.hello(contractMinor: 9)), [])
        feed.setActive(true)
        await advance(0)
        XCTAssertEqual(heard, [["a"]])

        next.answer = HTTPResponse(status: 304)
        await advance(3_600_000)
        XCTAssertEqual(transport.requests.count, 2)
        XCTAssertEqual(transport.requests[1].headers["If-None-Match"], "\"1\"")
        // Neither a page in its place nor an old answer withdraws it.
        next.answer = HTTPResponse(status: 200, body: Data("[]".utf8))
        await advance(3_600_000)
        XCTAssertEqual(transport.requests.count, 3)
        next.answer = answer([], issued: time.now - 86_400_000)
        await advance(60_000)
        XCTAssertEqual(transport.requests.count, 4)
        // Nor does an error, whatever its body says.
        next.answer = HTTPResponse(status: 500, body: answer([]).body)
        await advance(120_000)
        XCTAssertEqual(transport.requests.count, 5)
        XCTAssertEqual(heard, [["a"]])

        next.answer = answer([])
        await advance(240_000)
        XCTAssertEqual(heard, [["a"], []])
    }

    func testFollowsTheClockWithoutAsking() async {
        let start = time.now
        let first = answer(
            [entry("a", ends: start + 600_000), entry("b", starts: start + 300_000)], expires: start + 1_200_000)
        let transport = FakeTransport { _ in first }
        let feed = feed(transport)
        var heard: [[String]?] = []
        feed.onChange = { heard.append(self.ids($0)) }
        _ = feed.hello(contractMinor: 9)
        feed.setActive(true)
        await advance(299_999)
        XCTAssertEqual(heard, [["a"]])
        await advance(1)
        XCTAssertEqual(heard, [["a"], ["a", "b"]])
        await advance(300_000)
        XCTAssertEqual(heard, [["a"], ["a", "b"], ["b"]])
        // The payload expires: nothing of it shows.
        await advance(600_000)
        XCTAssertEqual(heard.last, [])
        XCTAssertEqual(transport.requests.count, 1)
        // It asks for a whole one next: a 304 would bring nothing back.
        await advance(2_400_000)
        XCTAssertEqual(transport.requests.count, 2)
        XCTAssertNil(transport.requests[1].headers["If-None-Match"])
    }

    func testWaitsLongerAfterEachFailureAndAsksOnlyInTheForeground() async {
        final class Asks: @unchecked Sendable { var times: [Int64] = [] }
        let asks = Asks()
        let time = time
        let transport = FakeTransport { _ in
            asks.times.append(time.now)
            return nil
        }
        let feed = feed(transport)
        feed.setActive(true)
        await advance(15 * 3_600_000)
        let start = asks.times[0]
        // 1, 2, 4 … minutes apart, then 6 hours.
        XCTAssertEqual(
            asks.times.map { ($0 - start) / 60_000 }, [0, 1, 3, 7, 15, 31, 63, 127, 255, 511, 871])
        feed.setActive(false)
        let asked = transport.requests.count
        await advance(86_400_000)
        XCTAssertEqual(transport.requests.count, asked)
        feed.setActive(true)
        await advance(0)
        XCTAssertEqual(transport.requests.count, asked + 1)
    }

    func testKeepsTheAnswerForTheNextLaunchUntilTheAppIsUpdated() async {
        let first = answer([entry("a")])
        let before = feed(FakeTransport { _ in first })
        before.setActive(true)
        await advance(0)
        before.setActive(false)

        // Offline, and before the poll is due: shown, nobody asked.
        let offline = FakeTransport { _ in nil }
        let again = feed(offline)
        again.setActive(true)
        await advance(1000)
        XCTAssertEqual(ids(again.hello(contractMinor: 9)), ["a"])
        XCTAssertEqual(offline.requests.count, 0)
        again.setActive(false)

        // Another server's record counts for nothing, not even its age.
        let old = answer([entry("old")], issued: time.now - 86_400_000)
        let kept = store.data
        let elsewhere = feed(FakeTransport { _ in old }, server: "https://other.example")
        XCTAssertEqual(ids(elsewhere.hello(contractMinor: 9)), [])
        elsewhere.setActive(true)
        await advance(0)
        XCTAssertEqual(ids(elsewhere.hello(contractMinor: 9)), ["old"])
        elsewhere.setActive(false)
        store.data = kept

        // Updated: it asks at once and as if for the first time, but takes
        // nothing older than what it accepted before.
        let next = Next(old)
        let transport = FakeTransport { _ in next.answer }
        let updated = feed(transport, version: "0.2.0")
        XCTAssertEqual(ids(updated.hello(contractMinor: 9)), [])
        updated.setActive(true)
        await advance(0)
        XCTAssertNil(transport.requests[0].headers["If-None-Match"])
        XCTAssertEqual(ids(updated.hello(contractMinor: 9)), [])
        // It has nothing a 304 could stand for.
        next.answer = HTTPResponse(status: 304)
        await advance(60_000)
        XCTAssertEqual(transport.requests.count, 2)
        next.answer = answer([entry("b")])
        await advance(120_000)
        XCTAssertEqual(ids(updated.hello(contractMinor: 9)), ["b"])
    }

    func testAKeptAnswerIsCheckedAgain() async {
        let first = answer([entry("a")], expires: time.now + 60_000)
        let before = feed(FakeTransport { _ in first })
        before.setActive(true)
        await advance(0)
        before.setActive(false)
        time.now += 60_000
        let transport = FakeTransport { _ in nil }
        let expired = feed(transport)
        XCTAssertEqual(ids(expired.hello(contractMinor: 9)), [])
        expired.setActive(true)
        await advance(0)
        XCTAssertEqual(transport.requests.count, 1)
        XCTAssertNil(transport.requests[0].headers["If-None-Match"])
    }
}
