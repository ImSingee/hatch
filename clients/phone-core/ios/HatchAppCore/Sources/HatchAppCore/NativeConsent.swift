import Foundation

/// The second gate of a sensitive native capability: besides the platform's
/// grant, the device's user consents, per App, on this device. The shell
/// asks before the App first uses the sensitive part (its prompt names the
/// App), keeps the answer on the device, and its settings can revoke it.
public enum NativeConsent {
    /// What consent covers for `capability` granted with `params`: nil when
    /// it needs none; for a capability sensitive as a whole, all its params;
    /// for one sensitive through a param (`media` capturing), that param. Of
    /// health data, the types this client knows: the question names no other,
    /// so that a yes covers none, and a newer client asks about it.
    public static func scope(_ capability: String, params: [String: [String]]) -> [String: [String]]? {
        guard NativeCapabilities.isSensitive(capability, params: params) else { return nil }
        if let param = NativeCapabilities.sensitiveParam[capability] {
            return [param: params[param] ?? []]
        }
        guard capability == Health.capability else { return params }
        return Dictionary(
            uniqueKeysWithValues: params.map { name, values in
                (name, HealthType.named(values).filter { name != "write" || $0.isWritable }.map(\.rawValue))
            })
    }

    /// Whether `consented` names every value `scope` does.
    static func covers(_ consented: [String: [String]], _ scope: [String: [String]]) -> Bool {
        scope.allSatisfy { name, values in values.allSatisfy { (consented[name] ?? []).contains($0) } }
    }
}

/// One App's consent to one capability; `at` is nil when the file does not
/// say when.
public struct NativeConsentEntry: Sendable, Equatable {
    public let appId: String
    public let capability: String
    public let params: [String: [String]]
    public let at: Date?
}

/// Consents, in one JSON file of the signed-in account's directory (per
/// instance and account), so signing out deletes them and another account
/// is asked again; consent belongs to the device user of that account:
/// `{ "<appId>": { "<capability>": { "params": {...}, "at":
/// "<ISO 8601>" } } }`. While the file cannot be read or does not parse,
/// nothing may be used, but nothing says either that a consent ended, for
/// which what an App keeps on the device goes.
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

    /// The file is there and does not parse: it may have held consents.
    public struct Damaged: Error {}

    /// Nil where the file does not parse. Throws when it is there and cannot
    /// be read now.
    private func read() throws -> Document? {
        let data: Data
        do {
            data = try Data(contentsOf: file)
        } catch CocoaError.fileReadNoSuchFile {
            return [:]
        }
        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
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

    private func known() throws -> Document {
        guard let document = try read() else { throw Damaged() }
        return document
    }

    private func write(_ document: Document) throws {
        try AppStorage.writeForThisDevice(
            JSONSerialization.data(withJSONObject: document, options: [.sortedKeys]), to: file)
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
        stands(appId: appId, capability: capability, scope: scope) == true
    }

    /// Whether the consent stands; nil when the file does not say.
    public func stands(appId: String, capability: String, scope: [String: [String]]) -> Bool? {
        lock.withLock {
            guard let document = try? read() else { return nil }
            guard let entry = document[appId]?[capability] else { return false }
            return NativeConsent.covers(Self.params(entry["params"]), scope)
        }
    }

    /// Adds `scope` to what the App's consent to `capability` covers. A
    /// damaged file starts anew; throws when it cannot be read or written.
    public func record(appId: String, capability: String, scope: [String: [String]]) throws {
        try lock.withLock {
            var document = try read() ?? [:]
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

    /// Throws when it may still stand: it could not be written, or the file
    /// not be read.
    public func revoke(appId: String, capability: String) throws {
        try lock.withLock {
            var document = try known()
            guard document[appId]?.removeValue(forKey: capability) != nil else { return }
            if document[appId]?.isEmpty == true { document[appId] = nil }
            try write(document)
        }
    }

    /// Ends what the App's consent to `capability` covers beyond `scope`.
    /// Throws as `revoke` does.
    public func narrow(appId: String, capability: String, to scope: [String: [String]]) throws {
        try lock.withLock {
            var document = try known()
            guard let entry = document[appId]?[capability] else { return }
            let before = Self.params(entry["params"])
            let after = before.map { name, values in (name, values.filter { scope[name]?.contains($0) == true }) }
            let narrowed = Dictionary(uniqueKeysWithValues: after)
            guard narrowed != before else { return }
            document[appId]?[capability]?["params"] = narrowed
            try write(document)
        }
    }

    public func revokeApp(_ appId: String) throws {
        try lock.withLock {
            var document = try known()
            if document.removeValue(forKey: appId) != nil { try write(document) }
        }
    }

    /// Every consent, for the shell's settings. Throws when the file does
    /// not say: that is not none.
    public func entries() throws -> [NativeConsentEntry] {
        try lock.withLock {
            try known().flatMap { appId, capabilities in
                capabilities.map { capability, entry in
                    NativeConsentEntry(
                        appId: appId, capability: capability, params: Self.params(entry["params"]),
                        at: (entry["at"] as? String).flatMap(Self.iso.date(from:)))
                }
            }
            .sorted { ($0.appId, $0.capability) < ($1.appId, $1.capability) }
        }
    }
}

/// What came of asking the device's user.
public enum NativeConsentAnswer: Sendable {
    case yes
    case no
    /// They were not asked, or did not answer: no window, the App left the
    /// screen, the prompt was closed for them.
    case unanswered
}

/// Asks the device's user; the shell's prompt names the App.
public protocol NativeConsentPrompt: Sendable {
    /// Calls `keep` as the user says yes, before anything else runs: a shell
    /// that ends its prompts before a sign-out then keeps none after it.
    func ask(
        appName: String, capability: String, scope: [String: [String]], keep: @escaping @Sendable () -> Void
    ) async -> NativeConsentAnswer
}

/// Whether the user has had the question before them long enough to mean
/// their answer. The App picks when the question appears and may put a dialog
/// of its own over it, so that a tap meant for the App would land on an
/// answer. The shell looks again and again; one counts only once every look for
/// `needed` seconds found the question in front.
public struct NativeConsentSight: Sendable {
    public static let needed: TimeInterval = 1
    /// How often the shell looks. After `gap` without a look nobody knows
    /// what was in front meanwhile.
    public static let every: TimeInterval = 0.1
    static let gap: TimeInterval = 0.5

    private var since: TimeInterval?
    private var last: TimeInterval = 0

    public init() {}

    /// A look at `now`, on a clock that only goes forward: whether an
    /// answer counts.
    public mutating func look(inFront: Bool, now: TimeInterval) -> Bool {
        if !inFront || now - last > Self.gap { since = nil }
        last = now
        guard inFront else { return false }
        let since = since ?? now
        self.since = since
        return now - since >= Self.needed
    }
}

/// For an engine nobody looks at (a task, a tap, a widget): it only uses
/// what the user agreed to before.
public struct NeverAsks: NativeConsentPrompt {
    public init() {}
    public func ask(
        appName: String, capability: String, scope: [String: [String]], keep: @escaping @Sendable () -> Void
    ) async -> NativeConsentAnswer { .unanswered }
}

public enum NativeConsentDecision: Sendable {
    case allowed
    case refused
    /// The user would have to be asked, and cannot be now.
    case notInFront
}

/// Decides whether an App may use a capability's sensitive part now: yes
/// when it has none or the user consented before; otherwise the user is
/// asked. Only a yes is kept. After a no this gate, which is one run of the
/// App, asks no more; the next run may. One question at a time: calls made
/// meanwhile for the same wait and share what comes of it.
///
/// Every shell's gate runs the cases of
/// `clients/phone-core/fixtures/native-consent/gate.json`.
public actor NativeConsentGate {
    private struct Question: Hashable {
        let capability: String
        let scope: [String: [String]]
    }

    public nonisolated let store: NativeConsentStore
    private let prompt: NativeConsentPrompt
    private var refused: Set<Question> = []
    /// What calls wait for now.
    private var underway: [Question: Task<NativeConsentDecision, Never>] = [:]
    /// The question asked last: the next one comes after it.
    private var last: Task<NativeConsentDecision, Never>?

    public init(store: NativeConsentStore, prompt: NativeConsentPrompt) {
        self.store = store
        self.prompt = prompt
    }

    public func decide(appId: String, appName: String, capability: String, params: [String: [String]]) async
        -> NativeConsentDecision
    {
        guard let scope = NativeConsent.scope(capability, params: params) else { return .allowed }
        if store.isConsented(appId: appId, capability: capability, scope: scope) { return .allowed }
        let question = Question(capability: capability, scope: scope)
        if let same = underway[question] { return await same.value }
        let before = last
        let asked = Task {
            _ = await before?.value
            let decision = await ask(appId, appName, question)
            // First: a call from here on is not one that waited.
            underway[question] = nil
            return decision
        }
        underway[question] = asked
        last = asked
        return await asked.value
    }

    private func ask(_ appId: String, _ appName: String, _ question: Question) async -> NativeConsentDecision {
        if store.isConsented(appId: appId, capability: question.capability, scope: question.scope) { return .allowed }
        if refused.contains(question) { return .refused }
        let answer = await prompt.ask(appName: appName, capability: question.capability, scope: question.scope) {
            [store] in
            // Not kept when the file cannot be written: asked again next time.
            try? store.record(appId: appId, capability: question.capability, scope: question.scope)
        }
        switch answer {
        case .yes: return .allowed
        case .no:
            refused.insert(question)
            return .refused
        case .unanswered: return .notInFront
        }
    }
}
