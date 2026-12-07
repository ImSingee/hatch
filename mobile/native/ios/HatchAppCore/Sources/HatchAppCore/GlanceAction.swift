import Foundation

/// Where a glance button was tapped: a widget (by the App's widget id) or a
/// Live Activity (by the platform's activity id).
public enum GlanceActionSource: Equatable, Sendable {
    case widget(String)
    case activity(String)

    /// The native capability whose `actionDone` call answers the tap.
    public var capability: String {
        switch self {
        case .widget: return "widget"
        case .activity: return "live-activity"
        }
    }

    /// `host.params.glanceAction.source`.
    public var params: [String: Any] {
        switch self {
        case .widget(let id): return ["kind": "widget", "widgetId": id]
        case .activity(let id): return ["kind": "activity", "activityId": id]
        }
    }
}

/// A glance button's tap, to run in the App without opening it
/// (`docs/glance.md`, Taps).
public struct GlanceActionRequest: Equatable, Sendable {
    public static let surface = "glance-action"

    public let appId: String
    public let actionId: String
    public let source: GlanceActionSource

    public init(appId: String, actionId: String, source: GlanceActionSource) {
        self.appId = appId
        self.actionId = actionId
        self.source = source
    }

    /// The host call the App answers with: `hatch.native.widget.actionDone`
    /// or `hatch.native.live-activity.actionDone`. The engine started for
    /// the tap is granted this one name.
    public var doneCall: String { "hatch.native.\(source.capability).actionDone" }

    /// What the engine's `host.params` add for the tap: the App reads them,
    /// not `lifecycle()`, to know it runs headless.
    public func engineParams(requestId: String) -> [String: Any] {
        [
            "surface": Self.surface,
            "glanceAction": ["requestId": requestId, "actionId": actionId, "source": source.params] as [String: Any],
        ]
    }
}

extension HostCalls {
    /// The grant of a headless engine: the base host calls and `names` (a
    /// glance tap's done call), and no capability prefixes. The engine
    /// answers one request; it gets the one name that answers it.
    public static func grant(adding names: [String]) -> String {
        let document = ["host": Self.names + names]
        // Strings only: serializing them cannot fail.
        let data = try! JSONSerialization.data(withJSONObject: document, options: [.withoutEscapingSlashes])
        return String(decoding: data, as: UTF8.self)
    }
}

extension AppDescription {
    /// Why a glance tap's engine must not run this App, decided on the App
    /// as it is after the package loaded (`loadedDeployment`): archived, no
    /// longer holding `capability` (the tap's: a widget or Live Activity
    /// left on screen after its grant was revoked), or a deployment other
    /// than the one loaded. Nil when it may run.
    public func glanceTapRefusal(capability: String, loadedDeployment: String) -> PlatformError? {
        // Archived meanwhile: its records stay, but it no longer runs.
        if archived {
            return PlatformError(
                code: "failed_precondition", publicCode: "APP_ARCHIVED", message: "This App is archived.")
        }
        if !nativeGrants.holds(capability) {
            return PlatformError(
                code: "permission_denied", message: "This App does not hold the native capability \(capability).")
        }
        // Its rules (RPC methods, data) are the loaded deployment's.
        if (deploymentId ?? "") != loadedDeployment {
            return PlatformError(code: "unavailable", message: "The App changed while it opened. Try again.")
        }
        return nil
    }
}

/// A host call an engine answers: NSH's decoded JSON in, an envelope out.
public typealias HeadlessHostCall = @Sendable (_ args: Any?) async -> [String: Any]

/// A running engine with no window.
public protocol HeadlessEngineHandle: AnyObject, Sendable {
    /// Stops the engine and releases it; safe to call more than once.
    func stop() async
}

/// How a started headless engine reports that its App failed (NSH's error
/// for it, such as an exception at startup): such an App never answers.
public typealias HeadlessEngineFailure = @Sendable (_ code: String, _ message: String) -> Void

/// Starts an App's engine with no window: what each runtime supplies.
public protocol HeadlessEngineLauncher: Sendable {
    /// Starts `appId`'s live package with `params` added to its
    /// `host.params`, its grant extended by the names of `handlers`, and
    /// `handlers` registered; returns once the engine runs. Throws when the
    /// App cannot start (no session, not native, a refused package) or no
    /// longer holds the native `capability` the tap came from (a revoked
    /// grant), before any of its code runs; once it runs, `failed` hears
    /// (on any thread) when the App fails.
    ///
    /// The launcher starts the App only through `runApp`: it passes the call
    /// that runs the App's code (run at once, on the calling thread) and
    /// gets back whether it ran. `runApp` does not run it once the run has
    /// ended (it timed out or was cancelled); a run that ends while the call
    /// is running ends only after it returns. So a run that ended never
    /// starts its App, and no run ends while its App is starting.
    func start(
        appId: String, capability: String, params: [String: Any], handlers: [String: HeadlessHostCall],
        runApp: @escaping HeadlessAppStart, failed: @escaping HeadlessEngineFailure
    ) async throws -> HeadlessEngineHandle
}

/// Runs an App's start (`start`, at once) unless its run has ended; see
/// `HeadlessEngineLauncher.start`.
public typealias HeadlessAppStart = @Sendable (_ start: () -> Void) -> Bool

public enum GlanceActionOutcome: Equatable, Sendable {
    /// The App answered `{ ok: true }`.
    case ok
    /// The App answered `{ ok: false }`, its engine could not start, or the
    /// App failed in it.
    case failed
    /// The App did not answer in time.
    case timedOut
}

/// Runs glance taps: one fresh headless engine per tap, stopped when the App
/// answers for the request (after a short drain), fails, or after the
/// timeout.
///
/// Engines are bounded: one per App at a time, so a repeated tap waits for
/// the one before it, and `engines` in all (each has a heap of its own). A
/// tap waits for its turn within its timeout; one that times out or is
/// given up while it waits never starts an engine. The bound is this
/// dispatcher's: a host makes one dispatcher and runs every tap through it.
public final class GlanceActionDispatcher: Sendable {
    public static let timeout: TimeInterval = 25
    /// Engines running at once, across Apps.
    public static let engines = 2
    /// How long an engine keeps running after its App answered, so work the
    /// App started but did not await (a storage write) can finish. Apps
    /// should await their writes before they answer; this is no promise.
    public static let drain: TimeInterval = 0.25

    private let launcher: HeadlessEngineLauncher
    private let timeout: TimeInterval
    private let drain: TimeInterval
    private let gate: EngineGate
    private let makeRequestId: @Sendable () -> String

    public init(
        launcher: HeadlessEngineLauncher, timeout: TimeInterval = GlanceActionDispatcher.timeout,
        engines: Int = GlanceActionDispatcher.engines, drain: TimeInterval = GlanceActionDispatcher.drain,
        makeRequestId: @escaping @Sendable () -> String = { UUID().uuidString }
    ) {
        self.launcher = launcher
        self.timeout = timeout
        self.drain = drain
        self.gate = EngineGate(limit: max(1, engines))
        self.makeRequestId = makeRequestId
    }

    public func run(_ request: GlanceActionRequest) async -> GlanceActionOutcome {
        let requestId = makeRequestId()
        let waiter = Waiter()
        let gate = self.gate
        let done: HeadlessHostCall = { args in
            guard let input = args as? [String: Any], let answered = input["requestId"] as? String,
                let ok = input["ok"], JSON.isBool(ok), let value = ok as? Bool
            else {
                return HostBridge.refuse("invalid_argument", "\(request.doneCall) needs { requestId, ok }.")
            }
            // Another request's answer (a stale engine's) changes nothing here.
            guard answered == requestId else {
                return HostBridge.refuse("not_found", "No glance action \(answered) is waiting.")
            }
            waiter.finish(value ? .ok : .failed, answered: true)
            return ["ok": true]
        }
        let timer = Task {
            try? await Task.sleep(nanoseconds: UInt64(max(0, timeout) * 1_000_000_000))
            if !Task.isCancelled { waiter.finish(.timedOut) }
        }
        // The engine starts beside the wait, so the timeout and cancellation
        // hold while it waits for its turn and while its package loads; one
        // that starts after the run ended is stopped as soon as it does. The
        // turn is given back once the engine is stopped, or never started.
        let engine = EngineSlot()
        let appId = request.appId
        let launch = Task {
            do {
                try await gate.acquire(appId)
            } catch {
                return waiter.finish(.failed)
            }
            do {
                let handle = try await launcher.start(
                    appId: appId, capability: request.source.capability,
                    params: request.engineParams(requestId: requestId), handlers: [request.doneCall: done],
                    runApp: { start in waiter.runApp(start) }, failed: { _, _ in waiter.finish(.failed) })
                if !engine.attach(handle) {
                    await handle.stop()
                    gate.release(appId)
                }
            } catch {
                gate.release(appId)
                waiter.finish(.failed)
            }
        }
        let outcome = await withTaskCancellationHandler {
            await waiter.outcome()
        } onCancel: {
            waiter.finish(.failed)
        }
        timer.cancel()
        if waiter.answered && drain > 0 {
            try? await Task.sleep(nanoseconds: UInt64(drain * 1_000_000_000))
        }
        if let handle = engine.conclude() {
            await handle.stop()
            gate.release(appId)
        } else {
            // Still starting, or (the App answered or failed while `start`
            // was returning) about to return: the run ends now, within its
            // deadline, and the launch stops the engine as soon as it has
            // one. The launcher's `runApp` keeps a start that is still
            // loading from running the App at all; cancelling the launch
            // ends its loading early.
            launch.cancel()
        }
        return outcome
    }

    /// Turns to run an engine: one per App at a time and `limit` in all,
    /// first come first served among the Apps that may run. Internal for
    /// tests.
    final class EngineGate: @unchecked Sendable {
        private struct Waiting {
            let id: UUID
            let appId: String
            let continuation: CheckedContinuation<Void, Error>
        }

        private let lock = NSLock()
        private let limit: Int
        private var running: Set<String> = []
        private var queue: [Waiting] = []

        init(limit: Int) { self.limit = limit }

        /// Waits for `appId`'s turn; throws if the task is cancelled first.
        /// Each turn taken must be given back with `release`.
        func acquire(_ appId: String) async throws {
            let id = UUID()
            try await withTaskCancellationHandler {
                try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
                    lock.lock()
                    guard !Task.isCancelled else {
                        lock.unlock()
                        return continuation.resume(throwing: CancellationError())
                    }
                    queue.append(Waiting(id: id, appId: appId, continuation: continuation))
                    let admitted = admitLocked()
                    lock.unlock()
                    admitted.forEach { $0.resume() }
                }
            } onCancel: {
                let withdrawn: Waiting? = lock.withLock {
                    guard let index = queue.firstIndex(where: { $0.id == id }) else { return nil }
                    return queue.remove(at: index)
                }
                withdrawn?.continuation.resume(throwing: CancellationError())
            }
        }

        func release(_ appId: String) {
            lock.lock()
            running.remove(appId)
            let admitted = admitLocked()
            lock.unlock()
            admitted.forEach { $0.resume() }
        }

        /// Takes turns for the waiting that may run now. Under `lock`.
        private func admitLocked() -> [CheckedContinuation<Void, Error>] {
            var admitted: [CheckedContinuation<Void, Error>] = []
            var index = 0
            while index < queue.count && running.count < limit {
                guard !running.contains(queue[index].appId) else {
                    index += 1
                    continue
                }
                let next = queue.remove(at: index)
                running.insert(next.appId)
                admitted.append(next.continuation)
            }
            return admitted
        }
    }

    /// The engine of one run, which may start after the run ended.
    private final class EngineSlot: @unchecked Sendable {
        private let lock = NSLock()
        private var handle: HeadlessEngineHandle?
        private var concluded = false

        /// Keeps `handle` for the run; false when the run already ended
        /// (the caller stops it).
        func attach(_ handle: HeadlessEngineHandle) -> Bool {
            lock.withLock {
                guard !concluded else { return false }
                self.handle = handle
                return true
            }
        }

        /// Ends the run: the engine to stop, if it started.
        func conclude() -> HeadlessEngineHandle? {
            lock.withLock {
                concluded = true
                defer { handle = nil }
                return handle
            }
        }
    }

    /// The first outcome wins; later ones are ignored. Internal for tests.
    final class Waiter: @unchecked Sendable {
        private let lock = NSLock()
        private var result: GlanceActionOutcome?
        private var continuation: CheckedContinuation<GlanceActionOutcome, Never>?
        private var _answered = false

        /// Whether the outcome is the App's answer.
        var answered: Bool { lock.withLock { _answered } }

        /// True while the App's start runs: an outcome meanwhile is held
        /// back until it returns.
        private var starting = false

        /// The outcome the run may end with now: none while the App starts.
        /// Every delivery goes through it. Under `lock`.
        private var deliverable: GlanceActionOutcome? { starting ? nil : result }

        /// What `outcome()` would return now, without waiting.
        var ready: GlanceActionOutcome? { lock.withLock { deliverable } }

        /// Runs `start` (the App's start) unless the run has an outcome. The
        /// check is under the lock `finish` takes, so a run that ended (its
        /// timeout included) never starts its App; an outcome that comes
        /// while `start` runs, on any thread or from `start` itself, is
        /// delivered when it returns. The lock is not held while it runs.
        func runApp(_ start: () -> Void) -> Bool {
            let open: Bool = lock.withLock {
                guard result == nil else { return false }
                starting = true
                return true
            }
            guard open else { return false }
            defer {
                lock.lock()
                starting = false
                deliverLocked()
            }
            start()
            return true
        }

        func finish(_ outcome: GlanceActionOutcome, answered: Bool = false) {
            lock.lock()
            guard result == nil else { return lock.unlock() }
            result = outcome
            _answered = answered
            deliverLocked()
        }

        func outcome() async -> GlanceActionOutcome {
            await withCheckedContinuation { continuation in
                let ready: GlanceActionOutcome? = lock.withLock {
                    if let deliverable { return deliverable }
                    self.continuation = continuation
                    return nil
                }
                if let ready { continuation.resume(returning: ready) }
            }
        }

        /// Resumes the waiting `outcome()` if the run may end now; called
        /// with `lock` held, and releases it.
        private func deliverLocked() {
            guard let outcome = deliverable, let waiting = continuation else { return lock.unlock() }
            continuation = nil
            lock.unlock()
            waiting.resume(returning: outcome)
        }
    }
}
