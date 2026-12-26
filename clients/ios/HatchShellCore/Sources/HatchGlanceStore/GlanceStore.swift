import Foundation
import HatchGlance

/// One widget an App stored on an instance: what the user picks for a
/// placement, and the key its document is kept under.
public struct GlanceWidgetID: Hashable, Sendable {
    /// The instance's canonical origin.
    public let origin: String
    public let appId: String
    /// The App's own name for the widget.
    public let widgetId: String

    public init(origin: String, appId: String, widgetId: String) {
        self.origin = origin
        self.appId = appId
        self.widgetId = widgetId
    }

    /// WidgetKit keeps this for a placement: never change its form. No part
    /// holds the separator (an origin, an App id, `GLANCE_WIDGET_ID`).
    public var string: String { "\(origin)|\(appId)|\(widgetId)" }

    public init?(string: String) {
        let parts = string.split(separator: "|", omittingEmptySubsequences: false).map(String.init)
        guard parts.count == 3, parts.allSatisfy({ !$0.isEmpty }) else { return nil }
        self.init(origin: parts[0], appId: parts[1], widgetId: parts[2])
    }
}

/// An App that holds `widget` or `live-activity`, as last read.
public struct GlanceApp: Codable, Hashable, Sendable {
    public var id: String
    public var slug: String
    public var name: String
    /// The ids of the widgets it stored; empty without the `widget` grant.
    public var widgets: [String]
    /// Whether it holds `live-activity`.
    public var liveActivities: Bool
    /// The theme the user gave it; nil while it has the instance's.
    public var theme: GlanceUserTheme?

    public init(
        id: String, slug: String, name: String, widgets: [String] = [], liveActivities: Bool = false,
        theme: GlanceUserTheme? = nil
    ) {
        self.theme = theme
        self.id = id
        self.slug = slug
        self.name = name
        self.widgets = widgets
        self.liveActivities = liveActivities
    }
}

/// What the widget extension knows of one signed-in instance. Its presence
/// is the gate: a widget draws nothing of an instance without one, so a
/// sign-out that removed it is complete even if a document was written late.
public struct GlanceInstance: Codable, Equatable, Sendable {
    public var origin: String
    /// The session the extension reads widgets with.
    public var token: String
    public var apps: [GlanceApp]
    /// The user's own.
    public var theme: GlanceUserTheme?
    /// The active Live Activities this device has shown or claimed, by the
    /// platform's id, with their App: whose an activity is, and that one the
    /// user dismissed is not started again.
    public var activities: [String: String]
    /// Whether the instance was given this device's push-to-start token.
    public var holdsPushToStart: Bool

    public init(
        origin: String, token: String, apps: [GlanceApp] = [], theme: GlanceUserTheme? = nil,
        activities: [String: String] = [:], holdsPushToStart: Bool = false
    ) {
        self.origin = origin
        self.token = token
        self.apps = apps
        self.theme = theme
        self.activities = activities
        self.holdsPushToStart = holdsPushToStart
    }

    /// What a glance of the App is drawn in.
    public func theme(of appId: String) -> GlanceUserTheme? { apps.first { $0.id == appId }?.theme ?? theme }

    /// Whether the app last read that the App has this widget.
    public func lists(_ id: GlanceWidgetID) -> Bool {
        apps.contains { $0.id == id.appId && $0.widgets.contains(id.widgetId) }
    }
}

/// A widget's document as last read.
public struct GlanceStoredWidget: Codable, Equatable, Sendable {
    public var document: GlanceDocument
    /// The platform's, RFC 3339.
    public var updatedAt: String

    public init(document: GlanceDocument, updatedAt: String) {
        self.document = document
        self.updatedAt = updatedAt
    }
}

/// What the app and its widget extension share. The app writes instances;
/// both write documents.
public protocol GlanceStore: Sendable {
    /// Whether both can reach it: false in a build signed without the
    /// shared group.
    func isUsable() -> Bool
    func instances() -> [GlanceInstance]
    /// Every instance something is kept for, one that does not read too.
    func instanceOrigins() -> [String]
    func instance(_ origin: String) -> GlanceInstance?
    func setInstance(_ instance: GlanceInstance) throws
    /// Removes the instance first, then its documents and a default of it.
    func removeInstance(_ origin: String)
    func widget(_ id: GlanceWidgetID) -> GlanceStoredWidget?
    func setWidget(_ widget: GlanceStoredWidget, for id: GlanceWidgetID) throws
    func removeWidget(_ id: GlanceWidgetID)
    /// Every document kept, of any instance.
    func widgetIDs() -> [GlanceWidgetID]
    /// The widget last shown where the user chose none; it goes with its
    /// instance.
    func defaultWidget() -> GlanceWidgetID?
    func setDefaultWidget(_ id: GlanceWidgetID) throws
}

extension GlanceStore {
    /// What a placement shows while the user has not chosen its widget: the
    /// only one there is. iOS asks again at every reload, so the answer is
    /// kept: a second widget does not empty the placement, and one that is
    /// gone says so.
    public func unchosenWidget() -> GlanceWidgetID? {
        let listed = instances().flatMap { instance in
            instance.apps.flatMap { app in
                app.widgets.map { GlanceWidgetID(origin: instance.origin, appId: app.id, widgetId: $0) }
            }
        }
        let kept = defaultWidget()
        if let kept, listed.contains(kept) { return kept }
        guard listed.count == 1 else { return kept }
        try? setDefaultWidget(listed[0])
        return listed[0]
    }

    /// Keeps a document as it was read, and answers the one kept: the app and
    /// the extension read on their own, so another may have come since
    /// `before`, what was kept when this one was asked for, and be newer.
    @discardableResult
    public func keep(
        _ read: GlanceStoredWidget, for id: GlanceWidgetID, since before: GlanceStoredWidget?
    ) -> GlanceStoredWidget {
        // The platform's times are all of one form, so they sort as text.
        if let now = widget(id), now != before, now.updatedAt > read.updatedAt { return now }
        try? setWidget(read, for: id)
        return read
    }

    /// The instance a Live Activity is of: its attributes name only the App
    /// and the activity. The one that listed the activity, or else the only
    /// one with that App; nil when more than one could be (a copy of an
    /// instance has its App ids too).
    public func owner(appId: String, activityId: String) -> GlanceInstance? {
        let all = instances()
        let claimed = all.filter { $0.activities[activityId] == appId }
        let found = claimed.isEmpty ? all.filter { $0.apps.contains { $0.id == appId } } : claimed
        return found.count == 1 ? found[0] : nil
    }
}

/// The link a tap outside a glance's buttons opens: the App on its instance,
/// at the document's route.
public enum GlanceLink {
    /// `route` is a fragment as the App reads it, percent-encoded or not;
    /// empty for the App's home. `scheme` is this build's own. `appId` is for
    /// the app made for one App, which then opens the link itself whatever the
    /// App's slug is by now (`StandaloneLinks`).
    public static func url(
        scheme: String, origin: String, slug: String, route: String, appId: String? = nil
    ) -> URL? {
        var query = CharacterSet.alphanumerics
        query.insert(charactersIn: "-._~")
        var fragment = CharacterSet.urlFragmentAllowed
        // An escape the App wrote stays one.
        fragment.insert("%")
        guard let instance = origin.addingPercentEncoding(withAllowedCharacters: query),
            let hash = route.addingPercentEncoding(withAllowedCharacters: fragment),
            let id = (appId ?? "").addingPercentEncoding(withAllowedCharacters: query)
        else { return nil }
        return URL(
            string: "\(scheme)://app/\(slug)?instance=\(instance)" + (id.isEmpty ? "" : "&appId=\(id)")
                + (hash.isEmpty ? "" : "#\(hash)"))
    }
}
