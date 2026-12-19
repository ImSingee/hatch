import Foundation

/// The grant an engine of the platform UI runs under: the built-in copy's
/// `nsh.json` `capabilities` (`capabilities.json` beside its bundle), never
/// the package's own declaration, narrowed for the engine's role
/// (`docs/platform-ui-host.md`, "The grant it runs under"). Narrowing only
/// removes: it never adds a capability the built-in grant lacks.
public enum PlatformGrant {
    public struct Unreadable: Error, Equatable {
        public let path: String
    }

    /// `builtIn` narrowed for `role`, as JSON for `NshAppView.grantCapabilities`.
    ///
    /// - The picker reaches no instance itself (the host runs its sign-in) and
    ///   shows no web content: no network host and no web views.
    /// - A signed-in engine reaches only its own instance's host, and gets
    ///   none of the picker's calls.
    public static func narrowed(_ builtIn: Data, role: HostContract.Role) throws -> String {
        guard var caps = try JSONSerialization.jsonObject(with: builtIn) as? [String: Any] else {
            throw Unreadable(path: "capabilities")
        }
        guard let calls = caps["host"] as? [String] else { throw Unreadable(path: "host") }
        caps["host"] = HostContract.grantedCalls(calls, role: role)
        var network = caps["network"] as? [String: Any] ?? [:]
        switch role {
        case .picker:
            network["hosts"] = [String]()
            caps.removeValue(forKey: "webview")
        case .signedIn(let origin):
            guard let host = URLComponents(string: origin)?.host, !host.isEmpty else {
                throw Unreadable(path: "network.hosts")
            }
            // NSH matches a request's host, without its port.
            network["hosts"] = [host]
        }
        // Rules per host would widen nothing (they need a granted host) but
        // the built-in grant has none to keep.
        network["http"] = [Any]()
        caps["network"] = network
        let data = try JSONSerialization.data(withJSONObject: caps, options: [.sortedKeys])
        return String(decoding: data, as: UTF8.self)
    }
}
