import Foundation

public struct GlancePoint: Hashable, Sendable {
    public var x: Double
    public var y: Double

    public init(x: Double, y: Double) {
        self.x = x
        self.y = y
    }
}

/// One step of an outline in absolute coordinates: what any drawing API
/// (SwiftUI `Path`, Core Graphics, a test) can follow without SVG.
public enum GlancePathCommand: Hashable, Sendable {
    case move(GlancePoint)
    case line(GlancePoint)
    case cubic(control1: GlancePoint, control2: GlancePoint, to: GlancePoint)
    case close
}

extension GlancePathCommand {
    /// Whether every point of the command is finite.
    var isFinite: Bool {
        func finite(_ point: GlancePoint) -> Bool { point.x.isFinite && point.y.isFinite }
        switch self {
        case .move(let to), .line(let to): return finite(to)
        case .cubic(let c1, let c2, let to): return finite(c1) && finite(c2) && finite(to)
        case .close: return true
        }
    }
}

/// SVG path data (`d`) as `GlancePathCommand`s: relative commands resolved,
/// `H`/`V` as lines, `S`/`Q`/`T` and elliptical arcs as cubic Béziers.
/// Glance icons are drawn this way on a 24-point grid.
public enum GlancePath {
    public struct ParseError: Error, Equatable, CustomStringConvertible {
        public let description: String
    }

    /// The commands of an icon's path data; nil for an icon this
    /// interpreter does not carry.
    public static func icon(_ name: String) -> [GlancePathCommand]? {
        guard let data = GlanceIcons.paths[name] else { return nil }
        return try? parse(data)
    }

    /// Parses `d`; throws on a command or number it cannot read, and on a
    /// point that does not fit a `Double` (relative steps that add up past
    /// it): every point it returns is finite.
    public static func parse(_ d: String) throws -> [GlancePathCommand] {
        var scanner = Scanner(Array(d.utf8))
        var out: [GlancePathCommand] = []
        var current = GlancePoint(x: 0, y: 0)
        var start = current
        // The last control point, for the reflection of `S` and `T`.
        var lastCubic: GlancePoint?
        var lastQuad: GlancePoint?
        var command: UInt8?

        while true {
            scanner.skipSeparators()
            guard let next = scanner.peek else { break }
            if Scanner.isCommand(next) {
                command = next
                scanner.advance()
            } else if command == nil || command == UInt8(ascii: "z") || command == UInt8(ascii: "Z") {
                throw ParseError(description: "Expected a command at offset \(scanner.offset).")
            }
            // Arguments without a command letter repeat the last command
            // (a move's are lines).
            guard let letter = command else { break }
            let relative = letter >= UInt8(ascii: "a")
            func point(_ x: Double, _ y: Double) -> GlancePoint {
                relative ? GlancePoint(x: current.x + x, y: current.y + y) : GlancePoint(x: x, y: y)
            }
            var cubicControl: GlancePoint?
            var quadControl: GlancePoint?
            let emitted = out.count
            switch letter | 0x20 {  // lowercased
            case UInt8(ascii: "m"):
                let to = point(try scanner.number(), try scanner.number())
                out.append(.move(to))
                current = to
                start = to
                command = relative ? UInt8(ascii: "l") : UInt8(ascii: "L")
            case UInt8(ascii: "l"):
                let to = point(try scanner.number(), try scanner.number())
                out.append(.line(to))
                current = to
            case UInt8(ascii: "h"):
                let x = try scanner.number()
                let to = GlancePoint(x: relative ? current.x + x : x, y: current.y)
                out.append(.line(to))
                current = to
            case UInt8(ascii: "v"):
                let y = try scanner.number()
                let to = GlancePoint(x: current.x, y: relative ? current.y + y : y)
                out.append(.line(to))
                current = to
            case UInt8(ascii: "c"):
                let c1 = point(try scanner.number(), try scanner.number())
                let c2 = point(try scanner.number(), try scanner.number())
                let to = point(try scanner.number(), try scanner.number())
                out.append(.cubic(control1: c1, control2: c2, to: to))
                cubicControl = c2
                current = to
            case UInt8(ascii: "s"):
                let c1 = lastCubic.map { GlancePoint(x: 2 * current.x - $0.x, y: 2 * current.y - $0.y) } ?? current
                let c2 = point(try scanner.number(), try scanner.number())
                let to = point(try scanner.number(), try scanner.number())
                out.append(.cubic(control1: c1, control2: c2, to: to))
                cubicControl = c2
                current = to
            case UInt8(ascii: "q"):
                let control = point(try scanner.number(), try scanner.number())
                let to = point(try scanner.number(), try scanner.number())
                out.append(quadratic(from: current, control: control, to: to))
                quadControl = control
                current = to
            case UInt8(ascii: "t"):
                let control =
                    lastQuad.map { GlancePoint(x: 2 * current.x - $0.x, y: 2 * current.y - $0.y) } ?? current
                let to = point(try scanner.number(), try scanner.number())
                out.append(quadratic(from: current, control: control, to: to))
                quadControl = control
                current = to
            case UInt8(ascii: "a"):
                let rx = try scanner.number()
                let ry = try scanner.number()
                let rotation = try scanner.number()
                let largeArc = try scanner.flag()
                let sweep = try scanner.flag()
                let to = point(try scanner.number(), try scanner.number())
                out.append(
                    contentsOf: arc(
                        from: current, rx: rx, ry: ry, rotation: rotation, largeArc: largeArc, sweep: sweep, to: to))
                current = to
            case UInt8(ascii: "z"):
                out.append(.close)
                current = start
            default:
                throw ParseError(description: "Unknown command \(Character(Unicode.Scalar(letter))).")
            }
            guard out[emitted...].allSatisfy(\.isFinite) else {
                throw ParseError(description: "A point overflows before offset \(scanner.offset).")
            }
            lastCubic = cubicControl
            lastQuad = quadControl
        }
        return out
    }

    static func quadratic(from p0: GlancePoint, control: GlancePoint, to p1: GlancePoint) -> GlancePathCommand {
        .cubic(
            control1: GlancePoint(x: p0.x + 2 / 3 * (control.x - p0.x), y: p0.y + 2 / 3 * (control.y - p0.y)),
            control2: GlancePoint(x: p1.x + 2 / 3 * (control.x - p1.x), y: p1.y + 2 / 3 * (control.y - p1.y)),
            to: p1)
    }

    /// An elliptical arc as cubic Béziers of at most 90° each (SVG 1.1
    /// implementation notes, F.6.5 and F.6.6: out-of-range radii scale up).
    /// An arc whose ellipse overflows a `Double` (radii or endpoints far
    /// apart in magnitude) is drawn as a line, like one with a zero radius;
    /// `parse` refuses one whose points (the endpoint included) do not fit.
    static func arc(
        from p0: GlancePoint, rx rxIn: Double, ry ryIn: Double, rotation: Double, largeArc: Bool, sweep: Bool,
        to p1: GlancePoint
    ) -> [GlancePathCommand] {
        if p0 == p1 { return [] }
        var rx = abs(rxIn)
        var ry = abs(ryIn)
        if rx == 0 || ry == 0 { return [.line(p1)] }
        // In degrees, of which only the remainder turns anything: a huge
        // rotation would overflow in radians.
        let phi = rotation.truncatingRemainder(dividingBy: 360) * .pi / 180
        let cosPhi = cos(phi)
        let sinPhi = sin(phi)
        let dx = (p0.x - p1.x) / 2
        let dy = (p0.y - p1.y) / 2
        let x1 = cosPhi * dx + sinPhi * dy
        let y1 = -sinPhi * dx + cosPhi * dy
        let lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry)
        if lambda > 1 {
            rx *= lambda.squareRoot()
            ry *= lambda.squareRoot()
        }
        let numerator = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1
        let denominator = rx * rx * y1 * y1 + ry * ry * x1 * x1
        let coefficient = (max(0, numerator / denominator)).squareRoot() * (largeArc == sweep ? -1 : 1)
        let cxPrime = coefficient * rx * y1 / ry
        let cyPrime = -coefficient * ry * x1 / rx
        let cx = cosPhi * cxPrime - sinPhi * cyPrime + (p0.x + p1.x) / 2
        let cy = sinPhi * cxPrime + cosPhi * cyPrime + (p0.y + p1.y) / 2

        func angle(_ ux: Double, _ uy: Double, _ vx: Double, _ vy: Double) -> Double {
            atan2(ux * vy - uy * vx, ux * vx + uy * vy)
        }
        let ux = (x1 - cxPrime) / rx
        let uy = (y1 - cyPrime) / ry
        let vx = (-x1 - cxPrime) / rx
        let vy = (-y1 - cyPrime) / ry
        let theta = angle(1, 0, ux, uy)
        var delta = angle(ux, uy, vx, vy)
        if !sweep && delta > 0 { delta -= 2 * .pi }
        if sweep && delta < 0 { delta += 2 * .pi }
        guard rx.isFinite, ry.isFinite, cx.isFinite, cy.isFinite, theta.isFinite, delta.isFinite else {
            return [.line(p1)]
        }

        let segments = max(1, Int((abs(delta) / (.pi / 2)).rounded(.up)))
        let step = delta / Double(segments)
        let handle = 4 / 3 * tan(step / 4)
        func onEllipse(_ x: Double, _ y: Double) -> GlancePoint {
            GlancePoint(x: cx + rx * cosPhi * x - ry * sinPhi * y, y: cy + rx * sinPhi * x + ry * cosPhi * y)
        }
        var out: [GlancePathCommand] = []
        for index in 0..<segments {
            let a1 = theta + Double(index) * step
            let a2 = a1 + step
            let c1 = onEllipse(cos(a1) - handle * sin(a1), sin(a1) + handle * cos(a1))
            let c2 = onEllipse(cos(a2) + handle * sin(a2), sin(a2) - handle * cos(a2))
            let end = index == segments - 1 ? p1 : onEllipse(cos(a2), sin(a2))
            out.append(.cubic(control1: c1, control2: c2, to: end))
        }
        return out
    }

    /// Reads numbers and flags from path data bytes.
    struct Scanner {
        let bytes: [UInt8]
        var offset = 0

        init(_ bytes: [UInt8]) { self.bytes = bytes }

        var peek: UInt8? { offset < bytes.count ? bytes[offset] : nil }
        mutating func advance() { offset += 1 }

        static func isCommand(_ byte: UInt8) -> Bool {
            switch byte | 0x20 {
            case UInt8(ascii: "m"), UInt8(ascii: "l"), UInt8(ascii: "h"), UInt8(ascii: "v"), UInt8(ascii: "c"),
                UInt8(ascii: "s"), UInt8(ascii: "q"), UInt8(ascii: "t"), UInt8(ascii: "a"), UInt8(ascii: "z"):
                return true
            default:
                return false
            }
        }

        static func isDigit(_ byte: UInt8) -> Bool { byte >= UInt8(ascii: "0") && byte <= UInt8(ascii: "9") }

        mutating func skipSeparators() {
            while let byte = peek,
                byte == UInt8(ascii: " ") || byte == UInt8(ascii: ",") || byte == 0x09 || byte == 0x0a
                    || byte == 0x0d || byte == 0x0c
            {
                advance()
            }
        }

        /// One number: sign, digits, a fraction, an exponent. A second `.`
        /// or a sign starts the next number (`.5.5`, `1-2`).
        mutating func number() throws -> Double {
            skipSeparators()
            let begin = offset
            if let sign = peek, sign == UInt8(ascii: "-") || sign == UInt8(ascii: "+") { advance() }
            var digits = 0
            while let byte = peek, Self.isDigit(byte) {
                advance()
                digits += 1
            }
            if peek == UInt8(ascii: ".") {
                advance()
                while let byte = peek, Self.isDigit(byte) {
                    advance()
                    digits += 1
                }
            }
            guard digits > 0 else { throw ParseError(description: "Expected a number at offset \(begin).") }
            if let e = peek, e == UInt8(ascii: "e") || e == UInt8(ascii: "E") {
                let mark = offset
                advance()
                if let sign = peek, sign == UInt8(ascii: "-") || sign == UInt8(ascii: "+") { advance() }
                var exponentDigits = 0
                while let byte = peek, Self.isDigit(byte) {
                    advance()
                    exponentDigits += 1
                }
                if exponentDigits == 0 { offset = mark }
            }
            let text = String(decoding: bytes[begin..<offset], as: UTF8.self)
            guard let value = Double(text), value.isFinite else {
                throw ParseError(description: "Unreadable number \(text) at offset \(begin).")
            }
            return value
        }

        /// An arc flag: one `0` or `1`, which may touch the next number.
        mutating func flag() throws -> Bool {
            skipSeparators()
            switch peek {
            case UInt8(ascii: "0"):
                advance()
                return false
            case UInt8(ascii: "1"):
                advance()
                return true
            default:
                throw ParseError(description: "Expected an arc flag at offset \(offset).")
            }
        }
    }
}
