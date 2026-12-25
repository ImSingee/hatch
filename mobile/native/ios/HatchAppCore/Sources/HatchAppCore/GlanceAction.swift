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
    /// The origin of the instance the App is on, for a host signed in to
    /// more than one; nil on a host with one.
    public let instance: String?

    public init(appId: String, actionId: String, source: GlanceActionSource, instance: String? = nil) {
        self.appId = appId
        self.actionId = actionId
        self.source = source
        self.instance = instance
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

public enum GlanceActionOutcome: Equatable, Sendable {
    /// The App answered `{ ok: true }`.
    case ok
    /// The App answered `{ ok: false }`, its engine could not start, or the
    /// App failed in it.
    case failed
    /// The App did not answer in time.
    case timedOut
}

/// Runs glance taps, each in a headless run of its own (`HeadlessRuns`,
/// whose bounds a host's taps share with its Apps' background tasks).
public final class GlanceActionDispatcher: Sendable {
    let runs: HeadlessRuns
    private let timeout: TimeInterval

    public init(runs: HeadlessRuns, timeout: TimeInterval = HeadlessRuns.timeout) {
        self.runs = runs
        self.timeout = timeout
    }

    public convenience init(
        launcher: HeadlessEngineLauncher, timeout: TimeInterval = HeadlessRuns.timeout,
        engines: Int = HeadlessRuns.engines, drain: TimeInterval = HeadlessRuns.drain,
        makeRequestId: @escaping @Sendable () -> String = { UUID().uuidString }
    ) {
        self.init(
            runs: HeadlessRuns(launcher: launcher, engines: engines, drain: drain, makeRequestId: makeRequestId),
            timeout: timeout)
    }

    /// `waited`: the seconds since the tap that its host already used.
    public func run(_ request: GlanceActionRequest, waited: TimeInterval = 0) async -> GlanceActionOutcome {
        let left = timeout - waited
        guard left > 0 else { return Task.isCancelled ? .failed : .timedOut }
        let run = HeadlessRun(
            instance: request.instance, appId: request.appId, capability: request.source.capability,
            doneCall: request.doneCall, params: { request.engineParams(requestId: $0) })
        switch await runs.run(run, timeout: left) {
        case .answered(true): return .ok
        case .timedOut: return .timedOut
        case .answered(false), .failed, .refused, .cancelled, .busy: return .failed
        }
    }
}
