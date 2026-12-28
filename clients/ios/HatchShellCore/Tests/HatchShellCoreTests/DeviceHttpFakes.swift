import Foundation
import Network
import XCTest

@testable import HatchShellCore

/// An App with a server on this Mac, in the network of 127.0.0.1.
@MainActor
final class ServedApp: DeviceHttpOutside {
    final class Places: DeviceHttpNetworks {
        var places: [DeviceHttpPlace] = [Places.here]
        static let here = DeviceHttpPlace(address: .localhost, mask: DeviceHttpIP(255, 255, 255, 255))
    }

    let places: Places
    let servers: DeviceHttpServers
    private(set) var server: DeviceHttpServer!
    let directory: URL

    var isOnScreen = true
    private(set) var requests: [[String: Any]] = []
    private(set) var gone: [String] = []
    private(set) var silences = 0
    private(set) var states: [DeviceHttp.State] = []
    private(set) var listening: [Bool] = []
    /// Answers every request at once, when set.
    var answers: (([String: Any]) -> DeviceHttp.Answer?)?
    /// Says something once it hears that nobody waits, as an App that runs.
    var speaks = false

    init(
        _ app: String = "app1", beside other: ServedApp? = nil, entries: [String: Any]? = nil,
        times: DeviceHttp.Times = .init()
    ) throws {
        directory = FileManager.default.temporaryDirectory.appendingPathComponent("device-http-\(UUID().uuidString)")
        if let entries {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            try JSONSerialization.data(withJSONObject: entries)
                .write(to: directory.appendingPathComponent(DeviceHttpKeys.file))
        }
        places = other?.places ?? Places()
        servers = DeviceHttpServers(
            keys: DeviceHttpKeys(directory: directory), networks: places,
            connections: other?.servers.connections ?? DeviceHttpConnections(), times: times)
        server = DeviceHttpServer(app: app, servers: servers, outside: self)
    }

    deinit { try? FileManager.default.removeItem(at: directory) }

    func whenSure(_ then: @escaping () -> Void) { then() }
    func request(_ request: [String: Any]) {
        requests.append(request)
        if let answer = answers?(request) { _ = server.respond(request["requestId"] as! String, answer) }
    }
    func left(_ id: String) {
        gone.append(id)
        if speaks { Task { server.heard() } }
    }
    func silent() { silences += 1 }
    func changed(_ state: DeviceHttp.State) { states.append(state) }
    func listens(_ listens: Bool) { listening.append(listens) }

    /// The id of request number `count`, once it came.
    func id(_ count: Int = 1) async throws -> String {
        try await until("request \(count)") { self.requests.count >= count }
        return requests[count - 1]["requestId"] as! String
    }
}

extension DeviceHttpServer {
    /// Serves `stream` as if it came to `at`, where nothing listens.
    func start(
        _ wish: DeviceHttp.Wish, over stream: DeviceHttpStream, at: DeviceHttp.Address, from: DeviceHttpIP
    ) async throws {
        _ = try await start(wish)
        serve(stream, from: from, at: at, by: Listening(places: [], port: at.port, listeners: []))
    }
}

/// Waits for what comes soon; the time is for a Mac that is busy.
@MainActor
func until(_ what: String, _ holds: () -> Bool) async throws {
    let end = ContinuousClock.now + .seconds(30)
    while !holds() {
        guard ContinuousClock.now < end else {
            XCTFail("\(what) never came")
            throw CancellationError()
        }
        try await Task.sleep(nanoseconds: 5_000_000)
    }
}

/// An answer as it came over a connection.
struct Received {
    let status: Int
    let headers: [String: [String]]
    let body: Data

    init?(_ data: Data) {
        guard let end = data.range(of: Data("\r\n\r\n".utf8)) else { return nil }
        let lines = String(decoding: data[..<end.lowerBound], as: UTF8.self).components(separatedBy: "\r\n")
        guard let status = Int(lines[0].split(separator: " ")[1]) else { return nil }
        self.status = status
        var headers: [String: [String]] = [:]
        for line in lines.dropFirst() {
            let parts = line.components(separatedBy: ": ")
            headers[parts[0], default: []].append(parts.dropFirst().joined(separator: ": "))
        }
        self.headers = headers
        body = data[end.upperBound...]
    }
}

/// A connection without a network.
@MainActor
final class Pipe: DeviceHttpStream {
    private(set) var received: ((Data) -> Void)?
    private(set) var ended: (() -> Void)?
    private(set) var sent = Data()
    private(set) var closed = false
    var answered: Received? { Received(sent) }

    func start(received: @escaping (Data) -> Void, ended: @escaping () -> Void) {
        self.received = received
        self.ended = ended
    }
    func send(_ data: Data, last: Bool, sent: @escaping (Bool) -> Void) {
        self.sent.append(data)
        sent(true)
    }
    func close() { closed = true }
}

/// Someone on the network who asks a server.
final class Sender: @unchecked Sendable {
    private let connection: NWConnection
    private let queue = DispatchQueue(label: "sender")

    init(_ port: UInt16) {
        connection = NWConnection(host: "127.0.0.1", port: NWEndpoint.Port(rawValue: port)!, using: .tcp)
        // The port the system picks for this side may be in use after all. The
        // connection waits then, for a network that never changes here.
        connection.stateUpdateHandler = { [weak self] state in
            guard case .waiting = state else { return }
            self?.queue.asyncAfter(deadline: .now() + 0.02) { self?.connection.restart() }
        }
        connection.start(queue: queue)
    }

    func send(_ text: String) {
        connection.send(content: Data(text.utf8), completion: .contentProcessed { _ in })
    }

    func hangUp() { connection.cancel() }
    /// It has no more to say, and could still read.
    func endSending() {
        connection.send(content: nil, contentContext: .defaultStream, isComplete: true, completion: .contentProcessed { _ in })
    }

    /// The next `count` bytes.
    func read(_ count: Int) async -> Data {
        await withCheckedContinuation { read in
            connection.receive(minimumIncompleteLength: count, maximumLength: count) { data, _, _, _ in
                read.resume(returning: data ?? Data())
            }
        }
    }

    /// Everything until the server closes, or refuses the connection.
    func read() async -> Data {
        var read = Data()
        while true {
            let (data, more) = await withCheckedContinuation { part in
                connection.receive(minimumIncompleteLength: 1, maximumLength: 1 << 20) { data, _, last, error in
                    part.resume(returning: (data, !last && error == nil))
                }
            }
            read.append(data ?? Data())
            if !more { break }
        }
        connection.cancel()
        return read
    }

    static func get(_ port: UInt16, _ path: String = "/", method: String = "GET") async -> Received? {
        let sender = Sender(port)
        sender.send("\(method) \(path) HTTP/1.1\r\nHost: 127.0.0.1:\(port)\r\n\r\n")
        return Received(await sender.read())
    }
}
