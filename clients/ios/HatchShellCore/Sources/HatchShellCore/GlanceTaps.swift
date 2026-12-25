import Foundation
import HatchAppCore

/// The glance taps at work, by the instance they run on. A tap runs with the
/// session it was made under: when that ends, the taps end with it, also
/// those still waiting for their turn, which would otherwise run with the
/// session that follows.
@MainActor
public final class GlanceTaps {
    private let dispatcher: GlanceActionDispatcher
    private var running: [String: [UUID: (appId: String, task: Task<GlanceActionOutcome, Never>)]] = [:]

    public init(dispatcher: GlanceActionDispatcher) { self.dispatcher = dispatcher }

    /// Runs the tap on `origin` once `ready` returned. It counts as at work
    /// from the start: a session that ends while `ready` waits ends it too,
    /// and the wait is part of the tap's time.
    public func run(
        _ tap: GlanceActionRequest, on origin: String, ready: @escaping @MainActor () async -> Void = {}
    ) async -> GlanceActionOutcome {
        let request = GlanceActionRequest(
            appId: tap.appId, actionId: tap.actionId, source: tap.source, instance: origin)
        let id = UUID()
        let tapped = ContinuousClock.now
        let task = Task { [dispatcher] in
            await ready()
            let waited = ContinuousClock.now - tapped
            return await dispatcher.run(request, waited: waited / .seconds(1))
        }
        running[origin, default: [:]][id] = (tap.appId, task)
        defer { running[origin]?[id] = nil }
        return await withTaskCancellationHandler {
            await task.value
        } onCancel: {
            task.cancel()
        }
    }

    /// Whether a tap of the App waits or runs.
    public func atWork(_ origin: String, appId: String) -> Bool {
        (running[origin] ?? [:]).values.contains { $0.appId == appId }
    }

    /// The instance's session ends.
    public func endAll(_ origin: String) {
        for tap in (running[origin] ?? [:]).values { tap.task.cancel() }
    }
}
