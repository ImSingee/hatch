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
            "nshVersion": "0.11.0", "sha256": hasher.hexDigest(), "size": size ?? bytes.count,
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
        let vectors = try Self.vectors()
        let grant = try PlatformUiGrant(reading: XCTUnwrap(vectors["grants"]?["platformUi"]))
        func refusal(
            _ id: String = PlatformUiPackageInfo.nshAppId, _ signed: String? = nil, hosts: ClosedRange<Int> = 1...1,
            header: String = #"{"app":{"id":"dev.hatch.app.platform-ui"},"capabilities":{"picker":true}}"#
        ) -> PlatformUiRefusal? {
            PlatformUiCheck.refusal(
                verifiedId: id, verifiedVersion: signed ?? version, described: info, hostMajors: hosts,
                package: Self.package(header: header), hostGrant: grant)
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
        XCTAssertEqual(refusal(header: #"{"capabilities":{"fs":{"read":["/"]}}}"#), .exceedsGrant(path: "fs.read"))
        XCTAssertEqual(refusal(header: #"{"capabilities":{"openUrl":{}}}"#), .exceedsGrant(path: "openUrl.schemes"))
        XCTAssertEqual(
            refusal(header: #"{"capabilities":{"clipboard":false,"clipboard":true}}"#),
            .duplicateKey(path: "capabilities.clipboard"))
        // No declaration lets a package do anything; bytes that are no package say nothing.
        XCTAssertEqual(refusal(header: #"{"app":{}}"#), .undeclaredCapabilities)
        XCTAssertEqual(
            PlatformUiCheck.refusal(
                verifiedId: PlatformUiPackageInfo.nshAppId, verifiedVersion: version, described: info, hostMajors: 1...1,
                package: Data("not a package".utf8), hostGrant: grant), .unreadableHeader)
        // No instance signs a package in format 1.
        var first = Self.package(header: #"{"capabilities":{}}"#)
        XCTAssertNoThrow(try PlatformUiCheck.declaredCapabilities(ofPackage: first).get())
        first[4] = 1
        XCTAssertThrowsError(try PlatformUiCheck.declaredCapabilities(ofPackage: first).get())
        // The host's grant as it ships it, as JSON.
        XCTAssertNotNil(PlatformUiGrant(json: Data(#"{"picker":true,"openUrl":{"schemes":["https"]}}"#.utf8)))
        XCTAssertNil(PlatformUiGrant(json: Data(#"{"picker":true,"picker":false}"#.utf8)))
        XCTAssertNil(PlatformUiGrant(json: Data(#"{"bluetooth":true}"#.utf8)))
    }

    /// `packages/hatch-platform-ui/grant-vectors.json`, which the
    /// TypeScript and Kotlin checks run too.
    static func vectors() throws -> StrictJSON {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        while dir.path != "/" {
            let file = dir.appendingPathComponent("packages/hatch-platform-ui/grant-vectors.json")
            if FileManager.default.fileExists(atPath: file.path) { return try StrictJSON.read(Data(contentsOf: file)) }
            dir.deleteLastPathComponent()
        }
        throw CocoaError(.fileNoSuchFile)
    }

    /// A package laid out as NSH 0.11.0 writes one: `NSHP`, format 2, the
    /// header's length, the header, the files, a signature.
    static func package(header: String) -> Data {
        let json = Data(header.utf8)
        var bytes = Data("NSHP".utf8) + Data([2, 0, 0, 0])
        withUnsafeBytes(of: UInt32(json.count).littleEndian) { bytes.append(contentsOf: $0) }
        return bytes + json + Data(count: 64)
    }

    func testReadsCapabilitiesAsNshDoes() throws {
        let vectors = try Self.vectors()
        let keys = try XCTUnwrap(vectors["keys"]?.members)
        XCTAssertEqual(Set(keys.map(\.key)), Set(PlatformUiGrant.keys.keys))
        for member in keys {
            guard case .array(let names) = member.value else { return XCTFail(member.key) }
            XCTAssertEqual(
                names.map { if case .string(let s) = $0 { return s } else { return "" } },
                PlatformUiGrant.keys[member.key], member.key)
        }
        guard case .array(let cases) = vectors["capabilities"] else { return XCTFail("capabilities") }
        XCTAssertFalse(cases.isEmpty)
        for vector in cases {
            var grantName = "platformUi"
            if case .string(let name) = vector["grant"] { grantName = name }
            let grant = try PlatformUiGrant(reading: XCTUnwrap(vectors["grants"]?[grantName]))
            var excess: String?
            if case .string(let path) = vector["excess"] { excess = path }
            let declared = try XCTUnwrap(vector["declared"])
            XCTAssertEqual(
                PlatformUiCheck.grantExcess(declared: declared, grant: grant), excess,
                "\(PlatformUiGrant.canonical(declared)) against \(grantName)")
        }
    }

    func testRefusesAHeaderThatIsNotPlainJsonOrHasAKeyTwice() throws {
        let vectors = try Self.vectors()
        let grant = try PlatformUiGrant(reading: XCTUnwrap(vectors["grants"]?["platformUi"]))
        guard case .array(let headers) = vectors["headers"] else { return XCTFail("headers") }
        XCTAssertFalse(headers.isEmpty)
        for vector in headers {
            guard case .string(let header) = vector["header"] else { return XCTFail("header") }
            let expected: String
            if case .string(let path) = vector["duplicate"] {
                expected = "duplicate \(path)"
            } else if vector["unreadable"] != nil {
                expected = "unreadable"
            } else if vector["undeclared"] != nil {
                expected = "undeclared"
            } else if case .string(let path) = vector["excess"] {
                expected = "excess \(path)"
            } else {
                expected = "excess none"
            }
            let outcome: String
            switch PlatformUiCheck.declaredCapabilities(ofPackage: Self.package(header: header)) {
            case .success(let declared):
                outcome = "excess \(PlatformUiCheck.grantExcess(declared: declared, grant: grant) ?? "none")"
            case .failure(.duplicateKey(let path)): outcome = "duplicate \(path)"
            case .failure(.unreadableHeader): outcome = "unreadable"
            case .failure(.undeclaredCapabilities): outcome = "undeclared"
            case .failure(let other): outcome = "\(other)"
            }
            XCTAssertEqual(outcome, expected, header)
        }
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
