import CryptoKit
import Foundation
import HatchAppCore

/// Where the host keeps each instance's files on the device: one directory
/// per instance origin under each root, named by `key(_:)`.
///
/// - `<support>/Instances/<key>/`: its trust store (`InstanceTrust`) and
///   what its Apps save (`AppStorage`, per account).
/// - `<support>/PlatformUI/instance-<key>/`: the platform UI's storage.
/// - `<caches>/PlatformUI/<key>/`: its platform UI packages.
/// - `<caches>/PlatformUIEngine/instance-<key>/`: NSH's caches for the
///   platform UI's engine.
/// - `<caches>/Apps/<key>/`: its App packages and NSH's caches for its Apps.
public struct InstanceDirectories: Sendable {
    public let support: URL
    public let caches: URL

    public init(support: URL, caches: URL) {
        self.support = support
        self.caches = caches
    }

    /// The directory name of `origin`: SHA-256 of the origin as the host
    /// writes it (`InstanceOrigin.normalize`), in hex.
    public static func key(_ origin: String) -> String {
        SHA256.hash(data: Data(origin.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    public var instancesRoot: URL { support.appendingPathComponent("Instances", isDirectory: true) }

    /// The instance's own directory: its trust store and its Apps' storage.
    public func instance(_ origin: String) -> URL {
        instancesRoot.appendingPathComponent(Self.key(origin), isDirectory: true)
    }

    /// Where the Apps of `account` keep what they save (`AppStorage`).
    public func account(_ account: DeviceAccount) -> URL {
        AppStorage.accountDirectory(instance(account.origin), accountKey: Self.key(account.user))
    }

    public func platformUiPackages(_ origin: String) -> URL {
        caches.appendingPathComponent("PlatformUI/\(Self.key(origin))", isDirectory: true)
    }

    public var platformUiPackagesRoot: URL { caches.appendingPathComponent("PlatformUI", isDirectory: true) }

    public func platformUiStorage(_ role: HostContract.Role) -> URL {
        roleDirectory(role, in: support.appendingPathComponent("PlatformUI", isDirectory: true))
    }

    public func platformUiCache(_ role: HostContract.Role) -> URL {
        roleDirectory(role, in: caches.appendingPathComponent("PlatformUIEngine", isDirectory: true))
    }

    /// The instance's App packages and NSH's caches for its Apps.
    public func apps(_ origin: String) -> URL {
        caches.appendingPathComponent("Apps/\(Self.key(origin))", isDirectory: true)
    }

    private func roleDirectory(_ role: HostContract.Role, in root: URL) -> URL {
        switch role {
        case .picker: return root.appendingPathComponent("picker", isDirectory: true)
        case .signedIn(let origin): return root.appendingPathComponent("instance-\(Self.key(origin))", isDirectory: true)
        }
    }

    /// Every directory kept for the instance, which go with it.
    public func all(_ origin: String) -> [URL] {
        [
            instance(origin), platformUiPackages(origin), platformUiStorage(.signedIn(origin: origin)),
            platformUiCache(.signedIn(origin: origin)), apps(origin),
        ]
    }
}
