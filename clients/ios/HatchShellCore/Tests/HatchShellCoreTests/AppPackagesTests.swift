import Foundation
import XCTest

@testable import HatchAppCore
@testable import HatchShellCore

/// A native App's package from a played instance, opened in the instance's
/// one trust store.
@MainActor
final class AppPackagesTests: XCTestCase {
    /// The instance's side: GetApp, GetAppRuntimeTrust and GetAppPackage.
    final class Source: AppPackageSource, @unchecked Sendable {
        let trust = FakeSource()
        var package = FakePackage(build: 1, id: "dev.hatch.app.notes")
        var deployment = "d1"
        var downloadError: Error?
        var gate: Gate?
        var calls: [String] = []

        var app: AppDescription {
            AppDescription(
                appId: "a1", slug: "notes", name: "Notes", runtime: "native", packageBuild: Int(package.build),
                deploymentId: deployment, rpcMethods: [:], hasData: false)
        }

        func describe(_ appId: String) async throws -> AppDescription {
            calls.append("describe")
            return app
        }

        func runtimeTrust() async throws -> RuntimeTrust {
            calls.append("trust")
            return try await trust.runtimeTrust()
        }

        func download(_ appId: String, to file: URL) async throws -> AppPackageInfo {
            calls.append("download")
            try await gate?.wait()
            if let downloadError { throw downloadError }
            try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try package.bytes.write(to: file)
            return AppPackageInfo(
                appId: appId, deploymentId: deployment, version: 1, build: Int(package.build), nshAppId: package.id,
                sha256: "", size: package.bytes.count, keyId: package.key)
        }
    }

    var root: URL!
    var source: Source!
    var trust: InstanceTrust!
    var packages: AppPackages!

    override func setUp() async throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("app-packages-\(UUID().uuidString)")
        source = Source()
        trust = InstanceTrust(directory: root.appendingPathComponent("instance"), makeStore: { try FakeStore(directory: $0) })
        packages = AppPackages(directory: root.appendingPathComponent("apps"), trust: trust)
    }

    override func tearDown() async throws {
        try? FileManager.default.removeItem(at: root)
    }

    func open() async throws -> OpenedPackage {
        try await packages.open(source.app, source: source).package
    }

    func code(_ body: () async throws -> Void) async -> String? {
        do {
            try await body()
            return nil
        } catch {
            return (error as? AppOpenFailure)?.code ?? "\(error)"
        }
    }

    func testAppliesTheInstancesTrustThenOpensTheLiveBuildAndKeepsIt() async throws {
        let opened = try await open()
        XCTAssertEqual(opened.build, 1)
        XCTAssertEqual(source.calls, ["trust", "download"])
        XCTAssertEqual(trust.savedRoots, ["root"])
        // The cached build opens without a download.
        source.calls = []
        _ = try await open()
        XCTAssertEqual(source.calls, ["trust"])
        // A new build replaces it.
        source.package.build = 2
        let next = try await open()
        XCTAssertEqual(next.build, 2)
        let kept = try FileManager.default.contentsOfDirectory(
            atPath: root.appendingPathComponent("apps/packages/a1").path)
        XCTAssertEqual(kept, ["2.nshpkg"])
    }

    func testACachedPackageWhoseKeyWasRevokedIsReplacedByTheReSignedOne() async throws {
        _ = try await open()
        source.trust.revoke("k1")
        source.package.key = "k2"
        source.calls = []
        let opened = try await open()
        XCTAssertEqual(opened.handle as? String, "k2")
        XCTAssertEqual(source.calls, ["trust", "download"])
    }

    func testNamesWhyAPackageDidNotOpen() async {
        source.package.root = "elsewhere"
        let untrusted = await code { _ = try await self.open() }
        XCTAssertEqual(untrusted, "untrusted_package")
        source.package.root = "root"
        source.package.build = 5
        _ = try? await open()
        source.package.build = 4
        try? FileManager.default.removeItem(at: root.appendingPathComponent("apps"))
        let older = await code { _ = try await self.open() }
        XCTAssertEqual(older, "incompatible_package")
        source.downloadError = URLError(.networkConnectionLost)
        source.package.build = 6
        let unavailable = await code { _ = try await self.open() }
        XCTAssertEqual(unavailable, "package_unavailable")
    }

    func testRemovingTheInstanceWaitsForALoadAndKeepsNothing() async throws {
        let gate = Gate()
        source.gate = gate
        let packages = packages!
        let source = source!
        let load = Task { try await packages.open(source.app, source: source) }
        await gate.waiting()
        let removed = expectation(description: "removed")
        let early = expectation(description: "removed before the load ended")
        early.isInverted = true
        let removal = Task {
            await packages.remove()
            early.fulfill()
            removed.fulfill()
        }
        await fulfillment(of: [early], timeout: 0.3)
        gate.open()
        await fulfillment(of: [removed], timeout: 5)
        await removal.value
        do {
            _ = try await load.value
            XCTFail("a load for a removed instance went on")
        } catch is CancellationError {}
        XCTAssertFalse(FileManager.default.fileExists(atPath: root.appendingPathComponent("apps").path))
    }
}
