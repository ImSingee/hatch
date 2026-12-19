import Foundation
import HatchAppCore

@testable import HatchShellCore

/// An instance played by a closure: every request the host sends, and the
/// answer it gets. `nil` plays no answer (the network).
final class FakeTransport: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var _requests: [HTTPRequest] = []
    var answer: @Sendable (HTTPRequest) -> HTTPResponse?

    init(_ answer: @escaping @Sendable (HTTPRequest) -> HTTPResponse?) { self.answer = answer }

    var requests: [HTTPRequest] { lock.withLock { _requests } }

    func paths() -> [String] { requests.map(\.url.path) }

    func send(_ request: HTTPRequest) async throws -> HTTPResponse {
        lock.withLock { _requests.append(request) }
        guard let response = answer(request) else { throw URLError(.notConnectedToInternet) }
        return response
    }

    func lines(_ request: HTTPRequest, _ line: @Sendable (String) -> Bool) async throws -> HTTPResponse {
        try await send(request)
    }
}

func json(_ status: Int, _ object: Any) -> HTTPResponse {
    HTTPResponse(status: status, body: try! JSONSerialization.data(withJSONObject: object))
}

/// One Connect envelope: a flag byte, a big-endian length, the message.
func envelope(_ payload: Data, flags: UInt8 = 0) -> Data {
    var out = Data([flags])
    withUnsafeBytes(of: UInt32(payload.count).bigEndian) { out.append(contentsOf: $0) }
    return out + payload
}

func body(_ request: HTTPRequest) -> [String: Any] {
    (request.body.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]) ?? [:]
}

/// The Keychain and the instance list, in memory.
final class MemoryStorage: InstanceStorage {
    var records: Data?
    var tokens: [String: String] = [:]
    /// Plays a Keychain that refuses every write.
    var refusesTokens = false
    func loadRecords() -> Data? { records }
    func saveRecords(_ data: Data) { records = data }
    func token(for origin: String) -> String? { tokens[origin] }
    func setToken(_ token: String?, for origin: String) {
        tokens[origin] = nil
        if !refusesTokens { tokens[origin] = token }
    }
}

/// Time that moves only when the host waits.
final class VirtualClock: HostClock, @unchecked Sendable {
    private let lock = NSLock()
    private var time = Date(timeIntervalSince1970: 1_800_000_000)
    private(set) var waits: [Double] = []
    func now() -> Date { lock.withLock { time } }
    func sleep(seconds: Double) async {
        lock.withLock {
            waits.append(seconds)
            time = time.addingTimeInterval(seconds)
        }
        await Task.yield()
    }
}

@MainActor
final class RecordingDelegate: InstanceHostDelegate {
    var started: [HostContract.Role] = []
    var ended: [(String, String)] = []
    var signedOut: [String] = []
    var removed: [String] = []
    var onEnded: (() -> Void)?
    /// What happened, in order, with the answers a test records.
    var log: [String] = []
    /// As the app starts an engine: once the call that asked has its answer.
    func instanceHost(start role: HostContract.Role) {
        CallScope.afterReply { [self] in
            started.append(role)
            log.append("start \(role)")
        }
    }
    func instanceHost(signInEnded attemptId: String, outcome: String) {
        ended.append((attemptId, outcome))
        onEnded?()
    }
    func instanceHost(willSignOut origin: String, token: String) async { signedOut.append(origin) }
    func instanceHost(removed origin: String) { removed.append(origin) }
}
