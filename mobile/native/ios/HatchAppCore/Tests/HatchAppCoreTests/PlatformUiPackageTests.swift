import Foundation
import XCTest

@testable import HatchAppCore

/// The instance's platform UI package as a host reads and checks it
/// (`docs/platform-ui-host.md`, "The instance's package").
final class PlatformUiPackageTests: XCTestCase {
    let version = "0.1.0+hostapi.1.1.30741956de20"

    func frame(_ object: Any, end: Bool = false) -> Data {
        var out = PlatformClient.envelope(try! JSONSerialization.data(withJSONObject: object))
        if end { out[0] = 0x02 }
        return out
    }

    func description(_ bytes: Data, size: Int? = nil) -> [String: Any] {
        var hasher = SumHasher()
        hasher.update(bytes)
        return [
            "nshAppId": PlatformUiPackageInfo.nshAppId, "version": version, "build": 3,
            "hostApi": ["major": 1, "minor": 1], "commit": "30741956de20bfd3f603085a9257ad08589096b5",
            "nshVersion": "0.7.0", "sha256": hasher.hexDigest(), "size": size ?? bytes.count,
            "keyId": "0123456789abcdef", "bytecode": true,
        ]
    }

    func described() throws -> PlatformUiPackageInfo {
        try XCTUnwrap(PlatformUiPackageInfo.parse(description(Data([1]))))
    }

    func testReadsThePackageAndItsDescriptionAlone() throws {
        let bytes = Data((0..<700).map { UInt8($0 % 241) })
        var body = frame(["package": description(bytes)])
        body.append(frame(["chunk": bytes.prefix(300).base64EncodedString()]))
        body.append(frame(["chunk": bytes.suffix(from: 300).base64EncodedString()]))
        body.append(frame([String: Any](), end: true))
        let (info, data) = try PlatformClient.readPlatformUiPackage(body, hasher: SumHasher())
        XCTAssertEqual(data, bytes)
        XCTAssertEqual(info.build, 3)
        XCTAssertEqual([info.hostApiMajor, info.hostApiMinor], [1, 1])
        XCTAssertEqual(info.version, version)

        // A truncated download is refused.
        var short = frame(["package": description(bytes, size: bytes.count + 1)])
        short.append(frame(["chunk": bytes.base64EncodedString()]))
        short.append(frame([String: Any](), end: true))
        XCTAssertThrowsError(try PlatformClient.readPlatformUiPackage(short, hasher: SumHasher()))

        // `description_only`: the description, and no bytes.
        var alone = frame(["package": description(bytes)])
        alone.append(frame([String: Any](), end: true))
        let (only, none) = try PlatformClient.readStream(
            alone, hasher: NoHasher(), describe: PlatformUiPackageInfo.parse, bytes: nil)
        XCTAssertEqual(only, info)
        XCTAssertTrue(none.isEmpty)
        XCTAssertThrowsError(
            try PlatformClient.readStream(body, hasher: NoHasher(), describe: PlatformUiPackageInfo.parse, bytes: nil))
    }

    func testAnInstanceWithoutThePackageSaysSo() {
        let body = frame(
            [
                "error": [
                    "code": "failed_precondition", "message": "This instance has no usable platform UI package.",
                    "details": [["type": "hatch.platform.v1.PublicError", "debug": ["code": "PLATFORM_UI_UNAVAILABLE"]]],
                ]
            ], end: true)
        XCTAssertThrowsError(try PlatformClient.readPlatformUiPackage(body, hasher: SumHasher())) { error in
            XCTAssertEqual((error as? PlatformError)?.publicCode, "PLATFORM_UI_UNAVAILABLE")
        }
    }

    func testStartsOnlyThePlatformUiItWasDescribedOnAContractTheHostServes() throws {
        let info = try described()
        func refusal(
            _ id: String = PlatformUiPackageInfo.nshAppId, _ signed: String? = nil, hosts: ClosedRange<Int> = 1...1,
            package: Data? = nil
        ) -> PlatformUiRefusal? {
            PlatformUiCheck.refusal(
                verifiedId: id, verifiedVersion: signed ?? version, described: info, hostMajors: hosts,
                package: package ?? Self.package(declaring: Self.grant), hostGrant: Self.grant)
        }
        XCTAssertNil(refusal())
        XCTAssertNil(refusal(hosts: 1...2))
        // An App's package, though the same root signed it.
        XCTAssertEqual(refusal("dev.hatch.app.notes"), .notThePlatformUi(id: "dev.hatch.app.notes"))
        // Another version than described (an older cached copy, say).
        XCTAssertEqual(refusal(PlatformUiPackageInfo.nshAppId, "0.1.0+hostapi.1.0.30741956de20"), .versionMismatch)
        // A host that serves only contract 2.
        XCTAssertEqual(refusal(hosts: 2...2), .unsupportedContract(major: 1))
        // Signed by the instance, declaring more than the host grants the platform UI.
        var widened = Self.grant
        widened["fs"] = ["read": ["/"], "write": []]
        XCTAssertEqual(refusal(package: Self.package(declaring: widened)), .exceedsGrant(path: "fs.read"))
        widened = Self.grant
        widened["webview"] = [String: Any]()
        XCTAssertEqual(refusal(package: Self.package(declaring: widened)), .exceedsGrant(path: "webview"))
        // Declaring less is fine: an older UI.
        XCTAssertNil(refusal(package: Self.package(declaring: ["host": ["hatch.host.hello"]])))
        // No declaration lets a package do anything; an unreadable header says nothing.
        XCTAssertEqual(refusal(package: Self.package(declaring: nil)), .undeclaredCapabilities)
        XCTAssertEqual(refusal(package: Data("not a package".utf8)), .undeclaredCapabilities)
    }

    /// The grant of the host's built-in copy, as `platformUiCapabilities` writes it.
    static let grant: [String: Any] = [
        "network": ["hosts": ["*"], "http": []],
        "process": ["execute": [], "exit": false, "env": []],
        "fs": ["read": [], "write": []],
        "statusBar": false,
        "clipboard": false,
        "picker": true,
        "host": ["hatch.host.hello", "hatch.theme.get"],
        "openUrl": ["schemes": ["https", "http", "mailto"]],
    ]

    /// A package laid out as NSH 0.7.0 writes one: `NSHP`, format 1, the
    /// header's length, the header, the files, a signature.
    static func package(declaring capabilities: Any?) -> Data {
        var header: [String: Any] = ["app": ["id": PlatformUiPackageInfo.nshAppId], "files": []]
        if let capabilities { header["capabilities"] = capabilities }
        let json = try! JSONSerialization.data(withJSONObject: header)
        var bytes = Data("NSHP".utf8) + Data([1, 0, 0, 0])
        withUnsafeBytes(of: UInt32(json.count).littleEndian) { bytes.append(contentsOf: $0) }
        return bytes + json + Data(count: 64)
    }

    func testReadsGrantsAsTheBuildDoes() {
        // The vectors of `packages/hatch-platform-ui/test/grant.test.ts`.
        let vectors: [(Any?, String?)] = [
            (Self.grant, nil),
            (["network": ["hosts": ["*"]], "host": ["hatch.host.hello"], "picker": true], nil),
            (["fs": ["read": []], "process": ["exit": false]], nil),
            (["network": ["hosts": ["instance.example.test"]]], nil),
            (["clipboard": true], "clipboard"),
            (["statusBar": true], "statusBar"),
            (["fs": ["read": ["/"]]], "fs.read"),
            (["process": ["execute": ["sh"]]], "process.execute"),
            (["host": ["hatch.host.hello", "hatch.rpc"]], "host"),
            (["openUrl": ["schemes": ["https", "file"]]], "openUrl.schemes"),
            (["webview": [String: Any]()], "webview"),
            (["webview": ["hosts": []]], "webview"),
            (["webview": ["hosts": [], "runtimeOrigin": true]], "webview"),
            (nil, "capabilities"),
            ([Any](), "capabilities"),
        ]
        for (declared, excess) in vectors {
            XCTAssertEqual(
                PlatformUiCheck.grantExcess(declared: declared, grant: Self.grant), excess, "\(String(describing: declared))")
        }
        XCTAssertEqual(
            PlatformUiCheck.grantExcess(
                declared: ["network": ["hosts": ["*"]]], grant: ["network": ["hosts": ["instance.example.test"]]]),
            "network.hosts")
        XCTAssertEqual(
            PlatformUiCheck.grantExcess(
                declared: ["webview": ["hosts": [], "runtimeOrigin": true]], grant: ["webview": ["hosts": []]]),
            "webview.runtimeOrigin")
    }

    func testReadsTheHostContractASignedVersionNames() {
        XCTAssertEqual(PlatformUiCheck.hostApi(ofVersion: version).map { [$0.major, $0.minor] }, [1, 1])
        XCTAssertEqual(PlatformUiCheck.hostApi(ofVersion: "1.2.0-rc.1+hostapi.2.0.dev").map { [$0.major, $0.minor] }, [2, 0])
        for other in [
            "1.0.0", "0.1.0+hostapi.1.1", "0.1.0+hostapi.01.1.30741956de20", "0.1.0+hostapi.1.1.30741956DE20",
            "0.1.0+hostapi.1.1.30741956de20.x", "v0.1.0+hostapi.1.1.dev", "0.1+hostapi.1.1.dev",
            // The same vectors as scripts/identity.ts and the Kotlin core read.
            "0.1.0-+hostapi.1.1.dev", "0.1.0-\u{e9}+hostapi.1.1.dev", "0.1.0-rc_1+hostapi.1.1.dev",
            "1\u{301}.1.0+hostapi.1.1.dev", "\u{660}.1.0+hostapi.1.1.dev", "0.1.0+hostapi.\u{661}.1.dev",
            "0.1.0+hostapi.1000000.1.dev", "0.1.0+hostapi.1.1.dev\n",
        ] {
            XCTAssertNil(PlatformUiCheck.hostApi(ofVersion: other), other)
        }
    }
}
