import Foundation

/// A glance document: one layout per family the App draws, the data its
/// nodes bind to, and the route a tap outside the buttons opens. It is also
/// a Live Activity's content state (`HatchGlanceAttributes.ContentState`).
///
/// Decoding keeps what this interpreter can draw and never throws for the
/// rest: layouts of unknown families are dropped, data values that are not
/// strings, numbers, booleans or null are dropped, and an absent `data`,
/// `route` or `v` reads as empty, none and 1.
public struct GlanceDocument: Codable, Hashable, Sendable {
    /// The format version this interpreter draws (`GLANCE_VERSION`).
    public static let supportedVersion = 1

    public var v: Int
    /// By family name (`GlanceFamily.rawValue`).
    public var layouts: [String: GlanceNode]
    public var data: [String: GlanceValue]
    public var route: String?

    public init(v: Int = 1, layouts: [String: GlanceNode], data: [String: GlanceValue] = [:], route: String? = nil) {
        self.v = v
        self.layouts = layouts
        self.data = data
        self.route = route
    }

    public init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: GlanceKey.self)
        v = fields.integer("v") ?? 1
        let layouts: [String: GlanceNode] = fields.lenientMap("layouts")
        self.layouts = layouts.filter { GlanceFamily(rawValue: $0.key) != nil }
        data = fields.lenientMap("data")
        route = fields.lenient("route")
    }

    public func encode(to encoder: Encoder) throws {
        var out = encoder.container(keyedBy: GlanceKey.self)
        try out.encode(v, forKey: "v")
        try out.encode(layouts, forKey: "layouts")
        try out.encode(data, forKey: "data")
        try out.encodeIfPresent(route, forKey: "route")
    }

    /// Whether this interpreter can draw the document: a later version
    /// changed something an older interpreter would draw wrong.
    public var isSupported: Bool { v <= Self.supportedVersion }

    public func layout(_ family: GlanceFamily) -> GlanceNode? { layouts[family.rawValue] }

    // MARK: - Families

    /// The layout a widget of `family` draws: its own, or else the first of
    /// `small`, `medium`, `large` the document has. Nil for an activity
    /// family, or a document without widget layouts.
    public func widgetLayout(for family: GlanceFamily) -> (family: GlanceFamily, node: GlanceNode)? {
        guard family.isWidget else { return nil }
        if let node = layout(family) { return (family, node) }
        for fallback in GlanceFamily.widgetFamilies {
            if let node = layout(fallback) { return (fallback, node) }
        }
        return nil
    }

    /// The layout a Live Activity draws in `presentation`: `lock` on the lock
    /// screen and in the banner, `expanded` or else `lock` when the island is
    /// held open, and the compact and minimal families or nothing.
    public func activityLayout(for presentation: GlanceActivityPresentation) -> (
        family: GlanceFamily, node: GlanceNode
    )? {
        for family in presentation.families {
            if let node = layout(family) { return (family, node) }
        }
        return nil
    }

    /// The layout drawn where `family` is shown, with the fallbacks above: a
    /// widget size falls back to another size, `expanded` to `lock`.
    public func drawnLayout(for family: GlanceFamily) -> (family: GlanceFamily, node: GlanceNode)? {
        switch family {
        case .small, .medium, .large: return widgetLayout(for: family)
        case .lock: return activityLayout(for: .lockScreen)
        case .expanded: return activityLayout(for: .expanded)
        case .compactLeading: return activityLayout(for: .compactLeading)
        case .compactTrailing: return activityLayout(for: .compactTrailing)
        case .minimal: return activityLayout(for: .minimal)
        }
    }

    // MARK: - Binding

    /// `data[key]` when it is not null.
    public func value(_ key: String?) -> GlanceValue? {
        guard let key, let value = data[key], value != .null else { return nil }
        return value
    }

    /// What a text node shows: the bound value as text when `data` has a
    /// non-null value for `bind`, else `text`, else nothing.
    public func text(of node: GlanceText) -> String {
        value(node.bind)?.text ?? node.text ?? ""
    }

    /// A progress bar's fraction: the bound number, else `value`, clamped to
    /// 0-1 (0 when neither is a number).
    public func fraction(of node: GlanceProgress) -> Double {
        Self.clamp(value(node.bind)?.number ?? node.value ?? 0)
    }

    /// A gauge's fraction: `(value - min) / (max - min)` clamped to 0-1, with
    /// the bound number, else `value`; 0 when `max` is not above `min`.
    public func fraction(of node: GlanceGauge) -> Double {
        let value = value(node.bind)?.number ?? node.value ?? node.resolvedMin
        let span = node.resolvedMax - node.resolvedMin
        guard span > 0, span.isFinite else { return 0 }
        return Self.clamp((value - node.resolvedMin) / span)
    }

    static func clamp(_ value: Double) -> Double {
        guard !value.isNaN else { return 0 }
        return min(max(value, 0), 1)
    }
}

/// Where iOS shows a Live Activity.
public enum GlanceActivityPresentation: String, CaseIterable, Sendable {
    case lockScreen, banner, expanded, compactLeading, compactTrailing, minimal

    /// The families this presentation draws, first match wins.
    public var families: [GlanceFamily] {
        switch self {
        case .lockScreen, .banner: return [.lock]
        case .expanded: return [.expanded, .lock]
        case .compactLeading: return [.compactLeading]
        case .compactTrailing: return [.compactTrailing]
        case .minimal: return [.minimal]
        }
    }
}

/// Where a tapped button is shown: a widget (by the App's widget id) or a
/// Live Activity (by the platform's activity id).
public enum GlanceTapSource: Hashable, Sendable {
    case widget(id: String)
    case activity(id: String)

    public init?(kind: String, id: String) {
        switch kind {
        case "widget": self = .widget(id: id)
        case "activity": self = .activity(id: id)
        default: return nil
        }
    }

    public var kind: String {
        switch self {
        case .widget: return "widget"
        case .activity: return "activity"
        }
    }

    public var id: String {
        switch self {
        case .widget(let id), .activity(let id): return id
        }
    }
}

/// A Live Activity's fixed attributes. The APNs `attributes-type` names this
/// type: `"HatchGlanceAttributes"`, so it must keep this name.
public struct HatchGlanceAttributes: Codable, Hashable, Sendable {
    /// The App the activity belongs to.
    public var appId: String
    /// The platform's id for the activity.
    public var activityId: String

    public init(appId: String, activityId: String) {
        self.appId = appId
        self.activityId = activityId
    }
}
