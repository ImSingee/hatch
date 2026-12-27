import Foundation

/// An App's name as it may stand in a question to the user: in one plain
/// line. An App picks its name itself.
public enum AppName {
    static let longest = 40

    /// Empty when nothing one can read is left.
    public static func plain(_ name: String) -> String {
        let shown = name.unicodeScalars.filter {
            $0.properties.isWhitespace || !($0.properties.generalCategory == .control || turnsTheText($0))
        }
        var plain = String(String.UnicodeScalarView(shown)).split(whereSeparator: \.isWhitespace).joined(separator: " ")
        if plain.count > longest {
            plain = plain.prefix(longest).trimmingCharacters(in: .whitespaces) + "…"
        }
        return plain
    }

    /// Marks that turn the direction of the text around, the question's too.
    private static func turnsTheText(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar.value {
        case 0x200E, 0x200F, 0x202A...0x202E, 0x2066...0x2069: return true
        default: return false
        }
    }
}
