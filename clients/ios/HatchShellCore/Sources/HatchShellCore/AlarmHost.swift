import Foundation
import HatchAppCore

/// Whether an alarm set now would ring, and why not as the user expects
/// (`reasons`, in `docs/alarms.md`).
public struct AlarmReadiness: Equatable, Sendable {
    public enum State: String, Sendable {
        case ready
        /// It rings, but not as the user expects.
        case limited
        /// The system asks the user as the first alarm is set.
        case unasked
        /// It would not ring.
        case denied
    }

    public let state: State
    public let reasons: [String]

    /// The user does not let Hatch set the system's alarms.
    public static let alarmsOff = AlarmReadiness(.denied, reasons: ["alarms-off"])

    public init(_ state: State, reasons: [String] = []) {
        self.state = state
        self.reasons = reasons
    }

    var rings: Bool { state == .ready || state == .limited }
}

/// The system's alarms, which it rings by itself: it calls nobody, and it
/// alone knows which ring.
@MainActor
public protocol AlarmSystem: AnyObject {
    /// Those the system has for Hatch. Throws when it does not say.
    func held() throws -> [UUID: AlarmPhase]
    /// Has the system ring `alarm` as its record says, as `id`, which it
    /// never had. Called only once `ready` says that it rings.
    func set(_ id: UUID, _ alarm: KeptAlarm, of account: DeviceAccount) async -> AlarmOutcome
    /// The system forgets the alarm, also one that rings now.
    func cancel(_ id: UUID)
    /// Ends the ringing alone: a repeating one goes on.
    func silence(_ id: UUID)
    /// `asking`: the system's question may show, over the App that sets one.
    func ready(asking: Bool) async -> AlarmReadiness
}

public enum AlarmPhase: Sendable {
    case waiting
    case ringing
}

public enum AlarmOutcome: Sendable {
    case set
    /// The user does not let the app set alarms.
    case denied
    /// The system keeps no more of them.
    case full
    case failed
}

/// The Apps' alarms on this device (`docs/alarms.md`), of every instance.
/// What is kept here is the truth: what the system has is compared with it
/// (`settle`), one it misses is set again, and one that is not kept goes.
///
/// An alarm outlives an expired session, for the same account, but not a
/// sign-out, another account's sign-in, or the end of the App's grant or of
/// the user's consent.
@MainActor
public final class AlarmHost {
    public static let perApp = 20
    /// Of all Apps and instances. Apple gives no number for what the system
    /// takes: beyond that, `AlarmOutcome.full` says so.
    public static let perDevice = 200

    /// What the app tells it.
    public struct Shell {
        let session: (_ origin: String) -> (token: String, user: HostUser)?
        /// Whether the user's consent stands; nil when that cannot be read
        /// now.
        let consented: (DeviceAccount, _ appId: String) -> Bool?
        /// Whether the user signed out of the instance, maybe in a run of the
        /// app before that could not end the sign-out.
        let signedOut: (_ origin: String) -> Bool
        let now: () -> Int
        let zone: () -> TimeZone
        let failed: (Error) -> Void

        public init(
            session: @escaping (_ origin: String) -> (token: String, user: HostUser)?,
            consented: @escaping (DeviceAccount, _ appId: String) -> Bool?,
            signedOut: @escaping (_ origin: String) -> Bool,
            now: @escaping () -> Int = { Int(Date().timeIntervalSince1970 * 1000) },
            zone: @escaping () -> TimeZone = { .autoupdatingCurrent }, failed: @escaping (Error) -> Void = { _ in }
        ) {
            self.session = session
            self.consented = consented
            self.signedOut = signedOut
            self.now = now
            self.zone = zone
            self.failed = failed
        }
    }

    private let files: AlarmFiles
    private let system: AlarmSystem
    private let shell: Shell
    private var books: [DeviceAccount: [KeptAlarm]] = [:]
    /// Files that are still to be read: at first all, then those that could
    /// not be. Nil until it is known which there are.
    private var unread: Set<URL>?
    /// Accounts whose file is not what `books` says: written again with the
    /// next change.
    private var unwritten: Set<DeviceAccount> = []
    /// The last change: the next one comes after it, with its write and what
    /// the system is told.
    private var last: Task<Void, Never>?

    public init(directories: InstanceDirectories, system: AlarmSystem, shell: Shell) {
        files = AlarmFiles(directories: directories)
        self.system = system
        self.shell = shell
    }

    /// Runs `change` alone, with what the device kept read.
    private func inTurn<T>(_ change: @escaping @MainActor () async -> T) async -> T {
        let before = last
        let mine = Task {
            await before?.value
            await load()
            return await change()
        }
        last = Task { _ = await mine.value }
        return await mine.value
    }

    // MARK: - What an App asks for

    /// Sets `alarm` of the App, in place of one with its id. Throws
    /// `PlatformError` with a code of `docs/alarms.md`.
    public func set(_ account: DeviceAccount, _ app: AppScope, slug: String, _ alarm: Alarm, asking: Bool) async throws
        -> AlarmRecord
    {
        // Before the user is asked anything.
        _ = try first(alarm)
        switch await system.ready(asking: asking).state {
        case .denied: throw Self.denied
        case .unasked:
            // Nobody could be asked: it would not ring.
            throw PlatformError(
                code: "not_in_front",
                message: "The system has to ask the user first, which it does while the App is on screen.")
        case .ready, .limited: break
        }
        return try await inTurn { [self] in
            // Task's errors are untyped: carried as a value.
            await Result { try await setNow(account, app, slug, alarm) }
        }.get()
    }

    private func setNow(_ account: DeviceAccount, _ app: AppScope, _ slug: String, _ alarm: Alarm) async throws
        -> AlarmRecord
    {
        // Signed out while the user was asked: nothing is written for that
        // account any more.
        guard shell.session(account.origin)?.user.id == account.user else {
            throw PlatformError(code: "unavailable", message: "The App stopped.")
        }
        guard shell.consented(account, app.appId) == true else {
            throw PlatformError(
                code: "not_consented", message: "The user of this device no longer allows alarms for this App.")
        }
        // Counted from now: the user may have taken a while.
        let record = try first(alarm)
        let unkept = PlatformError(code: "internal", message: "The device could not keep the alarm.")
        guard isRead(account) else { throw unkept }
        let kept = books[account] ?? []
        let old = kept.first { $0.isFor(app.appId, alarm.id) }
        let others = kept.filter { !$0.isFor(app.appId, alarm.id) }
        let held = held()
        guard others.filter({ $0.appId == app.appId && isLeft($0, held) }).count < Self.perApp else {
            throw PlatformError(code: "too_many", message: "An App has at most \(Self.perApp) alarms on a device.")
        }
        let elsewhere = books.filter { $0.key != account }.values.joined()
        guard (others + elsewhere).filter({ isLeft($0, held) }).count < Self.perDevice else { throw Self.full }
        let new = KeptAlarm(
            appId: app.appId, appName: app.appName, slug: slug, record: record, system: UUID(), before: old?.all ?? [])
        do {
            try save(others + [new], of: account)
        } catch {
            shell.failed(error)
            throw unkept
        }
        let outcome = await system.set(new.system, new, of: account)
        guard outcome == .set else {
            // The one before it, if any, is still set.
            keep(kept, of: account)
            switch outcome {
            case .full: throw Self.full
            case .denied: throw Self.denied
            default: throw PlatformError(code: "internal", message: "The system did not take the alarm.")
            }
        }
        forgetReplaced(new, of: account)
        return record
    }

    private static let denied = PlatformError(
        code: "system_denied", message: "This device does not let Hatch ring alarms: see status().")
    private static let full = PlatformError(code: "too_many", message: "This device keeps no more alarms.")

    private func first(_ alarm: Alarm) throws -> AlarmRecord {
        guard let record = AlarmRecord.first(alarm, now: shell.now(), zone: shell.zone()) else {
            throw PlatformError(code: "invalid_argument", message: "The alarm's time is past.")
        }
        return record
    }

    /// The App's alarms, the next one first. Nobody says when one rang, so
    /// they are read as they are now.
    public func list(_ account: DeviceAccount, _ appId: String) async -> [AlarmRecord] {
        await inTurn { [self] in
            let held = held()
            return (books[account] ?? []).filter { $0.appId == appId }.compactMap { next($0, held) }
                .sorted { ($0.next, $0.alarm.id) < ($1.next, $1.alarm.id) }
        }
    }

    /// Removes the alarm, also one that rings now. Throws `PlatformError`
    /// when it stays, since that could not be written.
    public func remove(_ account: DeviceAccount, _ appId: String, _ id: String) async throws {
        try await inTurn { [self] () -> Result<Void, PlatformError> in
            let kept = books[account] ?? []
            guard let alarm = kept.first(where: { $0.isFor(appId, id) }) else {
                // Not known to be none.
                return isRead(account) ? .success(()) : .failure(Self.unremoved)
            }
            // Whatever becomes of the rest.
            let held = held()
            for ringing in alarm.all where held?[ringing] == .ringing { system.silence(ringing) }
            do {
                try save(kept.filter { !$0.isFor(appId, id) }, of: account)
            } catch {
                shell.failed(error)
                return .failure(Self.unremoved)
            }
            alarm.all.forEach(system.cancel)
            return .success(())
        }.get()
    }

    private static let unremoved = PlatformError(code: "internal", message: "The device could not remove the alarm.")

    public func ready() async -> AlarmReadiness { await system.ready(asking: false) }

    func isConsented(_ account: DeviceAccount, _ appId: String) -> Bool { shell.consented(account, appId) == true }

    /// Whether any App has alarms; nil until that is known.
    public var any: Bool? { books.isEmpty ? (unread?.isEmpty == true ? false : nil) : true }

    /// The Apps of `account` with alarms.
    public func apps(_ account: DeviceAccount) async -> Set<String> {
        await inTurn { [self] in Set((books[account] ?? []).map(\.appId)) }
    }

    // MARK: - What ends them

    /// The App's grant or the user's consent ended.
    public func withdrawn(_ account: DeviceAccount, _ appId: String) async {
        await inTurn { [self] in drop { $0 == account && $1.appId == appId } }
    }

    /// Every account of `origin`, but for `except` who signed in to it now:
    /// a sign-out, or another account's sign-in.
    public func signedOut(_ origin: String, except: String? = nil) async {
        await inTurn { [self] in
            drop { account, _ in account.origin == origin && account.user != except }
            // Those that cannot be read go unread: `settle` then finds what
            // the system has of them kept nowhere.
            for file in unread ?? [] where files.isFile(file, of: origin) {
                if let except, files.isFile(file, of: DeviceAccount(origin: origin, user: except)) { continue }
                do {
                    try files.delete(file)
                    unread?.remove(file)
                } catch {
                    shell.failed(error)
                }
            }
            await compare()
        }
    }

    /// The App is called `name` now, at `slug`. The system was told its name
    /// with each alarm, so they are set again.
    public func renamed(_ account: DeviceAccount, _ appId: String, name: String, slug: String) async {
        await inTurn { [self] in
            let held = held()
            @MainActor func isOld(_ alarm: KeptAlarm) -> Bool {
                alarm.appId == appId && next(alarm, held) != nil && (alarm.appName != name || alarm.slug != slug)
            }
            guard books[account]?.contains(where: isOld) == true, await system.ready(asking: false).rings else { return }
            for var alarm in books[account] ?? [] where isOld(alarm) {
                alarm.appName = name
                alarm.slug = slug
                await setAgain(alarm, of: account)
            }
        }
    }

    private func drop(_ gone: (DeviceAccount, KeptAlarm) -> Bool) {
        for (account, kept) in books {
            let dropped = kept.filter { gone(account, $0) }
            guard !dropped.isEmpty else { continue }
            dropped.flatMap(\.all).forEach(system.cancel)
            keep(kept.filter { !gone(account, $0) }, of: account)
        }
    }

    // MARK: - The system's side

    /// Compares what the system has with what is kept: as the app starts or
    /// comes to the front, and once the user's permission or the system's
    /// alarms changed.
    public func settle() async {
        await inTurn { [self] in await compare() }
    }

    private func compare() async {
        guard let held = held() else { return }
        if unread?.isEmpty == true {
            let known = Set(books.values.joined().flatMap(\.all))
            for id in held.keys where !known.contains(id) { system.cancel(id) }
        }
        var missing: [(DeviceAccount, KeptAlarm)] = []
        for (account, kept) in books {
            let left = kept.compactMap { alarm -> KeptAlarm? in
                var alarm = alarm
                alarm.before = ringOn(alarm.before, held)
                let settled = settle(alarm, held)
                if let next = settled.keeps {
                    alarm.record = next
                    if held[alarm.system] == nil { missing.append((account, alarm)) }
                    return alarm
                }
                // Over: kept while it can still be ended. The system may be
                // about to ring one that is only just due.
                if held[alarm.system] == .ringing || !alarm.before.isEmpty { return alarm }
                if settled.rings, held[alarm.system] != nil { return alarm }
                if held[alarm.system] != nil { system.cancel(alarm.system) }
                return nil
            }
            if left != kept { keep(left, of: account) }
        }
        // Where the user was not asked yet, setting one would ask.
        guard !missing.isEmpty, await system.ready(asking: false).rings else { return }
        for (account, alarm) in missing { await setAgain(alarm, of: account) }
    }

    /// Has the system ring a kept alarm as `alarm` says now, in place of what
    /// it had for it. Where it does not take it, what was kept stays, and is
    /// tried again.
    private func setAgain(_ alarm: KeptAlarm, of account: DeviceAccount) async {
        let kept = books[account] ?? []
        guard let at = kept.firstIndex(where: { $0.isFor(alarm.appId, alarm.record.alarm.id) }) else { return }
        var new = alarm
        new.system = UUID()
        new.before = kept[at].all
        var next = kept
        next[at] = new
        do {
            try save(next, of: account)
        } catch {
            return shell.failed(error)
        }
        guard await system.set(new.system, new, of: account) == .set else { return keep(kept, of: account) }
        forgetReplaced(new, of: account)
    }

    /// The system has `alarm`: of those before it only the newest that rings
    /// stays, until it ends.
    private func forgetReplaced(_ alarm: KeptAlarm, of account: DeviceAccount) {
        guard !alarm.before.isEmpty, let held = held() else { return }
        let before = ringOn(alarm.before, held)
        keep(
            (books[account] ?? []).map {
                guard $0.system == alarm.system else { return $0 }
                var alarm = $0
                alarm.before = before
                return alarm
            }, of: account)
    }

    /// Of the system's alarms that another took the place of, newest first,
    /// the one that rings on: the others go, or an App that sets one anew
    /// each time it rings would have ever more of them ring.
    private func ringOn(_ replaced: [UUID], _ held: [UUID: AlarmPhase]) -> [UUID] {
        let left = replaced.first { held[$0] == .ringing }
        for id in replaced where id != left && held[id] != nil { system.cancel(id) }
        return left.map { [$0] } ?? []
    }

    private func held() -> [UUID: AlarmPhase]? {
        do {
            return try system.held()
        } catch {
            shell.failed(error)
            return nil
        }
    }

    /// What becomes of the alarm now. `held` is what the system has; where
    /// it does not say, nobody knows that the alarm rang.
    private func settle(_ alarm: KeptAlarm, _ held: [UUID: AlarmPhase]?) -> AlarmRecord.Settled {
        alarm.record.settle(
            now: shell.now(), zone: shell.zone(), waiting: held.map { $0[alarm.system] == .waiting } ?? true)
    }

    /// The alarm as it is now; nil when it is over.
    private func next(_ alarm: KeptAlarm, _ held: [UUID: AlarmPhase]?) -> AlarmRecord? { settle(alarm, held).keeps }

    /// Whether the alarm takes one of the places there are: it is to come, or
    /// the system still has one for it, which may ring.
    private func isLeft(_ alarm: KeptAlarm, _ held: [UUID: AlarmPhase]?) -> Bool {
        next(alarm, held) != nil || held.map { held in alarm.all.contains { held[$0] != nil } } ?? true
    }

    // MARK: - What is kept

    /// Reads what could not be read before, and writes what could not be
    /// written.
    private func load() async {
        for account in unwritten { keep(books[account] ?? [], of: account) }
        do {
            unread = try unread ?? Set(files.all())
        } catch {
            return shell.failed(error)
        }
        var found = false
        for file in unread ?? [] {
            do {
                if let (account, alarms) = try files.read(file) {
                    books[account] = alarms.isEmpty ? nil : alarms
                }
            } catch let error as AlarmFiles.Damaged {
                // It never reads again: its alarms are lost.
                shell.failed(error)
            } catch {
                shell.failed(error)
                continue
            }
            unread?.remove(file)
            found = true
        }
        guard found else { return }
        // What ended them could not be written then, or the app stopped
        // first.
        drop { account, alarm in
            let user = shell.session(account.origin)?.user.id
            return shell.signedOut(account.origin) || (user != nil && user != account.user)
                || shell.consented(account, alarm.appId) == false
        }
        await compare()
    }

    /// Whether what is kept of `account` is known.
    private func isRead(_ account: DeviceAccount) -> Bool {
        guard let unread else { return false }
        return !unread.contains { files.isFile($0, of: account) }
    }

    private func save(_ alarms: [KeptAlarm], of account: DeviceAccount) throws {
        try files.write(alarms, of: account)
        unwritten.remove(account)
        books[account] = alarms.isEmpty ? nil : alarms
    }

    /// `save` for a change that stands whether or not it could be written.
    private func keep(_ alarms: [KeptAlarm], of account: DeviceAccount) {
        do {
            try save(alarms, of: account)
        } catch {
            shell.failed(error)
            unwritten.insert(account)
            books[account] = alarms.isEmpty ? nil : alarms
        }
    }
}

/// `hatch.native.alarm.*` for one run of an App of `account`
/// (`docs/alarms.md`).
public final class AlarmCalls: NativeCapabilityHandler {
    private let host: AlarmHost
    private let account: DeviceAccount
    private let slug: String
    /// Whether the system's question may show: the App has a window, and the
    /// user looks at it.
    private let asking: @MainActor @Sendable () -> Bool

    public init(host: AlarmHost, account: DeviceAccount, slug: String, asking: @escaping @MainActor @Sendable () -> Bool) {
        self.host = host
        self.account = account
        self.slug = slug
        self.asking = asking
    }

    public var methods: Set<String> { ["set", "list", "remove", "status"] }
    public var withoutConsent: Set<String> { ["list", "remove", "status"] }

    public func call(_ method: String, _ args: [String: Any], scope: AppScope) async -> [String: Any] {
        // JSON values, carried across the actor hop as such.
        nonisolated(unsafe) let args = args
        nonisolated(unsafe) let answer = await answer(method, args, scope)
        return answer
    }

    @MainActor
    private func answer(_ method: String, _ args: [String: Any], _ scope: AppScope) async -> [String: Any] {
        do {
            switch method {
            case "set":
                let alarm = try Alarm.read(args)
                let record = try await host.set(account, scope, slug: slug, alarm, asking: asking())
                return ["ok": true, "alarm": record.json]
            case "list":
                return ["ok": true, "alarms": await host.list(account, scope.appId).map(\.json)]
            case "remove":
                guard let id = Alarm.id(args["id"]) else {
                    return HostBridge.refuse("invalid_argument", "remove needs the alarm's id.")
                }
                try await host.remove(account, scope.appId, id)
                return ["ok": true]
            default:
                let ready = await host.ready()
                return [
                    "ok": true, "consent": host.isConsented(account, scope.appId), "system": ready.state.rawValue,
                    "reasons": ready.reasons,
                ]
            }
        } catch let error as PlatformError {
            return HostBridge.refuse(error.code, error.message)
        } catch {
            return HostBridge.refuse("internal", String(describing: error))
        }
    }
}
