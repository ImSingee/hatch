import Foundation
import HatchAppCore
import HatchShellCore
import NativeShell
import OSLog
import UIKit

/// Runs Apps with no window for glance taps and their actions
/// (`GlanceActionDispatcher`) and background tasks (`BackgroundTaskCenter`), on the instance each belongs
/// to: the same verified package, trust, storage and bridge as a session on
/// screen.
@MainActor
final class HeadlessApps: HeadlessEngineLauncher {
    nonisolated private static let log = Logger(subsystem: "app.hatch.mobile", category: "headless")
    /// The size a headless engine lays out at: NSH starts an engine at its
    /// view's first layout with a non-zero size.
    private static let frame = CGRect(x: 0, y: 0, width: 390, height: 844)

    private unowned let host: HatchHost
    private var engines: [String: HeadlessEngines] = [:]
    private var packages: [String: HeadlessPackages] = [:]

    init(host: HatchHost) { self.host = host }

    /// The instance's session ends: so do its engines and their runs.
    func endAll(_ origin: String) {
        engines[origin]?.endAll(code: "unauthenticated", message: "This session ended.")
    }

    /// The instance revoked a key: the engines whose package `revoked`
    /// refuses end.
    func endRevoked(_ origin: String, _ revoked: @escaping (RunningPackage) async -> Bool) {
        guard let packages = packages[origin] else { return }
        Task { await packages.endRevoked(revoked) }
    }

    nonisolated func start(
        instance: String?, appId: String, capability: String, params: [String: Any],
        handlers: [String: HeadlessHostCall], runApp: @escaping HeadlessAppStart, failed: @escaping HeadlessEngineFailure
    ) async throws -> HeadlessEngineHandle {
        // JSON values, carried across the actor hop as such.
        nonisolated(unsafe) let params = params
        return try await run(
            instance: instance, appId: appId, capability: capability, params: params, handlers: handlers,
            runApp: runApp, failed: failed)
    }

    /// The App runs only while it holds `capability`, the one the tap or
    /// task came from: a widget left on screen after its grant was revoked
    /// starts nothing. Its grant is the base host calls and the names of
    /// `handlers`; a task's engine may also read and set the App's tasks.
    private func run(
        instance: String?, appId: String, capability: String, params: [String: Any],
        handlers: [String: HeadlessHostCall], runApp: @escaping HeadlessAppStart, failed: @escaping HeadlessEngineFailure
    ) async throws -> HeadlessEngine {
        guard let origin = instance, let apps = host.apps(origin), AppScope.isAppId(appId) else {
            throw PlatformError(code: "unauthenticated", message: "Sign in to this instance again.")
        }
        let owner = engines[origin] ?? HeadlessEngines()
        engines[origin] = owner
        let packages = packages[origin] ?? HeadlessPackages()
        self.packages[origin] = packages
        let engine = HeadlessEngine(owner: owner, packages: packages, failed: failed)
        let revocations = packages.revocations
        do {
            let transport = host.transport
            let client = PlatformClient(origin: apps.url, credential: { apps.token }, transport: transport)
            let (opened, app, runs) = try await apps.packages.openHeadless(
                appId, capability: capability, source: AppLauncher.Source(client: client))
            engine.runs(runs)
            guard !(await packages.isRevoked(runs, since: revocations)) else { throw AppOpenFailure.revokedAsItStarted }
            guard let package = opened.handle as? NshPackage else {
                throw AppOpenFailure(AppOpenFailure.untrustedPackage, "The package was not opened by NSH.")
            }
            // Nothing below waits: once these hold, the App runs.
            guard engine.running, host.instances.session(for: origin)?.token == apps.token else {
                throw CancellationError()
            }
            try Task.checkCancellation()
            guard
                let scope = AppScope(
                    appId: appId, deploymentId: app.deploymentId ?? "", rpcMethods: app.rpcMethods,
                    hasData: app.hasData, nativeGrants: app.nativeGrants, appName: app.name)
            else { throw AppOpenFailure(AppOpenFailure.notFound, "Not an App id.") }
            // Emptied when the engine ends, so a late call sends nothing.
            let token = TokenBox(apps.token)
            // A task's engine writes no widget or Live Activity.
            let isTask = capability == BackgroundTasks.capability
            let view = NshAppView(frame: Self.frame)
            // What the App plays it may read here, and no more.
            var own: [String: any NativeCapabilityHandler] = [
                Media.capability: MediaCalls(
                    center: host.media.center, origin: origin, token: apps.token, appId: appId, surface: .headless,
                    send: { [weak view] in view?.send(Media.event, $0) })
            ]
            if isTask { own[capability] = BackgroundTaskCalls(center: host.tasks, origin: origin, token: apps.token) }
            let bridge = HostBridge(
                origin: apps.url, scope: scope, credential: { token.value }, transport: transport,
                shell: HeadlessShell(
                    host: host, origin: origin, token: token,
                    endsSession: !isTask),
                offered: (isTask ? [] : host.offered).union(own.keys), capabilityHandlers: own,
                consent: NativeConsentGate(
                    store: host.consents(apps.account), prompt: NeverAsks()))
            let setup = EngineSetup(
                platform: "ios", route: "", packageBuild: Int(package.info.build), appId: appId,
                accountDirectory: apps.accountDirectory, cacheRoot: apps.cacheRoot, grants: app.nativeGrants)
            try view.apply(setup)
            let calls = bridge.hostCalls.filter { !HostCalls.names.contains($0) }
            try view.grantCapabilities(HostCalls.grant(adding: (calls + handlers.keys).sorted()))
            var launch: [String: Any] = setup.params
            for (key, value) in params { launch[key] = value }
            view.params = launch
            // An App that fails never answers: the run ends now, not at its
            // timeout.
            view.onError = { message in
                Self.log.error("App \(appId, privacy: .public) failed with no window: \(message, privacy: .public)")
                failed("app_error", message)
            }
            for name in bridge.hostCalls {
                view.handle(name) { [bridge] data in await bridge.call(name, data) }
            }
            for (name, handler) in handlers {
                view.handle(name) { data in await handler(data) }
            }
            engine.hold(view, token: token)
            // The engine starts at the first layout, so the layout is part
            // of the start. It does not run if the run ended meanwhile.
            let ran = runApp {
                view.run(package)
                view.setNeedsLayout()
                view.layoutIfNeeded()
            }
            guard ran else { throw CancellationError() }
            return engine
        } catch {
            engine.release()
            Self.log.notice(
                "App \(appId, privacy: .public) did not run with no window: \(String(describing: error), privacy: .public)")
            throw error
        }
    }
}

/// An engine with no window: it runs while this holds its view.
@MainActor
private final class HeadlessEngine: HeadlessEngineHandle {
    private var view: NshAppView?
    private var token: TokenBox?
    private var life: HeadlessEngines.Engine!
    private let packages: HeadlessPackages
    private var kept: UUID?

    init(owner: HeadlessEngines, packages: HeadlessPackages, failed: @escaping HeadlessEngineFailure) {
        self.packages = packages
        // Held until released: then the view goes, and the engine with it.
        life = owner.begin(failed: failed) {
            if let kept = self.kept { packages.remove(kept) }
            self.token?.value = nil
            self.view?.onError = nil
            self.view = nil
        }
    }

    /// Ends with `package`, once its key is revoked.
    func runs(_ package: RunningPackage) {
        guard running else { return }
        kept = packages.add(package) { [weak self] in
            self?.life.end(code: AppOpenFailure.untrustedPackage, message: "The App's package was revoked.")
        }
    }

    func hold(_ view: NshAppView, token: TokenBox) {
        self.view = view
        self.token = token
    }

    var running: Bool { life.running }
    func stop() async { release() }
    func release() { life.release() }
}

/// What an App without a window can change outside it: nothing but the
/// session. It draws nothing, so it gets no theme.
private final class HeadlessShell: BridgeShell, @unchecked Sendable {
    private weak var host: HatchHost?
    private let origin: String
    private let token: TokenBox
    /// Whether a 401 ends the session. A background task's does not: nobody
    /// is there to sign in again, and a captive portal answers so too.
    private let endsSession: Bool

    init(host: HatchHost, origin: String, token: TokenBox, endsSession: Bool) {
        self.endsSession = endsSession
        self.host = host
        self.origin = origin
        self.token = token
    }

    func themeJSON() async -> String? { nil }
    func setTitle(_ title: String?) async {}
    func setRoute(_ route: String) async {}
    func openApp(slug: String, route: String) async -> OpenAppResult { .unavailable }
    func unauthorized() async {
        guard endsSession else { return }
        await MainActor.run { if let token = token.value { host?.refused(origin, token: token) } }
    }
    func deploymentStale() async {}
}
