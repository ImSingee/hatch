import Foundation

/// The grant an engine of the platform UI runs under: the built-in copy's
/// `nsh.json` `capabilities` (`capabilities.json` beside its bundle), never
/// the package's own declaration, narrowed for the engine's role
/// (`docs/platform-ui-host.md`, "The grant it runs under"). Narrowing only
/// removes: it never adds a capability the built-in grant lacks.
@MainActor
public enum PlatformGrant {
    public struct Unreadable: Error, Equatable {
        public let path: String
    }

    /// `builtIn` narrowed for `role`, as JSON for `NshAppView.grantCapabilities`.
    ///
    /// - Each engine's grant names only the host calls its role may make
    ///   (`PlatformEngineHost.handled`), so NSH refuses any other
    ///   before it reaches the host: a second wall behind the host's own
    ///   refusal.
    /// - The picker reaches no instance itself (the host runs its sign-in) and
    ///   shows no web content: no network host and no web views.
    /// - A signed-in engine reaches only its own instance (its scheme, host
    ///   and port; not another port or plain http on the same host), and
    ///   gets none of the picker's calls.
    public static func narrowed(_ builtIn: Data, role: HostContract.Role, standalone: Bool = false) throws -> String {
        guard var caps = try JSONSerialization.jsonObject(with: builtIn) as? [String: Any] else {
            throw Unreadable(path: "capabilities")
        }
        guard let calls = caps["host"] as? [String] else { throw Unreadable(path: "host") }
        let handled = Set(PlatformEngineHost.handled(for: role, standalone: standalone).map(\.rawValue))
        caps["host"] = calls.filter(handled.contains)
        var network = caps["network"] as? [String: Any] ?? [:]
        // No host as a whole: NSH matches `hosts` without scheme or port.
        network["hosts"] = [String]()
        switch role {
        case .picker:
            network["http"] = [Any]()
            caps.removeValue(forKey: "webview")
        case .signedIn(let origin):
            guard let parts = InstanceOrigin.parts(of: origin) else {
                throw Unreadable(path: "network.http")
            }
            network["http"] = [["host": parts.host, "schemes": [parts.scheme], "port": parts.port]]
        }
        caps["network"] = network
        let data = try JSONSerialization.data(withJSONObject: caps, options: [.sortedKeys])
        return String(decoding: data, as: UTF8.self)
    }
}
