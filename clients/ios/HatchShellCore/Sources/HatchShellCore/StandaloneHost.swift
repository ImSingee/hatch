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
    /// commands of its quick actions. Its UI follows no notifications, so it
    /// could name none that were deleted. It has no list of Apps to show
    /// their servers in: this App's is on the screen.
    static func capabilities(of implemented: Set<HostContract.Capability>) -> Set<HostContract.Capability> {
        implemented.subtracting([.instancesChoose, .pages, .widgets, .notificationsDeleted, .appThemes, .servers]).union([.commands])
    }

    var json: [String: Any] { ["origin": origin, "id": id, "slug": slug, "name": name] }

    /// Whether `link` opens in this app: this App, under `slug`, or named by
    /// its id, as this app's own widgets do (`GlanceLink`): iOS may not have
    /// drawn one again since the App was renamed.
    func opens(_ link: HatchLink, slug: String) -> Bool {
        guard link.instance == nil || link.instance == origin, let linked = HatchLinks.appSlug(link.path)
        else { return false }
        return linked == slug || HatchLinks.appId(link.path) == id
    }
}

/// Where the links go in the app made for one App: to that App here, and to
/// Hatch for everything else of an instance.
@MainActor
public final class StandaloneLinks {
    public let app: StandaloneApp
    /// The slug the App has: the one learned last, at an earlier start
    /// perhaps, or else the one it had when the app was built.
    private var slug: String
    /// Whether it was learned since this start. Until then the App may have
    /// another one, and `slug` may be another App's.
    private var known = false
    private let defaults: UserDefaults
    private static let kept = "standalone.slug"
    /// A link taken for this App before that.
    private var guessed: HatchLink?
    /// Opens a link that is not this App's.
    public var leave: ((HatchLink) -> Void)?

    public init(app: StandaloneApp, defaults: UserDefaults) {
        self.app = app
        self.defaults = defaults
        let kept = defaults.stringArray(forKey: Self.kept) ?? []
        slug = kept.dropLast() == Self.made(app)[...] ? kept.last! : app.slug
    }

    /// The App a learned slug is kept for. One kept by an earlier build that
    /// was made for another App, or for this one under another slug, says
    /// nothing in this build.
    private static func made(_ app: StandaloneApp) -> [String] { [app.origin, app.id, app.slug] }

    /// Whether `link` opens in this app; any other goes to `leave`. `/`,
    /// which only brings an app to the front, opens nothing.
    public func takes(_ link: HatchLink) -> Bool {
        if app.opens(link, slug: slug) {
            if !known { guessed = link }
            return true
        }
        if link.path != "/" { hand(link) }
        return false
    }

    /// The App's slug is `now`: the UI opens it, or the instance listed it,
    /// which may come first after a rename. It is kept, as a link to it may
    /// start the app. A link that was taken for the App under the slug it had
    /// before may turn out to be another App's, which has that slug since:
    /// that one leaves, and the UI leaves its route alone.
    public func learned(slug now: String) {
        slug = now
        known = true
        defaults.set(Self.made(app) + [now], forKey: Self.kept)
        defer { guessed = nil }
        if let guessed, !app.opens(guessed, slug: now) { hand(guessed) }
    }

    /// The App asked to open the App `slug` at `route`: whether that is
    /// another one, which leaves.
    public func leaves(for slug: String, route: String) -> Bool {
        let home = HatchLink(instance: app.origin, path: "/app/\(slug)")
        guard !app.opens(home, slug: self.slug) else { return false }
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

    /// The page of the App `slug`. `id` is for the app made for one App, as
    /// in `GlanceLink`: it takes the page whatever slug it knows.
    public static func appPage(_ slug: String, id: String? = nil) -> String {
        "/app/\(slug)" + (id.map { "?appId=\($0)" } ?? "")
    }

    /// The App id the query of `path` names.
    static func appId(_ path: String) -> String? {
        URLComponents(string: path)?.queryItems?.first { $0.name == "appId" }?.value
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
