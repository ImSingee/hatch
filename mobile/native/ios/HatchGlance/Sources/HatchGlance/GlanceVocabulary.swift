import Foundation

// The fixed vocabularies of the glance format
// (`packages/hatch-platform-api/glance.ts`). A value an interpreter does not
// know decodes as absent, so the node takes its default: a newer platform
// never breaks an older shell.

/// Where a layout is drawn: the widget sizes, then the Live Activity
/// presentations.
public enum GlanceFamily: String, CaseIterable, Codable, Hashable, Sendable {
    case small, medium, large
    case lock, compactLeading, compactTrailing, minimal, expanded

    public static let widgetFamilies: [GlanceFamily] = [.small, .medium, .large]
    public static let activityFamilies: [GlanceFamily] = [
        .lock, .compactLeading, .compactTrailing, .minimal, .expanded,
    ]

    public var isWidget: Bool { Self.widgetFamilies.contains(self) }
}

/// Colors: the theme's roles and its hues.
public enum GlanceColor: String, CaseIterable, Codable, Hashable, Sendable {
    case foreground, muted, primary, destructive
    case red, orange, amber, green, teal, blue, violet, pink
}

public enum GlanceTextStyle: String, CaseIterable, Codable, Hashable, Sendable {
    case caption, footnote, body, headline, title, largeTitle
}

public enum GlanceWeight: String, CaseIterable, Codable, Hashable, Sendable {
    case regular, medium, semibold, bold
}

/// Spacing: none 0, xs 2, sm 4, md 8, lg 12, xl 16 points.
public enum GlanceSpace: String, CaseIterable, Codable, Hashable, Sendable {
    case none, xs, sm, md, lg, xl

    public var points: Double {
        switch self {
        case .none: return 0
        case .xs: return 2
        case .sm: return 4
        case .md: return 8
        case .lg: return 12
        case .xl: return 16
        }
    }
}

public enum GlanceAlign: String, CaseIterable, Codable, Hashable, Sendable {
    case start, center, end
}

/// Icon sizes: sm 14, md 20, lg 28 points.
public enum GlanceIconSize: String, CaseIterable, Codable, Hashable, Sendable {
    case sm, md, lg

    public var points: Double {
        switch self {
        case .sm: return 14
        case .md: return 20
        case .lg: return 28
        }
    }
}

/// A stack's direction: `h` a row, `v` a column, `z` layers (first child at
/// the back).
public enum GlanceAxis: String, CaseIterable, Codable, Hashable, Sendable {
    case h, v, z
}
