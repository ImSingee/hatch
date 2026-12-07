import Foundation

/// `PlatformUiPackage`, the first message of `ServerService.GetPlatformUiPackage`:
/// the platform UI package the instance serves (`docs/platform-ui-host.md`,
/// "The instance's package").
public struct PlatformUiPackageInfo: Sendable, Equatable {
    /// The id of the platform UI, built-in and served: no App's package has it.
    public static let nshAppId = "dev.hatch.app.platform-ui"

    public let nshAppId: String
    /// `<release>+hostapi.<major>.<minor>.<commit>`; the package header signs it.
    public let version: String
    public let build: Int
    /// The host contract it was built for: it runs on a host that serves `hostApiMajor`.
    public let hostApiMajor: Int
    public let hostApiMinor: Int
    public let nshVersion: String
    public let sha256: String
    public let size: Int
    public let keyId: String

    static func parse(_ object: [String: Any]) -> PlatformUiPackageInfo? {
        func int(_ value: Any?) -> Int? { (value as? NSNumber)?.intValue }
        let hostApi = object["hostApi"] as? [String: Any]
        guard let nshAppId = object["nshAppId"] as? String, let version = object["version"] as? String,
            let build = int(object["build"]), let major = int(hostApi?["major"]),
            let sha256 = object["sha256"] as? String, let size = int(object["size"])
        else { return nil }
        return PlatformUiPackageInfo(
            nshAppId: nshAppId, version: version, build: build, hostApiMajor: major,
            hostApiMinor: int(hostApi?["minor"]) ?? 0, nshVersion: object["nshVersion"] as? String ?? "",
            sha256: sha256.lowercased(), size: size, keyId: object["keyId"] as? String ?? "")
    }
}

/// Why a host runs its built-in platform UI instead of a package the trust
/// store verified.
public enum PlatformUiRefusal: Error, Equatable, Sendable {
    /// The verified package is not the platform UI.
    case notThePlatformUi(id: String)
    /// Its signed version is not the one the instance described.
    case versionMismatch
    /// Its signed version names no host contract (or another than described).
    case unreadableVersion
    /// The host does not serve the contract major it needs.
    case unsupportedContract(major: Int)
}

/// The checks a host makes once the instance's trust store opened the
/// package, which checked its signature, release key, revocations, build
/// and runtime: that it is the platform UI the instance described, built for
/// a contract the host serves.
public enum PlatformUiCheck {
    /// The host contract a platform UI version names, or nil. ASCII only,
    /// as the TypeScript and Kotlin readers read it.
    public static func hostApi(ofVersion version: String) -> (major: Int, minor: Int)? {
        let whole = NSRange(version.startIndex..., in: version)
        guard let match = versionPattern.firstMatch(in: version, range: whole), match.range == whole,
            let majorRange = Range(match.range(at: 1), in: version),
            let minorRange = Range(match.range(at: 2), in: version),
            let major = Int(version[majorRange]), let minor = Int(version[minorRange])
        else { return nil }
        return (major, minor)
    }

    /// `<release>+hostapi.<major>.<minor>.<commit>` (`scripts/identity.ts`).
    private static let versionPattern = try! NSRegularExpression(
        pattern:
            #"\A[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?\+hostapi\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(?:[0-9a-f]{12}|dev)\z"#
    )

    /// Nil when the host may start the package: `verifiedId` and
    /// `verifiedVersion` are what the trust store read from it,
    /// `hostMajors` the contract majors the host serves.
    public static func refusal(
        verifiedId: String, verifiedVersion: String, described: PlatformUiPackageInfo, hostMajors: ClosedRange<Int>
    ) -> PlatformUiRefusal? {
        guard verifiedId == PlatformUiPackageInfo.nshAppId else { return .notThePlatformUi(id: verifiedId) }
        guard verifiedVersion == described.version else { return .versionMismatch }
        guard let signed = hostApi(ofVersion: verifiedVersion),
            signed.major == described.hostApiMajor, signed.minor == described.hostApiMinor
        else { return .unreadableVersion }
        guard hostMajors.contains(signed.major) else { return .unsupportedContract(major: signed.major) }
        return nil
    }
}

/// A hasher for a stream that carries no bytes.
struct NoHasher: PackageHasher {
    mutating func update(_ data: Data) {}
    func hexDigest() -> String { "" }
}
