import Foundation

/// An instance's origin written as the URL standard writes one
/// (`new URL(value).origin`), the way the platform UI writes it
/// (`instanceOrigin` in `packages/hatch-platform-ui/app/host/contract.ts`):
/// lower case, no default port, an IPv4 address in dotted decimal and an
/// IPv6 address compressed. `https://127.1` and `https://127.0.0.1` are
/// one instance. `packages/hatch-platform-ui/origin-vectors.json` holds the
/// cases both sides run.
///
/// Every request carries the session token, so only `https://` is taken,
/// and `http://` only on this device's loopback (`localhost`, `127.0.0.1`,
/// `[::1]`), where it never crosses a network.
public enum InstanceOrigin {
    /// Loopback hosts as the standard writes them.
    static let loopback: Set<String> = ["localhost", "127.0.0.1", "[::1]"]

    /// The origin `value` names, or nil when it is not `https://host[:port]`
    /// (or `http://` on loopback) with nothing after it but an optional `/`.
    public static func normalize(_ value: String) -> String? {
        guard value.utf8.count <= 300 else { return nil }
        let scalars = Array(value.unicodeScalars)
        // scheme://
        guard let schemeEnd = value.range(of: "://") else { return nil }
        let scheme = value[..<schemeEnd.lowerBound].lowercased()
        guard scheme == "https" || scheme == "http" else { return nil }
        guard scalars.allSatisfy({ $0.isASCII }) else { return nil }
        var rest = String(value[schemeEnd.upperBound...])
        if rest.hasSuffix("/") { rest.removeLast() }
        // Host: a bracketed IPv6 address or letters, digits, dots and dashes.
        var host: String
        var portText: String?
        if rest.hasPrefix("[") {
            guard let close = rest.firstIndex(of: "]") else { return nil }
            let inside = String(rest[rest.index(after: rest.startIndex)..<close])
            guard !inside.isEmpty, inside.allSatisfy({ $0.isHexDigit || $0 == ":" || $0 == "." }),
                let address = IPv6.parse(inside)
            else { return nil }
            host = "[\(IPv6.serialize(address))]"
            let after = rest[rest.index(after: close)...]
            if !after.isEmpty {
                guard after.hasPrefix(":") else { return nil }
                portText = String(after.dropFirst())
            }
        } else {
            var hostText = rest
            if let colon = rest.firstIndex(of: ":") {
                hostText = String(rest[..<colon])
                portText = String(rest[rest.index(after: colon)...])
            }
            guard !hostText.isEmpty,
                hostText.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "." || $0 == "-") })
            else { return nil }
            let lower = hostText.lowercased()
            switch IPv4.parseIfNumeric(lower) {
            case .notNumeric: host = lower
            case .invalid: return nil
            case .address(let address): host = IPv4.serialize(address)
            }
        }
        var port: Int?
        if let portText {
            guard (1...5).contains(portText.count), portText.allSatisfy({ $0.isASCII && $0.isNumber }),
                let number = Int(portText), number <= 65535
            else { return nil }
            port = number
        }
        if port == (scheme == "https" ? 443 : 80) { port = nil }
        if scheme == "http", !loopback.contains(host) { return nil }
        return "\(scheme)://\(host)\(port.map { ":\($0)" } ?? "")"
    }
}

extension InstanceOrigin {
    /// The scheme, host and port of an origin `normalize` wrote, read from
    /// the string itself (Foundation's URL types decode `xn--` hosts and
    /// percent-encode them back). The host is lower case, an IPv6 address
    /// keeps its brackets, and a trailing dot is dropped, as NSH drops it
    /// from the hosts it checks. The port is the scheme's default when the
    /// origin names none.
    public struct Parts: Equatable, Sendable {
        public let scheme: String
        public let host: String
        public let port: Int
    }

    public static func parts(of origin: String) -> Parts? {
        guard normalize(origin) == origin, let schemeEnd = origin.range(of: "://") else { return nil }
        let scheme = String(origin[..<schemeEnd.lowerBound])
        let authority = origin[schemeEnd.upperBound...]
        let hostEnd = authority.hasPrefix("[")
            ? authority.index(after: authority.firstIndex(of: "]")!)
            : authority.firstIndex(of: ":") ?? authority.endIndex
        var host = String(authority[..<hostEnd])
        while host.hasSuffix(".") { host.removeLast() }
        let portText = authority[hostEnd...].dropFirst()
        guard !host.isEmpty else { return nil }
        let port = portText.isEmpty ? (scheme == "https" ? 443 : 80) : Int(portText)
        return port.map { Parts(scheme: scheme, host: host, port: $0) }
    }
}

/// The URL standard's IPv4 parser, for a host that ends in a number.
enum IPv4 {
    enum Result: Equatable {
        case notNumeric
        case invalid
        case address(UInt32)
    }

    /// Whether the host's last label is a number (decimal, or `0x` hex):
    /// such a host must be an IPv4 address, and is invalid otherwise.
    static func parseIfNumeric(_ host: String) -> Result {
        var parts = host.split(separator: ".", omittingEmptySubsequences: false).map(String.init)
        if parts.last == "" { parts.removeLast() }
        guard let last = parts.last, !last.isEmpty else { return .notNumeric }
        let endsInNumber =
            last.allSatisfy({ $0.isASCII && $0.isNumber })
            || ((last.hasPrefix("0x") || last.hasPrefix("0X"))
                && last.dropFirst(2).allSatisfy({ $0.isHexDigit }))
        guard endsInNumber else { return .notNumeric }
        guard parts.count <= 4 else { return .invalid }
        var numbers: [UInt64] = []
        for part in parts {
            guard let number = number(part) else { return .invalid }
            numbers.append(number)
        }
        for number in numbers.dropLast() where number > 255 { return .invalid }
        let remaining = 5 - numbers.count
        guard numbers.last! < (UInt64(1) << UInt64(8 * remaining)) else { return .invalid }
        var address = numbers.last!
        for (index, number) in numbers.dropLast().enumerated() {
            address += number << UInt64(8 * (3 - index))
        }
        return .address(UInt32(address))
    }

    /// One part: decimal, octal after a `0`, hex after `0x` (`0x` alone is 0).
    private static func number(_ part: String) -> UInt64? {
        guard !part.isEmpty else { return nil }
        var digits = Substring(part)
        var radix = 10
        if digits.count >= 2, digits.hasPrefix("0x") || digits.hasPrefix("0X") {
            digits = digits.dropFirst(2)
            radix = 16
        } else if digits.count >= 2, digits.hasPrefix("0") {
            digits = digits.dropFirst()
            radix = 8
        }
        if digits.isEmpty { return 0 }
        // Anything longer than this is far above any valid address.
        guard digits.count <= 32 else { return UInt64.max }
        var value: UInt64 = 0
        for character in digits {
            guard let digit = character.hexDigitValue, digit < radix else { return nil }
            let (product, overflow) = value.multipliedReportingOverflow(by: UInt64(radix))
            if overflow { return UInt64.max }
            value = product + UInt64(digit)
        }
        return value
    }

    static func serialize(_ address: UInt32) -> String {
        (0..<4).map { String((address >> UInt32(8 * (3 - $0))) & 0xff) }.joined(separator: ".")
    }
}

/// The URL standard's IPv6 parser and serializer.
enum IPv6 {
    static func parse(_ input: String) -> [UInt16]? {
        let chars = Array(input)
        var address = [UInt16](repeating: 0, count: 8)
        var pieceIndex = 0
        var compress: Int?
        var pointer = 0
        func at(_ index: Int) -> Character? { index < chars.count ? chars[index] : nil }
        if at(pointer) == ":" {
            guard at(pointer + 1) == ":" else { return nil }
            pointer += 2
            pieceIndex += 1
            compress = pieceIndex
        }
        while let c = at(pointer) {
            guard pieceIndex < 8 else { return nil }
            if c == ":" {
                guard compress == nil else { return nil }
                pointer += 1
                pieceIndex += 1
                compress = pieceIndex
                continue
            }
            var value = 0
            var length = 0
            while length < 4, let digit = at(pointer)?.hexDigitValue {
                value = value * 0x10 + digit
                pointer += 1
                length += 1
            }
            if at(pointer) == "." {
                guard length > 0 else { return nil }
                pointer -= length
                guard pieceIndex <= 6 else { return nil }
                var numbersSeen = 0
                while at(pointer) != nil {
                    var ipv4Piece: Int?
                    if numbersSeen > 0 {
                        guard at(pointer) == ".", numbersSeen < 4 else { return nil }
                        pointer += 1
                    }
                    guard let first = at(pointer), first.isASCII, first.isNumber else { return nil }
                    while let digit = at(pointer), digit.isASCII, let number = digit.wholeNumberValue {
                        if let current = ipv4Piece {
                            guard current != 0 else { return nil }
                            ipv4Piece = current * 10 + number
                        } else {
                            ipv4Piece = number
                        }
                        guard ipv4Piece! <= 255 else { return nil }
                        pointer += 1
                    }
                    address[pieceIndex] = address[pieceIndex] * 0x100 + UInt16(ipv4Piece!)
                    numbersSeen += 1
                    if numbersSeen == 2 || numbersSeen == 4 { pieceIndex += 1 }
                }
                guard numbersSeen == 4 else { return nil }
                break
            } else if at(pointer) == ":" {
                pointer += 1
                guard at(pointer) != nil else { return nil }
            } else if at(pointer) != nil {
                return nil
            }
            address[pieceIndex] = UInt16(value)
            pieceIndex += 1
        }
        if let compress {
            var swaps = pieceIndex - compress
            pieceIndex = 7
            while pieceIndex != 0, swaps > 0 {
                address.swapAt(pieceIndex, compress + swaps - 1)
                pieceIndex -= 1
                swaps -= 1
            }
        } else if pieceIndex != 8 {
            return nil
        }
        return address
    }

    static func serialize(_ address: [UInt16]) -> String {
        // The first longest run of two or more zero pieces becomes `::`.
        var compress: Int?
        var bestLength = 1
        var index = 0
        while index < 8 {
            if address[index] == 0 {
                var end = index
                while end < 8, address[end] == 0 { end += 1 }
                if end - index > bestLength {
                    bestLength = end - index
                    compress = index
                }
                index = end
            } else {
                index += 1
            }
        }
        var output = ""
        var ignore0 = false
        for pieceIndex in 0..<8 {
            if ignore0, address[pieceIndex] == 0 { continue }
            ignore0 = false
            if compress == pieceIndex {
                output += pieceIndex == 0 ? "::" : ":"
                ignore0 = true
                continue
            }
            output += String(address[pieceIndex], radix: 16)
            if pieceIndex != 7 { output += ":" }
        }
        return output
    }
}
