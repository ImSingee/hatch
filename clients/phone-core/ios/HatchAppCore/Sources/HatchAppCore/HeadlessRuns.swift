import Foundation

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
    /// Starts the live package of `appId` on `instance` (the request's) with `params` added to its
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
        instance: String?, appId: String, capability: String, params: [String: Any],
        handlers: [String: HeadlessHostCall], runApp: @escaping HeadlessAppStart, failed: @escaping HeadlessEngineFailure
    ) async throws -> HeadlessEngineHandle
}

/// Runs an App's start (`start`, at once) unless its run has ended; see
/// `HeadlessEngineLauncher.start`.
public typealias HeadlessAppStart = @Sendable (_ start: () -> Void) -> Bool

extension AppDescription {
    /// Why an engine with no window must not run this App, decided on the App
    /// as it is after the package loaded (`loadedDeployment`): archived, no
    /// longer holding `capability` (a widget left on screen, or a task still
    /// scheduled, after its grant was revoked), or a deployment other than
    /// the one loaded. Nil when it may run.
    public func headlessRefusal(capability: String, loadedDeployment: String) -> PlatformError? {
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

/// One run of an App with no window: what it is started for and the host
/// call that ends it.
public struct HeadlessRun: Sendable {
    /// The origin of the instance the App is on, for a host signed in to
    /// more than one; nil on a host with one.
    public let instance: String?
    public let appId: String
    /// The native capability the App must hold to be started.
    public let capability: String
    /// The host call the App answers with, `{ requestId, ok, … }`.
    public let doneCall: String
    /// Whether an answer has to say `ok` (`AppAnswer.read`).
    public let strict: Bool
    /// What `host.params` add, for the run's request id.
    public let params: @Sendable (_ requestId: String) -> [String: Any]
    /// Other calls the engine is granted, beside `doneCall`.
    public let handlers: [String: HeadlessHostCall]

    public init(
        instance: String?, appId: String, capability: String, doneCall: String, strict: Bool = true,
        params: @escaping @Sendable (_ requestId: String) -> [String: Any], handlers: [String: HeadlessHostCall] = [:]
    ) {
        self.instance = instance
        self.appId = appId
        self.capability = capability
        self.doneCall = doneCall
        self.strict = strict
        self.params = params
        self.handlers = handlers
    }
}

public enum HeadlessOutcome: Sendable {
    case answered(AppAnswer)
    /// The App failed in its engine, or the engine was ended from outside.
    case failed(code: String)
    /// The engine did not start.
    case refused(Error)
    /// No answer in time. `ran` is how long the App itself ran, in seconds:
    /// 0 when its package was still loading.
    case timedOut(ran: TimeInterval)
    /// The run was given up.
    case cancelled
    /// It was not to wait, and no engine was free for it.
    case busy
}

/// Runs Apps with no window: one fresh engine per run, stopped when the App
/// answers for the request (after a short drain), fails, or after the
/// timeout.
///
/// Engines are bounded: one per App at a time, so a run of the same App waits
/// for the one before it, and `engines` in all (each has a heap of its own).
/// A run waits for its turn within its timeout; one that times out or is
/// given up while it waits never starts an engine. The bound is this
/// object's: a host makes one and runs every glance tap and background task
/// through it.
public final class HeadlessRuns: Sendable {
    public static let timeout: TimeInterval = 25
    /// Engines running at once, across Apps.
    public static let engines = 2
    /// How long an engine keeps running after its App answered, so work the
    /// App started but did not await (a storage write) can finish. Apps
    /// should await their writes before they answer; this is no promise.
    public static let drain: TimeInterval = 0.25

    private let launcher: HeadlessEngineLauncher
    private let drain: TimeInterval
    /// The engines' turns: one per App and `engines` in all. Internal for tests.
    let gate: TurnGate
    private let makeRequestId: @Sendable () -> String

    public init(
        launcher: HeadlessEngineLauncher, engines: Int = HeadlessRuns.engines, drain: TimeInterval = HeadlessRuns.drain,
        makeRequestId: @escaping @Sendable () -> String = { UUID().uuidString }
    ) {
        self.launcher = launcher
        self.drain = drain
        self.gate = TurnGate(limit: engines)
        self.makeRequestId = makeRequestId
    }

    /// `waits` is false for a run that ends `busy` rather than wait for its
    /// turn. With `untilStopped` a run whose App started returns only once
    /// its engine is stopped, also when it ends while the launcher still
    /// hands the engine over.
    public func run(
        _ request: HeadlessRun, timeout: TimeInterval = HeadlessRuns.timeout, waits: Bool = true,
        untilStopped: Bool = false
    ) async -> HeadlessOutcome {
        let requestId = makeRequestId()
        let waiter = Waiter()
        let gate = self.gate
        let done: HeadlessHostCall = { args in
            guard let (answered, answer) = AppAnswer.read(args, strict: request.strict) else {
                return HostBridge.refuse("invalid_argument", "\(request.doneCall) needs { requestId, ok }.")
            }
            // Another request's answer (a stale engine's) changes nothing here.
            guard answered == requestId else {
                return HostBridge.refuse("not_found", "No request \(answered) is waiting.")
            }
            waiter.finish(.answered(answer))
            return ["ok": true]
        }
        let timer = Task {
            try? await Task.sleep(nanoseconds: UInt64(max(0, timeout) * 1_000_000_000))
            if !Task.isCancelled { waiter.timeOut() }
        }
        // The engine starts beside the wait, so the timeout and cancellation
        // hold while it waits for its turn and while its package loads; one
        // that starts after the run ended is stopped as soon as it does. The
        // turn is given back once the engine is stopped, or never started.
        let engine = EngineSlot()
        let appId = request.appId
        let launcher = self.launcher
        let (outcome, launch) = await withTaskCancellationHandler {
            () async -> (HeadlessOutcome, Task<Void, Never>?) in
            // The launch starts only once a cancellation ends the run (so one
            // that comes later keeps its App from running), and not at all
            // if the run already ended (cancelled before it began, or timed
            // out): such a run takes no turn and loads nothing.
            guard waiter.ready == nil else { return (await waiter.outcome(), nil) }
            let launch = Task {
                if waits {
                    do {
                        try await gate.acquire(appId)
                    } catch {
                        return waiter.finish(.cancelled)
                    }
                } else if !gate.tryAcquire(appId) {
                    return waiter.finish(.busy)
                }
                do {
                    let handle = try await launcher.start(
                        instance: request.instance, appId: appId, capability: request.capability,
                        params: request.params(requestId),
                        handlers: request.handlers.merging([request.doneCall: done]) { $1 },
                        runApp: { start in waiter.runApp(start) }, failed: { code, _ in waiter.finish(.failed(code: code)) })
                    if !engine.attach(handle) {
                        await handle.stop()
                        gate.release(appId)
                    }
                } catch {
                    gate.release(appId)
                    waiter.finish(.refused(error))
                }
            }
            return (await waiter.outcome(), launch)
        } onCancel: {
            waiter.finish(.cancelled)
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
            launch?.cancel()
            if untilStopped, waiter.ran { await launch?.value }
        }
        return outcome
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
        private var result: HeadlessOutcome?
        private var continuation: CheckedContinuation<HeadlessOutcome, Never>?
        /// When the App started.
        private var ranAt: ContinuousClock.Instant?

        /// Whether the outcome is the App's answer.
        var answered: Bool {
            lock.withLock { if case .answered = result { return true } else { return false } }
        }

        /// Whether the App started.
        var ran: Bool { lock.withLock { ranAt != nil } }

        /// True while the App's start runs: an outcome meanwhile is held
        /// back until it returns.
        private var starting = false

        /// The outcome the run may end with now: none while the App starts.
        /// Every delivery goes through it. Under `lock`.
        private var deliverable: HeadlessOutcome? { starting ? nil : result }

        /// What `outcome()` would return now, without waiting.
        var ready: HeadlessOutcome? { lock.withLock { deliverable } }

        /// Runs `start` (the App's start) unless the run has an outcome. The
        /// check is under the lock `finish` takes, so a run that ended (its
        /// timeout included) never starts its App; an outcome that comes
        /// while `start` runs, on any thread or from `start` itself, is
        /// delivered when it returns. The lock is not held while it runs.
        func runApp(_ start: () -> Void) -> Bool {
            let open: Bool = lock.withLock {
                guard result == nil else { return false }
                starting = true
                ranAt = .now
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

        func finish(_ outcome: HeadlessOutcome) {
            lock.lock()
            guard result == nil else { return lock.unlock() }
            result = outcome
            deliverLocked()
        }

        /// Ends the run without an answer.
        func timeOut() {
            let ran = lock.withLock { ranAt }.map { $0.duration(to: .now).components }
            finish(.timedOut(ran: ran.map { Double($0.seconds) + Double($0.attoseconds) / 1e18 } ?? 0))
        }

        func outcome() async -> HeadlessOutcome {
            await withCheckedContinuation { continuation in
                let ready: HeadlessOutcome? = lock.withLock {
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
