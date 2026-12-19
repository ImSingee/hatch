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

/// One engine running the platform UI, for one role for its whole life.
@MainActor
final class PlatformEngine: EngineEvents {
    private static let log = Logger(subsystem: "app.hatch.mobile", category: "platform-ui")

    let view = NshAppView()
    private(set) var host: PlatformEngineHost!

    init(role: HostContract.Role, instances: InstanceHost, client: InstanceClient, services: ShellServices) {
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0"
        host = PlatformEngineHost(
            role: role, instances: instances, client: client, events: self, services: services, hostVersion: version)
    }

    var role: HostContract.Role { host.role }

    /// Starts the built-in copy under its grant, narrowed for the role.
    func load() throws {
        guard let bundle = BuiltInPlatformUI.bundle, let grant = BuiltInPlatformUI.grant else {
            throw PlatformEngineHost.Refusal(message: "The app has no built-in platform UI.")
        }
        view.onError = { message in Self.log.error("platform UI: \(message, privacy: .public)") }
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
        try view.loadBundle(at: bundle)
    }

    func send(_ event: String, _ data: Any?) {
        view.send(event, data)
    }

    /// Stops the engine: it is released with its view.
    func stop() {
        host.stop()
        view.removeFromSuperview()
    }
}
