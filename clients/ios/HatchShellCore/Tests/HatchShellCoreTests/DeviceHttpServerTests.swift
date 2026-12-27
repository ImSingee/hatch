import Network
import XCTest

@testable import HatchShellCore

/// An App's server over real connections, all of them on this Mac.
@MainActor
final class DeviceHttpServerTests: XCTestCase {
    private let yes = DeviceHttp.Answer(status: 200, headers: [], body: Data("yes".utf8))

    private func started(_ app: ServedApp, _ wish: DeviceHttp.Wish = .init(access: .open)) async throws -> UInt16 {
        let state = try await app.server.start(wish)
        addTeardownBlock { @MainActor in app.server.end() }
        return try XCTUnwrap(state.port)
    }

    private func ask(_ port: UInt16, _ rest: String = "\r\n") -> Sender {
        let sender = Sender(port)
        sender.send("POST / HTTP/1.1\r\nHost: 127.0.0.1:\(port)\r\n\(rest)")
        return sender
    }

    func testAServerEndsAtOnceAndComesBackOnItsPortWithItsKey() async throws {
        let app = try ServedApp()
        app.answers = { _ in self.yes }
        let port = try await started(app, .init())
        let link = try XCTUnwrap(app.server.said.link)
        let path = String(link.dropFirst("http://127.0.0.1:\(port)".count))
        XCTAssertEqual(app.server.said.addresses, ["http://127.0.0.1:\(port)"])
        XCTAssertTrue(path.hasPrefix("/?key="))
        let answer = await Sender.get(port, path)
        XCTAssertEqual(answer?.status, 200)
        XCTAssertEqual(answer?.body, Data("yes".utf8))
        XCTAssertEqual(answer?.headers["content-length"], ["3"])
        let refused = await Sender.get(port)
        XCTAssertEqual(refused?.status, 401)
        XCTAssertEqual(refused?.headers["cache-control"], ["no-store"])

        app.server.stop()
        XCTAssertEqual(app.server.said, .init())
        XCTAssertEqual(app.states.last, .init())
        try await until("the end of the socket") { !self.listens(port) }

        // Though the system still waits for the connections of before.
        let again = try await app.server.start(.init())
        XCTAssertEqual(again.link, link)

        // A new key: the link given away is worth nothing.
        XCTAssertNotEqual(try app.server.renew().link, link)
        let old = await Sender.get(port, path)
        XCTAssertEqual(old?.status, 401)
        // The same after the app was started again.
        let kept = DeviceHttpKeys(directory: app.directory)
        XCTAssertEqual(kept.port("app1"), port)
        XCTAssertEqual(kept.known("app1"), app.servers.keys.known("app1"))
    }

    func testANewKeyCountsForARequestUnderWay() async throws {
        let app = try ServedApp()
        let port = try await started(app, .init())
        let key = try XCTUnwrap(app.servers.keys.known("app1"))
        let head = { (size: Int) in "POST /?key=\(key) HTTP/1.1\r\nHost: 127.0.0.1:\(port)\r\nContent-Length: \(size)\r\n\r\n" }
        let handed = Sender(port)
        handed.send(head(0))
        let id = try await app.id()
        let under = Sender(port)
        under.send(head(6) + "abc")
        // One that comes later was let in later.
        let late = await Sender.get(port)
        XCTAssertEqual(late?.status, 401)
        _ = try app.server.renew()
        under.send("def")
        let refused = Received(await under.read())
        XCTAssertEqual(refused?.status, 401)
        XCTAssertEqual(app.requests.count, 1)
        // The App has the other one already.
        XCTAssertTrue(app.server.respond(id, yes))
        let answered = Received(await handed.read())
        XCTAssertEqual(answered?.status, 200)
    }

    /// Whether anything listens on `port`.
    private func listens(_ port: UInt16) -> Bool {
        let socket = socket(AF_INET, SOCK_STREAM, 0)
        defer { Darwin.close(socket) }
        return Self.with(port) { Darwin.connect(socket, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } == 0
    }

    private static func with(_ port: UInt16, _ address: String = "127.0.0.1", _ use: (UnsafePointer<sockaddr>) -> Int32)
        -> Int32
    {
        var at = sockaddr_in()
        at.sin_family = sa_family_t(AF_INET)
        at.sin_port = port.bigEndian
        at.sin_addr.s_addr = inet_addr(address)
        return withUnsafePointer(to: &at) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1, use) }
    }

    func testItTakesNoPortFromAProgramThatListens() async throws {
        // On every address of the device, not only on the server's.
        let app = try ServedApp()
        let free = try await started(app)
        app.server.stop()
        try await until("the end of the socket") { !self.listens(free) }
        let other = socket(AF_INET, SOCK_STREAM, 0)
        defer { Darwin.close(other) }
        var reuse: Int32 = 1
        setsockopt(other, SOL_SOCKET, SO_REUSEADDR, &reuse, 4)
        XCTAssertEqual(
            Self.with(free, "0.0.0.0") { Darwin.bind(other, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) }, 0)
        Darwin.listen(other, 1)
        let port = try await started(app, .init(access: .open, port: free))
        XCTAssertNotEqual(port, free)
    }

    func testThePortAskedForLastIsTheOne() async throws {
        let app = try ServedApp()
        let first = try await started(app)
        let other = try ServedApp("app2")
        let second = try await started(other)
        other.server.stop()
        try await until("the end of the socket") { !self.listens(second) }
        async let one = app.server.start(.init(access: .open, port: first))
        async let two = app.server.start(.init(access: .open, port: second))
        let ports = try await [one.port, two.port]
        XCTAssertEqual(ports.last, app.server.wish?.port)
        XCTAssertEqual(app.server.said.port, app.server.wish?.port)
    }

    /// What was let in without a key is not handed over once one is needed.
    func testARequestUnderWayEndsWithTheAccessItCameBy() async throws {
        let app = try ServedApp()
        app.answers = { _ in self.yes }
        let port = try await started(app)
        let sender = ask(port, "Content-Length: 6\r\n\r\nabc")
        try await Task.sleep(nanoseconds: 100_000_000)
        _ = try await app.server.start(.init())
        sender.send("def")
        let answer = Received(await sender.read())
        XCTAssertNotEqual(answer?.status, 200)
        XCTAssertTrue(app.requests.isEmpty)
    }

    func testItListensOnlyWhileTheAppIsOnScreen() async throws {
        var times = DeviceHttp.Times()
        times.look = 0.02
        let app = try ServedApp(times: times)
        let port = try await started(app)
        // Nobody tells it: the UI may hide an App and say nothing.
        app.isOnScreen = false
        try await until("the state off screen") { app.states.last?.reason == .offScreen }
        XCTAssertEqual(app.states.last, .init(running: true, reason: .offScreen))
        XCTAssertFalse(app.server.isOpen)
        app.isOnScreen = true
        try await until("the state on screen") { app.states.last?.port == port }
        XCTAssertEqual(app.listening, [true, false, true])
    }

    /// The App left the screen a moment ago, and nobody said so yet.
    func testNothingIsHandedToAnAppThatIsNotOnScreen() async throws {
        let app = try ServedApp()
        let port = try await started(app)
        let sender = ask(port, "Content-Length: 1\r\n\r\n")
        try await Task.sleep(nanoseconds: 100_000_000)
        app.isOnScreen = false
        sender.send("a")
        let answer = Received(await sender.read())
        XCTAssertNotEqual(answer?.status, 200)
        XCTAssertTrue(app.requests.isEmpty)
        XCTAssertFalse(app.server.isOpen)
    }

    func testItWaitsForANetworkAndForAGrantThatIsKnown() async throws {
        let app = try ServedApp()
        app.places.places = []
        let state = try await app.server.start(.init())
        defer { app.server.end() }
        XCTAssertEqual(state, .init(running: true, reason: .noNetwork))
        app.places.places = [ServedApp.Places.here]
        app.server.networkChanged()
        try await until("a link") { app.states.last?.link != nil }

        let link = app.states.last?.link
        app.server.set(confirmed: false)
        XCTAssertEqual(app.states.last?.reason, .unconfirmed)
        XCTAssertFalse(app.server.isOpen)
        app.server.set(confirmed: true)
        try await until("the same link") { app.states.last?.link == link }
    }

    func testASenderFromElsewhereGetsNoAnswer() async throws {
        let near = DeviceHttpPlace(address: DeviceHttpIP(192, 168, 1, 7), mask: DeviceHttpIP(255, 255, 255, 0))
        for (sender, isNear) in [
            (DeviceHttpIP(192, 168, 1, 40), true), (DeviceHttpIP(192, 168, 1, 7), true),
            (DeviceHttpIP(192, 168, 2, 40), false),
            // A VPN's own addresses, a phone line's, the internet's.
            (DeviceHttpIP(100, 100, 3, 4), false), (DeviceHttpIP(10, 0, 0, 2), false),
            (DeviceHttpIP(8, 8, 8, 8), false), (.localhost, false),
        ] {
            XCTAssertEqual(near.isNear(sender), isNear, sender.description)
        }
        let app = try ServedApp()
        let here = ServedApp.Places.here
        app.places.places = [.init(address: here.address, mask: here.mask, network: near.address)]
        let port = try await started(app)
        let sender = ask(port)
        let read = await sender.read()
        XCTAssertEqual(read, Data())
        XCTAssertTrue(app.requests.isEmpty)
    }

    func testItHandsTheAppOnlySoManyRequestsAndRefusesThoseLeftAsItEnds() async throws {
        let app = try ServedApp()
        let port = try await started(app)
        let waiting = (0..<DeviceHttp.maxHanded).map { _ in ask(port) }
        _ = try await app.id(DeviceHttp.maxHanded)
        let more = await Sender.get(port)
        XCTAssertEqual(more?.status, 503)
        app.server.stop()
        XCTAssertEqual(app.gone.count, DeviceHttp.maxHanded)
        for sender in waiting {
            let answer = Received(await sender.read())
            XCTAssertEqual(answer?.status, 503)
        }
    }

    /// The App goes on with a request whose sender left: it still counts,
    /// until the App is done with it or a long time has passed. One that closes
    /// only its sending side left too.
    func testASenderWhoLeftMakesNoRoomForAnotherRequest() async throws {
        func leave(_ port: UInt16, _ app: ServedApp) async throws {
            for count in 1...DeviceHttp.maxHanded {
                let sender = ask(port)
                let id = try await app.id(count)
                if count.isMultiple(of: 2) { sender.hangUp() } else { sender.endSending() }
                try await until("that nobody waits") { app.gone.last == id }
                sender.hangUp()
            }
        }
        let app = try ServedApp()
        let port = try await started(app)
        try await leave(port, app)
        let refused = await Sender.get(port)
        XCTAssertEqual(refused?.status, 503)

        // Not once the App is done with one, though nobody waits for that.
        XCTAssertFalse(app.server.respond(app.gone[0], yes))
        let next = ask(port)
        let ninth = try await app.id(DeviceHttp.maxHanded + 1)
        XCTAssertTrue(app.server.respond(ninth, yes))
        _ = await next.read()

        // Nor for ever after an App that is never done.
        var times = DeviceHttp.Times()
        times.work = 0.3
        let stuck = try ServedApp("app2", times: times)
        let its = try await started(stuck)
        try await leave(its, stuck)
        try await Task.sleep(nanoseconds: 300_000_000)
        let late = ask(its)
        _ = try await stuck.id(DeviceHttp.maxHanded + 1)
        late.hangUp()
    }

    /// A slow App says something once nobody waits; one whose engine stopped
    /// says nothing at all.
    func testAnAppThatSaysNothingIsToldFromASlowOne() async throws {
        var times = DeviceHttp.Times()
        times.request = 0.2
        times.silent = 0.3
        for speaks in [true, false] {
            let app = try ServedApp(times: times)
            app.speaks = speaks
            let port = try await started(app)
            let answer = await Sender.get(port)
            XCTAssertEqual(answer?.status, 504)
            XCTAssertEqual(app.gone.count, 1)
            if speaks {
                try await Task.sleep(nanoseconds: 600_000_000)
            } else {
                try await until("that it is told") { app.silences > 0 }
            }
            XCTAssertEqual(app.silences, speaks ? 0 : 1)
            XCTAssertFalse(app.server.respond(app.gone[0], yes))
        }
    }

    func testOneSenderHasOnlySoManyConnections() async throws {
        let app = try ServedApp()
        app.answers = { _ in self.yes }
        let port = try await started(app)
        let open = (0..<DeviceHttp.maxOfOne).map { _ in Sender(port) }
        // They count once the server has them.
        try await until("the last connection") { !app.servers.connections.hasRoom(for: .localhost) }
        let answer = Received(await Sender(port).read())
        XCTAssertEqual(answer?.status, 503)
        // Not of each App.
        let other = try ServedApp("app2", beside: app)
        let its = try await started(other)
        let another = Received(await Sender(its).read())
        XCTAssertEqual(another?.status, 503)
        open.forEach { $0.hangUp() }
        try await until("room") { app.servers.connections.hasRoom(for: .localhost) }
        let after = await Sender.get(port)
        XCTAssertEqual(after?.status, 200)
    }

    /// A sender that says nothing, half a request, or half a body.
    func testNobodyWaitsForASenderForEver() async throws {
        var times = DeviceHttp.Times()
        times.idle = 0.3
        let app = try ServedApp(times: times)
        let port = try await started(app)
        for said in ["", "GET / HT", "POST / HTTP/1.1\r\nHost: 127.0.0.1:\(port)\r\nContent-Length: 9\r\n\r\nabc"] {
            let sender = Sender(port)
            if !said.isEmpty { sender.send(said) }
            let read = await sender.read()
            XCTAssertEqual(read, Data(), said)
        }
        // One that goes on and on, a byte at a time.
        times = DeviceHttp.Times()
        times.request = 0.6
        let patient = try ServedApp("app2", times: times)
        let slow = ask(try await started(patient), "Content-Length: 90000\r\n\r\n")
        let drip = Task { while !Task.isCancelled { slow.send("a"); try? await Task.sleep(nanoseconds: 50_000_000) } }
        let answer = Received(await slow.read())
        drip.cancel()
        XCTAssertEqual(answer?.status, 408)
        XCTAssertTrue(app.requests.isEmpty && patient.requests.isEmpty)
    }

    /// The longest answer comes whole, also to one who begins to read late,
    /// and after the server ended; one that is not taken is given up.
    func testALongAnswerGoesOutWhole() async throws {
        let app = try ServedApp()
        let long = DeviceHttp.Answer(
            status: 200, headers: [], body: Data(repeating: 7, count: DeviceHttp.maxAnswer))
        app.answers = { _ in long }
        let port = try await started(app)
        let late = ask(port)
        _ = try await app.id()
        try await Task.sleep(nanoseconds: 500_000_000)
        let answer = Received(await late.read())
        XCTAssertEqual(answer?.body, long.body)

        var times = DeviceHttp.Times()
        times.idle = 0.5
        let other = try ServedApp("app2", times: times)
        other.answers = { _ in long }
        let never = ask(try await started(other))
        _ = try await other.id()
        try await until("that it is given up") { other.servers.connections.isEmpty }
        let part = await never.read()
        XCTAssertLessThan(part.count, long.body.count)
    }

    func testWhatAnAnswerHasNoBodyFor() async throws {
        let app = try ServedApp()
        app.answers = { .init(status: $0["path"] as? String == "/none" ? 204 : 200, headers: [], body: Data("yes".utf8)) }
        let port = try await started(app)
        let head = await Sender.get(port, method: "HEAD")
        XCTAssertEqual(head?.headers["content-length"], ["3"])
        XCTAssertEqual(head?.body, Data())
        let none = await Sender.get(port, "/none")
        XCTAssertEqual(none?.status, 204)
        XCTAssertNil(none?.headers["content-length"])
        XCTAssertEqual(none?.body, Data())
        // A command line tool asks first whether it may send a long body.
        let sender = ask(port, "Expect: 100-continue\r\nContent-Length: 3\r\n\r\n")
        let may = "HTTP/1.1 100 Continue\r\n\r\n"
        let first = await sender.read(may.utf8.count)
        XCTAssertEqual(String(decoding: first, as: UTF8.self), may)
        XCTAssertEqual(app.requests.count, 2)
        sender.send("abc")
        let answer = Received(await sender.read())
        XCTAssertEqual(answer?.status, 200)
        XCTAssertEqual(app.requests.last?["body"] as? String, "abc")
    }

    // MARK: - Keys

    func testAKeyIsGivenAwayOnceItIsKeptAndForgottenForGood() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("keys-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: directory) }
        var fails = false
        let write = { (data: Data, file: URL) in
            if fails { throw CocoaError(.fileWriteOutOfSpace) }
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            try data.write(to: file)
        }
        let kept = { DeviceHttpKeys(directory: directory).known("app1") }
        let keys = DeviceHttpKeys(directory: directory, write: write)
        let key = try keys.key("app1")
        XCTAssertEqual(kept(), key)
        fails = true
        XCTAssertThrowsError(try keys.renew("app1"))
        XCTAssertEqual(keys.known("app1"), key)
        // The disk still has it; nobody gets in with it, and it goes with
        // the next write, whichever App's.
        XCTAssertThrowsError(try keys.forget("app1"))
        XCTAssertNil(keys.known("app1"))
        XCTAssertEqual(kept(), key)
        fails = false
        try keys.forget("app2")
        XCTAssertNil(kept())
        // After a sign-out the file would be the next account's.
        keys.end()
        XCTAssertThrowsError(try keys.key("app1"))
        XCTAssertNil(kept())
    }
}
