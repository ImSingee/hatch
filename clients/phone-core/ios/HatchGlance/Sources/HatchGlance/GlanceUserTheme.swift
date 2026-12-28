import Foundation

/// The user's Hatch theme as a widget and a Live Activity draw it: every
/// glance color, and the surface (the theme's background) they are checked
/// on. A user's theme is light or dark, not both: it is drawn the same in
/// either appearance of the device, as in the Hatch app.
public struct GlanceUserTheme: Codable, Hashable, Sendable {
    /// By `GlanceColor.rawValue`, as hex.
    public let colors: [String: String]
    public let surface: String
    public let isDark: Bool

    /// Reads a resolved theme (`ThemeService.GetTheme` with `resolve`): its
    /// `colors` and the shades of its `ramps`, as `glanceThemeColors` in
    /// `packages/hatch-design-tokens` does. For the primary and hue names it
    /// takes the first of the text shades (7, then 8 and 9) that reads at
    /// 4.5:1 or better on the background, card and muted colors. Nil unless
    /// every color is there and opaque: a built-in color is never drawn on
    /// the user's surface.
    public init?(colors theme: [String: String], ramps: [String: [String]], isDark: Bool) {
        func color(_ name: String) -> GlanceRGBA? {
            theme[name].flatMap(GlanceRGBA.init(hex:)).flatMap { $0.alpha >= 1 ? $0 : nil }
        }
        guard let background = color("background"), let card = color("card"), let muted = color("muted"),
            let surface = theme["background"]
        else { return nil }
        let surfaces = [background, card, muted]
        var out: [String: String] = [:]
        for name in GlanceColor.allCases {
            let hex: String?
            switch name {
            case .foreground: hex = theme["foreground"]
            case .muted: hex = theme["muted-foreground"]
            case .destructive: hex = theme["destructive-text"]
            default:
                guard let shades = ramps[name.rawValue], shades.count > 9 else { return nil }
                hex =
                    shades[7...9].first { shade in
                        guard let color = GlanceRGBA(hex: shade) else { return false }
                        return surfaces.allSatisfy { color.contrast(with: $0) >= 4.5 }
                    } ?? shades[9]
            }
            guard let hex, let read = GlanceRGBA(hex: hex), read.alpha >= 1 else { return nil }
            out[name.rawValue] = hex
        }
        colors = out
        self.surface = surface
        self.isDark = isDark
    }

    public var themes: GlanceThemes { GlanceThemes(colors: ["light": colors, "dark": colors]) }
}
