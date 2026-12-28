import Foundation

/// What an App answered a request with: the arguments of its `actionDone`.
public struct AppAnswer: @unchecked Sendable {
    /// Whether it said `ok: true`.
    public let ok: Bool
    /// All of it, as decoded JSON: read only, so it may cross threads.
    public let fields: [String: Any]

    public init(ok: Bool, fields: [String: Any] = [:]) {
        self.ok = ok
        self.fields = fields
    }

    /// Reads an answer and the request it is for. With `strict` it must say
    /// `ok`; without, one that does not is an answer too, a failed one.
    public static func read(_ args: Any?, strict: Bool) -> (requestId: String, answer: AppAnswer)? {
        guard let fields = args as? [String: Any], let requestId = fields["requestId"] as? String else { return nil }
        let ok = fields["ok"].flatMap { JSON.isBool($0) ? $0 as? Bool : nil }
        if strict, ok == nil { return nil }
        return (requestId, AppAnswer(ok: ok ?? false, fields: fields))
    }
}

/// Something the user has an App do without opening it: a glance button's
/// tap (`docs/glance.md`, "Taps") or one of its actions
/// (`docs/app-actions.md`, "A run"). An App that is open gets it as the event
/// `event`; for any other an engine with no window starts, with `surface`
/// and, under `param`, the same payload in its `host.params`.
public struct AppRequest: Sendable {
    public static let doneMethod = "actionDone"

    /// The origin of the instance the App is on, for a host signed in to
    /// more than one; nil on a host with one.
    public let instance: String?
    public let appId: String
    /// The native capability the App must hold, whose `actionDone` answers.
    public let capability: String
    public let surface: String
    public let param: String
    public let event: String
    /// Whether an answer has to say `ok` (`AppAnswer.read`).
    public let strict: Bool
    /// The request as the App reads it.
    public let payload: @Sendable (_ requestId: String) -> [String: Any]

    public init(
        instance: String?, appId: String, capability: String, surface: String, param: String, event: String,
        strict: Bool = true, payload: @escaping @Sendable (_ requestId: String) -> [String: Any]
    ) {
        self.instance = instance
        self.appId = appId
        self.capability = capability
        self.surface = surface
        self.param = param
        self.event = event
        self.strict = strict
        self.payload = payload
    }

    /// The one call of `capability` an engine started for it is granted.
    public var doneCall: String { "hatch.native.\(capability).\(Self.doneMethod)" }

    /// What the engine's `host.params` add: the App reads them, not
    /// `lifecycle()`, to know it runs with no window.
    public func engineParams(requestId: String) -> [String: Any] {
        ["surface": surface, param: payload(requestId)]
    }

    var run: HeadlessRun {
        HeadlessRun(
            instance: instance, appId: appId, capability: capability, doneCall: doneCall, strict: strict,
            params: { engineParams(requestId: $0) })
    }
}

public enum AppRequestOutcome: Sendable {
    /// `open`: in the engine of the App the user has open.
    case answered(AppAnswer, open: Bool)
    /// The App did not run: why not.
    case refused(Error)
    /// The App failed, or the run was given up.
    case failed
    /// The App did not answer in time.
    case timedOut

    init(_ outcome: HeadlessOutcome) {
        switch outcome {
        case .answered(let answer): self = .answered(answer, open: false)
        case .refused(let error): self = error is CancellationError ? .failed : .refused(error)
        case .timedOut: self = .timedOut
        case .failed, .cancelled, .busy: self = .failed
        }
    }
}
