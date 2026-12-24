import Foundation
import HatchAppCore
import HatchGlance
import HatchGlanceStore

/// A Live Activity as the platform lists it.
public struct GlanceActivity: Equatable, Sendable {
    public var activityId: String
    public var appId: String
    public var document: GlanceDocument
    public var staleAt: Date?
    public var relevance: Double?
    public var dismissAt: Date?
    /// The time iOS orders its content by: that of its last push.
    public var orderedAt: Date?

    public init(
        activityId: String, appId: String, document: GlanceDocument, staleAt: Date? = nil, relevance: Double? = nil,
        dismissAt: Date? = nil, orderedAt: Date? = nil
    ) {
        self.activityId = activityId
        self.appId = appId
        self.document = document
        self.staleAt = staleAt
        self.relevance = relevance
        self.dismissAt = dismissAt
        self.orderedAt = orderedAt
    }
}

/// The instance's side of widgets and Live Activities, under the device's
/// session. Every call throws `PlatformError` or the transport's error.
public protocol GlanceAccount: Sendable {
    /// The ids of the Apps that may hold a glance capability.
    func candidates() async throws -> [String]
    func describe(_ appId: String) async throws -> AppDescription
    /// The App's widgets by id.
    func widgets(_ appId: String) async throws -> [String: GlanceStoredWidget]
    /// All active ones, or the newest of the ended.
    func activities(_ appId: String, active: Bool) async throws -> [GlanceActivity]
    func theme() async throws -> GlanceUserTheme?
    /// An empty token forgets the one kept.
    func registerPushToStart(_ token: String) async throws
    func registerActivity(_ activityId: String, token: String) async throws
}

/// `GlanceAccount` over an instance's Connect API.
public struct PlatformGlanceAccount: GlanceAccount {
    private static let apps = "hatch.platform.v1.AppService"
    private static let notifications = "hatch.platform.v1.NotificationService"
    /// Pages asked for at most: a list that goes on is no answer, since what
    /// it left out would be taken for removed.
    private static let maxPages = 50

    let client: PlatformClient

    public init(origin: URL, token: String, transport: HTTPTransport) {
        client = PlatformClient(origin: origin, credential: { token }, transport: transport)
    }

    /// `ListApps` names no native grant: an App that has a page and a
    /// backend (which writes glances) is asked for its own.
    public func candidates() async throws -> [String] {
        let resources = try await client.unary(Self.apps, "ListApps")["resources"] as? [[String: Any]] ?? []
        return resources.compactMap { resource in
            let view = resource["view"] as? [String: Any]
            let has = Set(view?["capabilities"] as? [String] ?? [])
            guard let id = resource["id"] as? String, AppScope.isAppId(id), view?["status"] as? String != "archived",
                has.isSuperset(of: ["frontend", "backend"])
            else { return nil }
            return id
        }
    }

    public func describe(_ appId: String) async throws -> AppDescription { try await client.describeApp(appId) }

    public func widgets(_ appId: String) async throws -> [String: GlanceStoredWidget] {
        var out: [String: GlanceStoredWidget] = [:]
        try await pages("ListAppGlanceWidgets", ["id": appId]) { answer in
            let page = try JSONDecoder().decode(
                GlanceWidgetPage.self, from: JSONSerialization.data(withJSONObject: answer))
            for widget in page.widgets { out[widget.widgetId] = widget.stored }
        }
        return out
    }

    public func activities(_ appId: String, active: Bool) async throws -> [GlanceActivity] {
        var out: [GlanceActivity] = []
        // The instance keeps every ended one, newest first; one still on screen
        // started hours ago at most, so the first page has it.
        let body = ["id": appId, "state": active ? "active" : "ended"]
        try await pages("ListAppLiveActivities", body, all: active) { answer in
            for entry in answer["activities"] as? [[String: Any]] ?? [] {
                guard let id = entry["id"] as? String, let document = entry["document"] as? [String: Any] else { continue }
                func date(_ key: String) -> Date? { (entry[key] as? String).flatMap(Self.date) }
                out.append(
                    GlanceActivity(
                        activityId: id, appId: appId,
                        document: try JSONDecoder().decode(
                            GlanceDocument.self, from: JSONSerialization.data(withJSONObject: document)),
                        staleAt: date("staleAt"), relevance: (entry["relevance"] as? NSNumber)?.doubleValue,
                        dismissAt: date("dismissAt"), orderedAt: date("pushAt") ?? date("updatedAt")))
            }
        }
        return out
    }

    private func pages(
        _ method: String, _ body: [String: Any], all: Bool = true, _ read: ([String: Any]) throws -> Void
    ) async throws {
        var body = body
        body["limit"] = all ? 50 : 100
        for _ in 0..<Self.maxPages {
            let answer = try await client.unary(Self.apps, method, body)
            try read(answer)
            guard all, let next = answer["nextCursor"] as? String, !next.isEmpty, next != body["cursor"] as? String
            else { return }
            body["cursor"] = next
        }
        throw PlatformError(code: "internal", message: "The instance's list does not end.")
    }

    public func theme() async throws -> GlanceUserTheme? {
        let answer = try await client.unary("hatch.platform.v1.ThemeService", "GetTheme", ["resolve": true])
        return Self.theme(answer["resolved"])
    }

    static func theme(_ resolved: Any?) -> GlanceUserTheme? {
        guard let resolved = resolved as? [String: Any], let colors = resolved["colors"] as? [String: String],
            let ramps = resolved["ramps"] as? [String: [String: Any]]
        else { return nil }
        return GlanceUserTheme(
            colors: colors, ramps: ramps.compactMapValues { $0["shades"] as? [String] },
            isDark: resolved["appearance"] as? String == "dark")
    }

    public func registerPushToStart(_ token: String) async throws {
        _ = try await client.unary(Self.notifications, "RegisterGlanceTokens", ["pushToStartToken": token])
    }

    public func registerActivity(_ activityId: String, token: String) async throws {
        _ = try await client.unary(
            Self.notifications, "RegisterLiveActivityToken", ["activityId": activityId, "token": token])
    }

    /// RFC 3339, with or without a fraction.
    static func date(_ text: String) -> Date? {
        let format = ISO8601DateFormatter()
        format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = format.date(from: text) { return date }
        format.formatOptions = [.withInternetDateTime]
        return format.date(from: text)
    }
}
