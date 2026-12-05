import Foundation

/// The second gate of a sensitive native capability: besides the platform's
/// grant, the device's user consents, per App, on this device. The shell
/// asks before the App first uses the sensitive part (its prompt names the
/// App), keeps the answer on the device, and its settings can revoke it.
public enum NativeConsent {
    /// What consent covers for `capability` granted with `params`: nil when
    /// it needs none; for a capability sensitive as a whole, all its params;
    /// for one sensitive through a param (`media` capturing), that param.
    public static func scope(_ capability: String, params: [String: [String]]) -> [String: [String]]? {
        guard NativeCapabilities.isSensitive(capability, params: params) else { return nil }
        if let param = NativeCapabilities.sensitiveParam[capability] {
            return [param: params[param] ?? []]
        }
        return params
    }

    /// Whether `consented` names every value `scope` does.
    static func covers(_ consented: [String: [String]], _ scope: [String: [String]]) -> Bool {
        scope.allSatisfy { name, values in values.allSatisfy { (consented[name] ?? []).contains($0) } }
    }
}

/// One App's consent to one capability.
public struct NativeConsentEntry: Sendable, Equatable {
    public let appId: String
    public let capability: String
    public let params: [String: [String]]
    public let at: Date
}

/// Consents, in one JSON file of the signed-in account's directory (per
/// instance and account), so signing out deletes them and another account
/// is asked again; consent belongs to the device user of that account:
/// `{ "<appId>": { "<capability>": { "params": {...}, "at":
/// "<ISO 8601>" } } }`. A file that does not parse reads as no consent.
public final class NativeConsentStore: @unchecked Sendable {
    public static let fileName = "native-consent.json"

    private let file: URL
    private let lock = NSLock()
    private let now: @Sendable () -> Date

    public init(directory: URL, now: @escaping @Sendable () -> Date = { Date() }) {
        file = directory.appendingPathComponent(Self.fileName)
        self.now = now
    }

    private typealias Document = [String: [String: [String: Any]]]

    private func read() -> Document {
        guard let data = try? Data(contentsOf: file),
            let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { return [:] }
        var out: Document = [:]
        for (appId, value) in object {
            guard let capabilities = value as? [String: Any] else { continue }
            var entries: [String: [String: Any]] = [:]
            for (capability, entry) in capabilities {
                // A record whose params are not a map of string lists is no
                // consent, never an empty scope.
                if let entry = entry as? [String: Any], Self.isScope(entry["params"]) {
                    entries[capability] = entry
                }
            }
            out[appId] = entries
        }
        return out
    }

    private func write(_ document: Document) throws {
        try FileManager.default.createDirectory(
            at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        let data = try JSONSerialization.data(withJSONObject: document, options: [.sortedKeys])
        try data.write(to: file, options: .atomic)
    }

    private static func isScope(_ value: Any?) -> Bool {
        guard let map = value as? [String: Any] else { return false }
        return map.values.allSatisfy { $0 is [String] }
    }

    private static func params(_ value: Any?) -> [String: [String]] {
        var out: [String: [String]] = [:]
        for (name, values) in value as? [String: Any] ?? [:] {
            if let list = values as? [String] { out[name] = list }
        }
        return out
    }

    private static let iso = ISO8601DateFormatter()

    public func isConsented(appId: String, capability: String, scope: [String: [String]]) -> Bool {
        lock.withLock {
            guard let entry = read()[appId]?[capability] else { return false }
            return NativeConsent.covers(Self.params(entry["params"]), scope)
        }
    }

    /// Adds `scope` to what the App's consent to `capability` covers.
    public func record(appId: String, capability: String, scope: [String: [String]]) throws {
        try lock.withLock {
            var document = read()
            var merged = Self.params(document[appId]?[capability]?["params"])
            for (name, values) in scope {
                merged[name] = Array(Set(merged[name] ?? []).union(values)).sorted()
            }
            document[appId, default: [:]][capability] = [
                "params": merged, "at": Self.iso.string(from: now()),
            ]
            try write(document)
        }
    }

    public func revoke(appId: String, capability: String) throws {
        try lock.withLock {
            var document = read()
            document[appId]?[capability] = nil
            if document[appId]?.isEmpty == true { document[appId] = nil }
            try write(document)
        }
    }

    public func revokeApp(_ appId: String) throws {
        try lock.withLock {
            var document = read()
            document[appId] = nil
            try write(document)
        }
    }

    /// Every consent, for the shell's settings.
    public func entries() -> [NativeConsentEntry] {
        lock.withLock {
            read().flatMap { appId, capabilities in
                capabilities.map { capability, entry in
                    NativeConsentEntry(
                        appId: appId, capability: capability, params: Self.params(entry["params"]),
                        at: (entry["at"] as? String).flatMap(Self.iso.date(from:)) ?? .distantPast)
                }
            }
            .sorted { ($0.appId, $0.capability) < ($1.appId, $1.capability) }
        }
    }
}

/// Asks the device's user; the shell's prompt names the App.
public protocol NativeConsentPrompt: Sendable {
    func ask(appName: String, capability: String, scope: [String: [String]]) async -> Bool
}

/// Decides whether an App may use a capability's sensitive part now: yes
/// when it has none or the user consented before; otherwise the user is
/// asked, and only a yes is kept (a no asks again next time).
public struct NativeConsentGate: Sendable {
    public let store: NativeConsentStore
    public let prompt: NativeConsentPrompt

    public init(store: NativeConsentStore, prompt: NativeConsentPrompt) {
        self.store = store
        self.prompt = prompt
    }

    public func allow(appId: String, appName: String, capability: String, params: [String: [String]]) async
        -> Bool
    {
        guard let scope = NativeConsent.scope(capability, params: params) else { return true }
        if store.isConsented(appId: appId, capability: capability, scope: scope) { return true }
        guard await prompt.ask(appName: appName, capability: capability, scope: scope) else { return false }
        try? store.record(appId: appId, capability: capability, scope: scope)
        return true
    }
}
