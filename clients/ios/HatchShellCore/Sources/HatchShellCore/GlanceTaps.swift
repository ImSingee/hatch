import Foundation
import HatchAppCore

/// The Apps a tap or an action may run in: what `GlanceTaps` asks of the host.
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

/// The glance taps and app actions (`AppAction`) at work, by the instance
/// they run on; both are "taps" here. Those of one App run one after the
/// other, each in the App's own engine while the App is open,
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
    private var running: [String: [UUID: (appId: String, task: Task<AppRequestOutcome, Never>)]] = [:]
    /// The taps that run with no window, by instance and App.
    private var windowless: [String: Task<AppRequestOutcome, Never>] = [:]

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

    public func run(
        _ tap: GlanceActionRequest, on origin: String, ready: @escaping @MainActor () async -> Void = {}
    ) async -> GlanceActionOutcome {
        let tap = GlanceActionRequest(appId: tap.appId, actionId: tap.actionId, source: tap.source, instance: origin)
        return GlanceActionOutcome(await run(tap.request, on: origin, ready: ready))
    }

    /// Runs `request` on `origin`, its instance, once `ready` returned. It
    /// counts as at work from the start: a session that ends while `ready`
    /// waits ends it too, and the wait is part of its time, at most `limit`.
    public func run(
        _ request: AppRequest, on origin: String, limit: TimeInterval = .infinity,
        ready: @escaping @MainActor () async -> Void = {}
    ) async -> AppRequestOutcome {
        let id = UUID()
        let task = Task {
            await ready()
            return await perform(request, on: origin)
        }
        var late = false
        let timer = after(min(timeout, max(0, limit))) {
            late = true
            task.cancel()
        }
        running[origin, default: [:]][id] = (request.appId, task)
        defer {
            timer.cancel()
            running[origin]?[id] = nil
        }
        let outcome = await withTaskCancellationHandler {
            await task.value
        } onCancel: {
            task.cancel()
        }
        if late, case .failed = outcome { return .timedOut }
        return outcome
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

    private func perform(_ tap: AppRequest, on origin: String) async -> AppRequestOutcome {
        let key = Self.key(origin, tap.appId)
        do { try await turns.acquire(key) } catch { return .failed }
        defer { turns.release(key) }
        // Nothing waits between asking what runs the App and starting it.
        while !Task.isCancelled {
            switch apps.appEngine(origin, appId: tap.appId) {
            case .starting:
                await apps.appStarted(origin, appId: tap.appId)
            case .open(let app) where app.takesRequests(of: tap.capability):
                let refusal = await refusal(of: tap, on: origin)
                // Its end ends the read too, which then says nothing of the App.
                guard !Task.isCancelled else { return .failed }
                if let refusal { return .refused(refusal) }
                guard case .open(let now) = apps.appEngine(origin, appId: tap.appId), now === app
                else { continue }
                return await app.request(tap)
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
    private func refusal(of tap: AppRequest, on origin: String) async -> Error? {
        do {
            let app = try await apps.describeApp(origin, appId: tap.appId)
            try app.checkHeadless(tap.appId, capability: tap.capability, loaded: app.deploymentId)
            return nil
        } catch {
            return error
        }
    }

    /// Returns once the engine stopped: the App the user opens, or the next
    /// tap, starts after it.
    private func runWindowless(_ tap: AppRequest, _ key: String) async -> AppRequestOutcome {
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

/// The taps and actions an open App runs in its own engine: each goes to it as
/// an event, and it answers with `actionDone`. Whoever runs them ends one
/// that takes too long by cancelling it.
@MainActor
public final class OpenAppTaps {
    private struct Waiting {
        let request: AppRequest
        let answer: CheckedContinuation<AppRequestOutcome, Never>
    }
    private var waiting: [String: Waiting] = [:]

    public init() {}

    public func run(_ request: AppRequest, send: (_ event: String, [String: Any]) -> Void) async -> AppRequestOutcome {
        guard !Task.isCancelled else { return .failed }
        let id = UUID().uuidString
        return await withTaskCancellationHandler {
            await withCheckedContinuation { answer in
                waiting[id] = Waiting(request: request, answer: answer)
                send(request.event, request.payload(id))
            }
        } onCancel: {
            Task { @MainActor in self.finish(id, .failed) }
        }
    }

    /// The App's answer by the `actionDone` of `capability`, as an envelope.
    func done(_ args: [String: Any], capability: String) -> [String: Any] {
        let name = "hatch.native.\(capability).\(AppRequest.doneMethod)"
        guard let requestId = args["requestId"] as? String else {
            return HostBridge.refuse("invalid_argument", "\(name) needs { requestId, ok }.")
        }
        guard let request = waiting[requestId]?.request, request.capability == capability else {
            return HostBridge.refuse("not_found", "No request \(requestId) is waiting.")
        }
        guard let (_, answer) = AppAnswer.read(args, strict: request.strict) else {
            return HostBridge.refuse("invalid_argument", "\(name) needs { requestId, ok }.")
        }
        finish(requestId, .answered(answer, open: true))
        return ["ok": true]
    }

    /// The App's session ends.
    public func end() {
        for id in Array(waiting.keys) { finish(id, .failed) }
    }

    private func finish(_ id: String, _ outcome: AppRequestOutcome) {
        waiting.removeValue(forKey: id)?.answer.resume(returning: outcome)
    }
}

/// Answers `hatch.native.<capability>.actionDone` in an open App's engine.
/// An engine started for a tap or an action has its run's own (`HeadlessRuns`).
public final class GlanceTapCalls: NativeCapabilityHandler {
    private let capability: String
    private let open: OpenAppTaps

    public init(capability: String, open: OpenAppTaps) {
        self.capability = capability
        self.open = open
    }

    public var methods: Set<String> { [AppRequest.doneMethod] }

    public func call(_ method: String, _ args: [String: Any], scope: AppScope) async -> [String: Any] {
        await open.done(args, capability: capability)
    }
}
