import Foundation

/// The instance's own web pages that show inside the app
/// (`docs/platform-ui-host.md`, "Pages of the instance"): what an address is
/// to such a page. The platform UI decides the same way
/// (`packages/hatch-platform-ui/app/core/pages.ts`), and
/// `packages/hatch-platform-ui/page-vectors.json` holds the cases both must
/// agree on.
public enum InstancePages {
    /// Added to the user agent of a page's view, and of no App's: the web
    /// draws the page alone, without the Desk around it. It says how to
    /// draw, never who asks.
    public static let userAgentToken = "HatchPage/1"
    /// The longest path `apps.open` takes for a page.
    public static let maxPathLength = 4096

    public enum Place: Equatable, Sendable {
        /// A page only the web has: it shows inside the app.
        case page
        /// The platform UI has a screen for it, which this `hatch:` link
        /// opens. An App never runs in a page's view.
        case screen(String)
        /// The sign-in page: the page's browser session ended.
        case signIn
        /// A file the instance answers.
        case download
        /// An endpoint, a page of another client, or an address that hides
        /// where it leads.
        case refused
        /// Not on this instance.
        case elsewhere
    }

    /// Whether `apps.open` may name `path` as a page's first address.
    public static func opens(_ path: String, origin: String) -> Bool {
        path.utf16.count <= maxPathLength && path.hasPrefix("/") && !path.hasPrefix("//")
            && !path.unicodeScalars.contains {
                $0 == "\\" || $0 == "\u{feff}" || $0.properties.isWhitespace
                    || $0.properties.generalCategory == .control
            }
            && place(origin + path, origin: origin) == .page
    }

    /// What `value` is to a page of the instance at `origin`.
    public static func place(_ value: String, origin: String) -> Place {
        guard let address = Address(value, origin: origin) else { return .elsewhere }
        guard let segments = address.segments else { return .refused }
        // The routes match the fixed words in any case.
        func word(_ index: Int) -> String { index < segments.count ? segments[index].lowercased() : "" }
        let count = segments.count
        guard count > 0 else { return .screen("hatch:dashboard") }
        let first = word(0)
        if first.hasPrefix(".") || first.hasPrefix("_") { return .refused }
        switch first {
        case "api":
            let file = (word(1) == "app" && word(3) == "download") || (word(1) == "agent" && word(2) == "attachments")
            return count == 4 && file ? .download : .refused
        case "cli", "mobile":
            return .refused
        case "login":
            return count == 1 ? .signIn : .refused
        case "dashboard", "dashboards":
            if count == 1 { return .screen("hatch:\(first)") }
            guard first == "dashboard", count == 2, HatchLinks.isName(segments[1], 256) else { return .refused }
            return .screen("hatch:dashboard/\(segments[1])")
        case "apps":
            return count == 1 ? .screen("hatch:apps") : .refused
        case "app":
            if count == 1 { return .screen("hatch:apps") }
            guard HatchLinks.isName(segments[1], 191) else { return .refused }
            if count == 2 || (count == 3 && word(2) == "embed") {
                return .screen("hatch:app/\(segments[1])" + (address.fragment.isEmpty ? "" : "#\(address.fragment)"))
            }
            guard word(2) == "manage" || word(2) == "tasks" else { return .refused }
            return management(address)
        case "agent":
            if count == 1 {
                let link = "hatch:agent\(address.newChat)"
                // Words no link can carry, as too many: the web's page
                // takes them whole.
                return HatchLinks.parse(link) == nil ? .page : .screen(link)
            }
            guard count == 2, HatchLinks.isName(segments[1], 256) else { return .refused }
            return .screen("hatch:agent/\(segments[1])")
        case "notifications":
            if count == 1 { return .screen("hatch:notifications") }
            if count == 2 && word(1) == "log" { return .screen("hatch:notifications/log") }
            guard count == 3, word(1) == "log", HatchLinks.isName(segments[2], 256) else { return .refused }
            return .screen("hatch:notifications/log/\(segments[2])")
        default:
            return management(address)
        }
    }

    /// A page of the settings, of an App's management or of runs: the screen
    /// the platform UI has for it, else the web's page. The link keeps the
    /// part of the App's page and the task whose runs show, and nothing else:
    /// one that is too long for a link shows on the web's page.
    private static func management(_ address: Address) -> Place {
        guard let segments = address.segments, let path = HatchLinks.managementPath(segments) else { return .page }
        var link = "hatch:\(path)"
        // By count: a task or a run may be called `manage`.
        if segments.count == 3, path.hasSuffix("/manage"), !address.fragment.isEmpty { link += "#\(address.fragment)" }
        if segments.count == 4, path.hasSuffix("/tasks/runs") { link += address.kept(["task"]) }
        return HatchLinks.parse(link) == nil ? .page : .screen(link)
    }

    /// Whether `value` is an App's own document: what its web player loads
    /// (`/app/<slug>/embed/…`) or a file of its web build
    /// (`/api/app/<id>/app/…`). A frame of a page never shows it: the
    /// page's view holds the user's session on the platform. An address that
    /// hides its path is one when it reads so at any depth of its escapes.
    public static func isAppContent(_ value: String, origin: String) -> Bool {
        guard var path = Address(value, origin: origin)?.path else { return false }
        for _ in 0..<5 {
            let words = segments(path).prefix(4).map { $0.lowercased() }
            if words.count >= 3, words[0] == "app", words[2] == "embed" { return true }
            if words.count == 4, words[0] == "api", words[1] == "app", words[3] == "app" { return true }
            let decoded = WebSurface.decodeOnce(path)
            if decoded == path { return false }
            path = decoded
        }
        return true
    }

    /// What decoding would change the structure of a path by: an escaped
    /// slash, backslash or percent sign, or a `.` or `..` written with an
    /// escape. The browser and the instance's routes read such a path each
    /// in their own way, and none of the pages has one.
    private static let hidden = #"(?i)%(?:2f|5c|25)|(?:^|[/\\])(?=[^/\\]*%)(?:\.|%2e){1,2}(?=[/\\]|$)"#

    /// The segments of `path` as the instance's routes match them:
    /// backslashes as slashes, dot segments resolved, empty ones dropped,
    /// then each decoded once.
    private static func segments(_ path: String) -> [String] {
        WebSurface.normalizePath(path).split(separator: "/").map { WebSurface.decodeOnce(String($0)) }
    }

    /// An address on the instance, as written: Foundation's parser refuses
    /// or rewrites some that a web view reads.
    private struct Address {
        let path: String
        /// The path's segments; nil when it hides its structure.
        let segments: [String]?
        let query: String
        let fragment: String

        /// What the address asks a new chat to start with, as the link's
        /// query: words and an App.
        var newChat: String { kept(["prompt", "appId"]) }

        /// The pairs of the query with one of `names`, as a link's query. A
        /// link names another instance there (`instance`): nothing else goes
        /// along.
        func kept(_ names: Set<String>) -> String {
            let pairs = query.split(separator: "&").filter { pair in
                let name = String(pair.prefix { $0 != "=" })
                return names.contains(name.removingPercentEncoding ?? name)
            }
            return pairs.isEmpty ? "" : "?" + pairs.joined(separator: "&")
        }

        init?(_ value: String, origin: String) {
            guard let schemeEnd = value.range(of: "://"),
                case let scheme = value[..<schemeEnd.lowerBound].lowercased(), scheme == "https" || scheme == "http",
                let authority = WebSurface.authority(value), !authority.credentials,
                InstanceOrigin.normalize("\(scheme)://\(authority.hostAndPort)") == origin
            else { return nil }
            var rest = value[schemeEnd.upperBound...]
            rest = rest[(rest.firstIndex { "/?#\\".contains($0) } ?? rest.endIndex)...]
            var fragment = ""
            if let hash = rest.firstIndex(of: "#") {
                fragment = String(rest[rest.index(after: hash)...])
                rest = rest[..<hash]
            }
            var query: Substring = ""
            if let mark = rest.firstIndex(of: "?") {
                query = rest[rest.index(after: mark)...]
                rest = rest[..<mark]
            }
            self.fragment = fragment
            self.query = String(query)
            path = String(rest)
            let hides = path.range(of: InstancePages.hidden, options: .regularExpression) != nil
            segments = hides ? nil : InstancePages.segments(path)
        }
    }
}
