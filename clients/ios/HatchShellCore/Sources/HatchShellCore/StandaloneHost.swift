import Foundation

/// What the host does differently in the app made for one App: which calls it
/// refuses, and where a link goes. The same rules as `standalone.rs` of the
/// desktop core (`docs/platform-ui-host.md`, "The application of one App").
extension StandaloneApp {
    /// The instance picker's calls that change or leave the one instance this
    /// app has. Its sign-in stays.
    static let refused: Set<HostContract.Call> = [.instancesAdd, .instancesRemove, .instancesSelect]

    /// What this app implements, out of what Hatch does: nothing that shows
    /// another App, a page of the instance or another instance, and the
    /// commands of its quick actions.
    static func capabilities(of implemented: Set<HostContract.Capability>) -> Set<HostContract.Capability> {
        implemented.subtracting([.instancesChoose, .pages, .widgets]).union([.commands])
    }

    var json: [String: Any] { ["origin": origin, "id": id, "slug": slug, "name": name] }

    /// Whether `link` opens in this app: this App, under the slug it has
    /// `now`. Until that is known, under the one it had when the app was
    /// built, which may be another App's since.
    func opens(_ link: HatchLink, now: String?) -> Bool {
        guard link.instance == nil || link.instance == origin else { return false }
        return HatchLinks.appSlug(link.path) == now ?? slug
    }
}

/// Where the links go in the app made for one App: to that App here, and to
/// Hatch for everything else of an instance.
@MainActor
public final class StandaloneLinks {
    public let app: StandaloneApp
    /// The slug the App has now, once the UI opened it.
    private var slug: String?
    /// A link taken for this App before that.
    private var guessed: HatchLink?
    /// Opens a link that is not this App's.
    public var leave: ((HatchLink) -> Void)?

    public init(app: StandaloneApp) {
        self.app = app
    }

    /// Whether `link` opens in this app; any other goes to `leave`. `/`,
    /// which only brings an app to the front, opens nothing.
    public func takes(_ link: HatchLink) -> Bool {
        if app.opens(link, now: slug) {
            if slug == nil { guessed = link }
            return true
        }
        if link.path != "/" { hand(link) }
        return false
    }

    /// The UI opens the App, whose slug is `now`. A link that was taken for
    /// it under the slug the app was built with may turn out to be another
    /// App's, which has that slug since: that one leaves, and the UI leaves
    /// its route alone.
    func opened(as now: String) {
        slug = now
        defer { guessed = nil }
        if let guessed, !app.opens(guessed, now: now) { hand(guessed) }
    }

    /// The App asked to open the App `slug` at `route`: whether that is
    /// another one, which leaves.
    public func leaves(for slug: String, route: String) -> Bool {
        let home = HatchLink(instance: app.origin, path: "/app/\(slug)")
        guard !app.opens(home, now: self.slug) else { return false }
        let there = HatchLink(instance: app.origin, path: route.isEmpty ? home.path : "\(home.path)#\(route)")
        // A route no link can carry gives way to the App's home.
        let carried = HatchLinks.parse(HatchLinks.write(there), allowLoopbackHTTP: true) != nil
        hand(carried ? there : home)
        return true
    }

    private func hand(_ link: HatchLink) {
        leave?(HatchLink(instance: link.instance ?? app.origin, path: link.path))
    }
}

extension HatchLinks {
    /// The slug of the App whose page `path` is (`/app/<slug>`, with a route
    /// perhaps); nil for any other page, an App's own pages about it too.
    static func appSlug(_ path: String) -> String? {
        let end = path.firstIndex { $0 == "?" || $0 == "#" } ?? path.endIndex
        guard let segments = pathSegments(String(path[..<end])), segments.first == "app",
            segments.count == 2 || (segments.count == 3 && segments[2] == "embed")
        else { return nil }
        return segments[1]
    }

    /// `link` as text, for the app with `scheme`.
    public static func write(_ link: HatchLink, scheme: String = "hatch") -> String {
        guard let origin = link.instance else { return "\(scheme):/\(link.path)" }
        let hash = link.path.firstIndex(of: "#") ?? link.path.endIndex
        let page = link.path[..<hash]
        var plain = CharacterSet.alphanumerics
        plain.insert(charactersIn: "-._~")
        let named = origin.addingPercentEncoding(withAllowedCharacters: plain) ?? origin
        return "\(scheme):/\(page)\(page.contains("?") ? "&" : "?")instance=\(named)\(link.path[hash...])"
    }
}
