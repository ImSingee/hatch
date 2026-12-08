import Foundation

/// JSON as RFC 8259 writes it, and nothing more, for bytes whose meaning
/// must not depend on the reader: no comments, other quotes, trailing
/// commas, byte order mark, invalid UTF-8, lone surrogate or more than 127
/// nested containers (serde_json's limit, as NSH reads the header), and no
/// object with a key twice, which readers resolve differently
/// (`JSONSerialization` keeps the first copy, NSH the last). Keys compare by their Unicode scalars, never by Swift's
/// canonical equivalence. `scripts/grant.ts` and the Kotlin core read the
/// same way (`packages/hatch-platform-ui/grant-vectors.json`).
public indirect enum StrictJSON: Sendable {
    case null
    case bool(Bool)
    /// A number, as written.
    case number(String)
    case string(String)
    case array([StrictJSON])
    case object([Member])

    public struct Member: Sendable {
        public let key: String
        public let value: StrictJSON
    }

    public enum Failure: Error, Equatable {
        case notJSON
        /// The path of a key's second copy (`capabilities.fs`, `capabilities.network.http[0].host`).
        case duplicateKey(path: String)
    }

    public static func read(_ data: Data) throws -> StrictJSON {
        var scalars: [Unicode.Scalar] = []
        var bytes = data.makeIterator()
        var utf8 = Unicode.UTF8()
        decoding: while true {
            switch utf8.decode(&bytes) {
            case .scalarValue(let scalar): scalars.append(scalar)
            case .emptyInput: break decoding
            case .error: throw Failure.notJSON
            }
        }
        var reader = Reader(text: scalars)
        let value = try reader.value(depth: 0)
        reader.whitespace()
        guard reader.at == scalars.count else { throw Failure.notJSON }
        return value
    }

    /// The members of an object, nil for anything else.
    public var members: [Member]? {
        if case .object(let members) = self { return members }
        return nil
    }

    /// The value of `key` in an object.
    public subscript(key: String) -> StrictJSON? {
        members?.first { $0.key.unicodeScalars.elementsEqual(key.unicodeScalars) }?.value
    }

    private struct Reader {
        let text: [Unicode.Scalar]
        var at = 0
        /// The path to the value being read, one segment per level (`.fs`,
        /// `[0]`), joined only to report a duplicate key.
        var path: [String] = []

        var next: Unicode.Scalar? { at < text.count ? text[at] : nil }

        mutating func whitespace() {
            while let c = next, c == " " || c == "\t" || c == "\n" || c == "\r" { at += 1 }
        }

        mutating func expect(_ literal: String) throws {
            for scalar in literal.unicodeScalars {
                guard next == scalar else { throw Failure.notJSON }
                at += 1
            }
        }

        mutating func hex4() throws -> UInt32 {
            var unit: UInt32 = 0
            for _ in 0..<4 {
                guard let c = next, let digit = Int(String(c), radix: 16) else { throw Failure.notJSON }
                unit = unit << 4 | UInt32(digit)
                at += 1
            }
            return unit
        }

        mutating func string() throws -> String {
            try expect("\"")
            var out = String.UnicodeScalarView()
            while true {
                guard let c = next else { throw Failure.notJSON }
                at += 1
                if c == "\"" { return String(out) }
                if c.value < 0x20 { throw Failure.notJSON }
                if c != "\\" {
                    out.append(c)
                    continue
                }
                guard let e = next else { throw Failure.notJSON }
                at += 1
                switch e {
                case "\"", "\\", "/": out.append(e)
                case "b": out.append("\u{8}")
                case "f": out.append("\u{c}")
                case "n": out.append("\n")
                case "r": out.append("\r")
                case "t": out.append("\t")
                case "u":
                    var unit = try hex4()
                    if (0xDC00...0xDFFF).contains(unit) { throw Failure.notJSON }
                    if (0xD800...0xDBFF).contains(unit) {
                        try expect("\\u")
                        let low = try hex4()
                        guard (0xDC00...0xDFFF).contains(low) else { throw Failure.notJSON }
                        unit = 0x10000 + ((unit - 0xD800) << 10) + (low - 0xDC00)
                    }
                    guard let scalar = Unicode.Scalar(unit) else { throw Failure.notJSON }
                    out.append(scalar)
                default: throw Failure.notJSON
                }
            }
        }

        mutating func digits() -> Int {
            let start = at
            while let c = next, ("0"..."9").contains(c) { at += 1 }
            return at - start
        }

        mutating func number() throws -> StrictJSON {
            let start = at
            if next == "-" { at += 1 }
            if next == "0" {
                at += 1
            } else {
                guard let c = next, ("1"..."9").contains(c) else { throw Failure.notJSON }
                _ = digits()
            }
            if next == "." {
                at += 1
                guard digits() > 0 else { throw Failure.notJSON }
            }
            if next == "e" || next == "E" {
                at += 1
                if next == "+" || next == "-" { at += 1 }
                guard digits() > 0 else { throw Failure.notJSON }
            }
            var written = String.UnicodeScalarView()
            written.append(contentsOf: text[start..<at])
            return .number(String(written))
        }

        func duplicate(_ key: String) -> Failure {
            // A key at the top is written bare; one in an array after its index.
            var joined = (path + [".\(key)"]).joined()
            if joined.unicodeScalars.first == "." { joined.unicodeScalars.removeFirst() }
            return .duplicateKey(path: joined)
        }

        mutating func value(depth: Int) throws -> StrictJSON {
            whitespace()
            guard let c = next else { throw Failure.notJSON }
            switch c {
            case "[":
                guard depth < 127 else { throw Failure.notJSON }
                at += 1
                whitespace()
                var items: [StrictJSON] = []
                if next == "]" {
                    at += 1
                    return .array(items)
                }
                while true {
                    path.append("[\(items.count)]")
                    items.append(try value(depth: depth + 1))
                    path.removeLast()
                    whitespace()
                    if next == "]" {
                        at += 1
                        return .array(items)
                    }
                    try expect(",")
                }
            case "{":
                guard depth < 127 else { throw Failure.notJSON }
                at += 1
                whitespace()
                var members: [Member] = []
                var seen = Set<[UInt32]>()
                if next == "}" {
                    at += 1
                    return .object(members)
                }
                while true {
                    whitespace()
                    let key = try string()
                    guard seen.insert(key.unicodeScalars.map(\.value)).inserted else { throw duplicate(key) }
                    whitespace()
                    try expect(":")
                    path.append(".\(key)")
                    members.append(Member(key: key, value: try value(depth: depth + 1)))
                    path.removeLast()
                    whitespace()
                    if next == "}" {
                        at += 1
                        return .object(members)
                    }
                    try expect(",")
                }
            case "\"": return .string(try string())
            case "t":
                try expect("true")
                return .bool(true)
            case "f":
                try expect("false")
                return .bool(false)
            case "n":
                try expect("null")
                return .null
            default: return try number()
            }
        }
    }
}
