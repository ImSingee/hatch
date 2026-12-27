import Foundation
import HatchAppCore

/// What the system says of the types an App was granted.
public struct HealthAccess: Equatable, Sendable {
    public enum Writing: String, Sendable {
        case allowed
        case refused
        case notAsked = "not-asked"
    }

    /// Whether the system asked the user about every one of the types; it
    /// asks once for the whole client, not per App.
    public let asked: Bool
    public let writing: [HealthType: Writing]
    /// Where the user lets Hatch read only from some day on.
    public let readableFrom: [HealthType: Date]

    public init(asked: Bool, writing: [HealthType: Writing], readableFrom: [HealthType: Date] = [:]) {
        self.asked = asked
        self.writing = writing
        self.readableFrom = readableFrom
    }
}

/// The device's health store. Every call may throw a `PlatformError` with
/// the code the App gets: `device_locked`, `unavailable`, `not_allowed`.
@MainActor
public protocol HealthStore: AnyObject, Sendable {
    func access(reading: [HealthType], writing: [HealthType]) async throws -> HealthAccess
    /// The system's sheet, over the App; returns once the user is done, also
    /// when they put it off.
    func ask(reading: [HealthType], writing: [HealthType]) async throws
    /// What each of `days`, which follow one another, comes to for a type
    /// with numbers; every moment once, however many devices recorded it.
    func totals(_ type: HealthType, _ days: [HealthDay]) async throws -> [HealthTotal?]
    /// Every record that touches the time between the two.
    func records(_ type: HealthType, touching from: Date, _ to: Date) async throws -> [HealthSample]
    /// The first `limit` records that start from `from` up to before `to`.
    func records(_ type: HealthType, from: Date, to: Date, limit: Int) async throws -> [HealthSample]
    /// The newest `limit` records, the newest first.
    func latest(_ type: HealthType, limit: Int) async throws -> [HealthSample]
    /// All of them or none; answers their ids, in this order.
    func write(_ type: HealthType, _ entries: [HealthEntry], app: String) async throws -> [String]
    /// Removes those of `ids` that `app` wrote and says how many.
    func remove(_ type: HealthType, _ ids: [String], app: String) async throws -> Int
}

extension Health {
    /// Whether the device's user allowed all that the App is granted.
    public static func isConsented(_ app: AppScope, _ consents: NativeConsentStore) -> Bool {
        guard let params = app.nativeGrants.params(capability),
            let scope = NativeConsent.scope(capability, params: params)
        else { return false }
        return consents.isConsented(appId: app.appId, capability: capability, scope: scope)
    }
}

/// `hatch.native.health.*` for one run of an App (`docs/health.md`). That the
/// device's user consented to the types granted is checked before a call
/// gets here (`HostBridge`).
public final class HealthCalls: NativeCapabilityHandler {
    static let callsPerMinute = 60

    private let store: any HealthStore
    /// Whether the device's user consented to what the App is granted.
    private let isConsented: @Sendable (AppScope) -> Bool
    /// Whether the system's sheet may show: the App has a window, and the
    /// user looks at it.
    private let asking: @MainActor @Sendable () -> Bool
    /// Whether the account the App runs for is signed in, with the token the
    /// App was started with.
    private let isSignedIn: @MainActor @Sendable () -> Bool
    /// Whether this run of the App goes on.
    private let isRunning: @MainActor @Sendable () -> Bool
    private let now: @Sendable () -> Date
    @MainActor private var recent: [Date] = []
    /// The system's question, which calls made meanwhile wait for.
    @MainActor private var question: Task<Void, any Error>?

    public init(
        store: any HealthStore, isConsented: @escaping @Sendable (AppScope) -> Bool,
        isSignedIn: @escaping @MainActor @Sendable () -> Bool,
        asking: @escaping @MainActor @Sendable () -> Bool, isRunning: @escaping @MainActor @Sendable () -> Bool,
        now: @escaping @Sendable () -> Date = { Date() }
    ) {
        self.store = store
        self.isConsented = isConsented
        self.isSignedIn = isSignedIn
        self.asking = asking
        self.isRunning = isRunning
        self.now = now
    }

    public var methods: Set<String> { ["status", "request", "daily", "samples", "latest", "write", "remove"] }
    public var withoutConsent: Set<String> { ["status"] }

    public func call(_ method: String, _ args: [String: Any], scope: AppScope) async -> [String: Any] {
        // JSON values, carried across the actor hop as such.
        nonisolated(unsafe) let args = args
        nonisolated(unsafe) let answer = await answer(method, args, scope)
        return answer
    }

    @MainActor
    private func answer(_ method: String, _ args: [String: Any], _ scope: AppScope) async -> [String: Any] {
        let granted = scope.nativeGrants.params(Health.capability) ?? [:]
        let reading = HealthType.named(granted["read"] ?? [])
        let writing = HealthType.named(granted["write"] ?? []).filter(\.isWritable)
        do {
            var out: [String: Any]
            switch method {
            case "status":
                out = try await status(reading, writing)
                out["consent"] = isConsented(scope)
            case "request":
                let access = try await settle(reading, writing).access
                out = json(access, reading, writing).merging(["answered": access.asked]) { $1 }
            default:
                out = try await use(method, args, scope, reading, writing)
            }
            out["ok"] = true
            return out
        } catch let error as PlatformError {
            return HostBridge.refuse(error.code, error.message)
        } catch {
            return HostBridge.refuse("internal", String(describing: error))
        }
    }

    @MainActor
    private func status(_ reading: [HealthType], _ writing: [HealthType]) async throws -> [String: Any] {
        do {
            let access = try await store.access(reading: reading, writing: writing)
            return json(access, reading, writing).merging(["available": true]) { $1 }
        } catch let error as PlatformError where error.code == "unavailable" {
            return ["available": false, "reason": "restricted", "read": [:], "write": [:]]
        }
    }

    /// iOS never says whether the user lets an app read.
    private func json(_ access: HealthAccess, _ reading: [HealthType], _ writing: [HealthType]) -> [String: Any] {
        func map(_ types: [HealthType], _ value: (HealthType) -> Any?) -> [String: Any] {
            Dictionary(uniqueKeysWithValues: types.compactMap { type in value(type).map { (type.rawValue, $0) } })
        }
        var out: [String: Any] = [
            "read": map(reading) { _ in access.asked ? "unknown" : "not-asked" },
            "write": map(writing) { (access.writing[$0] ?? .notAsked).rawValue },
        ]
        let from = map(reading) { access.readableFrom[$0].map(Health.milliseconds) }
        if !from.isEmpty { out["readableFrom"] = from }
        return out
    }

    /// Has the system ask the user, when it did not about each type; a
    /// refusal is an answer too. Throws `not_in_front` where it cannot.
    /// `waited`: for the user, who may have taken any time.
    @MainActor
    private func settle(_ reading: [HealthType], _ writing: [HealthType]) async throws
        -> (access: HealthAccess, waited: Bool)
    {
        let access = try await store.access(reading: reading, writing: writing)
        guard !access.asked else { return (access, false) }
        if question == nil {
            guard asking() else {
                throw PlatformError(
                    code: "not_in_front", message: "The user is asked about health data only while the App is on screen.")
            }
            question = Task { [store] in try await store.ask(reading: reading, writing: writing) }
        }
        defer { question = nil }
        try await question?.value
        return (try await store.access(reading: reading, writing: writing), true)
    }

    /// The bridge checked the consent before the call. Since then the user may
    /// have withdrawn it or signed out, or the instance ended the session,
    /// which leaves the consent as it is.
    @MainActor
    private func checkStanding(_ scope: AppScope) throws {
        guard isSignedIn() else { throw PlatformError(code: "unavailable", message: "The session ended.") }
        guard isConsented(scope) else {
            throw PlatformError(
                code: "not_consented", message: "The user of this device no longer allows health data for this App.")
        }
    }

    @MainActor
    private func use(
        _ method: String, _ args: [String: Any], _ scope: AppScope, _ reading: [HealthType], _ writing: [HealthType]
    ) async throws -> [String: Any] {
        let type = try Health.type(args)
        let writes = method == "write" || method == "remove"
        guard (writes ? writing : reading).contains(type) else {
            throw PlatformError(
                code: "type_not_granted",
                message: "This App was not granted to \(writes ? "write" : "read") \(type.rawValue).")
        }
        let now = now()
        // Before the system asks: what makes no sense never shows its sheet.
        let run = try prepare(method, args, type, scope.appId, now)
        recent.removeAll { now.timeIntervalSince($0) >= 60 }
        guard recent.count < Self.callsPerMinute else {
            throw PlatformError(
                code: "busy", message: "An App may use health data \(Self.callsPerMinute) times a minute.")
        }
        recent.append(now)
        let (access, waited) = try await settle(reading, writing)
        guard access.asked else {
            throw PlatformError(code: "not_in_front", message: "The user did not answer the system's question.")
        }
        guard !writes || access.writing[type] == .allowed else {
            throw PlatformError(code: "not_allowed", message: "The user does not let Hatch write \(type.rawValue).")
        }
        try checkStanding(scope)
        // Without a question a call goes on after the App: the user may have
        // closed it right after they saved in it.
        guard !waited || isRunning() else { throw PlatformError(code: "unavailable", message: "The App stopped.") }
        let answer = try await run()
        if !writes { try checkStanding(scope) }
        return answer
    }

    @MainActor
    private func prepare(_ method: String, _ args: [String: Any], _ type: HealthType, _ app: String, _ now: Date)
        throws -> @MainActor () async throws -> [String: Any]
    {
        let store = store
        switch method {
        case "daily":
            let days = try Health.days(args, of: type, now: now, zone: .current)
            return { ["days": HealthDay.json(days, try await Self.totals(store, type, days), of: type)] }
        case "samples":
            let page = try Health.page(args, now: now)
            return {
                let found = try await store.records(
                    type, from: page.from, to: page.to, limit: page.limit + page.seen.count + 1)
                let cut = page.cut(found)
                return ["samples": cut.samples.map { $0.json(type, for: app) }, "next": cut.next ?? NSNull()]
            }
        case "latest":
            return { ["sample": try await Self.latest(store, type)?.json(type, for: app) ?? NSNull()] }
        case "write":
            let entries = try Health.entries(args, of: type, now: now)
            return { ["ids": try await store.write(type, entries, app: app)] }
        default:
            let ids = try Health.ids(args)
            return { ["removed": try await store.remove(type, ids, app: app)] }
        }
    }

    /// The newest record with a value, however many without one are newer.
    @MainActor
    private static func latest(_ store: any HealthStore, _ type: HealthType) async throws -> HealthSample? {
        var limit = 1
        while true {
            let found = try await store.latest(type, limit: limit)
            if let sample = found.first(where: { $0.value != nil }) { return sample }
            guard found.count >= limit else { return nil }
            limit *= 10
        }
    }

    @MainActor
    private static func totals(_ store: any HealthStore, _ type: HealthType, _ days: [HealthDay]) async throws
        -> [HealthTotal?]
    {
        guard let first = days.first, let last = days.last else { return [] }
        switch type.kind {
        case .sleep:
            let records = try await store.records(type, touching: first.start, last.end)
            return SleepTotal.nights(records, days)
        case .period, .workout:
            return HealthDay.covered(days, by: try await store.records(type, touching: first.start, last.end))
        default: return try await store.totals(type, days)
        }
    }
}
