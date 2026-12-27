import Foundation
import HatchAppCore
import HatchAppRuntime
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
    let bridge: HostBridge
    private let build: Int
    let package: RunningPackage?
    /// `hatch.data.events` waits under way: they end with the session.
    private var waits: [UUID: Task<[String: Any], Never>] = [:]
    private let questions: ConsentQuestions.Run?
    /// Set for a Desk widget's engine.
    private let widget: WidgetSurface?
    /// The background task the open App runs.
    private let task: OpenAppTask
    private let media: MediaCalls?
    /// Files, links, the clipboard and sharing; a widget has none.
    private let device: AppDevice?
    private let server: DeviceHttpRun?
    /// The glance taps and actions the open App runs, and the capabilities
    /// they may come from.
    private let taps: OpenAppTaps
    private let tapCapabilities: Set<String>

    /// What the App's calls change outside it.
    final class Shell: BridgeShell, @unchecked Sendable {
        weak var runner: NativeAppRunner?
        let themeJSON: @MainActor () async -> String?
        let unauthorized: @MainActor () -> Void
        let describe: @Sendable () async -> AppDescription?
        let navigate: @MainActor (String, String) -> OpenAppResult

        init(
            themeJSON: @escaping @MainActor () async -> String?, unauthorized: @escaping @MainActor () -> Void,
            describe: @escaping @Sendable () async -> AppDescription?,
            navigate: @escaping @MainActor (String, String) -> OpenAppResult
        ) {
            self.themeJSON = themeJSON
            self.unauthorized = unauthorized
            self.describe = describe
            self.navigate = navigate
        }

        func themeJSON() async -> String? { await self.themeJSON() }
        // The platform UI draws the App's frame and keeps no route for it.
        func setTitle(_ title: String?) async {}
        func setRoute(_ route: String) async {}
        /// The platform UI opens the App (`apps.navigate`).
        func openApp(slug: String, route: String) async -> OpenAppResult {
            await MainActor.run { runner?.token.value == nil ? .unavailable : navigate(slug, route) }
        }
        func unauthorized() async {
            // A background task's 401 ends no session (`HeadlessShell`).
            await MainActor.run {
                if let runner, runner.token.value != nil, !OpenAppCall.inTask { unauthorized() }
            }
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

    /// What makes an App's run of its server (`DeviceHttpHost.run`).
    typealias Servers = (
        AppDescription, _ onScreen: @escaping @MainActor () -> Bool,
        _ send: @escaping @MainActor (String, [String: Any]) -> Void
    ) -> DeviceHttpRun?

    /// Starts `package` (`app`'s live deployment) at `route`, or as the
    /// Desk widget `widget`, whose reports go to `report`. `offered` are
    /// the native capabilities this device has, `theme` what it starts in,
    /// `consents` what the account's user allows on it. `acted`
    /// runs after each
    /// call to the backend of an App with a glance capability: the call may
    /// have written a widget or a Live Activity. `tasks` keeps the App's
    /// background tasks, `questions` ask the user for this App; a widget has
    /// neither. `alarms` and `health` answer for them, where the system has
    /// them. `media` plays its sound and video, which it starts while
    /// `inFront`. `servers` gives it a server for other devices on the network
    /// (`docs/device-http.md`); nil where it can have none, as in a widget.
    /// `downloads` takes what the App saves; a widget has none.
    init(
        package: NshPackage, running: RunningPackage, app: AppDescription, route: String,
        widget: WidgetSurface? = nil, instance: String, origin: URL, token: String, transport: HTTPTransport,
        accountDirectory: URL, cacheRoot: URL, offered: Set<String>, theme: NativeTheme? = nil,
        consents: NativeConsentStore, shell: Shell,
        report: @escaping @MainActor (WidgetReport) -> Void = { _ in },
        acted: @escaping @MainActor () -> Void = {}, tasks: BackgroundTaskCenter? = nil,
        questions: ConsentQuestions.Run? = nil, alarms: AlarmCalls? = nil, health: HealthCalls? = nil,
        media: AppMedia? = nil, servers: Servers? = nil, inFront: @escaping @MainActor () -> Bool = { false },
        downloads: Downloads? = nil
    ) throws {
        let box = TokenBox(token)
        let task = OpenAppTask()
        self.task = task
        self.token = box
        self.widget = widget
        build = Int(package.info.build)
        self.package = running
        guard
            let scope = AppScope(
                appId: app.appId, deploymentId: app.deploymentId ?? "", rpcMethods: app.rpcMethods,
                hasData: app.hasData, nativeGrants: app.nativeGrants, appName: app.name)
        else { throw AppOpenFailure(AppOpenFailure.notFound, "Not an App id.") }
        // Offered where something answers for it: a Desk widget has no tasks.
        var handlers: [String: any NativeCapabilityHandler] = [:]
        if let tasks {
            handlers[BackgroundTasks.capability] = BackgroundTaskCalls(
                center: tasks, origin: instance, token: token, open: task)
        }
        let calls = media.map { [weak engine] in
            MediaCalls(
                center: $0.center, origin: instance, token: token, appId: app.appId,
                surface: widget == nil ? .app(inFront: inFront) : .widget,
                send: { engine?.send(Media.event, $0) })
        }
        let onScreen = { [weak engine] in
            engine?.isOnScreen == true && UIApplication.shared.applicationState != .background
        }
        calls?.onScreen = onScreen
        self.media = calls
        handlers[Media.capability] = calls
        if let alarms { handlers[Alarm.capability] = alarms }
        if let health { handlers[Health.capability] = health }
        let server = servers?(app, onScreen) { [weak engine] in engine?.send($0, $1) }
        self.server = server
        handlers[DeviceHttp.capability] = server
        let taps = OpenAppTaps()
        self.taps = taps
        let tapped =
            widget == nil
            ? offered.intersection([GlanceCenter.widget, GlanceCenter.liveActivity, AppAction.capability]) : []
        tapCapabilities = tapped.filter(app.nativeGrants.holds)
        for capability in tapped { handlers[capability] = GlanceTapCalls(capability: capability, open: taps) }
        let device = downloads.flatMap { [engine] in
            AppDevice(
                origin: origin, appId: app.appId, token: token,
                directory: NativeDevice.picked.appendingPathComponent(UUID().uuidString, isDirectory: true),
                shell: NativeDevice(
                    engine: engine, origin: instance, downloads: $0,
                    // As `Shell` does.
                    unauthorized: { if box.value != nil, !OpenAppCall.inTask { shell.unauthorized() } }))
        }
        self.device = device
        bridge = HostBridge(
            origin: origin, scope: scope, credential: { box.value }, transport: transport, shell: shell,
            offered: offered.union(handlers.keys), capabilityHandlers: handlers,
            consent: server?.gate(asking: questions ?? NeverAsks())
                ?? NativeConsentGate(store: consents, prompt: questions ?? NeverAsks()),
            device: device)
        self.questions = questions
        shell.runner = self
        let setup = EngineSetup(
            platform: "ios", route: route, packageBuild: build, appId: app.appId, accountDirectory: accountDirectory,
            cacheRoot: cacheRoot, grants: app.nativeGrants, widget: widget, themeJSON: theme?.json,
            device: device != nil)
        do {
            try engine.apply(setup)
        } catch {
            // Its requests are kept until they are ended.
            device?.end()
            throw error
        }
        let appId = app.appId
        engine.onError = { message in
            // An error the App did not catch: the engine goes on.
            Self.log.error("App \(appId, privacy: .public): \(message, privacy: .public)")
        }
        let bridge = bridge
        if let media, let calls {
            engine.register(component: Media.view, capability: Media.capability, bridge: bridge) { _ in
                MediaPictureComponent(device: media.device, calls: calls)
            }
        }
        // `@hatch/ui` asks for the theme as it starts, on every surface,
        // also with the one it was started with: a widget's first read says
        // its module ran (NSH has no
        // hook for that), and the UI stops waiting for it.
        var started = widget == nil
        let glances = [GlanceCenter.widget, GlanceCenter.liveActivity].contains(where: app.nativeGrants.holds)
        for name in bridge.hostCalls {
            if name == "hatch.theme.get" {
                engine.handle(name) { [weak box] data in
                    if !started, box?.value != nil {
                        started = true
                        report(.started)
                    }
                    return await task.call { await bridge.call(name, data) }
                }
            } else if name == "hatch.rpc" || name == "hatch.files.upload", glances {
                engine.handle(name) { [weak box] data in
                    // Before any other call: the order they come in counts.
                    let answered = name == "hatch.files.upload" ? device?.expects(data) : nil
                    defer { answered?() }
                    return await task.call {
                        let answer = await bridge.call(name, data)
                        if box?.value != nil, OpenAppCall.mayHaveActed(answer) { acted() }
                        return answer
                    }
                }
            } else if name == "hatch.data.events" {
                engine.handle(name) { [weak self] data in
                    await task.call {
                        await self?.wait { await bridge.call(name, data) }
                            ?? HostBridge.refuse("unavailable", "The App stopped.")
                    }
                }
            } else {
                engine.handle(name) { data in
                    let answered = HostCalls.deviceNames.contains(name) ? device?.expects(data) : nil
                    defer { answered?() }
                    return await task.call { await bridge.call(name, data) }
                }
            }
        }
        if widget != nil { Self.handleWidgetPosts(engine, token: box, report: report) }
        questions?.stands = { [weak server] in server?.questionStands ?? true }
        show(theme?.ground ?? .builtIn)
        questions?.onScreen = { [weak self] in self.map { $0.token.value != nil && $0.isOnScreen } ?? false }
        engine.run(package)
    }

    /// What a widget posts: whether it refreshes, and a refresh it finished.
    private static func handleWidgetPosts(
        _ engine: NshAppView, token: TokenBox, report: @escaping @MainActor (WidgetReport) -> Void
    ) {
        engine.handle("hatch.widget.refreshable") { [weak token] data, reply in
            reply.resolve(nil)
            guard token?.value != nil, let flag = (data as? [String: Any])?["supported"] as? NSNumber,
                CFGetTypeID(flag) == CFBooleanGetTypeID()
            else { return }
            report(.refreshable(flag.boolValue))
        }
        engine.handle("hatch.widget.refreshed") { [weak token] data, reply in
            reply.resolve(nil)
            let input = data as? [String: Any]
            guard token?.value != nil, let requestId = input?["requestId"] as? String,
                (1...200).contains(requestId.utf8.count), let ok = input?["ok"] as? NSNumber,
                CFGetTypeID(ok) == CFBooleanGetTypeID()
            else { return }
            report(.refreshed(requestId: requestId, ok: ok.boolValue))
        }
    }

    deinit {
        // The engine stops when its view is released.
        Self.log.debug("App engine released")
    }

    /// Runs a call that waits for changes, up to half a minute; nil once
    /// the session ended.
    private func wait(_ call: @escaping @Sendable () async -> [String: Any]) async -> [String: Any]? {
        guard token.value != nil else { return nil }
        let id = UUID()
        let task = Task { await call() }
        waits[id] = task
        defer { waits[id] = nil }
        return await task.value
    }

    /// A call under way finishes, though its answer reaches no one: the
    /// user may have closed the App right after they saved in it. Waits for
    /// changes end.
    func stop() {
        token.value = nil
        for wait in waits.values { wait.cancel() }
        questions?.end()
        server?.end()
        task.end()
        media?.end()
        device?.end()
        taps.end()
        engine.onError = nil
        engine.removeFromSuperview()
    }

    /// Whatever else ends the App, its sound goes on.
    var userCloses: @MainActor () -> Void { media?.userCloses ?? {} }

    func theme(_ theme: NativeTheme) {
        show(theme.ground)
        engine.send(HostEvents.theme, ["theme": theme.nsh])
    }

    /// The App shows its theme's background until it draws, and what the
    /// system draws for it (a keyboard, a menu) goes with it. A widget's card
    /// is the platform UI's, seen through its view.
    private func show(_ ground: ThemeGround) {
        engine.overrideUserInterfaceStyle = ground.isDark ? .dark : .light
        if widget == nil { engine.backgroundColor = UIColor(ground) }
    }

    func visibilityChanged(_ visible: Bool) {
        engine.send(HostEvents.visibility, ["visible": visible])
        server?.look()
    }

    func widgetUnits(_ units: WidgetUnits) {
        guard widget != nil else { return }
        engine.send(HostEvents.widgetUnits, units.json)
    }

    func widgetRefresh(requestId: String) {
        guard widget != nil else { return }
        engine.send(HostEvents.widgetRefresh, ["requestId": requestId])
    }

    func backgroundTask(_ request: BackgroundTaskRequest) async -> BackgroundTaskResult {
        guard token.value != nil, widget == nil else { return .skipped }
        return await task.run(request) { engine.send(BackgroundTasks.event, $0) }
    }

    func takesRequests(of capability: String) -> Bool {
        token.value != nil && tapCapabilities.contains(capability)
    }

    func request(_ request: AppRequest) async -> AppRequestOutcome {
        guard takesRequests(of: request.capability) else { return .failed }
        return await taps.run(request) { engine.send($0, $1) }
    }

    var isOnScreen: Bool { engine.isOnScreen }
}

extension UIColor {
    convenience init(_ ground: ThemeGround) {
        self.init(
            red: CGFloat(ground.red) / 255, green: CGFloat(ground.green) / 255, blue: CGFloat(ground.blue) / 255,
            alpha: 1)
    }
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
