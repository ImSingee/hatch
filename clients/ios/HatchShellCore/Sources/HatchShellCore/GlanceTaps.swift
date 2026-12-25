import Foundation
import HatchAppCore

/// The glance taps at work, by the instance they run on. A tap runs with the
/// session it was made under: when that ends, the taps end with it, also
/// those still waiting for their turn, which would otherwise run with the
/// session that follows.
@MainActor
public final class GlanceTaps {
    private let dispatcher: GlanceActionDispatcher
    private var running: [String: [UUID: Task<GlanceActionOutcome, Never>]] = [:]

    public init(dispatcher: GlanceActionDispatcher) { self.dispatcher = dispatcher }

    /// Runs the tap on `origin`.
    public func run(_ tap: GlanceActionRequest, on origin: String) async -> GlanceActionOutcome {
        let request = GlanceActionRequest(
            appId: tap.appId, actionId: tap.actionId, source: tap.source, instance: origin)
        let id = UUID()
        let task = Task { [dispatcher] in await dispatcher.run(request) }
        running[origin, default: [:]][id] = task
        defer { running[origin]?[id] = nil }
        return await withTaskCancellationHandler {
            await task.value
        } onCancel: {
            task.cancel()
        }
    }

    /// The instance's session ends.
    public func endAll(_ origin: String) {
        for task in (running[origin] ?? [:]).values { task.cancel() }
    }
}
