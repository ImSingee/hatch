import Foundation

/// A color as red, green, blue and alpha, each 0-1 (sRGB).
public struct GlanceRGBA: Hashable, Sendable {
    public var red: Double
    public var green: Double
    public var blue: Double
    public var alpha: Double

    public init(red: Double, green: Double, blue: Double, alpha: Double = 1) {
        self.red = red
        self.green = green
        self.blue = blue
        self.alpha = alpha
    }

    /// `#RGB`, `#RRGGBB` or `#RRGGBBAA` (the `#` optional); nil otherwise.
    public init?(hex: String) {
        var digits = Substring(hex.trimmingCharacters(in: .whitespaces))
        if digits.hasPrefix("#") { digits = digits.dropFirst() }
        guard digits.allSatisfy(\.isHexDigit) else { return nil }
        let expanded: String
        switch digits.count {
        case 3: expanded = digits.map { "\($0)\($0)" }.joined() + "ff"
        case 6: expanded = String(digits) + "ff"
        case 8: expanded = String(digits)
        default: return nil
        }
        guard let value = UInt32(expanded, radix: 16) else { return nil }
        red = Double((value >> 24) & 0xff) / 255
        green = Double((value >> 16) & 0xff) / 255
        blue = Double((value >> 8) & 0xff) / 255
        alpha = Double(value & 0xff) / 255
    }
}

extension GlanceRGBA {
    public static let white = GlanceRGBA(red: 1, green: 1, blue: 1)
    public static let black = GlanceRGBA(red: 0, green: 0, blue: 0)

    /// White or black, whichever reads better on this color (taken as
    /// opaque): a label on a filled button. One of them is at least 4.5:1 on
    /// any color.
    public var label: GlanceRGBA {
        contrast(with: .white) >= contrast(with: .black) ? .white : .black
    }

    /// The WCAG contrast ratio of two colors, 1 to 21 (alpha ignored).
    public func contrast(with other: GlanceRGBA) -> Double {
        let (a, b) = (luminance, other.luminance)
        return (max(a, b) + 0.05) / (min(a, b) + 0.05)
    }

    private var luminance: Double {
        func linear(_ channel: Double) -> Double {
            channel <= 0.04045 ? channel / 12.92 : pow((channel + 0.055) / 1.055, 2.4)
        }
        return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue)
    }
}

/// The colors a glance draws with, for one appearance (light or dark): the
/// device's current Hatch theme, resolved by the shell. `foreground` and
/// `muted` are its text colors, `destructive` its error text, and `primary`
/// and the hues the ramp shade that reads on its surfaces.
public struct GlanceTheme: Hashable, Sendable {
    public var colors: [GlanceColor: GlanceRGBA]

    /// Every color of `colors` that names a glance color with a valid,
    /// opaque hex value, the rest from `fallback`. A shell passes the user's
    /// theme (`glanceThemeColors` in `packages/hatch-design-tokens`) here.
    /// Theme colors are opaque: a translucent one (`#FFFFFF00`) would draw
    /// text that does not read, so it is ignored.
    public init(colors: [String: String], fallback: GlanceTheme) {
        var resolved = fallback.colors
        for (name, hex) in colors {
            if let color = GlanceColor(rawValue: name), let rgba = GlanceRGBA(hex: hex), rgba.alpha >= 1 {
                resolved[color] = rgba
            }
        }
        self.colors = resolved
    }

    /// `colors` alone; a color it lacks draws as black.
    public init(colors: [GlanceColor: GlanceRGBA]) {
        self.colors = colors
    }

    /// The built-in `desk` (light) or `desk-dark` (dark) theme, for a shell
    /// that has not read the user's theme.
    public static func builtIn(dark: Bool) -> GlanceTheme {
        dark ? builtInDark : builtInLight
    }

    private static let builtInLight = GlanceTheme(map: GlanceIcons.defaultColors["light"] ?? [:])
    private static let builtInDark = GlanceTheme(map: GlanceIcons.defaultColors["dark"] ?? [:])

    private init(map: [String: String]) {
        self.init(colors: map, fallback: GlanceTheme(colors: [:] as [GlanceColor: GlanceRGBA]))
    }

    public func color(_ name: GlanceColor) -> GlanceRGBA {
        colors[name] ?? GlanceRGBA(red: 0, green: 0, blue: 0)
    }
}

/// A light and a dark theme; the view picks one by the color scheme it is
/// drawn in.
public struct GlanceThemes: Hashable, Sendable {
    public var light: GlanceTheme
    public var dark: GlanceTheme

    public init(light: GlanceTheme, dark: GlanceTheme) {
        self.light = light
        self.dark = dark
    }

    public static let builtIn = GlanceThemes(light: .builtIn(dark: false), dark: .builtIn(dark: true))

    /// The user's theme colors (`["light": [name: hex], "dark": ...]`, the
    /// shape of `GlanceIcons.defaultColors`), the rest built in.
    public init(colors: [String: [String: String]]) {
        light = GlanceTheme(colors: colors["light"] ?? [:], fallback: .builtIn(dark: false))
        dark = GlanceTheme(colors: colors["dark"] ?? [:], fallback: .builtIn(dark: true))
    }

    public func theme(dark: Bool) -> GlanceTheme { dark ? self.dark : light }
}
