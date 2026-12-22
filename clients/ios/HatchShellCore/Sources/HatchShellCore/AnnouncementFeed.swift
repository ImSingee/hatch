import Foundation
import HatchAppCore

/// Where the app keeps the last answer of the central server.
public protocol AnnouncementStore: AnyObject {
    func load() -> Data?
    func save(_ data: Data)
}

/// The record in one file, replaced as a whole.
public final class FileAnnouncementStore: AnnouncementStore {
    private let file: URL

    public init(file: URL) { self.file = file }

    public func load() -> Data? { try? Data(contentsOf: file) }

    /// A failure costs only the offline copy: the app asks again at its next
    /// launch.
    public func save(_ data: Data) {
        try? FileManager.default.createDirectory(
            at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? data.write(to: file, options: .atomic)
    }
}

/// The central server's announcements for the whole app
/// (`docs/central-server-protocol.md`): asks for them while the app is in
/// the foreground, keeps the last answer that passed every check, and tells
/// the running engine what to show (`hatch.host.announcements.changed`,
/// contract 1.9) as announcements come, start, end and are withdrawn.
@MainActor
public final class AnnouncementFeed {
    /// The first contract minor whose UI reads the event.
    public static let contractMinor = 9
    static let firstRetry: Int64 = 60_000
    static let longestRetry: Int64 = 6 * 3_600_000
    /// The longest wait before the clock is read again: the user may set it.
    static let longestWait: Int64 = 300_000

    /// Sends the running engine the event's payload.
    public var onChange: (([String: Any]) -> Void)?
    /// Why an answer was not taken, for the log.
    public var onFailure: ((String) -> Void)?

    private let server: CentralServer
    private let client: AnnouncementClient
    private let address: String
    private let transport: HTTPTransport
    private let store: AnnouncementStore
    private let clock: () -> Int64
    private let sleep: (TimeInterval) async throws -> Void

    /// What is kept between launches. The address says which server and
    /// which version of the app and the system the answer was for.
    private struct Record: Codable {
        var v = 1
        var server: String
        var address: String
        var body: Data
        var etag: String?
        var askedAt: Int64
        /// The newest `issued_at` ever accepted from `server`.
        var newest: Int64
    }

    private var record: Record?
    private var payload: AnnouncementPayload?
    /// When the last answer came for this address, if one did.
    private var answeredAt: Int64?
    private var failures = 0
    private var failedAt: Int64 = 0
    private var active = false
    private var listening = false
    private var shown: [Announcement] = []
    /// The request under way, and the wait for the next step (tests follow
    /// both).
    private(set) var asking: Task<Void, Never>?
    private(set) var timer: Task<Void, Never>?

    public init(
        server: CentralServer, client: AnnouncementClient, transport: HTTPTransport, store: AnnouncementStore,
        clock: @escaping () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1000) },
        sleep: @escaping (TimeInterval) async throws -> Void = { try await Task.sleep(nanoseconds: UInt64($0 * 1e9)) }
    ) {
        self.server = server
        self.client = client
        self.transport = transport
        self.store = store
        self.clock = clock
        self.sleep = sleep
        address = server.announcementsAddress(client)
        restore()
    }

    /// The kept answer, if it passes every check again.
    private func restore() {
        guard let data = store.load(), let kept = try? JSONDecoder().decode(Record.self, from: data), kept.v == 1,
            kept.server == server.url
        else { return }
        // Counts even when the answer itself does not: nothing older is
        // taken after it.
        record = kept
        guard kept.address == address,
            let read = try? AnnouncementPayload.read(
                kept.body, client: client.name, server: server, now: clock(), newest: kept.newest)
        else { return }
        payload = read
        answeredAt = kept.askedAt
        shown = read.shown(at: clock())
    }

    // MARK: - The engine

    /// A new engine's UI said `hello`: the payload to send it, nil for a UI
    /// that predates announcements.
    public func hello(contractMinor: Int?) -> [String: Any]? {
        listening = (contractMinor ?? 0) >= Self.contractMinor
        guard listening else { return nil }
        shown = payload?.shown(at: clock()) ?? []
        return event
    }

    /// The engine stopped: the next one hears nothing until its `hello`.
    public func engineStopped() { listening = false }

    private var event: [String: Any] { ["announcements": shown.map(\.entry)] }

    // MARK: - The schedule

    /// The app came to the foreground, or left it: it asks only there.
    public func setActive(_ active: Bool) {
        self.active = active
        step()
    }

    /// Shows what is to be shown now, asks if it is time to, and waits for
    /// whichever comes next.
    private func step() {
        timer?.cancel()
        timer = nil
        let now = clock()
        let next = payload?.shown(at: now) ?? []
        if next != shown {
            shown = next
            if listening { onChange?(event) }
        }
        guard active else { return }
        let due = dueAt(now)
        if due <= now, asking == nil {
            asking = Task { [weak self] in
                await self?.ask()
                self?.asking = nil
                self?.step()
            }
        }
        // While it asks, only an announcement's own time wakes it.
        let times = [asking == nil ? due : nil, payload?.nextChange(after: now), now + Self.longestWait]
        let wait = max(times.compactMap { $0 }.min()! - now, 1)
        timer = Task { [weak self, sleep] in
            do { try await sleep(Double(wait) / 1000) } catch { return }
            guard !Task.isCancelled else { return }
            self?.step()
        }
    }

    /// When to ask next; `now` or before it to ask at once. A clock that
    /// went back would put that off for as long, so it asks at once too.
    private func dueAt(_ now: Int64) -> Int64 {
        if failures > 0 {
            guard failedAt <= now else { return now }
            return failedAt + min(Self.firstRetry << min(failures - 1, 20), Self.longestRetry)
        }
        guard let payload, let answeredAt, answeredAt <= now else { return now }
        return answeredAt + payload.pollAfter * 1000
    }

    private func ask() async {
        do {
            try await fetch()
            failures = 0
        } catch {
            failures += 1
            failedAt = clock()
            onFailure?((error as? AnnouncementPayload.Refusal)?.rawValue ?? String(describing: error))
        }
    }

    private struct Unusable: Error, CustomStringConvertible {
        let status: Int
        var description: String { "HTTP \(status)" }
    }

    private func fetch() async throws {
        // Without a payload that still stands, a 304 would leave nothing.
        let etag = payload.flatMap { clock() < $0.expiresAt ? record?.etag : nil }
        var headers = ["Accept": "application/json", "Accept-Language": "*", "User-Agent": "Hatch"]
        headers["If-None-Match"] = etag
        guard let url = URL(string: address) else { throw URLError(.badURL) }
        let response: HTTPResponse
        do {
            response = try await transport.send(
                HTTPRequest(
                    method: "GET", url: url, headers: headers, timeout: 15, maxBody: AnnouncementPayload.maxBody))
        } catch TransportError.bodyTooLarge {
            throw AnnouncementPayload.Refusal.tooLarge
        }
        let now = clock()
        if response.status == 304, etag != nil, var kept = record {
            kept.askedAt = now
            answeredAt = now
            return keep(kept)
        }
        guard response.status == 200 else { throw Unusable(status: response.status) }
        let read = try AnnouncementPayload.read(
            response.body, client: client.name, server: server, now: now, newest: record?.newest)
        payload = read
        answeredAt = now
        keep(
            Record(
                server: server.url, address: address, body: response.body, etag: Self.etag(response.headers["etag"]),
                askedAt: now, newest: read.issuedAt))
    }

    private func keep(_ record: Record) {
        self.record = record
        if let data = try? JSONEncoder().encode(record) { store.save(data) }
    }

    private static func etag(_ value: String?) -> String? {
        guard let value, (1...256).contains(value.utf8.count), value.utf8.allSatisfy({ (0x20...0x7e).contains($0) })
        else { return nil }
        return value
    }
}
