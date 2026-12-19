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

    /// The platform UI's storage: one directory per instance origin, and one
    /// of its own for the picker, so no engine sees another instance's.
    static func storage(for role: HostContract.Role) -> URL {
        let root = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("PlatformUI", isDirectory: true)
        switch role {
        case .picker: return root.appendingPathComponent("picker", isDirectory: true)
        case .signedIn(let origin): return storage(of: origin, in: root)
        }
    }

    static func storage(of origin: String, in root: URL? = nil) -> URL {
        let root =
            root
            ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("PlatformUI", isDirectory: true)
        let key = URL(string: origin).map(InstanceKey.of) ?? "invalid"
        return root.appendingPathComponent("instance-\(key)", isDirectory: true)
    }
}

/// One engine running the platform UI, for one role for its whole life: the
/// built-in copy, or for a signed-in instance the instance's package once
/// every check passed (`PlatformUiPackages`).
@MainActor
final class PlatformEngine: EngineEvents {
    private static let log = Logger(subsystem: "app.hatch.mobile", category: "platform-ui")
    /// How long the instance's package has to call `hello` before the host
    /// takes it for one that did not start.
    static let startTimeout: TimeInterval = 20

    let view = NshAppView()
    private(set) var host: PlatformEngineHost!
    /// The description of the instance's package this engine runs; nil for
    /// the built-in copy.
    private(set) var running: PlatformUiPackageInfo?
    /// Called once when the instance's package did not start: an error
    /// before `hello`, no `hello` in time, or a UI that refuses this host.
    var onFailedStart: (() -> Void)?
    private var started = false
    private var watchdog: Task<Void, Never>?

    init(role: HostContract.Role, instances: InstanceHost, client: InstanceClient, services: ShellServices) {
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0"
        host = PlatformEngineHost(
            role: role, instances: instances, client: client, events: self, services: services, hostVersion: version)
    }

    var role: HostContract.Role { host.role }

    /// Starts `choice` under the built-in copy's grant, narrowed for the
    /// role: the grant is the host's, whichever copy runs.
    func load(_ choice: PlatformUiChoice) throws {
        guard let bundle = BuiltInPlatformUI.bundle, let grant = BuiltInPlatformUI.grant else {
            throw PlatformEngineHost.Refusal(message: "The app has no built-in platform UI.")
        }
        view.onError = { [weak self] message in
            Self.log.error("platform UI: \(message, privacy: .public)")
            self?.failedStart()
        }
        view.appearance = .light
        let storage = BuiltInPlatformUI.storage(for: host.role)
        try FileManager.default.createDirectory(at: storage, withIntermediateDirectories: true)
        view.storageDirectory = storage
        try view.grantCapabilities(PlatformGrant.narrowed(grant, role: host.role))
        for call in host.handled {
            view.handle(call.rawValue) { [weak host] data in
                guard let host else { throw PlatformEngineHost.Refusal(message: "The engine stopped.") }
                return try await host.answer(call, data)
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
            watchdog = Task { [weak self] in
                try? await Task.sleep(nanoseconds: UInt64(Self.startTimeout * 1e9))
                guard !Task.isCancelled else { return }
                self?.failedStart()
            }
            view.run(package)
        }
    }

    func send(_ event: String, _ data: Any?) {
        view.send(event, data)
    }

    func helloReceived(contractMajor: Int?) {
        guard !started else { return }
        // The UI refuses a host that does not serve its major.
        guard contractMajor == HostContract.major else { return failedStart() }
        started = true
        watchdog?.cancel()
    }

    /// The instance's package did not start: the host drops it and runs
    /// the built-in copy. The built-in copy has nothing to fall back to.
    private func failedStart() {
        guard running != nil, !started, host.running else { return }
        started = true
        watchdog?.cancel()
        Self.log.error("the instance's platform UI did not start; running the built-in copy")
        onFailedStart?()
    }

    /// Stops the engine: it is released with its view.
    func stop() {
        watchdog?.cancel()
        host.stop()
        view.removeFromSuperview()
    }
}
