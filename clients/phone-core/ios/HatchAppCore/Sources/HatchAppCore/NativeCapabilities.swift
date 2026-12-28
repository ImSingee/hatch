import Foundation

/// The platform's catalog of native capabilities
/// (`packages/hatch-manifest/src/native-capabilities.ts`): its version and
/// ids, which a repository test keeps equal, and which are sensitive.
///
/// An App declares the capabilities it uses; the platform grants them; the
/// shell grants NSH the host calls of a granted capability by its prefix,
/// `hatch.native.<id>.*`, so the shell needs no list of each capability's
/// calls.
public enum NativeCapabilities {
    public static let catalogVersion = 1

    public static let ids: [String] = [
        "background-task",
        "menu-bar",
        "live-activity",
        "media",
        "fullscreen",
        "widget",
        "device-http",
        "actions",
        "alarm",
        "health",
    ]

    /// The capabilities this shell implements. None yet: each capability
    /// adds its id when its implementation lands.
    public static let offered: Set<String> = []

    /// Sensitive whatever their params.
    static let alwaysSensitive: Set<String> = ["device-http", "alarm", "health"]
    /// Sensitive only when the App uses a value of this param.
    static let sensitiveParam: [String: String] = ["media": "capture"]

    public static func isCatalogId(_ id: String) -> Bool { ids.contains(id) }

    /// Whether `id` with `params` needs the device user's consent.
    public static func isSensitive(_ id: String, params: [String: [String]]) -> Bool {
        if alwaysSensitive.contains(id) { return true }
        if let param = sensitiveParam[id] { return !(params[param] ?? []).isEmpty }
        return false
    }

    /// The host-call pattern that grants every call of `id`.
    public static func hostPattern(_ id: String) -> String { "hatch.native.\(id).*" }

    /// `ids` filtered to `set`, in catalog order.
    static func ordered<S: Sequence>(_ set: S) -> [String] where S.Element == String {
        let members = Set(set)
        return ids.filter { members.contains($0) }
    }
}

/// A native capability granted to an App, with the params in effect.
public struct NativeGrant: Sendable, Equatable {
    public let capability: String
    public let params: [String: [String]]

    public init(capability: String, params: [String: [String]] = [:]) {
        self.capability = capability
        self.params = params
    }
}

/// The native capabilities an App holds, as `GetApp` reports them
/// (`frontend.nativeGrants`): what the shell grants NSH when it opens the
/// App. Read again whenever an engine starts (an open while the App is not
/// running, or a reload), so a grant change applies from the next start.
public struct NativeGrants: Sendable, Equatable {
    public let grants: [NativeGrant]

    public static let none = NativeGrants(grants: [])

    /// Keeps catalog ids only, the first grant of each: whoever builds the
    /// grants, nothing else reaches NSH.
    public init(grants: [NativeGrant]) {
        var seen = Set<String>()
        self.grants = grants.filter {
            NativeCapabilities.isCatalogId($0.capability) && seen.insert($0.capability).inserted
        }
    }

    /// Parses `nativeGrants`: only catalog ids, the first entry of an id,
    /// well-formed params. Anything else (a missing or malformed field) is
    /// no grant.
    public static func parse(_ value: Any?) -> NativeGrants {
        guard let entries = value as? [Any] else { return .none }
        var seen = Set<String>()
        var grants: [NativeGrant] = []
        for entry in entries {
            guard let object = entry as? [String: Any], let id = object["capability"] as? String,
                NativeCapabilities.isCatalogId(id), !seen.contains(id)
            else { continue }
            var params: [String: [String]] = [:]
            var wellFormed = true
            if let raw = object["params"] {
                if let map = raw as? [String: Any] {
                    for (name, values) in map {
                        guard let list = values as? [String] else {
                            wellFormed = false
                            break
                        }
                        params[name] = list
                    }
                } else if !(raw is NSNull) {
                    wellFormed = false
                }
            }
            guard wellFormed else { continue }
            seen.insert(id)
            grants.append(NativeGrant(capability: id, params: params))
        }
        return NativeGrants(grants: grants)
    }

    public var ids: [String] { grants.map(\.capability) }

    public func holds(_ id: String) -> Bool { grants.contains { $0.capability == id } }

    public func params(_ id: String) -> [String: [String]]? {
        grants.first { $0.capability == id }?.params
    }

    /// The host-call patterns of the granted capabilities, in grant order.
    public var hostPatterns: [String] { ids.map(NativeCapabilities.hostPattern) }
}

/// A capability the shell implements: the methods it answers
/// (`hatch.native.<id>.<method>`, registered with NSH by exact name) and how.
public protocol NativeCapabilityHandler: Sendable {
    var methods: Set<String> { get }
    /// Those of a sensitive capability that need no consent of the device's
    /// user: they use nothing sensitive.
    var withoutConsent: Set<String> { get }
    /// Answers `method` with an envelope, for the App `scope` describes.
    func call(_ method: String, _ args: [String: Any], scope: AppScope) async -> [String: Any]
}

extension NativeCapabilityHandler {
    public var withoutConsent: Set<String> { [] }
}

/// Native components of a capability render only for an App that holds it,
/// in a shell that offers it; anything else gets an empty placeholder.
public enum NativeComponentGate {
    public static func make<Component>(
        capability: String, grants: NativeGrants, offered: Set<String>, make: () -> Component,
        placeholder: () -> Component
    ) -> Component {
        grants.holds(capability) && offered.contains(capability) ? make() : placeholder()
    }
}
