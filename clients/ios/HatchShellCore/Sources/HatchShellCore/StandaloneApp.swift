import Foundation
import HatchAppCore

/// The App an app of its own is made for: `app` of the `hatch-app.json` that
/// `scripts/prepare-app.ts` puts in the bundle. Hatch itself has no such
/// file. `packages/hatch-platform-api/standalone-app-vectors.json` holds the
/// cases both readers run.
public struct StandaloneApp: Equatable, Sendable {
    /// The instance's origin, as `InstanceOrigin` writes it.
    public let origin: String
    /// The App's id there, which a rename leaves as it is.
    public let id: String
    /// Its slug and name when the app was built.
    public let slug: String
    public let name: String

    /// Nil when `file` is not one the build takes.
    public init?(reading file: Data) {
        guard let root = try? JSONSerialization.jsonObject(with: file) as? [String: Any],
            root["version"] as? Int == 1, let app = root["app"] as? [String: Any],
            let origin = app["origin"] as? String, InstanceOrigin.normalize(origin) == origin,
            let id = app["id"] as? String, AppScope.isAppId(id),
            let slug = app["slug"] as? String, AppScope.isAppId(slug),
            let name = app["name"] as? String, !name.allSatisfy(\.isWhitespace)
        else { return nil }
        self.origin = origin
        self.id = id
        self.slug = slug
        self.name = name
    }

    /// The App `bundle` is made for; nil in Hatch itself. A file the build
    /// did not check stops the app: it must never open as Hatch instead.
    public static func bundled(in bundle: Bundle) -> StandaloneApp? {
        guard let file = bundle.url(forResource: "hatch-app", withExtension: "json") else { return nil }
        guard let app = (try? Data(contentsOf: file)).flatMap(StandaloneApp.init(reading:)) else {
            fatalError("hatch-app.json in the app cannot be read")
        }
        return app
    }
}
