import Foundation

/// What Apps save on this device: per instance, then per account
/// (`<instance>/accounts/<account key>/storage/<App id>`), so an account never
/// opens what another one saved, even if deleting it failed. Signing out
/// deletes every account's App storage for the instance.
public enum AppStorage {
    private static let accounts = "accounts"
    private static let forgottenPrefix = "accounts-forgotten-"
    private static let lock = NSLock()

    /// Where an account's Apps keep their storage on this instance.
    public static func accountDirectory(_ instanceDirectory: URL, accountKey: String) -> URL {
        instanceDirectory.appendingPathComponent("\(accounts)/\(accountKey)", isDirectory: true)
    }

    /// The directory of every account that kept something on this instance,
    /// as `accountDirectory` writes it. Throws when that cannot be told now.
    public static func accountDirectories(_ instanceDirectory: URL) throws -> [URL] {
        try directories(in: instanceDirectory.appendingPathComponent(accounts, isDirectory: true))
            .map { accountDirectory(instanceDirectory, accountKey: $0.lastPathComponent) }
    }

    /// The directories in `directory`: none where it does not exist, and
    /// throws when it is there and cannot be read now.
    public static func directories(in directory: URL) throws -> [URL] {
        do {
            return try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: [.isDirectoryKey])
                .filter { try $0.resourceValues(forKeys: [.isDirectoryKey]).isDirectory == true }
        } catch CocoaError.fileReadNoSuchFile {
            return []
        }
    }

    /// Writes what this device keeps for itself alone, such as what its user
    /// allowed: `file` as a whole or not at all, in no backup, as another
    /// device would start with it.
    public static func writeForThisDevice(_ data: Data, to file: URL) throws {
        try FileManager.default.createDirectory(
            at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        // Marked before it takes the old one's place, which is another file.
        var new = file.appendingPathExtension("new")
        var options: Data.WritingOptions = []
        #if os(iOS)
            // Read on a locked device, once it was unlocked since it started.
            options.insert(.completeFileProtectionUntilFirstUserAuthentication)
        #endif
        try data.write(to: new, options: options)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try new.setResourceValues(values)
        guard rename(new.path, file.path) == 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
    }

    /// Deletes what Apps saved for the instance; false when some of it is still there.
    @discardableResult
    public static func forget(_ instanceDirectory: URL) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        let files = FileManager.default
        guard files.fileExists(atPath: instanceDirectory.path) else { return true }
        let all = instanceDirectory.appendingPathComponent(accounts)
        if files.fileExists(atPath: all.path) {
            // Out of the way first, in one step, then deleted.
            let forgotten = instanceDirectory.appendingPathComponent("\(forgottenPrefix)\(UUID().uuidString)")
            if (try? files.moveItem(at: all, to: forgotten)) == nil { try? files.removeItem(at: all) }
        }
        // A directory it cannot list may still hold what it moved away.
        guard let names = try? files.contentsOfDirectory(atPath: instanceDirectory.path) else { return false }
        var left = files.fileExists(atPath: all.path)
        for name in names where name.hasPrefix(forgottenPrefix) {
            if (try? files.removeItem(at: instanceDirectory.appendingPathComponent(name))) == nil { left = true }
        }
        return !left
    }

    /// Moves what Apps saved for the instance, every account's, out of any
    /// account's reach in one rename, without deleting it: a sign-out does
    /// this while the UI waits, and `deleteForgotten` deletes it later.
    /// False when it could not be moved (it stays where only that account's
    /// next sign-in opens it).
    @discardableResult
    public static func moveAside(_ instanceDirectory: URL) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        let files = FileManager.default
        let all = instanceDirectory.appendingPathComponent(accounts)
        guard files.fileExists(atPath: all.path) else { return true }
        let forgotten = instanceDirectory.appendingPathComponent("\(forgottenPrefix)\(UUID().uuidString)")
        return (try? files.moveItem(at: all, to: forgotten)) != nil
    }

    /// Deletes what sign-outs moved aside (after the sign-out, or at the
    /// next launch when the app stopped first or the deletion failed), and
    /// nothing else. False when some of it is left.
    /// It takes no lock: no account reaches what was moved aside, so a
    /// sign-out's rename or an App's storage never waits for this.
    @discardableResult
    public static func deleteForgotten(_ instanceDirectory: URL) -> Bool {
        let files = FileManager.default
        guard files.fileExists(atPath: instanceDirectory.path) else { return true }
        guard let names = try? files.contentsOfDirectory(atPath: instanceDirectory.path) else { return false }
        var left = false
        for name in names where name.hasPrefix(forgottenPrefix) {
            if (try? files.removeItem(at: instanceDirectory.appendingPathComponent(name))) == nil { left = true }
        }
        return !left
    }
}
