import Foundation

/// An action an App declares (`docs/app-actions.md`), as
/// `AppService/ListAppActions` gives it.
public struct AppAction: Codable, Equatable, Sendable {
    public static let capability = "actions"

    /// A value an action takes, or falls back to.
    public enum Value: Codable, Equatable, Sendable {
        case text(String)
        case number(Double)

        public init(from decoder: Decoder) throws {
            let container = try decoder.singleValueContainer()
            if let number = try? container.decode(Double.self) {
                self = .number(number)
            } else {
                self = .text(try container.decode(String.self))
            }
        }

        public func encode(to encoder: Encoder) throws {
            var container = encoder.singleValueContainer()
            switch self {
            case .text(let text): try container.encode(text)
            case .number(let number): try container.encode(number)
            }
        }

        public var json: Any {
            switch self {
            case .text(let text): return text
            case .number(let number): return number
            }
        }

        static func read(_ value: Any?) -> Value? {
            if let text = value as? String { return .text(text) }
            guard let value, !JSON.isBool(value), let number = value as? NSNumber else { return nil }
            return .number(number.doubleValue)
        }
    }

    public struct Input: Codable, Equatable, Sendable {
        /// An action takes at most one of each: the type says which field a
        /// value is for.
        public enum Kind: String, Codable, CaseIterable, Sendable {
            case text, number, date, choice
        }

        public let name: String
        public let kind: Kind
        public let title: String
        /// The question for the user when the value is missing.
        public let ask: String?
        public let options: [String]
        /// Used when the user gives no value; for a date only `now`.
        public let fallback: Value?

        static func read(_ value: Any) -> Input? {
            guard let value = value as? [String: Any], let name = value["name"] as? String,
                let kind = (value["type"] as? String).flatMap(Kind.init), let title = value["title"] as? String
            else { return nil }
            return Input(
                name: name, kind: kind, title: title, ask: value["ask"] as? String,
                options: value["options"] as? [String] ?? [], fallback: Value.read(value["defaultValue"]))
        }

        /// What to ask the user with.
        public var question: String { ask ?? title }
    }

    public let name: String
    public let title: String
    public let inputs: [Input]

    public init(name: String, title: String, inputs: [Input]) {
        self.name = name
        self.title = title
        self.inputs = inputs
    }

    /// Nil also for one with an input this client does not know: it could
    /// not fill it.
    static func read(_ value: Any) -> AppAction? {
        guard let value = value as? [String: Any], let name = value["name"] as? String,
            let title = value["title"] as? String
        else { return nil }
        let given = value["inputs"] as? [Any] ?? []
        let inputs = given.compactMap(Input.read)
        return inputs.count == given.count ? AppAction(name: name, title: title, inputs: inputs) : nil
    }

    // MARK: - Filling the inputs

    /// What the user or an earlier step gave, in the one field of each type.
    public struct Fields: Equatable, Sendable {
        public var text: String?
        public var number: Double?
        /// RFC 3339, with a time zone.
        public var date: String?
        public var choice: String?

        public init(text: String? = nil, number: Double? = nil, date: String? = nil, choice: String? = nil) {
            self.text = text
            self.number = number
            self.date = date
            self.choice = choice
        }

        func value(_ kind: Input.Kind) -> Value? {
            switch kind {
            case .text: return text.flatMap { $0.isEmpty ? nil : .text($0) }
            case .number: return number.flatMap { $0.isFinite ? .number($0) : nil }
            case .date: return date.map { .text($0) }
            case .choice: return choice.flatMap { $0.isEmpty ? nil : .text($0) }
            }
        }
    }

    public struct Filled: Equatable, Sendable {
        /// What the App receives, once there is nothing to `ask` for.
        public var values: [String: Value] = [:]
        public var ask: [Input] = []
        /// Given, but no input of the action takes it.
        public var unused: [Input.Kind] = []
    }

    /// `now` is the time the run starts, in RFC 3339.
    public func fill(_ fields: Fields, now: String) -> Filled {
        var filled = Filled()
        for input in inputs {
            let given = fields.value(input.kind)
            // Two ways to write an é are the same to Swift, not to the App:
            // it gets its own.
            let value = input.kind == .choice ? input.options.lazy.map(Value.text).first { $0 == given } : given
            if let value {
                filled.values[input.name] = value
            } else if given == nil, let fallback = input.fallback {
                filled.values[input.name] = input.kind == .date ? .text(now) : fallback
            } else {
                filled.ask.append(input)
            }
        }
        filled.unused = Input.Kind.allCases.filter { kind in
            fields.value(kind) != nil && !inputs.contains { $0.kind == kind }
        }
        return filled
    }

    /// `date` in RFC 3339, in `zone`.
    public static func stamp(_ date: Date, in zone: TimeZone = .current) -> String {
        let format = ISO8601DateFormatter()
        format.timeZone = zone
        return format.string(from: date)
    }

    // MARK: - A run

    /// The run of this action of `appId` on `instance`, for a shortcut.
    public func request(_ appId: String, on instance: String, values: [String: Value]) -> AppRequest {
        let name = name
        return AppRequest(
            instance: instance, appId: appId, capability: Self.capability, surface: "app-action", param: "appAction",
            event: "hatch.app-action", strict: false
        ) {
            ["requestId": $0, "name": name, "values": values.mapValues(\.json), "source": "shortcuts"]
        }
    }
}

/// An App that offers actions now.
public struct AppActions: Codable, Equatable, Sendable {
    public let appId: String
    public let slug: String
    public let name: String
    public let iconPath: String?
    /// In the App's order.
    public let actions: [AppAction]

    public init(appId: String, slug: String, name: String, iconPath: String? = nil, actions: [AppAction]) {
        self.appId = appId
        self.slug = slug
        self.name = name
        self.iconPath = iconPath
        self.actions = actions
    }

    static func read(_ value: [String: Any]) -> AppActions? {
        guard let id = value["appId"] as? String, AppScope.isAppId(id), let slug = value["slug"] as? String,
            let name = value["name"] as? String
        else { return nil }
        return AppActions(
            appId: id, slug: slug, name: name, iconPath: value["iconPath"] as? String,
            actions: (value["actions"] as? [Any] ?? []).compactMap(AppAction.read))
    }
}

extension PlatformClient {
    /// The actions of every App that offers some, or of `appId` alone; none
    /// when it offers nothing now. Throws rather than answer in part.
    public func appActions(_ appId: String? = nil, timeout: TimeInterval = 30) async throws -> [AppActions] {
        var body: [String: Any] = ["limit": 100]
        if let appId { body["id"] = appId }
        var found: [AppActions] = []
        for _ in 0..<50 {
            let answer = try await unary("hatch.platform.v1.AppService", "ListAppActions", body, timeout: timeout)
            found += (answer["apps"] as? [[String: Any]] ?? []).compactMap(AppActions.read)
            guard let next = answer["nextCursor"] as? String, !next.isEmpty else { return found }
            body["cursor"] = next
        }
        throw PlatformError(code: "internal", message: "The instance lists its Apps' actions without an end.")
    }
}

/// What came of a run (`docs/app-actions.md`, "The answer").
public enum AppActionResult: Equatable, Sendable {
    /// `say` is shown and spoken; `value` is the result of the shortcut's
    /// step.
    case done(say: String?, value: String)
    case failed(AppActionFailure)

    /// Of `say` and of an error, in code points.
    public static let maxSay = 300
    public static let maxValueBytes = 64 * 1024

    /// Reads the App's answer; `open` when the App the user has open gave it.
    public init(_ answer: AppAnswer, open: Bool) {
        guard answer.ok else {
            let error = answer.fields["error"] as? [String: Any]
            switch error?["code"] as? String {
            case "failed":
                let message = Self.cut(error?["message"] as? String ?? "")
                self = .failed(message.allSatisfy(\.isWhitespace) ? .couldNot : .said(message))
            case "value_too_large": self = .failed(.tooMuch)
            case "unknown_action": self = .failed(open ? .reopen : .couldNot)
            default: self = .failed(.couldNot)
            }
            return
        }
        let say = (answer.fields["say"] as? String).map(Self.cut)
        let value = answer.fields["value"] as? String ?? say ?? ""
        self = value.utf8.count > Self.maxValueBytes ? .failed(.tooMuch) : .done(say: say, value: value)
    }

    private static func cut(_ text: String) -> String {
        String(String.UnicodeScalarView(text.unicodeScalars.prefix(maxSay)))
    }
}

/// Why a run failed, as the user hears of it.
public enum AppActionFailure: Error, Equatable, Sendable {
    /// The App's own words.
    case said(String)
    case couldNot
    case tooMuch
    /// The App is open since before it got the action.
    case reopen
    /// No answer in time.
    case tooLong
    /// Its grant was revoked, or the App archived or deleted, or it has no
    /// such action any more.
    case gone
    /// The App to open is gone, or has nothing to show.
    case noApp
    /// Nobody is signed in to the action's instance.
    case signedOut
    /// The session there ended.
    case expired
    /// The instance does not answer.
    case unreachable
}
