import Foundation

/// A value in a document's `data`, which nodes bind to (`bind: "<key>"`):
/// a string, a number, a boolean or null.
public enum GlanceValue: Codable, Hashable, Sendable {
    case string(String)
    case number(Double)
    case bool(Bool)
    case null

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        // Null and booleans first: a JSON `true` must not become 1.
        if container.decodeNil() {
            self = .null
        } else if let bool = try? container.decode(Bool.self) {
            self = .bool(bool)
        } else if let number = try? container.decode(Double.self) {
            self = .number(number)
        } else {
            self = .string(try container.decode(String.self))
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .string(let value): try container.encode(value)
        case .number(let value):
            if let integer = Int64(exactly: value) {
                try container.encode(integer)
            } else {
                try container.encode(value)
            }
        case .bool(let value): try container.encode(value)
        case .null: try container.encodeNil()
        }
    }

    /// The value as text shows it: integers without a fraction, `true` /
    /// `false`; nil for null.
    public var text: String? {
        switch self {
        case .string(let value): return value
        case .number(let value): return Self.format(value)
        case .bool(let value): return value ? "true" : "false"
        case .null: return nil
        }
    }

    /// The value when it is a number.
    public var number: Double? {
        if case .number(let value) = self { return value }
        return nil
    }

    /// As JavaScript's `String(value)` shows it (the Kotlin interpreter and
    /// `clients/phone-core/fixtures/glance/widget-number-text.json` agree): the
    /// shortest digits that read back as the same number, in plain decimal
    /// from 1e-6 up to 1e21 and with an exponent (`1e-7`, `1e+21`) outside.
    static func format(_ value: Double) -> String {
        if value.isNaN { return "NaN" }
        if value.isInfinite { return value < 0 ? "-Infinity" : "Infinity" }
        if value == 0 { return "0" }
        let sign = value < 0 ? "-" : ""
        // Swift's description is the shortest round-trip form too, only
        // with other exponent rules: split it into its digits and the
        // position of the decimal point (value = 0.digits × 10^point).
        let description = "\(value.magnitude)"
        let parts = description.split(separator: "e", maxSplits: 1)
        let exponent = parts.count == 2 ? Int(parts[1]) ?? 0 : 0
        let mantissa = parts[0].split(separator: ".", maxSplits: 1)
        let whole = String(mantissa[0])
        let fraction = mantissa.count == 2 ? String(mantissa[1]) : ""
        let all = whole + fraction
        let leading = all.prefix { $0 == "0" }.count
        let trimmed = all.dropFirst(leading)
        let trailing = trimmed.reversed().prefix { $0 == "0" }.count
        let digits = String(trimmed.dropLast(trailing))
        let count = digits.count
        let point = count + trailing + exponent - fraction.count
        let body: String
        if count <= point && point <= 21 {
            body = digits + String(repeating: "0", count: point - count)
        } else if 0 < point && point <= 21 {
            body = digits.prefix(point) + "." + digits.dropFirst(point)
        } else if -6 < point && point <= 0 {
            body = "0." + String(repeating: "0", count: -point) + digits
        } else {
            let power = point - 1
            let shown = count == 1 ? digits : digits.prefix(1) + "." + digits.dropFirst(1)
            body = shown + "e" + (power < 0 ? "-" : "+") + String(power.magnitude)
        }
        return sign + body
    }
}
