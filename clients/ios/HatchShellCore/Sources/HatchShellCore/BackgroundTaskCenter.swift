import Foundation
import HatchAppCore
import OSLog

/// Why the system gives Hatch no time in the background now.
public enum BackgroundTaskObstacle: String, Sendable {
    /// The user turned background refresh off, for Hatch or altogether.
    case refreshOff = "refresh-off"
    /// The device does not let the user turn it on (a managed device).
    case restricted
    /// Low Power Mode pauses it.
    case lowPower = "low-power"
}

/// The system's side: when it wakes the app for tasks.
@MainActor
public protocol BackgroundTaskSystem: AnyObject {
    /// Asks for time no sooner than `date`; nil takes the request back.
    func wake(at date: Date?)
    var obstacle: BackgroundTaskObstacle? { get }
}

/// A signed-in account of an instance: the session its tasks run with, and
/// where it keeps what its Apps save, which goes when it signs out.
public struct BackgroundTaskAccount {
    public let token: String
    public let directory: URL

    public init(token: String, directory: URL) {
        self.token = token
        self.directory = directory
    }
}

/// The Apps' side: the signed-in instances, and what runs an App.
@MainActor
public protocol BackgroundTaskApps: AnyObject {
    var taskOrigins: [String] { get }
    func taskAccount(_ origin: String) -> BackgroundTaskAccount?
    /// Runs the task until it ends or the run is cancelled, in which case
    /// it returns once the App's engine is stopped.
    func runTask(_ request: BackgroundTaskRequest) async -> BackgroundTaskResult
    /// What was behind a failed run of the App, asked of its instance, which
    /// has `seconds` to answer: nil when it is the App's own failure.
    func behindFailure(_ origin: String, appId: String, within seconds: TimeInterval) async -> BackgroundTaskResult?
}

/// The background tasks Apps registered on this device
/// (`docs/background-tasks.md`): it keeps their lists per instance and
/// account, runs those that are due while the system gives time, one at a
/// time, and tells the system when it needs time next.
@MainActor
public final class BackgroundTaskCenter {
    nonisolated private static let log = Logger(subsystem: "app.hatch.mobile", category: "background-tasks")
    /// What is left of the window for saving how a run ended.
    static let spare = 1500

    struct App: Codable, Equatable {
        var deploymentId: String
        var tasks: [BackgroundTaskRecord]
    }

    private struct Run {
        let id = UUID()
        let key: BackgroundSchedule.Key
        let token: String
        let startedAt: Int
        let work: Task<BackgroundTaskResult, Never>
    }

    /// One stretch of the system's time.
    private final class Window {}

    private unowned let apps: BackgroundTaskApps
    private let system: BackgroundTaskSystem
    /// The one App of an app made for it. A build for another App under the
    /// same bundle id may have left that App's tasks: they do not run.
    private let onlyApp: String?
    private let now: () -> Int
    private var run: Run?
    /// The last App that ran: its engine may still be stopping once its run
    /// is written down.
    private var last: Run?
    /// Asks what was behind the failure of the run under way.
    private var check: Task<BackgroundTaskResult?, Never>?
    /// Nil once the system took its time back, also while the last run or
    /// check still ends.
    private var window: Window?
    /// Not run again in this window.
    private var tried: Set<BackgroundSchedule.Key> = []

    public init(
        apps: BackgroundTaskApps, system: BackgroundTaskSystem, onlyApp: String? = nil,
        now: @escaping () -> Int = { Int(Date().timeIntervalSince1970 * 1000) }
    ) {
        self.apps = apps
        self.system = system
        self.onlyApp = onlyApp
        self.now = now
    }

    // MARK: - An App's calls

    /// `hatch.native.background-task.set`: `declared` is the App's whole
    /// list. `token` is the session its engine runs with: one that ended
    /// changes nothing.
    public func set(
        _ origin: String, token: String, appId: String, deploymentId: String, _ args: [String: Any]
    ) -> [String: Any] {
        guard let account = account(origin, token: token) else { return Self.signedOut }
        let declared: [BackgroundTaskDeclaration]
        do {
            declared = try BackgroundTaskDeclaration.read(args)
        } catch {
            return HostBridge.refuse("invalid_argument", String(describing: error))
        }
        let saved = edit(account) { all in
            let old = all[appId]
            let tasks = BackgroundTaskRecord.merge(
                old?.tasks ?? [], declared: declared, newDeployment: old?.deploymentId != deploymentId, now: now())
            all[appId] = tasks.isEmpty ? nil : App(deploymentId: deploymentId, tasks: tasks)
        }
        guard saved else { return HostBridge.refuse("internal", "The tasks could not be saved.") }
        schedule()
        return ["ok": true]
    }

    /// `hatch.native.background-task.status`.
    public func status(_ origin: String, token: String, appId: String) -> [String: Any] {
        guard let account = account(origin, token: token) else { return Self.signedOut }
        let at = now()
        let obstacle = system.obstacle
        let tasks: [[String: Any]] = (read(account)[appId]?.tasks ?? []).map { task in
            var task = task
            // A run under way is saved as a failure, and has not failed.
            if let previous = task.previous,
                run?.key == BackgroundSchedule.Entry(instance: origin, appId: appId, task: task).key
            {
                task.failures = previous.failures
            }
            let last: Any =
                task.lastRun.map {
                    ["startedAt": $0.startedAt, "endedAt": $0.endedAt, "outcome": $0.outcome.rawValue] as [String: Any]
                } ?? NSNull()
            return [
                "name": task.name, "everyMinutes": task.everyMinutes, "failures": task.failures,
                "dueAt": BackgroundSchedule.due(task, now: at), "lastRun": last,
            ]
        }
        return [
            "ok": true, "available": obstacle == nil, "reason": obstacle?.rawValue ?? NSNull(), "tasks": tasks,
        ]
    }

    private static var signedOut: [String: Any] {
        HostBridge.refuse("unauthenticated", "Sign in to this instance again.")
    }

    // MARK: - The system's time

    /// Tells the system when the first task is due, or that there is none.
    /// Lists that cannot be read now may hold the first: what the system was
    /// asked for before stands.
    public func schedule() {
        do {
            let at = BackgroundSchedule.wake(try entries(load), now: now())
            system.wake(at: at.map { Date(timeIntervalSince1970: Double($0) / 1000) })
        } catch {
            Self.log.error("could not read background tasks: \(String(describing: error), privacy: .public)")
        }
    }

    /// The system gave time until `end`: runs what is due. Returns when
    /// nothing more fits, or once `expire` was called.
    public func runDue(until end: Date) async {
        guard window == nil else { return }
        let window = Window()
        self.window = window
        // Asked for again first: the app may end before this does. iOS used
        // up its request for this window, so one stands in until the lists
        // say when: they may not be readable now.
        system.wake(at: Date(timeIntervalSince1970: Double(now() / 1000 + BackgroundSchedule.skippedWait * 60)))
        schedule()
        let end = Int(end.timeIntervalSince1970 * 1000)
        tried = []
        var skipping: Set<String> = []
        while self.window === window,
            let next = BackgroundSchedule.next(
                entries(), now: now(), left: end - now(), tried: tried, skipping: skipping)
        {
            tried.insert(next.key)
            if await !runTask(next, until: end) { skipping.insert(next.instance) }
        }
        guard self.window === window else { return }
        self.window = nil
        schedule()
    }

    /// False when the task's instance did not answer.
    private func runTask(_ next: BackgroundSchedule.Entry, until end: Int) async -> Bool {
        guard let account = apps.taskAccount(next.instance) else { return true }
        let at = now()
        let limit = min(BackgroundSchedule.runLimit, end - at - Self.spare)
        // Saved before the App starts. A run that cannot be is not made: it
        // would be made again and again.
        guard update(account, next.key, { $0.started(at: at) }) else { return true }
        let request = BackgroundTaskRequest(
            origin: next.instance, appId: next.appId, name: next.task.name, deadline: at + limit,
            limit: Double(limit) / 1000)
        let apps = apps
        let run = Run(key: next.key, token: account.token, startedAt: at, work: Task { await apps.runTask(request) })
        self.run = run
        last = run
        let result = await run.work.value
        // Ended from outside meanwhile, and written down there.
        guard self.run?.id == run.id else { return true }
        switch result {
        case .failed, .timedOut:
            // Without its instance an App can hardly do better.
            let seconds = Double(max(1000, min(BackgroundSchedule.answerLimit, end - now()))) / 1000
            let check = Task { await apps.behindFailure(next.instance, appId: next.appId, within: seconds) }
            self.check = check
            let behind = await check.value
            guard self.run?.id == run.id else { return true }
            return conclude(behind ?? result, of: next, account)
        default: return conclude(result, of: next, account)
        }
    }

    /// False when the task's instance did not answer.
    private func conclude(
        _ result: BackgroundTaskResult, of task: BackgroundSchedule.Entry, _ account: BackgroundTaskAccount
    ) -> Bool {
        switch result {
        case .done: conclude(.done)
        case .failed: conclude(.failed)
        case .timedOut: conclude(.timedOut)
        case .skipped, .unreachable: conclude(.skipped)
        case .gone:
            run = nil
            Self.log.notice("App \(task.appId, privacy: .public) has no background tasks any more")
            _ = edit(account) { $0[task.appId] = nil }
        }
        return result != .unreachable
    }

    /// Writes down how the run under way ended.
    private func conclude(_ outcome: BackgroundTaskOutcome) {
        guard let run else { return }
        self.run = nil
        Self.log.notice(
            "background task \(run.key.name, privacy: .public) of App \(run.key.appId, privacy: .public): \(outcome.rawValue, privacy: .public)"
        )
        // A session that ended took its account's list along, or keeps it
        // for the next sign-in as the start of the run left it.
        guard let account = account(run.key.instance, token: run.token) else { return }
        let ended = now()
        _ = update(account, run.key) {
            // One the App took back and registered again meanwhile is another
            // task, which has not run.
            guard $0.previous != nil, $0.startedAt == run.startedAt else { return $0 }
            return $0.finished(outcome, started: run.startedAt, ended: ended)
        }
    }

    /// The system takes its time back. When this returns, the run under way
    /// is written down as skipped, and its App stops.
    public func expire() {
        window = nil
        stopRun()
        // The skipped task is due again later than the window's start said.
        schedule()
    }

    /// The user opens the App or taps its button: a task's own engine ends
    /// before that goes on, and no other task of the App takes its place.
    public func userOpens(_ origin: String, appId: String) async {
        guard let last, last.key.instance == origin, last.key.appId == appId else { return }
        if run?.id == last.id {
            tried.formUnion(entries().map(\.key).filter { $0.instance == origin && $0.appId == appId })
            stopRun()
        }
        _ = await last.work.value
    }

    /// The instance's session ends.
    public func endAll(_ origin: String) {
        if run?.key.instance == origin { stopRun() }
        schedule()
    }

    private func stopRun() {
        let work = run?.work
        conclude(.skipped)
        work?.cancel()
        check?.cancel()
    }

    // MARK: - The lists

    private func entries() -> [BackgroundSchedule.Entry] { entries(read) }

    /// Those of the signed-in accounts that this app may run, whose lists
    /// `lists` reads.
    private func entries(_ lists: (BackgroundTaskAccount) throws -> [String: App]) rethrows
        -> [BackgroundSchedule.Entry]
    {
        try apps.taskOrigins.flatMap { origin -> [BackgroundSchedule.Entry] in
            guard let account = apps.taskAccount(origin) else { return [] }
            return try lists(account).filter { onlyApp == nil || $0.key == onlyApp }.flatMap { appId, app in
                app.tasks.map { BackgroundSchedule.Entry(instance: origin, appId: appId, task: $0) }
            }
        }
    }

    private func account(_ origin: String, token: String) -> BackgroundTaskAccount? {
        apps.taskAccount(origin).flatMap { $0.token == token ? $0 : nil }
    }

    private func file(_ account: BackgroundTaskAccount) -> URL {
        account.directory.appendingPathComponent("background-tasks.json")
    }

    /// None where the lists cannot be read now.
    private func read(_ account: BackgroundTaskAccount) -> [String: App] { (try? load(account)) ?? [:] }

    /// Throws when the file is there and cannot be read now: it may hold
    /// other Apps' tasks. A damaged one never reads again and counts as
    /// none: its Apps register again when they next start.
    private func load(_ account: BackgroundTaskAccount) throws -> [String: App] {
        let data: Data
        do {
            data = try Data(contentsOf: file(account))
        } catch CocoaError.fileReadNoSuchFile {
            return [:]
        }
        return (try? JSONDecoder().decode([String: App].self, from: data)) ?? [:]
    }

    /// Whether `change` was saved.
    private func edit(_ account: BackgroundTaskAccount, _ change: (inout [String: App]) -> Void) -> Bool {
        do {
            let before = try load(account)
            var all = before
            change(&all)
            guard all != before else { return true }
            try FileManager.default.createDirectory(at: account.directory, withIntermediateDirectories: true)
            var options: Data.WritingOptions = .atomic
            #if os(iOS)
                // Read on a locked device, once it was unlocked since it started.
                options.insert(.completeFileProtectionUntilFirstUserAuthentication)
            #endif
            try JSONEncoder().encode(all).write(to: file(account), options: options)
            return true
        } catch {
            Self.log.error("could not save background tasks: \(String(describing: error), privacy: .public)")
            return false
        }
    }

    /// Changes one task's record; one its App took back stays gone.
    private func update(
        _ account: BackgroundTaskAccount, _ key: BackgroundSchedule.Key,
        _ change: (BackgroundTaskRecord) -> BackgroundTaskRecord
    ) -> Bool {
        edit(account) { all in
            guard let index = all[key.appId]?.tasks.firstIndex(where: { $0.name == key.name }) else { return }
            all[key.appId]!.tasks[index] = change(all[key.appId]!.tasks[index])
        }
    }
}
