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

/// An App that may have glances.
public struct GlanceListedApp: Hashable, Sendable {
    public var id: String
    public var slug: String?
    /// Its live deployment's version.
    public var version: Int?

    public init(id: String, slug: String?, version: Int?) {
        self.id = id
        self.slug = slug
        self.version = version
    }
}

/// The instance's side of widgets and Live Activities, under the device's
/// session. Every call throws `PlatformError` or the transport's error.
public protocol GlanceAccount: Sendable {
    /// The Apps with a page and a backend, which writes glances.
    func listed() async throws -> [GlanceListedApp]
    /// The glance capabilities the App's live deployment declares, granted
    /// or not.
    func declared(_ appId: String) async throws -> Set<String>
    func describe(_ appId: String) async throws -> AppDescription
    /// The App's widgets by id.
    func widgets(_ appId: String) async throws -> [String: GlanceStoredWidget]
    /// The active ones.
    func activities(_ appId: String) async throws -> [GlanceActivity]
    /// Those of `ids` that ended, as they ended.
    func endedActivities(_ appId: String, _ ids: Set<String>) async throws -> [GlanceActivity]
    func theme() async throws -> GlanceUserTheme?
    /// The Apps the user gave a theme or an accent of their own.
    func themedApps() async throws -> Set<String>
    /// What such an App is drawn in; nil for one that takes no theme now.
    func theme(of appId: String) async throws -> GlanceUserTheme?
    /// An empty token forgets the one kept.
    func registerPushToStart(_ token: String) async throws
    func registerActivity(_ activityId: String, token: String) async throws
}

/// `GlanceAccount` over an instance's Connect API.
public struct PlatformGlanceAccount: GlanceAccount {
    private static let apps = "hatch.platform.v1.AppService"
    private static let notifications = "hatch.platform.v1.NotificationService"
    private static let themes = "hatch.platform.v1.ThemeService"
    /// Pages asked for at most. A list of what there is that goes on is no
    /// answer, since what it left out would be taken for removed.
    private static let maxPages = 50

    let client: PlatformClient

    public init(origin: URL, token: String, transport: HTTPTransport) {
        client = PlatformClient(origin: origin, credential: { token }, transport: transport)
    }

    public func listed() async throws -> [GlanceListedApp] {
        let resources = try await client.unary(Self.apps, "ListApps")["resources"] as? [[String: Any]] ?? []
        return resources.compactMap { resource in
            let view = resource["view"] as? [String: Any]
            let has = Set(view?["capabilities"] as? [String] ?? [])
            guard let id = resource["id"] as? String, AppScope.isAppId(id), view?["status"] as? String != "archived",
                has.isSuperset(of: ["frontend", "backend"])
            else { return nil }
            return GlanceListedApp(
                id: id, slug: resource["slug"] as? String, version: (view?["currentVersion"] as? NSNumber)?.intValue)
        }
    }

    public func declared(_ appId: String) async throws -> Set<String> {
        let answer = try await client.unary(Self.apps, "ListNativeGrants", ["id": appId])
        guard let grants = answer["grants"] as? [String: Any] else {
            throw PlatformError(code: "internal", message: "The instance's answer has no grants.")
        }
        // Connect leaves out what is false or empty.
        let declared = (grants["capabilities"] as? [[String: Any]] ?? []).filter { $0["declared"] as? Bool == true }
        return Set(declared.compactMap { $0["capability"] as? String })
            .intersection([GlanceCenter.widget, GlanceCenter.liveActivity])
    }

    public func describe(_ appId: String) async throws -> AppDescription { try await client.describeApp(appId) }

    public func widgets(_ appId: String) async throws -> [String: GlanceStoredWidget] {
        var out: [String: GlanceStoredWidget] = [:]
        let whole = try await pages("ListAppGlanceWidgets", ["id": appId]) { answer in
            let page = try JSONDecoder().decode(
                GlanceWidgetPage.self, from: JSONSerialization.data(withJSONObject: answer))
            for widget in page.widgets { out[widget.widgetId] = widget.stored }
        }
        guard whole else { throw Self.endless }
        return out
    }

    public func activities(_ appId: String) async throws -> [GlanceActivity] {
        var out: [GlanceActivity] = []
        let whole = try await pages("ListAppLiveActivities", ["id": appId, "state": "active"]) { answer in
            out += try Self.activities(answer, appId)
        }
        guard whole else { throw Self.endless }
        return out
    }

    /// The instance keeps every ended one, the last started first, so one
    /// that ran for long may be far down: read until all are found.
    public func endedActivities(_ appId: String, _ ids: Set<String>) async throws -> [GlanceActivity] {
        var out: [GlanceActivity] = []
        let body: [String: Any] = ["id": appId, "state": "ended", "limit": 100]
        try await pages("ListAppLiveActivities", body, until: { out.count == ids.count }) { answer in
            out += try Self.activities(answer, appId).filter { ids.contains($0.activityId) }
        }
        return out
    }

    private static func activities(_ answer: [String: Any], _ appId: String) throws -> [GlanceActivity] {
        try (answer["activities"] as? [[String: Any]] ?? []).compactMap { entry in
            guard let id = entry["id"] as? String, let document = entry["document"] as? [String: Any] else { return nil }
            func date(_ key: String) -> Date? { (entry[key] as? String).flatMap(Self.date) }
            return GlanceActivity(
                activityId: id, appId: appId,
                document: try JSONDecoder().decode(
                    GlanceDocument.self, from: JSONSerialization.data(withJSONObject: document)),
                staleAt: date("staleAt"), relevance: (entry["relevance"] as? NSNumber)?.doubleValue,
                dismissAt: date("dismissAt"), orderedAt: date("pushAt") ?? date("updatedAt"))
        }
    }

    private static var endless: PlatformError {
        PlatformError(code: "internal", message: "The instance's list does not end.")
    }

    /// Reads page after page until `done`, the list's end or `maxPages`;
    /// false for a list that goes on after that.
    @discardableResult
    private func pages(
        _ method: String, _ body: [String: Any], until done: () -> Bool = { false },
        _ read: ([String: Any]) throws -> Void
    ) async throws -> Bool {
        var body = ["limit": 50].merging(body) { $1 }
        for _ in 0..<Self.maxPages {
            let answer = try await client.unary(Self.apps, method, body)
            try read(answer)
            guard !done(), let next = answer["nextCursor"] as? String, !next.isEmpty,
                next != body["cursor"] as? String
            else { return true }
            body["cursor"] = next
        }
        return false
    }

    public func theme() async throws -> GlanceUserTheme? {
        let answer = try await client.unary(Self.themes, "GetTheme", ["resolve": true])
        return Self.theme(answer["resolved"])
    }

    public func themedApps() async throws -> Set<String> {
        // Every one in a single answer.
        let answer = try await client.unary(Self.themes, "ListAppThemes")
        return Set((answer["themes"] as? [[String: Any]] ?? []).compactMap { $0["appId"] as? String })
    }

    public func theme(of appId: String) async throws -> GlanceUserTheme? {
        do {
            let answer = try await client.unary(Self.themes, "GetAppTheme", ["app": appId, "resolve": true])
            return Self.theme(answer["resolved"])
        } catch let refusal as PlatformError where refusal.fromPlatform && refusal.code == "aborted" {
            // Its live version is no native App any more.
            return nil
        }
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
