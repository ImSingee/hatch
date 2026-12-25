import Foundation
import HatchAppCore

/// An App's alarm as this device keeps it: what is said of the App as it
/// rings, and which of the system's alarms are for it.
public struct KeptAlarm: Codable, Equatable, Sendable {
    public let appId: String
    public var appName: String
    public var slug: String
    public var record: AlarmRecord
    /// The system's alarm for it: another one each time it is set, so that
    /// one that rings goes on as its next time is set.
    public var system: UUID
    /// The system's alarms before that one, which may still ring.
    public var before: [UUID] = []

    /// What the system shows: it names only Hatch itself.
    public var title: String { appName.isEmpty ? record.alarm.title : "\(appName): \(record.alarm.title)" }

    var all: [UUID] { [system] + before }

    func isFor(_ appId: String, _ id: String) -> Bool { self.appId == appId && record.alarm.id == id }
}

/// Where an account's alarms are kept: `alarms.json` in the directory of
/// what its Apps save, of every instance.
struct AlarmFiles {
    /// The file is there and does not parse: what it kept is lost.
    struct Damaged: Error { let file: URL }

    private struct Book: Codable {
        /// One entry that does not parse loses no other.
        struct Entry: Codable {
            let alarm: KeptAlarm?
            init(_ alarm: KeptAlarm) { self.alarm = alarm }
            init(from decoder: Decoder) throws { alarm = try? KeptAlarm(from: decoder) }
            func encode(to encoder: Encoder) throws { try alarm?.encode(to: encoder) }
        }
        let origin: String
        let user: String
        let alarms: [Entry]
    }

    static let name = "alarms.json"
    let directories: InstanceDirectories

    func file(_ account: DeviceAccount) -> URL { directories.account(account).appendingPathComponent(Self.name) }

    /// Whether `file` is `account`'s. A listing may spell the way to it
    /// otherwise (`/var`, `/private/var`), so only the end is compared: the
    /// instance's directory and the account's.
    func isFile(_ file: URL, of account: DeviceAccount) -> Bool {
        file.pathComponents.suffix(4) == self.file(account).pathComponents.suffix(4)
    }

    /// Whether `file` is of any account of `origin`.
    func isFile(_ file: URL, of origin: String) -> Bool {
        file.pathComponents.suffix(4).first == directories.instance(origin).lastPathComponent
    }

    /// Where any account may have kept some; not what a sign-out moved
    /// aside. Throws when that cannot be told now.
    func all() throws -> [URL] {
        try AppStorage.directories(in: directories.instancesRoot).flatMap(AppStorage.accountDirectories)
            .map { $0.appendingPathComponent(Self.name) }
    }

    /// Nil where there is none. Throws `Damaged`, or another error when the
    /// file is there and cannot be read now.
    func read(_ file: URL) throws -> (account: DeviceAccount, alarms: [KeptAlarm])? {
        let data: Data
        do {
            data = try Data(contentsOf: file)
        } catch CocoaError.fileReadNoSuchFile {
            return nil
        }
        guard let book = try? JSONDecoder().decode(Book.self, from: data) else { throw Damaged(file: file) }
        let account = DeviceAccount(origin: book.origin, user: book.user)
        // A file under another account's or instance's name is nobody's.
        guard isFile(file, of: account) else { throw Damaged(file: file) }
        return (account, book.alarms.compactMap(\.alarm).filter { AppScope.isAppId($0.appId) })
    }

    func write(_ alarms: [KeptAlarm], of account: DeviceAccount) throws {
        let file = file(account)
        guard !alarms.isEmpty else { return try delete(file) }
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        var options: Data.WritingOptions = .atomic
        #if os(iOS)
            // Read on a locked device, once it was unlocked since it started.
            options.insert(.completeFileProtectionUntilFirstUserAuthentication)
        #endif
        let book = Book(origin: account.origin, user: account.user, alarms: alarms.map(Book.Entry.init))
        try JSONEncoder().encode(book).write(to: file, options: options)
    }

    func delete(_ file: URL) throws {
        do {
            try FileManager.default.removeItem(at: file)
        } catch CocoaError.fileNoSuchFile {
            // As it should be.
        }
    }
}
