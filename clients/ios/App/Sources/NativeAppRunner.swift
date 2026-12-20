import Foundation
import HatchAppCore
import HatchShellCore
import NativeShell
import OSLog
import UIKit

/// The credential one App session's bridge sends, readable off the main
/// actor; emptied when the session ends, so a late call sends none.
final class TokenBox: @unchecked Sendable {
    private let lock = NSLock()
    private var token: String?
    init(_ token: String?) { self.token = token }
    var value: String? {
        get { lock.withLock { token } }
        set { lock.withLock { token = newValue } }
    }
}

/// A native App session: one NSH engine running the App's verified package
/// with the App's grant, its storage and the host bridge (`HostBridge`).
@MainActor
final class NativeAppRunner: ShownRunner {
    nonisolated private static let log = Logger(subsystem: "app.hatch.mobile", category: "apps")

    let engine = NshAppView()
    var view: UIView { engine }
    private let token: TokenBox
    private let bridge: HostBridge
    private let build: Int

    /// What the App's calls change outside it.
    final class Shell: BridgeShell, @unchecked Sendable {
        weak var runner: NativeAppRunner?
        let themeJSON: @MainActor () -> String?
        let unauthorized: @MainActor () -> Void
        let describe: @Sendable () async -> AppDescription?

        init(
            themeJSON: @escaping @MainActor () -> String?, unauthorized: @escaping @MainActor () -> Void,
            describe: @escaping @Sendable () async -> AppDescription?
        ) {
            self.themeJSON = themeJSON
            self.unauthorized = unauthorized
            self.describe = describe
        }

        func themeJSON() async -> String? { await MainActor.run { themeJSON() } }
        // The platform UI draws the App's frame and keeps no route for it.
        func setTitle(_ title: String?) async {}
        func setRoute(_ route: String) async {}
        // Opening another App (`apps.navigate`) comes with contract 1.2.
        func openApp(slug: String, route: String) async -> Bool { false }
        func unauthorized() async {
            await MainActor.run { if runner?.token.value != nil { unauthorized() } }
        }
        /// The deployment is no longer live: the App hears of a newer build.
        func deploymentStale() async {
            guard let app = await describe(), let live = app.packageBuild else { return }
            await MainActor.run {
                guard let runner, runner.token.value != nil, live != runner.build else { return }
                runner.engine.send(HostEvents.update, [String: Any]())
            }
        }
    }

    /// Starts `package` (`app`'s live deployment) at `route`.
    init(
        package: NshPackage, app: AppDescription, route: String, origin: URL, token: String, transport: HTTPTransport,
        accountDirectory: URL, cacheRoot: URL, shell: Shell
    ) throws {
        let box = TokenBox(token)
        self.token = box
        build = Int(package.info.build)
        guard
            let scope = AppScope(
                appId: app.appId, deploymentId: app.deploymentId ?? "", rpcMethods: app.rpcMethods,
                hasData: app.hasData, nativeGrants: app.nativeGrants)
        else { throw AppOpenFailure(AppOpenFailure.notFound, "Not an App id.") }
        bridge = HostBridge(origin: origin, scope: scope, credential: { box.value }, transport: transport, shell: shell)
        shell.runner = self
        let setup = EngineSetup(
            platform: "ios", route: route, packageBuild: build, appId: app.appId, accountDirectory: accountDirectory,
            cacheRoot: cacheRoot, grants: app.nativeGrants)
        try engine.apply(setup)
        let appId = app.appId
        engine.onError = { message in
            // An error the App did not catch: the engine goes on.
            Self.log.error("App \(appId, privacy: .public): \(message, privacy: .public)")
        }
        let bridge = bridge
        for name in bridge.hostCalls {
            engine.handle(name) { data in await bridge.call(name, data) }
        }
        engine.run(package)
    }

    deinit {
        // The engine stops when its view is released.
        Self.log.debug("App engine released")
    }

    func stop() {
        token.value = nil
        engine.onError = nil
        engine.removeFromSuperview()
    }

    func theme(_ theme: Any) {
        engine.send(HostEvents.theme, ["theme": theme])
    }

    func visibilityChanged(_ visible: Bool) {
        engine.send(HostEvents.visibility, ["visible": visible])
    }

    var isOnScreen: Bool { engine.isOnScreen }
}

extension NshAppView {
    /// Sets an App's limits, grant, launch parameters and directories: what
    /// every engine gets before it runs a package.
    func apply(_ setup: EngineSetup) throws {
        var limits = NshLimits()
        limits.memoryMB = setup.heapMegabytes
        self.limits = limits
        try grantCapabilities(setup.grant)
        params = setup.params
        try FileManager.default.createDirectory(at: setup.storageDirectory, withIntermediateDirectories: true)
        storageDirectory = setup.storageDirectory
        cacheOptions = NshCacheOptions(location: .directory(setup.cacheDirectory))
    }
}
