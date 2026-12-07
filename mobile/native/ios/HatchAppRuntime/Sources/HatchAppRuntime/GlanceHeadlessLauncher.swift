import Foundation
import NativeShell
import UIKit

#if canImport(HatchAppCore)
    import HatchAppCore
#endif

/// Starts Apps with no window for glance taps (`GlanceActionDispatcher`), on
/// the instance `AppEngineManager` is signed in to:
///
/// ```swift
/// let dispatcher = GlanceActionDispatcher(launcher: GlanceHeadlessLauncher(manager: .shared))
/// GlanceActionCenter.handler = { appId, actionId, source in
///     _ = await dispatcher.run(GlanceActionRequest(appId: appId, actionId: actionId, source: ...))
/// }
/// ```
public struct GlanceHeadlessLauncher: HeadlessEngineLauncher {
    let manager: AppEngineManager

    public init(manager: AppEngineManager) {
        self.manager = manager
    }

    public func start(
        appId: String, capability: String, params: [String: Any], handlers: [String: HeadlessHostCall],
        runApp: @escaping HeadlessAppStart, failed: @escaping HeadlessEngineFailure
    ) async throws -> HeadlessEngineHandle {
        // Params are JSON values: carried across the actor hop as such.
        let box = UncheckedParams(params)
        return try await manager.startHeadless(
            appId: appId, capability: capability, params: box.value, handlers: handlers, runApp: runApp,
            failed: failed)
    }
}

private struct UncheckedParams: @unchecked Sendable {
    let value: [String: Any]
    init(_ value: [String: Any]) { self.value = value }
}

/// An engine with no window. It runs while this holds its view: releasing
/// the view stops it.
@MainActor
final class HeadlessEngine: HeadlessEngineHandle {
    let id = UUID()
    let appId: String
    weak var manager: AppEngineManager?
    var view: NshAppView?
    var bridge: HostBridge?
    private(set) var running = true

    init(appId: String, manager: AppEngineManager) {
        self.appId = appId
        self.manager = manager
    }

    func stop() async { release() }

    func release() {
        running = false
        view?.onError = nil
        view = nil
        bridge = nil
        manager?.headless[id] = nil
    }
}

/// The bridge's view of the manager for a headless engine: it shows nothing,
/// so title, route and opening other Apps do nothing.
private final class HeadlessShell: BridgeShell, @unchecked Sendable {
    weak var manager: AppEngineManager?
    /// The session the engine started for (read on the main actor).
    weak var session: EngineSession?

    init(manager: AppEngineManager, session: EngineSession) {
        self.manager = manager
        self.session = session
    }

    func themeJSON() async -> String? { await MainActor.run { manager?.currentTheme } }
    func setTitle(_ title: String?) async {}
    func setRoute(_ route: String) async {}
    func openApp(slug: String, route: String) async -> Bool { false }
    func unauthorized() async {
        await MainActor.run { if let session { manager?.engineUnauthorized(session) } }
    }
    func deploymentStale() async {}
}

extension AppEngineManager {
    /// The size a headless engine lays out at: NSH starts an engine at its
    /// view's first layout with a non-zero size.
    static let headlessFrame = CGRect(x: 0, y: 0, width: 390, height: 844)

    /// Starts `appId`'s live package with no window: the same package, trust,
    /// heap, storage and bridge as a shown engine, `params` added to its
    /// `host.params`, and a grant of the base host calls plus the names of
    /// `handlers` (no capability prefixes). Its view is laid out here, since
    /// no window will. Not counted in the running Apps; stopped by its
    /// handle, when the session changes, or when the task starting it is
    /// cancelled (the tap gave up) before the App runs. The App must still
    /// hold `capability`, the one the tap came from: a widget or Live
    /// Activity left on screen after its grant was revoked starts nothing.
    /// The App runs only through `runApp` (see `HeadlessEngineLauncher`);
    /// `failed` hears when the App fails once it runs.
    func startHeadless(
        appId: String, capability: String, params: [String: Any], handlers: [String: HeadlessHostCall],
        runApp: @escaping HeadlessAppStart, failed: @escaping HeadlessEngineFailure
    ) async throws -> HeadlessEngine {
        guard let session, AppScope.isAppId(appId) else {
            throw PlatformError(code: "unauthenticated", message: "Sign in to this instance again.")
        }
        let engine = HeadlessEngine(appId: appId, manager: self)
        headless[engine.id] = engine
        do {
            let cacheRoot = cacheRoot(session.origin)
            let opened = try await openPackage(appId: appId, session: session, cacheRoot: cacheRoot) {
                engine.running && self.session === session && !Task.isCancelled
            }
            // The description the package came with was read before the
            // package's turn and its download or verification, which can
            // take a while; the grant is decided on the App as it is now.
            let app = try await session.client(transport).describeApp(appId)
            // Nothing below waits: once these hold, the App runs.
            guard engine.running, self.session === session else { throw CancellationError() }
            try Task.checkCancellation()
            // Archived meanwhile: its records stay, but it no longer runs.
            guard !app.archived else {
                throw PlatformError(
                    code: "failed_precondition", publicCode: "APP_ARCHIVED", message: "This App is archived.")
            }
            guard app.nativeGrants.holds(capability) else {
                throw PlatformError(
                    code: "permission_denied",
                    message: "This App does not hold the native capability \(capability).")
            }
            // Its rules (RPC methods, data) are the loaded deployment's.
            guard (app.deploymentId ?? "") == opened.deploymentId else {
                throw PlatformError(code: "unavailable", message: "The App changed while it opened. Try again.")
            }
            let build = Int(opened.package.info.build)
            let bridge = HostBridge(
                origin: session.origin,
                scope: AppScope(
                    appId: appId, deploymentId: opened.deploymentId, rpcMethods: app.rpcMethods,
                    hasData: app.hasData, nativeGrants: app.nativeGrants)!,
                credential: session.credential, transport: transport,
                shell: HeadlessShell(manager: self, session: session))
            let setup = EngineSetup(
                platform: "ios", route: "", packageBuild: build, appId: appId,
                accountDirectory: session.accountDirectory, cacheRoot: cacheRoot, grants: app.nativeGrants)

            let view = NshAppView(frame: Self.headlessFrame)
            var limits = NshLimits()
            limits.memoryMB = setup.heapMegabytes
            view.limits = limits
            try view.grantCapabilities(HostCalls.grant(adding: handlers.keys.sorted()))
            var launch: [String: Any] = setup.params
            for (key, value) in params { launch[key] = value }
            view.params = launch
            try FileManager.default.createDirectory(at: setup.storageDirectory, withIntermediateDirectories: true)
            view.storageDirectory = setup.storageDirectory
            view.cacheOptions = NshCacheOptions(location: .directory(setup.cacheDirectory))
            // An App that fails never answers: the tap ends now, not at its timeout.
            view.onError = { message in
                NSLog("Hatch: the headless engine of App %@ failed: %@", appId, message)
                failed("app_error", message)
            }
            // Neither the view nor the engine: releasing the view stops it.
            for name in bridge.hostCalls {
                view.handle(name) { [bridge] data in await bridge.call(name, data) }
            }
            for (name, handler) in handlers {
                view.handle(name) { data in await handler(data) }
            }
            engine.view = view
            engine.bridge = bridge
            guard engine.running else { throw CancellationError() }
            // The run may have ended too (timed out, cancelled): `runApp`
            // starts the App only if it has not, and holds back an end that
            // comes while it starts.
            // The engine starts at the first layout, so the layout is part of the start.
            let ran = runApp {
                view.run(opened.package)
                view.setNeedsLayout()
                view.layoutIfNeeded()
            }
            guard ran else { throw CancellationError() }
            return engine
        } catch {
            engine.release()
            throw error
        }
    }
}
