import Foundation
import HatchAppCore
import HatchShellCore
import NativeShell
import OSLog
import UIKit

/// Starts the App sessions of one signed-in platform UI engine, with the
/// session it started with: the App's description (`GetApp`), then a
/// native App's verified package (`AppPackages`, in the instance's one
/// trust store) or a web App's signed-in view.
@MainActor
final class AppLauncher: AppSessionLauncher {
    nonisolated private static let log = Logger(subsystem: "app.hatch.mobile", category: "apps")
    private let origin: String
    private let url: URL
    private let token: String
    private let transport: HTTPTransport
    private let client: PlatformClient
    private let packages: AppPackages
    let accountDirectory: URL
    private let cacheRoot: URL
    private let unauthorized: () -> Void
    private let isSignedIn: () -> Bool
    /// Opens a `hatch:` link in the app; false for any other URL.
    private let openLink: (URL) -> Bool
    private let downloads: Downloads
    /// The native capabilities this device has now.
    private let offered: () -> Set<String>
    /// An App that holds `widget` or `live-activity` called its backend.
    private let glanceActed: (String) -> Void
    private let tasks: BackgroundTaskCenter
    private let media: AppMedia
    private let taps: GlanceTaps
    private let questions: ConsentQuestions
    private let consents: NativeConsentStore
    /// The Apps' alarms, where the system has them.
    private let alarms: AlarmHost?
    /// The device's health data, where it has any.
    private let health: (any HealthStore)?
    /// The Apps' servers on this device; nil under a platform UI that does
    /// not show them.
    private let servers: () -> DeviceHttpHost?
    private let account: DeviceAccount
    /// The App as the instance described it, as it opens.
    private let described: (AppDescription) async -> Void
    /// The user opens the App; a Desk widget of it is none.
    private let opened: (_ appId: String) -> Void
    weak var themes: EngineThemes?
    /// How long a page may take to load.
    var pageLimit = WebAppRunner.startLimit

    struct Source: AppPackageSource {
        let client: PlatformClient
        func describe(_ appId: String, timeout: TimeInterval) async throws -> AppDescription {
            try await client.describeApp(appId, timeout: timeout)
        }
        func runtimeTrust() async throws -> RuntimeTrust { try await client.runtimeTrust() }
        func download(_ appId: String, to file: URL) async throws -> AppPackageInfo {
            try await client.downloadPackage(appId: appId, to: file, hasher: SHA256Digest())
        }
    }

    /// `unauthorized` runs when the instance refused the session's token;
    /// `isSignedIn`: whether that token is still the session's.
    init(
        apps: HatchHost.Apps, transport: HTTPTransport, unauthorized: @escaping () -> Void,
        isSignedIn: @escaping () -> Bool,
        openLink: @escaping (URL) -> Bool, downloads: Downloads, offered: @escaping () -> Set<String>,
        glanceActed: @escaping (String) -> Void, tasks: BackgroundTaskCenter, media: AppMedia,
        taps: GlanceTaps,
        questions: ConsentQuestions, consents: NativeConsentStore, alarms: AlarmHost?,
        health: (any HealthStore)?, servers: @escaping () -> DeviceHttpHost?,
        described: @escaping (AppDescription) async -> Void,
        opened: @escaping (_ appId: String) -> Void
    ) {
        self.downloads = downloads
        self.taps = taps
        self.tasks = tasks
        self.media = media
        self.questions = questions
        self.consents = consents
        self.alarms = alarms
        self.health = health
        self.servers = servers
        account = apps.account
        self.described = described
        self.opened = opened
        self.offered = offered
        self.glanceActed = glanceActed
        self.openLink = openLink
        origin = apps.origin
        url = apps.url
        token = apps.token
        self.transport = transport
        client = PlatformClient(origin: apps.url, credential: { apps.token }, transport: transport)
        packages = apps.packages
        accountDirectory = apps.accountDirectory
        cacheRoot = apps.cacheRoot
        self.unauthorized = unauthorized
        self.isSignedIn = isSignedIn
    }

    /// The user's background minutes (`GetDeskPreferences`), nil without an
    /// answer.
    func backgroundMinutes() async -> Int? {
        try? await client.backgroundAppMinutes()
    }

    func launch(_ request: AppOpenRequest, events: AppSessionEvents) async throws -> AppSessionRunner {
        do {
            return try await start(request, events: events)
        } catch let failure as AppOpenFailure {
            // The platform UI shows the code; the words (NSH's own, for a
            // refused package) are kept for diagnosis.
            Self.log.notice(
                "App \(request.appId, privacy: .public) did not open: \(failure.code, privacy: .public): \(failure.message, privacy: .public)"
            )
            throw failure
        }
    }

    func launchPage(_ path: String, events: AppSessionEvents) async throws -> AppSessionRunner {
        do {
            return try await signedIn(.pages, page: origin + path, end: events.end)
        } catch let failure as AppOpenFailure {
            // Its path only: a query may hold what the user wrote.
            Self.log.notice(
                "page \(path.prefix { $0 != "?" && $0 != "#" }, privacy: .public) did not open: \(failure.code, privacy: .public): \(failure.message, privacy: .public)"
            )
            throw failure
        }
    }

    private func start(_ request: AppOpenRequest, events: AppSessionEvents) async throws -> AppSessionRunner {
        // The App runs in one engine: a background task's or a glance tap's
        // own ends first.
        if request.widget == nil {
            await tasks.userOpens(origin, appId: request.appId)
            await taps.userOpens(origin, appId: request.appId)
        }
        let app: AppDescription
        do {
            app = try await client.describeApp(request.appId)
        } catch {
            if (error as? PlatformError)?.code == "unauthenticated" { unauthorized() }
            throw AppOpenFailure.describing(error)
        }
        try Task.checkCancellation()
        // Everything below (cache paths, the App's scope) is keyed on the
        // id the platform UI asked for: a description of another App ends
        // the start.
        guard app.appId == request.appId else {
            throw AppOpenFailure(AppOpenFailure.notFound, "The instance described another App.")
        }
        await described(app)
        let runtime = try AppOpenFailure.runtime(of: app)
        if let widget = request.widget {
            // The platform UI shows a web App's widgets itself: the host
            // runs native ones only.
            guard runtime == "native",
                let surface = WidgetSurface(
                    widgetId: widget.widgetId, placementId: widget.instanceId, width: widget.units.w,
                    height: widget.units.h)
            else { throw AppOpenFailure(AppOpenFailure.unsupportedRuntime, "The platform UI shows a web App's widget itself.") }
            return try await native(request.appId, app, route: "", widget: surface, events: events)
        }
        opened(app.appId)
        switch runtime {
        case "native": return try await native(request.appId, app, route: request.route, events: events)
        default: return try await web(app, route: request.route, end: events.end)
        }
    }

    private func native(
        _ appId: String, _ app: AppDescription, route: String, widget: WidgetSurface? = nil, events: AppSessionEvents
    ) async throws -> AppSessionRunner {
        themes?.startsApp(appId)
        let opened = try await packages.open(appId, app, source: Source(client: client))
        guard let package = opened.package.handle as? NshPackage else {
            throw AppOpenFailure(AppOpenFailure.untrustedPackage, "The package was not opened by NSH.")
        }
        // Deployed anew since it was described: another grant, maybe.
        if opened.app != app { await described(opened.app) }
        try Task.checkCancellation()
        let client = client
        let shell = NativeAppRunner.Shell(
            themeJSON: { [weak themes] in await themes?.theme(of: appId)?.json },
            unauthorized: { [weak self] in self?.unauthorized() },
            describe: { try? await client.describeApp(appId) },
            navigate: events.navigate)
        // A Desk widget sets alarms by what the user allowed before: nobody
        // is asked for it.
        let questions = widget == nil ? questions.run(origin) : nil
        let alarms = alarms.map {
            AlarmCalls(host: $0, account: account, slug: opened.app.slug) { questions?.onScreen() ?? false }
        }
        let health = questions.flatMap { questions in
            health.map { [consents, isSignedIn] store in
                HealthCalls(
                    store: store, isConsented: { Health.isConsented($0, consents) }, isSignedIn: { isSignedIn() },
                    asking: { questions.mayAsk }, isRunning: { !questions.ended })
            }
        }
        let servers = widget == nil ? servers() : nil
        do {
            return try NativeAppRunner(
                package: package, running: opened.running, app: opened.app, route: route, widget: widget, instance: origin,
                origin: url, token: token, transport: transport, accountDirectory: accountDirectory, cacheRoot: cacheRoot,
                offered: offered(), theme: themes?.starting(appId), consents: consents, shell: shell, report: events.widget,
                acted: { [weak self] in self?.glanceActed(appId) }, tasks: widget == nil ? tasks : nil,
                questions: questions, alarms: alarms, health: health, media: media,
                servers: servers.map { [account] servers in
                    { servers.run(account, $0, session: events.session, onScreen: $1, send: $2) }
                },
                inFront: events.inFront, downloads: widget == nil ? downloads : nil)
        } catch let failure as AppOpenFailure {
            throw failure
        } catch {
            throw AppOpenFailure(AppOpenFailure.packageUnavailable, String(describing: error))
        }
    }

    private func web(_ app: AppDescription, route: String, end: @escaping @MainActor (String) -> Void) async throws
        -> AppSessionRunner
    {
        guard let page = WebSurface.appPage(origin: origin, slug: app.slug, route: route) else {
            throw AppOpenFailure(AppOpenFailure.notFound, "The App's address is not a plain one.")
        }
        // It may have run natively until now, and its sound goes on.
        return try await signedIn(
            .app(target: page.target), page: page.address, end: end,
            userCloses: media.center.closes(origin, token: token, appId: app.appId))
    }

    /// A web view of its own on `page`, signed in with a handoff of its own.
    private func signedIn(
        _ scope: WebSurface.Scope, page: String, end: @escaping @MainActor (String) -> Void,
        userCloses: @escaping @MainActor () -> Void = {}
    ) async throws -> AppSessionRunner {
        let answer: [String: Any]
        do {
            answer = try await client.unary("hatch.platform.v1.AuthService", "CreateHandoff")
        } catch {
            if (error as? PlatformError)?.code == "unauthenticated" { unauthorized() }
            throw AppOpenFailure(AppOpenFailure.packageUnavailable, String(describing: error))
        }
        guard
            let handoff = WebHandoff(
                origin: origin, url: answer["url"] as? String ?? "", ticket: answer["ticket"] as? String ?? "",
                expiresAt: answer["expiresAt"] as? String ?? "", completionUrl: answer["completionUrl"] as? String ?? "")
        else { throw AppOpenFailure(AppOpenFailure.packageUnavailable, "The sign-in handoff is invalid or expired.") }
        try Task.checkCancellation()
        let runner = WebAppRunner(
            origin: origin, handoff: handoff, scope: scope, page: page, end: end,
            openOutside: { UIApplication.shared.open($0) }, openLink: { [openLink] url in _ = openLink(url) },
            downloads: downloads, userCloses: userCloses, startLimit: pageLimit)
        do {
            try await runner.start()
        } catch {
            runner.stop()
            throw error
        }
        return runner
    }
}
