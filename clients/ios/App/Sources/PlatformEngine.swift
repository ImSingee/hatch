import Foundation
import HatchAppCore
import HatchShellCore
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

    /// The platform UI's storage (Application Support) and NSH's caches for
    /// it (Caches): one directory per instance origin, and one of each for
    /// the picker, so no engine sees another instance's.
    static func storage(for role: HostContract.Role) -> URL { directory(for: role, in: storageRoot) }
    static func cache(for role: HostContract.Role) -> URL { directory(for: role, in: cacheRoot) }

    /// Both of an instance's directories, which go with it.
    static func directories(of origin: String) -> [URL] {
        [storageRoot, cacheRoot].map { directory(for: .signedIn(origin: origin), in: $0) }
    }

    private static var storageRoot: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("PlatformUI", isDirectory: true)
    }

    /// Not `Caches/PlatformUI`, which holds the instances' packages.
    private static var cacheRoot: URL {
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("PlatformUIEngine", isDirectory: true)
    }

    private static func directory(for role: HostContract.Role, in root: URL) -> URL {
        switch role {
        case .picker:
            return root.appendingPathComponent("picker", isDirectory: true)
        case .signedIn(let origin):
            let key = URL(string: origin).map(InstanceKey.of) ?? "invalid"
            return root.appendingPathComponent("instance-\(key)", isDirectory: true)
        }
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

    init(role: HostContract.Role, instances: InstanceHost, client: InstanceClient, services: ShellServices) {
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0"
        host = PlatformEngineHost(
            role: role, instances: instances, client: client, events: self, services: services, hostVersion: version)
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
        let storage = BuiltInPlatformUI.storage(for: host.role)
        try FileManager.default.createDirectory(at: storage, withIntermediateDirectories: true)
        view.storageDirectory = storage
        view.cacheOptions = NshCacheOptions(location: .directory(BuiltInPlatformUI.cache(for: host.role)))
        try view.grantCapabilities(PlatformGrant.narrowed(grant, role: host.role))
        for call in host.handled {
            view.handle(call.rawValue) { [weak host] data, reply in
                guard let host else { return reply.reject("The engine stopped.") }
                Task { await host.reply(call, data, resolve: reply.resolve, reject: reply.reject) }
            }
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
            watch = StartWatch(major: HostContract.major) {
                Self.log.error("the instance's platform UI did not start; running the built-in copy")
                failedStart()
            }
            view.run(package)
        }
    }

    func send(_ event: String, _ data: Any?) {
        view.send(event, data)
    }

    func helloReceived(contractMajor: Int?) {
        watch?.hello(contractMajor: contractMajor)
    }

    /// Stops the engine: it is released with its view.
    func stop() {
        watch?.cancel()
        host.stop()
        view.removeFromSuperview()
    }
}
