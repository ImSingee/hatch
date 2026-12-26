import CryptoKit
import Foundation
import HatchAppCore
import HatchShellCore
import MachO
import NativeShell
import OSLog
import UIKit

/// The built-in copy of the platform UI in the app bundle: its bytecode
/// (built with the SDK's own NSH release) and the grant it runs under.
enum BuiltInPlatformUI {
    static var bundle: URL? {
        Bundle.main.url(forResource: "bundle", withExtension: "nshc", subdirectory: "PlatformUI")
    }

    static var grant: Data? {
        Bundle.main.url(forResource: "capabilities", withExtension: "json", subdirectory: "PlatformUI")
            .flatMap { try? Data(contentsOf: $0) }
    }

    /// SHA-256 of the bytecode, the grant and the host's own code (the
    /// linker's UUID of the image this file is built into): it changes
    /// with every build of the built-in copy or of the host, and with them
    /// the NSH release and the host's checks, so an instance's package
    /// refused by one build is tried again by the next.
    static let digest: String = {
        var hash = SHA256()
        for part in [bundle.flatMap { try? Data(contentsOf: $0) }, grant, hostImageUUID] {
            let data = part ?? Data()
            withUnsafeBytes(of: UInt64(data.count).bigEndian) { hash.update(bufferPointer: $0) }
            hash.update(data: data)
        }
        return hash.finalize().map { String(format: "%02x", $0) }.joined()
    }()

    /// `LC_UUID` of the Mach-O image holding the host's code (the app, or
    /// its debug dylib in a Debug build).
    private static var hostImageUUID: Data? {
        let header = #dsohandle.assumingMemoryBound(to: mach_header_64.self)
        var command = UnsafeRawPointer(header).advanced(by: MemoryLayout<mach_header_64>.size)
        for _ in 0..<header.pointee.ncmds {
            let load = command.load(as: load_command.self)
            if load.cmd == UInt32(LC_UUID) {
                return withUnsafeBytes(of: command.load(as: uuid_command.self).uuid) { Data($0) }
            }
            command = command.advanced(by: Int(load.cmdsize))
        }
        return nil
    }
}

/// One engine running the platform UI, for one role for its whole life: the
/// built-in copy, or for a signed-in instance the instance's package once
/// every check passed (`PlatformUiPackages`).
@MainActor
final class PlatformEngine: EngineEvents {
    private static let log = Logger(subsystem: "app.hatch.mobile", category: "platform-ui")

    let view = NshAppView()
    private(set) var host: PlatformEngineHost!
    /// The description of the instance's package this engine runs; nil for
    /// the built-in copy.
    private(set) var running: PlatformUiPackageInfo?
    /// Whether the instance's package started; nil for the built-in copy,
    /// which has nothing to fall back to.
    private var watch: StartWatch?

    private let directories: InstanceDirectories
    /// In the app made for one App.
    private let standalone: Bool
    /// The App sessions of a signed-in engine; nil for the picker.
    private(set) var apps: AppSessions?
    private var observers: [NSObjectProtocol] = []

    /// `launcher` starts the App sessions of a signed-in engine.
    init(
        role: HostContract.Role, instances: InstanceHost, client: InstanceClient, services: ShellServices,
        directories: InstanceDirectories, launcher: AppLauncher?, announcements: Bool, standalone: StandaloneLinks?
    ) {
        self.directories = directories
        self.standalone = standalone != nil
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0"
        host = PlatformEngineHost(
            role: role, instances: instances, client: client, events: self, services: services, hostVersion: version,
            announcements: announcements, standalone: standalone, accountDirectory: launcher?.accountDirectory)
        guard let launcher, case .signedIn = role else { return }
        let limit = UIDevice.current.userInterfaceIdiom == .pad ? RunLedger.tabletLimit : RunLedger.phoneLimit
        let apps = AppSessions(
            launcher: launcher, limit: limit, stays: standalone != nil,
            leaves: { slug, route in standalone?.leaves(for: slug, route: route) ?? false },
            closed: { [weak self] sessionId, reason in
                self?.send(HostContract.Event.appsClosed.rawValue, ["sessionId": sessionId, "reason": reason])
            },
            send: { [weak self] event, data in self?.send(event, data) })
        launcher.themes = host.themes
        self.apps = apps
        host.apps = apps
        apps.setAppActive(UIApplication.shared.applicationState != .background)
        // The user's background minutes, read now and again on every return
        // to the foreground (a failed read, or a change made elsewhere).
        let readMinutes = { [weak apps] in
            Task { @MainActor in
                if let minutes = await launcher.backgroundMinutes() { apps?.setBackgroundMinutes(minutes) }
            }
        }
        observeFront { [weak apps] active in
            apps?.setAppActive(active)
            if active { _ = readMinutes() }
        }
        _ = readMinutes()
    }

    /// Calls `changed` when the app comes to the front (true) or leaves it,
    /// until the engine stops.
    private func observeFront(_ changed: @escaping @MainActor (Bool) -> Void) {
        for (name, active) in [
            (UIApplication.didEnterBackgroundNotification, false), (UIApplication.willEnterForegroundNotification, true),
        ] {
            observers.append(
                NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { _ in
                    MainActor.assumeIsolated { changed(active) }
                })
        }
    }

    var role: HostContract.Role { host.role }

    /// Starts `choice` under the built-in copy's grant, narrowed for the
    /// role: the grant is the host's, whichever copy runs. `failedStart` is
    /// called once, on a later turn, if the instance's package did not start.
    func load(_ choice: PlatformUiChoice, failedStart: @escaping () -> Void) throws {
        guard let bundle = BuiltInPlatformUI.bundle, let grant = BuiltInPlatformUI.grant else {
            throw PlatformEngineHost.Refusal(message: "The app has no built-in platform UI.")
        }
        view.onError = { [weak self] message in
            Self.log.error("platform UI: \(message, privacy: .public)")
            self?.watch?.error()
        }
        view.appearance = .light
        let storage = directories.platformUiStorage(host.role)
        try FileManager.default.createDirectory(at: storage, withIntermediateDirectories: true)
        view.storageDirectory = storage
        view.cacheOptions = NshCacheOptions(location: .directory(directories.platformUiCache(host.role)))
        try view.grantCapabilities(PlatformGrant.narrowed(grant, role: host.role, standalone: standalone))
        for call in host.handled {
            view.handle(call.rawValue) { [weak host] data, reply in
                guard let host else { return reply.reject("The engine stopped.") }
                Task { await host.reply(call, data, resolve: reply.resolve, reject: reply.reject) }
            }
        }
        if let apps {
            view.register(component: AppSurfaceComponent.name) { [weak apps] _ in AppSurfaceComponent(sessions: apps) }
        }
        host.start()
        switch choice {
        case .builtIn:
            try view.loadBundle(at: bundle)
        case .instance(let opened, let info):
            guard let package = opened.handle as? NshPackage else {
                throw PlatformEngineHost.Refusal(message: "The package was not opened by NSH.")
            }
            running = info
            Self.log.notice("running the instance's platform UI \(info.version, privacy: .public)")
            let watch = StartWatch(
                major: HostContract.major, inFront: UIApplication.shared.applicationState != .background
            ) {
                Self.log.error("the instance's platform UI did not start; running the built-in copy")
                failedStart()
            }
            self.watch = watch
            observeFront { [weak watch] in watch?.setInFront($0) }
            view.run(package)
        }
    }

    func send(_ event: String, _ data: Any?) {
        view.send(event, data)
    }

    /// Whether the UI called `hello` for the major this host serves: it
    /// runs, and keeps events for its listeners from then on.
    private(set) var listening = false
    /// Runs at the UI's first such `hello`.
    var onHello: (() -> Void)?

    func helloReceived(contractMajor: Int?) {
        watch?.hello(contractMajor: contractMajor)
        // A UI of another major is replaced by the built-in copy.
        guard !listening, contractMajor == HostContract.major else { return }
        listening = true
        onHello?()
    }

    /// Stops the engine: it is released with its view.
    func stop() {
        for observer in observers { NotificationCenter.default.removeObserver(observer) }
        observers = []
        watch?.cancel()
        host.stop()
        view.removeFromSuperview()
    }
}
