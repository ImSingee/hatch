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

    /// The tap as any shell brings it to its App.
    public var request: AppRequest {
        AppRequest(
            instance: instance, appId: appId, capability: source.capability, surface: "glance-action",
            param: "glanceAction", event: "hatch.glance-action"
        ) { ["requestId": $0, "actionId": actionId, "source": source.params] }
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

    public init(_ outcome: AppRequestOutcome) {
        switch outcome {
        case .answered(let answer, _): self = answer.ok ? .ok : .failed
        case .timedOut: self = .timedOut
        case .refused, .failed: self = .failed
        }
    }
}

/// Runs what the user has Apps do without opening them, each in a headless
/// run of its own (`HeadlessRuns`, whose bounds a host's taps and actions
/// share with its Apps' background tasks).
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

    public func run(_ tap: GlanceActionRequest) async -> GlanceActionOutcome {
        GlanceActionOutcome(await run(tap.request))
    }

    /// `untilStopped` as in `HeadlessRuns.run`.
    public func run(_ request: AppRequest, untilStopped: Bool = false) async -> AppRequestOutcome {
        AppRequestOutcome(await runs.run(request.run, timeout: timeout, untilStopped: untilStopped))
    }
}
