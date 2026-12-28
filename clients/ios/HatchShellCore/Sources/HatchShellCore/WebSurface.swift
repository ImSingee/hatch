import Foundation

/// A sign-in handoff for one web view (`AuthService.CreateHandoff`): the
/// view POSTs `ticket` to `consumeUrl` and is signed in once the exact
/// `completionUrl` loads. Both are fixed endpoints of the instance.
public struct WebHandoff: Equatable, Sendable {
    public static let consumePath = "/api/auth/handoffs/consume"
    public static let completionPath = "/api/auth/handoffs/complete"

    public let consumeUrl: URL
    public let completionUrl: String
    public let ticket: String

    /// Nil unless both addresses are exactly the instance's endpoints, the
    /// ticket is plain and the handoff has not expired.
    public init?(origin: String, url: String, ticket: String, expiresAt: String, completionUrl: String, now: Date = Date()) {
        guard url == origin + Self.consumePath, completionUrl == origin + Self.completionPath,
            let consumeUrl = URL(string: url),
            (20...512).contains(ticket.utf8.count),
            ticket.unicodeScalars.allSatisfy({ $0.isASCII && (CharacterSet.alphanumerics.contains($0) || $0 == "-" || $0 == "_") }),
            let expires = Self.date(expiresAt), expires > now
        else { return nil }
        self.consumeUrl = consumeUrl
        self.completionUrl = completionUrl
        self.ticket = ticket
    }

    private static func date(_ text: String) -> Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = formatter.date(from: text) { return date }
        formatter.formatOptions = [.withInternetDateTime]
        return formatter.date(from: text)
    }

    /// The body of the POST: the ticket in a form, never in an address.
    public var body: Data {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-_")
        return Data("ticket=\(ticket.addingPercentEncoding(withAllowedCharacters: allowed) ?? "")".utf8)
    }
}

/// What the view of a web App, or of a page of the instance, does with a
/// navigation. For an App: a port of the Mobile app's rules
/// (`mobile/src/core/surface-navigation.ts`), which keep it on its own page.
/// For a page: it may move between the instance's pages (`InstancePages`),
/// and what the platform UI has a screen for opens there. A `hatch:` link
/// either follows opens in the app, never through the system and back.
public struct WebSurface: Sendable {
    /// What the view is for.
    public enum Scope: Equatable, Sendable {
        /// A web App: the path it shows; a trailing slash covers everything
        /// below.
        case app(target: String)
        /// The instance's own pages.
        case pages
    }

    public enum Decision: Equatable, Sendable {
        case load
        case block
        /// The view's browser session ended.
        case expired
        /// Only this address goes to the system, which opens the browser or
        /// the app that owns its scheme.
        case external(String)
        /// A `hatch:` link, which the app opens itself.
        case link(String)
        /// A file the page saves: the host fetches it and the user picks
        /// where it goes.
        case download
    }

    public enum NavigationType: Sendable {
        case click, formSubmit, backForward, reload, formResubmit, other
    }

    private static let handoffPrefix = "/api/auth/handoffs/"
    /// Where an App serves files: its backend's routes, and its archive.
    private static let filesPrefix = "/api/app/"
    /// Schemes a document resolves itself (`DOCUMENT_URL_SCHEMES` in
    /// `packages/hatch-platform-api/deep-link.ts`).
    static let documentSchemes: Set<String> = ["about", "blob", "data", "file", "javascript"]

    public let origin: String
    public let scope: Scope
    public let ticket: String
    public let completionUrl: String
    /// The exact completion page loaded: the session cookie is stored.
    public var signedIn = false
    /// The view's page finished loading.
    public var ready = false
    /// The view's page is in the view, loaded or still loading.
    public private(set) var shown = false

    public init(origin: String, target: String, ticket: String, completionUrl: String) {
        self.init(origin: origin, scope: .app(target: target), ticket: ticket, completionUrl: completionUrl)
    }

    public init(origin: String, scope: Scope, ticket: String, completionUrl: String) {
        self.origin = origin
        self.scope = scope
        self.ticket = ticket
        self.completionUrl = completionUrl
    }

    /// The address of the web App `slug`'s page at `route` (its fragment
    /// without the `#` that starts it; the route may itself start with
    /// `#`), with the platform the App's web player passes on. It is written
    /// as the web Desk writes it (`#${route}`) and parsed by the page's own
    /// browser (`location.replace`): Foundation's URL would rewrite a `#`
    /// inside the fragment. Nil for a slug that is not a plain one.
    public static func appPage(origin: String, slug: String, route: String) -> (target: String, address: String)? {
        guard (1...191).contains(slug.utf8.count),
            slug.unicodeScalars.allSatisfy({ $0.isASCII && (CharacterSet.alphanumerics.contains($0) || $0 == "-" || $0 == "_") })
        else { return nil }
        let target = "/app/\(slug)/embed/"
        return (target, "\(origin)\(target)?platform=ios" + (route.isEmpty ? "" : "#\(route)"))
    }

    // MARK: - Decisions

    /// A load inside the view (`decidePolicyFor navigationAction`).
    /// `isTopFrame` false for a subframe; `type` what started it.
    public func decideLoad(_ value: String, isTopFrame: Bool, type: NavigationType) -> Decision {
        if value == "about:blank" { return !isTopFrame || !signedIn ? .load : .block }
        // Widgets mount in sandboxed srcdoc frames; an opaque document never
        // replaces the signed-in page.
        if value == "about:srcdoc" { return !isTopFrame ? .load : .block }
        let own = ownPath(value)
        if !isTopFrame {
            // The view of a page holds the user's session: no App runs in it.
            if own != nil { return scope == .pages && InstancePages.isAppContent(value, origin: origin) ? .block : .load }
            // A link followed inside an embedded frame leaves the app; frames
            // that load on their own stay blocked.
            return type == .click ? leave(value) : .block
        }
        if !signedIn {
            return own == WebHandoff.consumePath || (own != nil && value == completionUrl) ? .load : .block
        }
        if mayBeFile(value) { return .load }
        if type == .click, let link = instanceLink(value) { return link }
        // Followed links leave the view. Script navigation counts only once
        // the page is showing, so a page cannot send the person away while
        // it loads.
        let followed = type == .click || (type == .other && ready)
        let decision = decide(value)
        switch decision {
        case .load, .block, .expired: return decision
        case .external, .link, .download: return followed ? decision : .block
        }
    }

    /// The link that opens another page of the instance, for one the user
    /// follows in an App: its own view shows only the App. A page that sends
    /// itself there stays.
    private func instanceLink(_ value: String) -> Decision? {
        guard case .app = scope, !isOwnPage(value) else { return nil }
        switch InstancePages.place(value, origin: origin) {
        case .screen(let link): return leave(link)
        case .page:
            guard let start = value.range(of: "://"),
                let path = value[start.upperBound...].firstIndex(where: { "/?#".contains($0) })
            else { return nil }
            let link = "hatch:" + value[path...]
            // Longer than a link may be, say: the browser has it.
            return leave(HatchLinks.parse(link, allowLoopbackHTTP: origin.hasPrefix("http://")) == nil ? value : link)
        default: return nil
        }
    }

    /// Where an address in the view's own window leads, once signed in.
    private func decide(_ value: String) -> Decision {
        switch scope {
        case .app:
            guard let own = ownPath(value) else { return leave(value) }
            if inTarget(own) { return .load }
            return own == "/login" ? .expired : .block
        case .pages:
            switch InstancePages.place(value, origin: origin) {
            case .page: return .load
            case .screen(let link): return .link(link)
            case .signIn: return .expired
            // Its answer says whether it is a file (`answer`).
            case .download: return ready ? .load : .block
            case .refused: return .block
            case .elsewhere: return leave(value)
            }
        }
    }

    /// Whether an App's page may load `value` for a file: its answer says so
    /// (`answer`), and never takes the page's place.
    private func mayBeFile(_ value: String) -> Bool {
        guard case .app = scope, ready, let own = ownPath(value) else { return false }
        return own.hasPrefix(Self.filesPrefix)
    }

    /// A download the page starts (`<a download>`): a file the page made
    /// (`blob:`, `data:`), or one of the instance's, whichever frame asks. A
    /// link elsewhere leaves the app as any other: the browser downloads it.
    /// Nothing downloads before the view's page showed.
    public func decideDownload(_ value: String) -> Decision {
        guard ready else { return .block }
        let made = value.hasPrefix("blob:")
        let url = made ? String(value.dropFirst(5)) : value
        guard let own = ownPath(url) else {
            // A sandboxed frame's own files have no origin.
            return value.hasPrefix("data:") || value.hasPrefix("blob:null/") ? .download : leave(value)
        }
        // A hidden escape names no page.
        if own.isEmpty || own.hasPrefix(Self.handoffPrefix) { return .block }
        guard scope == .pages, !made else { return .download }
        let place = InstancePages.place(value, origin: origin)
        return place == .page || place == .download ? .download : .block
    }

    /// Whether the view loads a download of `value` as a page instead of
    /// starting it: an App's webhook takes the session's cookie only with
    /// `Sec-Fetch-Site: same-origin`, which WebKit sends for a load and
    /// leaves out of a download.
    public func loadsDownload(_ value: String) -> Bool {
        guard mayBeFile(value), let own = ownPath(value) else { return false }
        let parts = own.split(separator: "/", omittingEmptySubsequences: false)
        return parts.count > 4 && parts[4] == "hook"
    }

    /// Whether the load of `value` in the view's own window can only bring a
    /// file: `answer` lets nothing but the view's pages take their place.
    public func awaitsFile(_ value: String) -> Bool {
        ready && ownPath(value) != nil && !isOwnPage(value)
    }

    /// What becomes of the answer to a load the view allowed.
    public enum Answer: Equatable, Sendable {
        case show, save, drop
    }

    /// What becomes of the answer `value` gave, with its `disposition` and
    /// `type`: a file is saved, as is what the view cannot show (`shows`) and
    /// what the page asked to download (`asked`, see `loadsDownload`). The
    /// view's page gives way to nothing else.
    public func answer(
        _ value: String, isTopFrame: Bool, status: Int, disposition: String?, type: String?, shows: Bool,
        asked: Bool = false
    ) -> Answer {
        guard ready else { return .show }
        if isTopFrame, awaitsFile(value) {
            if status == 204 || status == 205 { return .drop }
            // Its failure says why there is no file.
            return status >= 400 || asked || DownloadFile.isFile(disposition: disposition, type: type) ? .save : .drop
        }
        let file = !shows || disposition.map(DownloadFile.isAttachment) ?? false
        return file && status < 400 ? .save : .show
    }

    /// The view shows the document of `value` now (its load committed).
    public mutating func committed(_ value: String) {
        if signedIn, isOwnPage(value) { shown = true }
    }

    /// What WebKit's error for a load of the view's page says.
    public enum LoadError: Equatable, Sendable {
        /// A newer load replaced it: no failure.
        case replaced
        /// The view refused where the load was sent on to, or its answer:
        /// nothing else loads in its place, and an App's page that was still
        /// loading never finishes.
        case refused
        case failed

        public init(domain: String, code: Int) {
            switch (domain, code) {
            case (NSURLErrorDomain, NSURLErrorCancelled): self = .replaced
            // WebKit's "frame load interrupted by policy change".
            case ("WebKitErrorDomain", 102): self = .refused
            default: self = .failed
            }
        }
    }

    /// Whether refusing this load ends the App's open: nothing else is on
    /// its way to the view (a proxy's sign-in page on another site stands
    /// where the App's page should come). Once the App's page is in the
    /// view and only asks to go to a refused place, it stays, and WebKit
    /// reports no error; when it is sent on there from one of the App's own
    /// paths, WebKit does (`LoadError.refused`).
    public func refusalEndsOpen(_ decision: Decision, isTopFrame: Bool) -> Bool {
        decision == .block && isTopFrame && !shown
    }

    /// A new window (`target="_blank"`, `window.open` on a tap): an App's
    /// always opens outside the app, even its own pages and its backend's.
    /// The view of the instance's pages has no other window, and the system
    /// browser no session: another page takes the place of this one (`load`).
    public func decideNewWindow(_ value: String) -> Decision {
        switch scope {
        case .app: return leave(value)
        case .pages: return signedIn ? decide(value) : .block
        }
    }

    /// The view landed on `value` without a load request (the page's own
    /// routing): whether it is still one of the view's pages, a `hatch:`
    /// link when the platform UI has the screen for it, and the sign-in
    /// page when its session ended.
    public func decideLanded(_ value: String) -> Decision {
        guard signedIn, ownPath(value) != nil, value != completionUrl else { return .load }
        if scope == .pages, InstancePages.place(value, origin: origin) == .download { return .block }
        return decide(value)
    }

    /// Whether the page may send the user elsewhere (`link`, `external`):
    /// not from a view they do not see, where only a script can have asked.
    /// A page of the instance that still opens may: they asked for it, and
    /// its view is not in the UI yet.
    public func leadsAway(isOnScreen: Bool) -> Bool {
        isOnScreen || (scope == .pages && !ready)
    }

    /// Whether `value` is a page the view is for: the App's, or one of the
    /// instance's.
    public func isOwnPage(_ value: String) -> Bool {
        switch scope {
        case .app: return ownPath(value).map(inTarget) ?? false
        case .pages: return InstancePages.place(value, origin: origin) == .page
        }
    }

    private func inTarget(_ path: String) -> Bool {
        guard case .app(let target) = scope else { return false }
        return path == target || (target.hasSuffix("/") && path.hasPrefix(target))
    }

    /// The path of `value` when it is on this instance and carries no
    /// credentials, as the instance resolves it (ASCII escapes decoded, dot
    /// segments resolved; a trailing slash kept). A path that still hides
    /// an escape is "", which is no page.
    public func ownPath(_ value: String) -> String? {
        guard let parsed = Self.parse(value), parsed.origin == origin, !parsed.credentials else { return nil }
        return parsed.path
    }

    private func leave(_ value: String) -> Decision {
        guard signedIn, let url = externalUrl(value) else { return .block }
        guard value.range(of: "hatch:", options: [.anchored, .caseInsensitive]) != nil else { return .external(url) }
        // A link that leads to no page is not followed: the UI could open nothing.
        guard let link = HatchLinks.parse(url, allowLoopbackHTTP: origin.hasPrefix("http://")),
            HatchLinks.hasScreen(link.path) || InstancePages.opens(link.path, origin: origin)
        else { return .block }
        return .link(url)
    }

    /// The only thing that leaves the app is an address for the system to
    /// open. It never carries the handoff ticket, however encoded; a web
    /// address also carries no credentials and is never a handoff page of
    /// the instance's machine, on either web scheme and any port.
    public func externalUrl(_ value: String) -> String? {
        guard let url = URL(string: value), let scheme = url.scheme?.lowercased(),
            !Self.documentSchemes.contains(scheme)
        else { return nil }
        let web = scheme == "https" || scheme == "http"
        if web && (url.user != nil || url.password != nil) { return nil }
        guard let text = Self.decodeAscii(value) else { return nil }
        if web, let host = Self.hostIdentity(value), let instance = Self.hostIdentity(origin), host == instance {
            let rawPath = URLComponents(string: value)?.percentEncodedPath ?? ""
            guard let path = Self.decodeAscii(rawPath) else { return nil }
            let normalized = Self.normalizePath(path).lowercased()
            if normalized == String(Self.handoffPrefix.dropLast()) || normalized.hasPrefix(Self.handoffPrefix) {
                return nil
            }
        }
        if !ticket.isEmpty && text.contains(ticket) { return nil }
        return url.absoluteString
    }

    // MARK: - Addresses

    private struct Parsed {
        let origin: String?
        let path: String
        let credentials: Bool
    }

    private static func parse(_ value: String) -> Parsed? {
        guard let components = URLComponents(string: value), let scheme = components.scheme?.lowercased(),
            scheme == "https" || scheme == "http", let authority = authority(value)
        else { return nil }
        let origin = InstanceOrigin.normalize("\(scheme)://\(authority.hostAndPort)")
        var path = ""
        if let decoded = decodeAscii(components.percentEncodedPath.isEmpty ? "/" : components.percentEncodedPath) {
            path = normalizePath(decoded)
            if path != "/", decoded.hasSuffix("/") || decoded.hasSuffix("\\") { path += "/" }
        }
        return Parsed(origin: origin, path: path, credentials: authority.credentials)
    }

    /// `host[:port]` of a web address as written, and whether it names a
    /// user.
    static func authority(_ value: String) -> (hostAndPort: String, credentials: Bool)? {
        guard let start = value.range(of: "://") else { return nil }
        let rest = value[start.upperBound...]
        let end = rest.firstIndex { "/?#\\".contains($0) } ?? rest.endIndex
        var authority = String(rest[..<end])
        var credentials = false
        if let at = authority.lastIndex(of: "@") {
            credentials = true
            authority = String(authority[authority.index(after: at)...])
        }
        return authority.isEmpty ? nil : (authority, credentials)
    }

    /// The machine a web address names, whatever the scheme and port: as
    /// the URL standard writes its host, without trailing dots, and an
    /// IPv4-mapped IPv6 address as its IPv4 one.
    static func hostIdentity(_ value: String) -> String? {
        guard let authority = authority(value)?.hostAndPort else { return nil }
        var host = authority
        if host.hasPrefix("[") {
            if let close = host.firstIndex(of: "]") { host = String(host[...close]) }
        } else if let colon = host.lastIndex(of: ":") {
            host = String(host[..<colon])
        }
        while host.hasSuffix(".") { host.removeLast() }
        let written = InstanceOrigin.normalize("https://\(host)")
            .flatMap { InstanceOrigin.parts(of: $0)?.host } ?? host.lowercased()
        let mapped = "[::ffff:"
        if written.hasPrefix(mapped), written.hasSuffix("]") {
            let parts = written.dropFirst(mapped.count).dropLast().split(separator: ":")
            if parts.count == 2, let high = UInt32(parts[0], radix: 16), let low = UInt32(parts[1], radix: 16),
                high <= 0xffff, low <= 0xffff
            {
                return [high >> 8, high & 255, low >> 8, low & 255].map(String.init).joined(separator: ".")
            }
        }
        return written
    }

    /// `value` with ASCII escapes decoded, four levels deep; nil when one
    /// is still left (it hides something).
    static func decodeAscii(_ value: String) -> String? {
        var text = value
        for _ in 0..<4 {
            let decoded = decodeOnce(text)
            if decoded == text { return text }
            text = decoded
        }
        return hasAsciiEscape(text) ? nil : text
    }

    static func decodeOnce(_ text: String) -> String {
        var out = ""
        var scalars = Array(text.unicodeScalars)[...]
        while let first = scalars.first {
            if first == "%", scalars.count >= 3 {
                let a = scalars[scalars.startIndex + 1], b = scalars[scalars.startIndex + 2]
                if let high = hex(a), high < 8, let low = hex(b) {
                    out.unicodeScalars.append(Unicode.Scalar(UInt8(high * 16 + low)))
                    scalars = scalars.dropFirst(3)
                    continue
                }
            }
            out.unicodeScalars.append(first)
            scalars = scalars.dropFirst()
        }
        return out
    }

    private static func hasAsciiEscape(_ text: String) -> Bool {
        let scalars = Array(text.unicodeScalars)
        guard scalars.count >= 3 else { return false }
        for index in 0..<(scalars.count - 2) where scalars[index] == "%" {
            if let high = hex(scalars[index + 1]), high < 8, hex(scalars[index + 2]) != nil { return true }
        }
        return false
    }

    private static func hex(_ scalar: Unicode.Scalar) -> UInt32? {
        switch scalar {
        case "0"..."9": return scalar.value - 48
        case "a"..."f": return scalar.value - 87
        case "A"..."F": return scalar.value - 55
        default: return nil
        }
    }

    /// A decoded path as a web address resolves it: backslashes as slashes,
    /// dot segments resolved, and empty segments dropped (the instance's
    /// routes match them).
    static func normalizePath(_ path: String) -> String {
        var segments: [Substring] = []
        for segment in path.replacingOccurrences(of: "\\", with: "/").split(separator: "/", omittingEmptySubsequences: true) {
            switch segment {
            case ".": continue
            case "..": if !segments.isEmpty { segments.removeLast() }
            default: segments.append(segment)
            }
        }
        return "/" + segments.joined(separator: "/")
    }
}
