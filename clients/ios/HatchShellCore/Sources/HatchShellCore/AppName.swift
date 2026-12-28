import Foundation

/// An App's name as it may stand in a question to the user: in one plain
/// line. An App picks its name itself.
public enum AppName {
    static let longest = 40

    /// Empty when nothing one can read is left.
    public static func plain(_ name: String) -> String {
        let shown = name.unicodeScalars.filter {
            $0.properties.isWhitespace
                || !($0.properties.generalCategory == .control || isUnseen($0) && !joins($0))
        }
        guard shown.contains(where: { !$0.properties.isWhitespace && !isUnseen($0) }) else { return "" }
        var plain = String(String.UnicodeScalarView(shown)).split(whereSeparator: \.isWhitespace).joined(separator: " ")
        if plain.count > longest {
            plain = plain.prefix(longest).trimmingCharacters(in: .whitespaces) + "…"
        }
        return plain
    }

    /// What nobody sees, the marks that turn the direction of the text
    /// around among it, the question's too.
    private static func isUnseen(_ scalar: Unicode.Scalar) -> Bool { scalar.properties.isDefaultIgnorableCodePoint }

    /// What shapes the letters or the pictures beside it.
    private static func joins(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar.value {
        case 0x200C, 0x200D, 0xFE0E, 0xFE0F: return true
        default: return false
        }
    }
}
