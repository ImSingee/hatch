import Foundation

/// A request the player may make: the URL that was checked, which is the one
/// to request, and whether the session's token goes with it.
public struct MediaRequest: Equatable, Sendable {
    public let url: URL
    public let token: Bool
    /// How many redirects led here.
    let hops: Int
    /// An upload follows no redirect.
    let follows: Bool
}

/// Where one App's player may go (`docs/media.md`, "Where the token goes"):
/// the App's own webhook with the session's token, and public `https:`
/// addresses without it. It decides on the finished URL, and again on that
/// of every redirect. The cases it is tested with are
/// `clients/phone-core/fixtures/media/addresses.json`.
public struct MediaAddresses: Equatable, Sendable {
    public enum Use: String, Sendable {
        case path, url, artwork, upload
    }

    /// The most redirects one request follows.
    static let limit = 5

    private let origin: URL
    private let webhook: String

    /// `origin` is the instance's, as the host writes it. Nil for an id that
    /// is not a plain App id (it becomes a URL segment).
    public init?(origin: URL, appId: String) {
        guard AppScope.isAppId(appId), origin.scheme != nil, origin.host != nil else { return nil }
        self.origin = origin
        webhook = "/api/app/\(appId)/hook"
    }

    /// The first request for an address the App gave; nil when it is refused.
    public func request(_ address: String, as use: Use) -> MediaRequest? {
        let own = use != .url && (use != .artwork || address.hasPrefix("/"))
        guard own else {
            guard let url = Self.address(address), url.scheme?.lowercased() == "https" else { return nil }
            return MediaRequest(url: url, token: false, hops: 0, follows: true)
        }
        guard Self.isStrict(address), Self.isClean(address.prefix { $0 != "?" }),
            var whole = URLComponents(url: origin, resolvingAgainstBaseURL: false)
        else { return nil }
        whole.percentEncodedPath = ""
        guard let base = whole.string, let url = URL(string: base + webhook + address), isOwn(url) else { return nil }
        return MediaRequest(url: url, token: true, hops: 0, follows: use != .upload)
    }

    /// The request a redirect of `request` leads to; nil when it is refused.
    /// A chain that left the App's webhook has no token again.
    public func redirect(of request: MediaRequest, to location: String) -> MediaRequest? {
        let location = String(location.prefix { $0 != "#" })
        guard request.follows, request.hops < Self.limit, !location.isEmpty,
            let url = Self.address(location, relativeTo: request.url)
        else { return nil }
        let token = request.token && isOwn(url)
        guard token || url.scheme?.lowercased() == "https" else { return nil }
        return MediaRequest(url: url, token: token, hops: request.hops + 1, follows: true)
    }

    /// Whether a finished URL is under the App's own webhook.
    private func isOwn(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased(), scheme == origin.scheme?.lowercased(),
            url.host?.lowercased() == origin.host?.lowercased(), Self.port(url) == Self.port(origin), url.user == nil,
            url.password == nil,
            let path = URLComponents(url: url, resolvingAgainstBaseURL: true)?.percentEncodedPath
        else { return false }
        return path.hasPrefix(webhook + "/") && Self.isClean(path[...])
    }

    private static func port(_ url: URL) -> Int { url.port ?? (url.scheme?.lowercased() == "https" ? 443 : 80) }

    /// A whole URL with a host and without a user, from strict text.
    private static func address(_ text: String, relativeTo base: URL? = nil) -> URL? {
        guard isStrict(text), !namesUser(text), let url = URL(string: text, relativeTo: base)?.absoluteURL,
            url.user == nil, url.password == nil, let host = url.host, !host.isEmpty
        else { return nil }
        return url
    }

    /// Printable ASCII without the signs an address may not hold as they
    /// are, every `%` an escape and none of a control character: what no
    /// URL parser reads its own way.
    static func isStrict(_ text: String) -> Bool {
        let bytes = Array(text.utf8)
        var index = 0
        while index < bytes.count {
            let byte = bytes[index]
            guard (0x21...0x7e).contains(byte), !"\"<>\\^`{|}#".utf8.contains(byte) else { return false }
            index += 1
            guard byte == UInt8(ascii: "%") else { continue }
            guard index + 1 < bytes.count, let high = hex(bytes[index]), let low = hex(bytes[index + 1]) else {
                return false
            }
            let value = high << 4 | low
            guard value >= 0x20, value != 0x7f else { return false }
            index += 2
        }
        return true
    }

    private static func hex(_ byte: UInt8) -> UInt8? {
        switch byte {
        case UInt8(ascii: "0")...UInt8(ascii: "9"): return byte - UInt8(ascii: "0")
        case UInt8(ascii: "a")...UInt8(ascii: "f"): return byte - UInt8(ascii: "a") + 10
        case UInt8(ascii: "A")...UInt8(ascii: "F"): return byte - UInt8(ascii: "A") + 10
        default: return nil
        }
    }

    /// An `@` before the path: a name, a password or both, also empty ones,
    /// which `URL.user` does not tell from none.
    private static func namesUser(_ text: String) -> Bool {
        guard let slashes = text.range(of: "//") else { return false }
        let before = text[..<slashes.lowerBound]
        guard before.isEmpty || before.hasSuffix(":") else { return false }
        return text[slashes.upperBound...].prefix { $0 != "/" && $0 != "?" }.contains("@")
    }

    /// A path that begins with `/` and whose segments stay what they are
    /// however often they are decoded: none is `.` or `..`, holds a slash, is
    /// not UTF-8 or is empty, but for the last.
    static func isClean(_ path: Substring) -> Bool {
        guard path.first == "/" else { return false }
        let segments = path.dropFirst().split(separator: "/", omittingEmptySubsequences: false)
        for (index, segment) in segments.enumerated() {
            if segment.isEmpty, index != segments.count - 1 { return false }
            var bytes = Array(segment.utf8)
            while true {
                // Bytes that are no text are read in more than one way.
                guard let text = String(bytes: bytes, encoding: .utf8), text != ".", text != "..",
                    !bytes.contains(UInt8(ascii: "/")), !bytes.contains(UInt8(ascii: "\\"))
                else { return false }
                let decoded = decode(bytes)
                if decoded.count == bytes.count { break }
                bytes = decoded
            }
        }
        return true
    }

    /// Decodes every escape once. A `%` that begins none stays, and hides no
    /// other: `removingPercentEncoding` gives up on the whole text for one.
    private static func decode(_ bytes: [UInt8]) -> [UInt8] {
        var decoded: [UInt8] = []
        var index = 0
        while index < bytes.count {
            if bytes[index] == UInt8(ascii: "%"), index + 2 < bytes.count, let high = hex(bytes[index + 1]),
                let low = hex(bytes[index + 2])
            {
                decoded.append(high << 4 | low)
                index += 3
            } else {
                decoded.append(bytes[index])
                index += 1
            }
        }
        return decoded
    }
}
