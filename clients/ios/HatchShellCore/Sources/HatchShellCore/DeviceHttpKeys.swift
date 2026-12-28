import Foundation
import HatchAppCore
import OSLog

/// The key of each App's server and the port it had, kept with what the
/// account's Apps saved on this device: a sign-out deletes them.
@MainActor
final class DeviceHttpKeys {
    /// Its name in the account's directory. No App has it: an App id has no
    /// dot.
    static let file = "device-http.json"
    nonisolated private static let log = Logger(subsystem: "app.hatch.mobile", category: "device-http")

    struct Entry: Codable, Equatable {
        var key: String
        var port: UInt16?
    }

    private let file: URL
    private let write: (Data, URL) throws -> Void
    /// `DeviceHttpOwed.keys`: the file still has them.
    private let owed: DeviceHttpOwed
    private lazy var kept: [String: Entry] = {
        // One that cannot be read only costs the links given away.
        let all = (try? Data(contentsOf: file)).flatMap { try? JSONDecoder().decode([String: Entry].self, from: $0) }
        return (all ?? [:]).filter { !owed.keys.contains($0.key) }
    }()
    /// The account's sessions ended: a sign-out may be moving its directory
    /// away, and a file written now would be the next account's.
    private(set) var ended = false

    struct Ended: Error {}

    init(
        directory: URL, owed: DeviceHttpOwed? = nil,
        write: @escaping (Data, URL) throws -> Void = AppStorage.writeForThisDevice
    ) {
        self.owed = owed ?? DeviceHttpOwed()
        file = directory.appendingPathComponent(Self.file)
        self.write = write
    }

    func end() { ended = true }

    /// The key of `app`, if it has one.
    func known(_ app: String) -> String? { kept[app]?.key }

    /// The key of `app`, made on its first use.
    func key(_ app: String) throws -> String { try known(app) ?? renew(app) }

    /// Another key for `app`.
    @discardableResult
    func renew(_ app: String) throws -> String {
        let key = DeviceHttp.newKey()
        try change(app, Entry(key: key, port: kept[app]?.port))
        return key
    }

    /// The port `app` had last.
    func port(_ app: String) -> UInt16? { kept[app]?.port }

    /// The next server of `app` has this port, if it can.
    func keep(port: UInt16, of app: String) {
        guard var entry = kept[app] else { return }
        entry.port = port
        do { try change(app, entry) } catch {
            Self.log.error("could not keep the port of an App's server: \(error)")
        }
    }

    /// `app` has no key from now on. After an error the file still has it,
    /// until the next write.
    func forget(_ app: String) throws {
        if kept.removeValue(forKey: app) != nil { owed.keys.insert(app) }
        try change(app, nil)
    }

    /// On disk before in memory: a key that was not kept is never given away.
    private func change(_ app: String, _ entry: Entry?) throws {
        guard !ended else { throw Ended() }
        var next = kept
        next[app] = entry
        guard !owed.keys.isEmpty || next != kept else { return }
        try write(JSONEncoder().encode(next), file)
        kept = next
        owed.keys = []
    }
}
