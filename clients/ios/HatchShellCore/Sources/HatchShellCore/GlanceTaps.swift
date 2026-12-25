import Foundation
import HatchAppCore

/// The Apps a tap may run in: what `GlanceTaps` asks of the host.
@MainActor
public protocol GlanceTapApps: AnyObject {
    /// What runs the App on `origin` now.
    func appEngine(_ origin: String, appId: String) -> AppSessions.Engine
    /// Returns once the App that starts now runs or failed to, or when the
    /// task is cancelled.
    func appStarted(_ origin: String, appId: String) async
    /// The App as the instance describes it now.
    func describeApp(_ origin: String, appId: String) async throws -> AppDescription
}

/// The glance taps at work, by the instance they run on. Taps of one App run
/// one after the other, each in the App's own engine while the App is open,
/// and in one with no window otherwise: an App changes its data in one
/// engine at a time. An open App's handler cannot be stopped, so one that
/// ran out of time may still run when the next tap comes. A tap runs with
/// the session it was made under: when that ends, the taps end with it, also
/// those still waiting for their turn, which would otherwise run with the
/// session that follows.
@MainActor
public final class GlanceTaps {
    /// How long an App the user opens waits for a tap that runs with no
    /// window; then the tap ends, as failed.
    public nonisolated static let openWaits: TimeInterval = 5

    private let dispatcher: GlanceActionDispatcher
    private unowned let apps: GlanceTapApps
    private let timeout: TimeInterval
    private let openWaits: TimeInterval
    /// One turn per App.
    private let turns = TurnGate()
    private var running: [String: [UUID: (appId: String, task: Task<GlanceActionOutcome, Never>)]] = [:]
    /// The taps that run with no window, by instance and App.
    private var windowless: [String: Task<GlanceActionOutcome, Never>] = [:]

    /// `timeout` counts from the tap, its wait included.
    public init(
        dispatcher: GlanceActionDispatcher, apps: GlanceTapApps, timeout: TimeInterval = HeadlessRuns.timeout,
        openWaits: TimeInterval = GlanceTaps.openWaits
    ) {
        self.dispatcher = dispatcher
        self.apps = apps
        self.timeout = timeout
        self.openWaits = openWaits
    }

    /// Runs the tap on `origin` once `ready` returned. It counts as at work
    /// from the start: a session that ends while `ready` waits ends it too,
    /// and the wait is part of the tap's time.
    public func run(
        _ tap: GlanceActionRequest, on origin: String, ready: @escaping @MainActor () async -> Void = {}
    ) async -> GlanceActionOutcome {
        let request = GlanceActionRequest(
            appId: tap.appId, actionId: tap.actionId, source: tap.source, instance: origin)
        let id = UUID()
        let task = Task {
            await ready()
            return await perform(request, on: origin)
        }
        var late = false
        let timer = after(timeout) {
            late = true
            task.cancel()
        }
        running[origin, default: [:]][id] = (tap.appId, task)
        defer {
            timer.cancel()
            running[origin]?[id] = nil
        }
        let outcome = await withTaskCancellationHandler {
            await task.value
        } onCancel: {
            task.cancel()
        }
        return late && outcome == .failed ? .timedOut : outcome
    }

    /// The user opens the App: a tap that runs with no window ends before
    /// that goes on, and those behind it go to the App.
    public func userOpens(_ origin: String, appId: String) async {
        guard let tap = windowless[Self.key(origin, appId)] else { return }
        let timer = after(openWaits) { tap.cancel() }
        _ = await tap.value
        timer.cancel()
    }

    /// Whether a tap of the App waits or runs.
    public func atWork(_ origin: String, appId: String) -> Bool {
        (running[origin] ?? [:]).values.contains { $0.appId == appId }
    }

    /// The instance's session ends.
    public func endAll(_ origin: String) {
        for tap in (running[origin] ?? [:]).values { tap.task.cancel() }
    }

    private static func key(_ origin: String, _ appId: String) -> String { "\(origin)\n\(appId)" }

    private func after(_ seconds: TimeInterval, _ act: @escaping @MainActor () -> Void) -> Task<Void, Never> {
        Task {
            do { try await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000)) } catch { return }
            act()
        }
    }

    private func perform(_ tap: GlanceActionRequest, on origin: String) async -> GlanceActionOutcome {
        let key = Self.key(origin, tap.appId)
        do { try await turns.acquire(key) } catch { return .failed }
        defer { turns.release(key) }
        // Nothing waits between asking what runs the App and starting it.
        while !Task.isCancelled {
            switch apps.appEngine(origin, appId: tap.appId) {
            case .starting:
                await apps.appStarted(origin, appId: tap.appId)
            case .open(let app) where app.takesGlanceActions(from: tap.source.capability):
                guard await mayRun(tap, on: origin) else { return .failed }
                guard !Task.isCancelled, case .open(let now) = apps.appEngine(origin, appId: tap.appId), now === app
                else { continue }
                return await app.glanceAction(tap)
            // A web App's page, or an App opened before it got the
            // capability: neither could answer.
            case .open, .none, .ended:
                return await runWindowless(tap, key)
            }
        }
        return .failed
    }

    /// An open App keeps the grant it started with, so it is read again. Not
    /// its deployment: the App on screen is the one the user acts on, also
    /// when a newer one is live.
    private func mayRun(_ tap: GlanceActionRequest, on origin: String) async -> Bool {
        do {
            let app = try await apps.describeApp(origin, appId: tap.appId)
            try app.checkHeadless(tap.appId, capability: tap.source.capability, loaded: app.deploymentId)
            return true
        } catch {
            return false
        }
    }

    /// Returns once the engine stopped: the App the user opens, or the next
    /// tap, starts after it.
    private func runWindowless(_ tap: GlanceActionRequest, _ key: String) async -> GlanceActionOutcome {
        let task = Task { [dispatcher] in await dispatcher.run(tap, untilStopped: true) }
        windowless[key] = task
        defer { windowless[key] = nil }
        return await withTaskCancellationHandler {
            await task.value
        } onCancel: {
            task.cancel()
        }
    }
}

/// The glance actions an open App runs in its own engine: each goes to it as
/// an event, and it answers with `actionDone`. Whoever runs them ends one
/// that takes too long by cancelling it.
@MainActor
public final class OpenAppTaps {
    private struct Waiting {
        let capability: String
        let answer: CheckedContinuation<GlanceActionOutcome, Never>
    }
    private var waiting: [String: Waiting] = [:]

    public init() {}

    public func run(_ tap: GlanceActionRequest, send: ([String: Any]) -> Void) async -> GlanceActionOutcome {
        guard !Task.isCancelled else { return .failed }
        let id = UUID().uuidString
        return await withTaskCancellationHandler {
            await withCheckedContinuation { answer in
                waiting[id] = Waiting(capability: tap.source.capability, answer: answer)
                send(tap.payload(requestId: id))
            }
        } onCancel: {
            Task { @MainActor in self.finish(id, .failed) }
        }
    }

    /// The App's answer; false for a request that does not wait for one from
    /// `capability`.
    public func done(_ requestId: String, capability: String, ok: Bool) -> Bool {
        guard waiting[requestId]?.capability == capability else { return false }
        finish(requestId, ok ? .ok : .failed)
        return true
    }

    /// The App's session ends.
    public func end() {
        for id in Array(waiting.keys) { finish(id, .failed) }
    }

    private func finish(_ id: String, _ outcome: GlanceActionOutcome) {
        waiting.removeValue(forKey: id)?.answer.resume(returning: outcome)
    }
}

/// Answers `hatch.native.<capability>.actionDone` in an open App's engine.
/// An engine started for a tap has its run's own (`HeadlessRuns`).
public final class GlanceTapCalls: NativeCapabilityHandler {
    private let capability: String
    private let open: OpenAppTaps

    public init(capability: String, open: OpenAppTaps) {
        self.capability = capability
        self.open = open
    }

    public var methods: Set<String> { [GlanceActionRequest.doneMethod] }

    public func call(_ method: String, _ args: [String: Any], scope: AppScope) async -> [String: Any] {
        guard let requestId = args["requestId"] as? String, let ok = args["ok"] as? NSNumber,
            CFGetTypeID(ok) == CFBooleanGetTypeID()
        else {
            return HostBridge.refuse(
                "invalid_argument", "hatch.native.\(capability).\(method) needs { requestId, ok }.")
        }
        return await open.done(requestId, capability: capability, ok: ok.boolValue)
            ? ["ok": true] : HostBridge.refuse("not_found", "No request \(requestId) is waiting.")
    }
}
