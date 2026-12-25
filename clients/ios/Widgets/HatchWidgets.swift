import AppIntents
import Foundation
import HatchGlance
import HatchGlanceStore
import HatchGlanceUI
import SwiftUI
import WidgetKit

/// Hatch's widgets and Live Activities: one of each, for every App. SwiftUI
/// draws the glance documents (`docs/glance.md`); no App code runs here, and
/// neither NSH nor a JavaScript engine is linked.
@main
struct HatchWidgets: WidgetBundle {
    var body: some Widget {
        AppGlanceWidget()
        AppGlanceActivity()
    }
}

/// The taps' intent, which iOS runs in the app's process.
struct HatchWidgetsIntents: AppIntentsPackage {
    static var includedPackages: [any AppIntentsPackage.Type] { [HatchGlanceAppIntents.self] }
}

enum Glances {
    static let store = KeychainGlanceStore(group: KeychainGlanceStore.sharedGroup())
    static let reader = GlanceReader(store: store, send: { try await Requests.shared.send($0) })
    /// The app's URL scheme: a development build has its own.
    static let scheme = Bundle.main.object(forInfoDictionaryKey: "HatchUrlScheme") as? String ?? "hatch"

    /// The app's name: Hatch, or the one App it is made for.
    static let appName = Bundle.main.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String ?? "Hatch"

    /// Whether the app is made for one App (`docs/standalone-ios.md`).
    static let oneApp = Bundle.main.object(forInfoDictionaryKey: "HatchOneApp") as? String == "YES"

    /// Opens the App `appId` of `instance` at a route.
    static func route(_ instance: GlanceInstance?, _ appId: String) -> (String) -> URL? {
        guard let instance, let app = instance.apps.first(where: { $0.id == appId }) else { return { _ in nil } }
        return {
            GlanceLink.url(
                scheme: scheme, origin: instance.origin, slug: app.slug, route: $0, appId: oneApp ? appId : nil)
        }
    }

    /// The surface the glance colors were checked on: the user's theme's, or
    /// the built-in one's.
    static func surface(_ theme: GlanceUserTheme?, dark: Bool) -> Color {
        let hex = theme?.surface ?? GlanceIcons.defaultSurfaces[dark ? "dark" : "light"]
        guard let color = hex.flatMap(GlanceRGBA.init(hex:)) else { return dark ? .black : .white }
        return Color(.sRGB, red: color.red, green: color.green, blue: color.blue)
    }
}

/// The surface behind a glance.
struct GlanceSurface: View {
    let theme: GlanceUserTheme?
    @Environment(\.colorScheme) private var colorScheme

    var body: some View { Glances.surface(theme, dark: colorScheme == .dark) }
}

/// Requests to an instance: no cookies, no cache, and no redirect, which
/// would carry the session elsewhere.
final class Requests: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    static let shared = Requests()
    private var session: URLSession!

    override init() {
        super.init()
        let configuration = URLSessionConfiguration.ephemeral
        configuration.urlCache = nil
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.urlCredentialStorage = nil
        session = URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
    }

    func send(_ request: URLRequest) async throws -> (status: Int, body: Data) {
        let (body, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        return (http.statusCode, body)
    }

    func urlSession(
        _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest
    ) async -> URLRequest? { nil }
}
