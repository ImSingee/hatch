import Foundation

/// The `background-task` capability (`docs/background-tasks.md`): the host
/// calls an App registers its tasks and answers with.
public enum BackgroundTasks {
    public static let capability = "background-task"
    /// `host.params.surface` of an engine started for a task.
    public static let surface = "background-task"
    /// Sent to an App that is open: it runs the task itself.
    public static let event = "hatch.background-task"

    public static let setMethod = "set"
    public static let statusMethod = "status"
    /// The App took the request: it has this task, or at least hears of it.
    public static let startedMethod = "started"
    public static let doneMethod = "done"
    public static func hostCall(_ method: String) -> String { "hatch.native.\(capability).\(method)" }

    /// The most tasks an App registers.
    public static let limit = 8
    /// The shortest and longest interval, in minutes.
    public static let minutes = 15...10080

    /// What the App is told of a run: `host.params.backgroundTask` of an
    /// engine of its own, or the event's data in an App that is open.
    /// `deadline` is when the run ends at the latest, in Unix milliseconds.
    public static func request(id: String, name: String, deadline: Int) -> [String: Any] {
        ["requestId": id, "name": name, "deadline": deadline]
    }
}

/// A task as its App registers it.
public struct BackgroundTaskDeclaration: Equatable, Sendable {
    public let name: String
    public let everyMinutes: Int

    public init(name: String, everyMinutes: Int) {
        self.name = name
        self.everyMinutes = everyMinutes
    }

    /// Reads `set`'s `{ tasks: [{ name, triggers: [{ kind, … }] }] }`, the
    /// App's whole list. Only `{ kind: "interval", everyMinutes }` is known; a
    /// trigger of another kind is one this app does not have, and a task with
    /// no known trigger is left out: it never runs here.
    public static func read(_ args: [String: Any]) throws -> [BackgroundTaskDeclaration] {
        func invalid(_ message: String) -> PlatformError { PlatformError(code: "invalid_argument", message: message) }
        guard let tasks = args["tasks"] as? [Any], tasks.count <= BackgroundTasks.limit else {
            throw invalid("\(BackgroundTasks.hostCall("set")) needs { tasks }, a list of at most \(BackgroundTasks.limit).")
        }
        var names = Set<String>()
        var out: [BackgroundTaskDeclaration] = []
        for task in tasks {
            guard let task = task as? [String: Any], let name = task["name"] as? String, isName(name),
                let triggers = task["triggers"] as? [Any]
            else {
                throw invalid(
                    "A background task needs { name, triggers }; a name is 1 to 64 letters, digits, \"-\" or \"_\".")
            }
            guard names.insert(name).inserted else { throw invalid("The background task \(name) is listed twice.") }
            var every: Int?
            for trigger in triggers {
                guard let trigger = trigger as? [String: Any], let kind = trigger["kind"] as? String else {
                    throw invalid("A trigger of the background task \(name) needs a kind.")
                }
                guard kind == "interval" else { continue }
                guard let value = trigger["everyMinutes"], !JSON.isBool(value), let number = value as? NSNumber,
                    let minutes = Int(exactly: number.doubleValue), BackgroundTasks.minutes.contains(minutes)
                else {
                    throw invalid(
                        "The interval of the background task \(name) must be \(BackgroundTasks.minutes.lowerBound) to \(BackgroundTasks.minutes.upperBound) whole minutes."
                    )
                }
                every = min(every ?? minutes, minutes)
            }
            if let every { out.append(BackgroundTaskDeclaration(name: name, everyMinutes: every)) }
        }
        return out
    }

    static func isName(_ value: String) -> Bool {
        (1...64).contains(value.utf8.count)
            && value.utf8.allSatisfy {
                (0x30...0x39).contains($0) || (0x41...0x5A).contains($0) || (0x61...0x7A).contains($0) || $0 == 0x2D
                    || $0 == 0x5F
            }
    }
}

/// How a run of a task ended.
public enum BackgroundTaskOutcome: String, Codable, Sendable {
    case done
    /// The App said so, or failed.
    case failed
    /// The App ran and did not answer in time.
    case timedOut
    /// Nothing the App did: no network, no answer from its instance, the
    /// system or the user ended the run. The task stays due, and the App's
    /// failures stay as they were.
    case skipped
}

/// A registered task and what became of its runs. Times are Unix
/// milliseconds.
public struct BackgroundTaskRecord: Codable, Equatable, Sendable {
    public struct Run: Codable, Equatable, Sendable {
        public var startedAt: Int
        public var endedAt: Int
        public var outcome: BackgroundTaskOutcome
    }

    public let name: String
    public var everyMinutes: Int
    public var registeredAt: Int
    /// The start of the last run that counts for the interval.
    public var startedAt: Int?
    /// When a run was last tried, counted or not.
    public var triedAt: Int?
    /// Failed runs in a row.
    public var failures = 0
    /// The last run the App did, or failed to do.
    public var lastRun: Run?
    /// While a run is under way: what a skipped one goes back to.
    public var previous: Previous?

    public struct Previous: Codable, Equatable, Sendable {
        public var startedAt: Int?
        public var failures: Int
    }

    public init(name: String, everyMinutes: Int, registeredAt: Int) {
        self.name = name
        self.everyMinutes = everyMinutes
        self.registeredAt = registeredAt
    }

    /// The record while a run is under way, saved before the App starts: a
    /// run that never ends (the App took the whole client down) has counted
    /// as a failure, and is not tried again at once.
    public func started(at now: Int) -> BackgroundTaskRecord {
        var record = self
        record.previous = Previous(startedAt: startedAt, failures: failures)
        record.startedAt = now
        record.triedAt = now
        record.failures += 1
        return record
    }

    /// The record after the run under way, from `started` to `ended`.
    public func finished(_ outcome: BackgroundTaskOutcome, started: Int, ended: Int) -> BackgroundTaskRecord {
        var record = self
        let before = previous ?? Previous(startedAt: startedAt, failures: failures)
        record.previous = nil
        record.triedAt = ended
        guard outcome != .skipped else {
            record.startedAt = before.startedAt
            record.failures = before.failures
            return record
        }
        record.startedAt = started
        record.failures = outcome == .done ? 0 : before.failures + 1
        record.lastRun = Run(startedAt: started, endedAt: ended, outcome: outcome)
        return record
    }

    /// The App's tasks after it registered `declared`, its whole list. A
    /// name that stays keeps its times, so an App opened often is still due
    /// in time; a new deployment is given a new start with its failures.
    public static func merge(
        _ records: [BackgroundTaskRecord], declared: [BackgroundTaskDeclaration], newDeployment: Bool, now: Int
    ) -> [BackgroundTaskRecord] {
        declared.map { task in
            guard var record = records.first(where: { $0.name == task.name }) else {
                return BackgroundTaskRecord(name: task.name, everyMinutes: task.everyMinutes, registeredAt: now)
            }
            record.everyMinutes = task.everyMinutes
            if newDeployment {
                record.failures = 0
                record.previous?.failures = 0
            }
            return record
        }
    }
}

/// When tasks run, the same on every phone: the cases both shells are
/// tested with are `clients/phone-core/fixtures/background-tasks/schedule.json`.
public enum BackgroundSchedule {
    /// The longest one run takes, and the least time worth starting one in.
    public static let runLimit = 25_000
    public static let leastTime = 10_000
    /// How long an instance has to describe a task's App; one that takes
    /// longer does not answer. Less than the shortest run, and two such
    /// instances leave the time for a run on another.
    public static let answerLimit = 6_000
    /// Failures in a row after which a task's interval doubles with each.
    public static let failuresBeforeSlower = 3
    /// The longest interval failures lead to, in minutes, unless the App
    /// asked for a longer one.
    public static let slowest = 1440
    /// A skipped task asks to be woken for no sooner than this, in minutes.
    public static let skippedWait = 15

    /// One App's task, and whose it is.
    public struct Entry: Equatable, Sendable {
        public let instance: String
        public let appId: String
        public let task: BackgroundTaskRecord

        public init(instance: String, appId: String, task: BackgroundTaskRecord) {
            self.instance = instance
            self.appId = appId
            self.task = task
        }

        public var key: Key { Key(instance: instance, appId: appId, name: task.name) }
    }

    public struct Key: Hashable, Sendable {
        public let instance: String
        public let appId: String
        public let name: String
    }

    static func interval(_ task: BackgroundTaskRecord) -> Int {
        let slower = task.failures - failuresBeforeSlower + 1
        guard slower > 0 else { return task.everyMinutes }
        // Past 10 doublings any interval is over the longest one.
        return min(task.everyMinutes << min(slower, 10), max(slowest, task.everyMinutes))
    }

    /// When the task is due: an interval after its last run began, or after
    /// it was registered. A time that lies ahead comes from a clock that was
    /// set back: it says nothing, and the task is due.
    public static func due(_ task: BackgroundTaskRecord, now: Int) -> Int {
        let last = task.startedAt ?? task.registeredAt
        return last > now ? now : last + interval(task) * 60_000
    }

    /// When the task was last tried; one that lies ahead says nothing either.
    private static func tried(_ task: BackgroundTaskRecord, now: Int) -> Int? {
        task.triedAt.flatMap { $0 <= now ? $0 : nil }
    }

    /// The task to run now, with `left` milliseconds to run it in, or nil:
    /// of those due, the one that waited longest since it was due or last
    /// tried. `tried` had their turn in this window; `skipping` are the
    /// instances that did not answer in it.
    public static func next(
        _ entries: [Entry], now: Int, left: Int, tried: Set<Key> = [], skipping: Set<String> = []
    ) -> Entry? {
        guard left >= leastTime else { return nil }
        func order(_ entry: Entry) -> (Int, String, String, String) {
            let due = due(entry.task, now: now)
            let since = max(due, Self.tried(entry.task, now: now) ?? due)
            return (since, entry.instance, entry.appId, entry.task.name)
        }
        return
            entries
            .filter { due($0.task, now: now) <= now && !tried.contains($0.key) && !skipping.contains($0.instance) }
            .min { order($0) < order($1) }
    }

    /// When the system should next give time, or nil with no tasks: when
    /// the first is due, or a while after it was skipped.
    public static func wake(_ entries: [Entry], now: Int) -> Int? {
        entries.map { entry in
            let due = due(entry.task, now: now)
            guard due <= now, let tried = tried(entry.task, now: now) else { return max(due, now) }
            return max(now, tried + skippedWait * 60_000)
        }.min()
    }
}
