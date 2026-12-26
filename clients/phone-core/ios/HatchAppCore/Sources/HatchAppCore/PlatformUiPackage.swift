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

extension PlatformUiPackageInfo {
    /// The description as the instance sends it (`json`), for a host that
    /// keeps it with its cached package.
    public init?(json object: [String: Any]) {
        guard let info = Self.parse(object) else { return nil }
        self = info
    }

    /// The fields `init(json:)` reads.
    public var json: [String: Any] {
        [
            "nshAppId": nshAppId, "version": version, "build": build,
            "hostApi": ["major": hostApiMajor, "minor": hostApiMinor], "nshVersion": nshVersion, "sha256": sha256,
            "size": size, "keyId": keyId,
        ]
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
    /// Its header is not plain JSON (`StrictJSON`), or the bytes are no package.
    case unreadableHeader
    /// Its header has a key twice, at `path`: readers keep either copy.
    case duplicateKey(path: String)
    /// Its signed header declares no capabilities, which NSH reads as everything.
    case undeclaredCapabilities
    /// It declares a capability the host's grant does not allow, at `path`
    /// (`fs.read`, `openUrl.schemes`), or one NSH 0.11.0 would not read whole.
    case exceedsGrant(path: String)
}

/// The checks a host makes once the instance's trust store opened the
/// package, which checked its signature, release key, revocations, build
/// and runtime: that it is the platform UI the instance described, built for
/// a contract the host serves, declaring no more than the host grants it.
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
    /// `verifiedVersion` are what the trust store read from it, `package`
    /// the very bytes it verified, `hostMajors` the contract majors the host
    /// serves and `hostGrant` the grant the host runs the platform UI under
    /// (its built-in copy's `nsh.json` `capabilities`).
    public static func refusal(
        verifiedId: String, verifiedVersion: String, described: PlatformUiPackageInfo, hostMajors: ClosedRange<Int>,
        package: Data, hostGrant: PlatformUiGrant
    ) -> PlatformUiRefusal? {
        guard verifiedId == PlatformUiPackageInfo.nshAppId else { return .notThePlatformUi(id: verifiedId) }
        guard verifiedVersion == described.version else { return .versionMismatch }
        guard let signed = hostApi(ofVersion: verifiedVersion),
            signed.major == described.hostApiMajor, signed.minor == described.hostApiMinor
        else { return .unreadableVersion }
        guard hostMajors.contains(signed.major) else { return .unsupportedContract(major: signed.major) }
        switch declaredCapabilities(ofPackage: package) {
        case .failure(let refusal): return refusal
        case .success(let declared):
            return grantExcess(declared: declared, grant: hostGrant).map { .exceedsGrant(path: $0) }
        }
    }

    /// The capabilities a package's header declares, read strictly
    /// (`StrictJSON`). The header is read without checking its signature:
    /// pass only bytes the trust store verified, whose signature covers it.
    public static func declaredCapabilities(ofPackage package: Data) -> Result<StrictJSON, PlatformUiRefusal> {
        // `NSHP`, format 2 (u16 LE), 2 reserved bytes, the header's length
        // (u32 LE), the header (UTF-8 JSON), the files, a 64-byte signature.
        let prefix = [UInt8](package.prefix(12))
        guard prefix.count == 12, prefix[0..<4].elementsEqual([0x4E, 0x53, 0x48, 0x50]),
            prefix[4] == 2, prefix[5] == 0
        else { return .failure(.unreadableHeader) }
        let length = Int(prefix[8]) | Int(prefix[9]) << 8 | Int(prefix[10]) << 16 | Int(prefix[11]) << 24
        guard length <= 16 << 20, 12 + length <= package.count - 64 else { return .failure(.unreadableHeader) }
        let start = package.startIndex + 12
        return capabilities(ofHeader: package.subdata(in: start..<start + length))
    }

    /// `declaredCapabilities(ofPackage:)` for a header's JSON.
    public static func capabilities(ofHeader header: Data) -> Result<StrictJSON, PlatformUiRefusal> {
        let value: StrictJSON
        do {
            value = try StrictJSON.read(header)
        } catch StrictJSON.Failure.duplicateKey(let path) {
            return .failure(.duplicateKey(path: path))
        } catch {
            return .failure(.unreadableHeader)
        }
        guard value.members != nil else { return .failure(.unreadableHeader) }
        guard let capabilities = value["capabilities"] else { return .failure(.undeclaredCapabilities) }
        return .success(capabilities)
    }

    /// The first thing `declared` allows that `grant` does not, as a path
    /// (`openUrl.schemes`, `windows.max`), or nil when `grant` covers all of
    /// it (`PlatformUiGrant`).
    public static func grantExcess(declared: StrictJSON, grant: PlatformUiGrant) -> String? {
        do {
            return try PlatformUiGrant(reading: declared).excess(over: grant)
        } catch let refused as PlatformUiGrant.Refused {
            return refused.path
        } catch {
            return "capabilities"
        }
    }
}

/// A hasher for a stream that carries no bytes.
struct NoHasher: PackageHasher {
    mutating func update(_ data: Data) {}
    func hexDigest() -> String { "" }
}
