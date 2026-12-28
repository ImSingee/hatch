import Foundation

/// A `hatch:` link, or an address on an instance, read as the page it names
/// (`docs/platform-ui-host.md`, "Links"): the instance it names, if any,
/// and the path the host sends with `link.open`.
public struct HatchLink: Equatable, Sendable {
    /// The canonical origin the link names; nil for the instance shown.
    public let instance: String?
    /// The page's path on the instance with its query and fragment
    /// (`hatchLinkPath`): at most `HatchLinks.maxPathLength` characters.
    public let path: String

    public init(instance: String?, path: String) {
        self.instance = instance
        self.path = path
    }
}

/// The grammar the Web and the Mobile app share for `hatch:` links
/// (`parseHatchLink` and `hatchLinkPath` in
/// `packages/hatch-platform-api/deep-link.ts`):
/// `hatch://<path>[?instance=<origin>][#<fragment>]`. Both sides run
/// `packages/hatch-platform-api/deep-link-vectors.json`. An instance whose
/// host is not ASCII (an IDN the Web would write in punycode) is named by
/// nothing here, as the picker takes none.
public enum HatchLinks {
    public static let maxLength = 4096
    public static let maxFragment = 2048
    /// The longest path a link gives: a link written `hatch:x` gains only
    /// the leading `/`.
    public static let maxPathLength = 4091
    static let reserved: Set<String> = ["api", "cli", "login"]

    /// URL controls, whitespace and backslashes are never part of a link.
    static func hasForbidden(_ value: String) -> Bool {
        value.unicodeScalars.contains { $0.value <= 0x20 || $0.value == 0x7f || $0 == "\\" }
    }

    static func isReservedRoot(_ segment: String) -> Bool {
        reserved.contains(segment.lowercased())
    }

    /// Whether `value` is a `hatch:` link at all (it may still be invalid).
    public static func isLink(_ value: String) -> Bool {
        value.lowercased().hasPrefix("hatch:")
    }

    /// Reads a `hatch:` link; nil for anything malformed or unsafe.
    /// `allowLoopbackHTTP` lets the link name an `http://` loopback
    /// instance (development builds only).
    public static func parse(_ value: String, allowLoopbackHTTP: Bool = false) -> HatchLink? {
        guard value.utf16.count <= maxLength, !hasForbidden(value), isLink(value) else { return nil }
        var rest = String(value.dropFirst("hatch:".count))
        let slashes = rest.hasPrefix("//")
        if slashes { rest.removeFirst(2) }
        // The Expo development client opens its own links.
        let lower = rest.lowercased()
        if slashes, lower.hasPrefix("expo-development-client") {
            let after = lower.dropFirst("expo-development-client".count)
            if after.isEmpty || ["/", "?", "#"].contains(after.first!) { return nil }
        }
        var fragment: String?
        if let hash = rest.firstIndex(of: "#") {
            fragment = String(rest[rest.index(after: hash)...])
            rest = String(rest[..<hash])
        }
        var query = ""
        if let mark = rest.firstIndex(of: "?") {
            query = String(rest[rest.index(after: mark)...])
            rest = String(rest[..<mark])
        }
        var instance: String?
        var kept: [String] = []
        for pair in query.split(separator: "&", omittingEmptySubsequences: true) {
            let key = pair.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)[0]
            guard key == "instance" else {
                kept.append(String(pair))
                continue
            }
            // A link naming two instances names neither.
            guard instance == nil else { return nil }
            let raw = pair.dropFirst(key.count + (pair.count > key.count ? 1 : 0))
            guard let text = String(raw).removingPercentEncoding,
                let origin = canonicalInstance(text, allowLoopbackHTTP: allowLoopbackHTTP)
            else { return nil }
            instance = origin
        }
        guard let segments = pathSegments(rest), let hash = self.fragment(fragment) else { return nil }
        if let first = segments.first, isReservedRoot(first) { return nil }
        let search = kept.isEmpty ? "" : "?" + kept.joined(separator: "&")
        let path = "/" + segments.joined(separator: "/") + search + (hash.isEmpty ? "" : "#" + hash)
        return HatchLink(instance: instance, path: path)
    }

    /// An instance origin, or a bare host that means HTTPS. Only an origin:
    /// no credentials, path, query or fragment (`canonicalLinkInstance`).
    static func canonicalInstance(_ value: String, allowLoopbackHTTP: Bool) -> String? {
        let hasScheme = value.range(of: "^[A-Za-z][A-Za-z0-9+.-]*://", options: .regularExpression) != nil
        let written = hasScheme ? value : "https://\(value)"
        guard !hasForbidden(written), !written.contains(where: { "?#@".contains($0) }),
            written.range(of: "^[Hh][Tt][Tt][Pp][Ss]?://[^/]+/?$", options: .regularExpression) != nil,
            let text = decodingHost(written), let origin = InstanceOrigin.normalize(text)
        else { return nil }
        if origin.hasPrefix("https://") { return origin }
        // `http://` only on loopback, where `normalize` takes it.
        return allowLoopbackHTTP ? origin : nil
    }

    /// `scheme://host[:port][/]` with the host's percent escapes decoded,
    /// as the URL standard decodes a host before reading it
    /// (`https://%68atch.example` is `https://hatch.example`). Nil when one
    /// does not decode to ASCII (an IDN, which nothing here names) or
    /// decodes to a code point no domain may hold, such as `:` or `/`.
    static func decodingHost(_ text: String) -> String? {
        guard text.contains("%"), let start = text.range(of: "://") else { return text }
        let authority = text[start.upperBound...]
        // An IPv6 address takes no escapes; `normalize` refuses them.
        guard !authority.hasPrefix("[") else { return text }
        let hostEnd = authority.firstIndex { $0 == ":" || $0 == "/" } ?? authority.endIndex
        let host = String(authority[..<hostEnd])
        guard let decoded = host.removingPercentEncoding,
            decoded.unicodeScalars.allSatisfy({ $0.isASCII && !forbiddenInDomain.contains($0) })
        else { return nil }
        return String(text[..<start.upperBound]) + decoded + authority[hostEnd...]
    }

    /// The URL standard's forbidden domain code points.
    private static let forbiddenInDomain = CharacterSet(charactersIn: " #%/:<>?@[\\]^|")
        .union(.controlCharacters)

    /// Splits a raw path into decoded segments (`linkPathSegments`): split
    /// before decoding, so an encoded slash is never a separator, and dot
    /// segments refused rather than resolved.
    static func pathSegments(_ path: String) -> [String]? {
        var trimmed = Substring(path)
        while trimmed.hasPrefix("/") { trimmed = trimmed.dropFirst() }
        if trimmed.hasSuffix("/") { trimmed = trimmed.dropLast() }
        guard !trimmed.isEmpty else { return [] }
        var segments: [String] = []
        for raw in trimmed.split(separator: "/", omittingEmptySubsequences: false) {
            guard let segment = WebSurface.decodeAscii(String(raw)), segment != ".", segment != "..",
                (1...256).contains(segment.utf8.count),
                segment.unicodeScalars.allSatisfy({ isSegmentScalar($0) })
            else { return nil }
            segments.append(segment)
        }
        return segments
    }

    private static func isSegmentScalar(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar {
        case "A"..."Z", "a"..."z", "0"..."9", ".", "_", "~", "-": return true
        default: return false
        }
    }

    /// The fragment without its `#` ("" when none); nil when too long.
    private static func fragment(_ value: String?) -> String? {
        let hash = value ?? ""
        return hash.utf16.count > maxFragment ? nil : hash
    }

    /// Whether the platform UI has a screen for the page a link's `path`
    /// names (`linkTarget` in `packages/hatch-platform-ui/app/core/links.ts`,
    /// other than a page it opens outside). Any other page of the instance
    /// needs a browser session the system browser does not have.
    public static func hasScreen(_ path: String) -> Bool {
        let end = path.firstIndex { $0 == "?" || $0 == "#" } ?? path.endIndex
        guard let segments = pathSegments(String(path[..<end])) else { return false }
        let count = segments.count
        let second = count > 1 ? segments[1] : "", third = count > 2 ? segments[2] : ""
        let id = { (value: String) in isName(value, 256) }
        guard let first = segments.first else { return true }
        switch first {
        case "dashboard", "dashboards":
            return count == 1 || (first == "dashboard" && count == 2 && id(second))
        case "mobile": return second == "dashboard" && count == 3 && id(third)
        case "apps": return count == 1
        case "app":
            if count == 1 || (isName(second, 191) && (count == 2 || (count == 3 && third == "embed"))) { return true }
            // A link names them in this case only.
            return managementPath(segments) == segments.joined(separator: "/")
        case "executions", "settings": return managementPath(segments) != nil
        case "agent": return count == 1 || (count == 2 && id(second))
        case "notifications":
            return count == 1 || (count == 2 && second == "log") || (count == 3 && second == "log" && id(third))
        case "more": return count == 3 && second == "notification-history" && id(third)
        default: return false
        }
    }

    static func isName(_ value: String, _ longest: Int) -> Bool {
        (1...longest).contains(value.utf8.count)
            && value.utf8.allSatisfy {
                (0x30...0x39).contains($0) || (0x41...0x5a).contains($0) || (0x61...0x7a).contains($0) || $0 == 0x5f
                    || $0 == 0x2d
            }
    }

    /// The pages of the settings the platform UI has (`SETTINGS_PAGES` in
    /// `packages/hatch-platform-ui/app/core/links.ts`).
    private static let settings: Set<String> = [
        "about", "account", "agent-runner", "appearance", "backends", "builder", "notifications", "providers",
        "tailscale", "users",
    ]

    /// The path, as a link writes it, of the page of the settings, of an
    /// App's management or of runs that `segments` name, their fixed words in
    /// any case; nil where the platform UI has no screen for it.
    static func managementPath(_ segments: [String]) -> String? {
        func word(_ index: Int) -> String { index < segments.count ? segments[index].lowercased() : "" }
        let count = segments.count
        switch word(0) {
        case "executions": return count == 1 ? "executions" : nil
        case "settings":
            if count == 1 { return "settings" }
            return count == 2 && settings.contains(word(1)) ? "settings/\(word(1))" : nil
        case "app":
            guard count > 2, isName(segments[1], 191) else { return nil }
            let app = "app/\(segments[1])/\(word(2))"
            if word(2) == "manage" { return count == 3 ? app : nil }
            guard word(2) == "tasks" else { return nil }
            if count == 3 { return app }
            if word(3) == "runs", count == 4 { return "\(app)/runs" }
            if word(3) == "runs", count == 5, isName(segments[4], 256) { return "\(app)/runs/\(segments[4])" }
            return count == 4 && isName(segments[3], 256) ? "\(app)/\(segments[3])" : nil
        default: return nil
        }
    }

    /// An address on `origin` itself, read as a link to the same page there
    /// (an instance's own link, in a notification): nil for an address on
    /// any other origin, with credentials, or with a path a link cannot
    /// name.
    public static func instanceAddress(_ value: String, origin: String) -> HatchLink? {
        guard value.utf16.count <= maxLength, !hasForbidden(value),
            let schemeEnd = value.range(of: "://")
        else { return nil }
        let afterScheme = value[schemeEnd.upperBound...]
        let authorityEnd = afterScheme.firstIndex { "/?#".contains($0) } ?? afterScheme.endIndex
        let authority = afterScheme[..<authorityEnd]
        guard !authority.contains("@"),
            InstanceOrigin.normalize(String(value[..<authorityEnd])) == origin
        else { return nil }
        var rest = String(afterScheme[authorityEnd...])
        var fragment: String?
        if let hash = rest.firstIndex(of: "#") {
            fragment = String(rest[rest.index(after: hash)...])
            rest = String(rest[..<hash])
        }
        var search = ""
        if let mark = rest.firstIndex(of: "?") {
            search = String(rest[mark...])
            rest = String(rest[..<mark])
        }
        if search == "?" { search = "" }
        guard let segments = pathSegments(rest), let hash = self.fragment(fragment) else { return nil }
        if let first = segments.first, isReservedRoot(first) { return nil }
        let path = "/" + segments.joined(separator: "/") + search + (hash.isEmpty ? "" : "#" + hash)
        guard path.utf16.count <= maxPathLength else { return nil }
        return HatchLink(instance: origin, path: path)
    }
}
