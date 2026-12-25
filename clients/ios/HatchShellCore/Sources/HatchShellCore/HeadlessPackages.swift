import Foundation

/// The packages an instance's engines without a window run (a glance tap's),
/// as `AppSessions` keeps those of its sessions: one whose key is revoked
/// ends, and one that opened just before the revocation never starts.
@MainActor
public final class HeadlessPackages {
    /// How many revocations came, and what the last one refuses.
    public private(set) var revocations = 0
    private var refuses: (RunningPackage) async -> Bool = { _ in false }
    private var running: [UUID: (package: RunningPackage, end: () -> Void)] = [:]

    public init() {}

    /// Keeps `package` until `remove`; `end` stops its engine.
    public func add(_ package: RunningPackage, end: @escaping () -> Void) -> UUID {
        let id = UUID()
        running[id] = (package, end)
        return id
    }

    public func remove(_ id: UUID) { running[id] = nil }

    /// Ends the engines whose package `revoked` refuses now.
    public func endRevoked(_ revoked: @escaping (RunningPackage) async -> Bool) async {
        revocations += 1
        refuses = revoked
        for (id, entry) in running where await revoked(entry.package) { running.removeValue(forKey: id)?.end() }
    }

    /// Whether a revocation that came after the `before`th refuses `package`.
    public func isRevoked(_ package: RunningPackage, since before: Int) async -> Bool {
        var asked = before
        while asked != revocations {
            asked = revocations
            if await refuses(package) { return true }
        }
        return false
    }
}
