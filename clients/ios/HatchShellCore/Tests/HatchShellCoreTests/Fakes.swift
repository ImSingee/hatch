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
    /// Plays a Keychain whose reads fail: the items stay, unread.
    var unreadable = false
    func loadRecords() -> Data? { records }
    /// The list cannot be written: `saveRecords` keeps the last one.
    var refusesRecords = false
    func saveRecords(_ data: Data) -> Bool {
        guard !refusesRecords else { return false }
        records = data
        return true
    }
    func token(for origin: String) -> String? { unreadable ? nil : tokens[origin] }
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
    /// The token each sign-out had to unregister with.
    var signOutTokens: [String?] = []
    /// Holds a sign-out at its push step until the test opens it.
    var signingOut: Gate?
    func instanceHost(willSignOut origin: String, token: String?) async {
        signedOut.append(origin)
        signOutTokens.append(token)
        try? await signingOut?.wait()
    }
    var signOutsEnded: [String] = []
    func instanceHost(signedOut origin: String) { signOutsEnded.append(origin) }
    var expired: [String] = []
    func instanceHost(expired origin: String) { expired.append(origin) }
    func instanceHost(replaced origin: String) { log.append("replaced \(origin)") }
    /// Holds a removal's deleting until the test opens it.
    var removal: Gate?
    func instanceHost(removed origin: String) async {
        removed.append(origin)
        try? await removal?.wait()
    }
}

/// A wait the test ends: `open()` lets every wait through, and a wait whose
/// task is cancelled throws at once, so no continuation is left behind.
/// Plays a timer or a download.
final class Gate: @unchecked Sendable {
    private let lock = NSLock()
    private var opened = false
    private var waiters: [UUID: CheckedContinuation<Void, Error>] = [:]
    private var cancelled: Set<UUID> = []
    private var watchers: [CheckedContinuation<Void, Never>] = []

    func wait() async throws {
        let id = UUID()
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (waiter: CheckedContinuation<Void, Error>) in
                enum Next { case pass, cancel, park }
                let (next, watchers): (Next, [CheckedContinuation<Void, Never>]) = lock.withLock {
                    if opened { return (.pass, []) }
                    if cancelled.remove(id) != nil { return (.cancel, []) }
                    waiters[id] = waiter
                    defer { self.watchers = [] }
                    return (.park, self.watchers)
                }
                switch next {
                case .pass: waiter.resume()
                case .cancel: waiter.resume(throwing: CancellationError())
                case .park: break
                }
                for watcher in watchers { watcher.resume() }
            }
        } onCancel: {
            let waiter = lock.withLock { () -> CheckedContinuation<Void, Error>? in
                if let waiter = waiters.removeValue(forKey: id) { return waiter }
                cancelled.insert(id)
                return nil
            }
            waiter?.resume(throwing: CancellationError())
        }
    }

    /// Returns once something waits here.
    func waiting() async {
        await withCheckedContinuation { (watcher: CheckedContinuation<Void, Never>) in
            let now = lock.withLock { () -> Bool in
                if !waiters.isEmpty { return true }
                watchers.append(watcher)
                return false
            }
            if now { watcher.resume() }
        }
    }

    func open() {
        let all = lock.withLock { () -> [CheckedContinuation<Void, Error>] in
            opened = true
            defer { waiters = [:] }
            return Array(waiters.values)
        }
        for waiter in all { waiter.resume() }
    }
}
