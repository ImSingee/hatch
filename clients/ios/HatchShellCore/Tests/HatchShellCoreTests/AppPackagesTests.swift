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
        var package = FakePackage(build: 1, id: "dev.hatch.app.a1")
        var appId = "a1"
        var deployment = "d1"
        var downloadError: Error?
        var gate: Gate?
        /// Holds the next answer with the trust material, read before.
        var trustGate: Gate?
        var calls: [String] = []
        /// How long each description may take.
        var timeouts: [TimeInterval] = []
        /// Deployed anew while the package downloads.
        var deployedMeanwhile: String?
        /// Why the instance no longer describes the App once that happened.
        var undescribed: Error?
        var grants = NativeGrants.parse(nil)

        var app: AppDescription {
            AppDescription(
                appId: appId, slug: "notes", name: "Notes", runtime: "native", packageBuild: Int(package.build),
                deploymentId: deployment, rpcMethods: [:], hasData: false, nativeGrants: grants)
        }

        func describe(_ appId: String, timeout: TimeInterval) async throws -> AppDescription {
            calls.append("describe")
            timeouts.append(timeout)
            if let undescribed, deployment == deployedMeanwhile { throw undescribed }
            return app
        }

        func runtimeTrust() async throws -> RuntimeTrust {
            calls.append("trust")
            let material = try await trust.runtimeTrust()
            let held = trustGate
            trustGate = nil
            try await held?.wait()
            return material
        }

        func download(_ appId: String, to file: URL) async throws -> AppPackageInfo {
            calls.append("download")
            try await gate?.wait()
            if let downloadError { throw downloadError }
            if let deployedMeanwhile { deployment = deployedMeanwhile }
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
        try await packages.open("a1", source.app, source: source).package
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
            atPath: root.appendingPathComponent("apps/a1").path)
        XCTAssertEqual(kept, ["2.nshpkg"])
    }

    func testLoadsOfOneAppOpenedTogetherBothOpen() async throws {
        // Two placements of a widget start before the App is cached: the
        // second waits, then opens what the first downloaded.
        let gate = Gate()
        source.gate = gate
        let first = Task { try await self.open() }
        await gate.waiting()
        let second = Task { try await self.open() }
        await Task.yield()
        gate.open()
        let opened = try await [first.value, second.value]
        XCTAssertEqual(opened.map(\.build), [1, 1])
        XCTAssertEqual(source.calls.filter { $0 == "download" }.count, 1)
        let kept = try FileManager.default.contentsOfDirectory(atPath: root.appendingPathComponent("apps/a1").path)
        XCTAssertEqual(kept, ["1.nshpkg"])
    }

    /// The instance's side of another App, `id`.
    private func another(_ id: String) -> Source {
        let source = Source()
        source.appId = id
        source.package.id = "dev.hatch.app.\(id)"
        return source
    }

    func testALateAnswerNeverBringsBackARootTheInstanceDropped() async throws {
        // One App's open read the roots before the instance dropped one of
        // them, and its answer comes after another App's newer one.
        let gate = Gate()
        source.trustGate = gate
        source.trust.roots = ["root", "dropped"]
        let late = Task { try await self.open() }
        await gate.waiting()
        let other = another("a2")
        let newer = Task { _ = try await self.packages.open("a2", other.app, source: other) }
        for _ in 0..<200 where trust.savedRoots != ["root"] { await Task.yield() }
        gate.open()
        _ = try await late.value
        try await newer.value
        XCTAssertEqual(trust.savedRoots, ["root"])
    }

    func testOpensWaitingForTheTrustMaterialShareTheNextAnswer() async throws {
        let gate = Gate()
        source.trustGate = gate
        let first = Task { try await self.open() }
        await gate.waiting()
        let others = ["a2", "a3", "a4"].map(another)
        let waiting = others.map { other in
            Task { _ = try await self.packages.open(other.appId, other.app, source: other) }
        }
        for _ in 0..<50 { await Task.yield() }
        // One closed meanwhile does not wait for the answer.
        waiting[2].cancel()
        let closed = await code { try await waiting[2].value }
        XCTAssertNotNil(closed)
        gate.open()
        _ = try await first.value
        try await waiting[0].value
        try await waiting[1].value
        XCTAssertEqual(others.flatMap(\.calls).filter { $0 == "trust" }.count, 1)
    }

    func testARefreshCancelledJustBeforeItsTurnAsksNothingAndPassesTheTurnOn() async throws {
        let trust: InstanceTrust = trust
        let material = try await source.runtimeTrust()
        var asked: [String] = []
        var waiting: Task<Void, Error>?
        try await trust.refresh({ material }) { _ in
            waiting = Task { try await trust.refresh({ asked.append("cancelled"); return material }) { _ in } }
            for _ in 0..<50 { await Task.yield() }
            // Its turn comes before the cancellation could take it out of the line.
            waiting?.cancel()
        }
        do {
            try await waiting?.value
            XCTFail("a cancelled refresh went on")
        } catch is CancellationError {}
        try await trust.refresh({ asked.append("next"); return material }) { _ in }
        XCTAssertEqual(asked, ["next"])
    }

    func testAnAppIdFromTheInstanceNeverBecomesAPathOutsideTheCache() async throws {
        // Something beside the cache that a prune must not reach.
        let victim = root.appendingPathComponent("victim")
        try FileManager.default.createDirectory(at: victim, withIntermediateDirectories: true)
        try Data("keep".utf8).write(to: victim.appendingPathComponent("instances.json"))
        source.appId = "../victim"
        let described = await code { _ = try await self.open() }
        let requested = await code { _ = try await self.packages.open("../victim", self.source.app, source: self.source) }
        XCTAssertEqual(described, "not_found")
        XCTAssertEqual(requested, "not_found")
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: victim.path), ["instances.json"])
        XCTAssertFalse(source.calls.contains("download"))
    }

    func testAPackageSignedForAnotherAppDoesNotOpen() async throws {
        for id in ["dev.hatch.app.a2", "dev.hatch.app.platform-ui"] {
            source.package.id = id
            let refused = await code { _ = try await self.open() }
            XCTAssertEqual(refused, "untrusted_package", id)
        }
        source.package.id = "dev.hatch.app.a1"
        _ = try await open()
    }

    /// One of them comes from within the load, for an App deployed anew
    /// meanwhile.
    func testEveryDescriptionOfATasksAppHasTheTasksTime() async throws {
        source.grants = NativeGrants.parse([["capability": BackgroundTasks.capability, "params": [String: Any]()]])
        source.deployedMeanwhile = "d9"
        _ = try await packages.openHeadless("a1", capability: BackgroundTasks.capability, source: source)
        XCTAssertEqual(source.timeouts, [6, 6, 6])
    }

    /// An instance that stops answering within the load is as unreachable
    /// as before it: its other tasks are left out.
    func testAnInstanceThatStopsAnsweringWithinTheLoadIsUnreachable() async throws {
        source.grants = NativeGrants.parse([["capability": BackgroundTasks.capability, "params": [String: Any]()]])
        source.deployedMeanwhile = "d9"
        source.undescribed = PlatformUiTimeout()
        do {
            _ = try await packages.openHeadless("a1", capability: BackgroundTasks.capability, source: source)
            XCTFail("opened")
        } catch {
            XCTAssertEqual(BackgroundTaskResult(.refused(error), accepted: false), .unreachable)
        }
    }

    func testNamesTheNshAppIdAsTheInstanceSigns() {
        XCTAssertEqual(AppPackages.nshAppId("habit-tracker"), "dev.hatch.app.habitx2dtracker")
        XCTAssertEqual(AppPackages.nshAppId("box"), "dev.hatch.app.box78")
        XCTAssertEqual(AppPackages.nshAppId("01m8f6110hdf7rm7hbgrh239ae"), "dev.hatch.app.01m8f6110hdf7rm7hbgrh239ae")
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

    /// An App's open that applies a newer revocation list says so, so the
    /// platform UI package that runs from the same store is checked again
    /// at once; an open with nothing new to revoke says nothing.
    func testAnOpenThatAppliesANewerRevocationListReportsIt() async throws {
        var revoking = 0
        trust.revoking = { _ in revoking += 1 }
        _ = try await open()
        XCTAssertEqual(revoking, 0)
        source.trust.revoke("k9")
        _ = try await open()
        XCTAssertEqual(revoking, 1)
        _ = try await open()
        XCTAssertEqual(revoking, 1)
    }

    /// The build that runs is refused once its key is revoked, not because a
    /// newer build was accepted since; one whose file is gone cannot be
    /// checked, which counts as revoked.
    func testTellsWhetherARunningBuildIsRevoked() async throws {
        let running = try await packages.open("a1", source.app, source: source).running
        var revoked = await packages.revoked(running)
        XCTAssertFalse(revoked)
        let kept = root.appendingPathComponent("apps/a1/1.nshpkg")
        let bytes = try Data(contentsOf: kept)
        source.package.build = 2
        _ = try await open()
        revoked = await packages.revoked(running)
        XCTAssertTrue(revoked)
        try bytes.write(to: kept)
        revoked = await packages.revoked(running)
        XCTAssertFalse(revoked)
        source.trust.revoke("k1")
        try await trust.apply(source.trust.runtimeTrust())
        revoked = await packages.revoked(running)
        XCTAssertTrue(revoked)
    }

    /// The instance signs a build again after its key was revoked, and an open
    /// downloads it: what runs is still the revoked one, though the file of
    /// its build number passes now.
    func testABuildSignedAgainDoesNotClearTheOneThatRuns() async throws {
        let running = try await packages.open("a1", source.app, source: source).running
        XCTAssertEqual(running.build, 1)
        source.trust.revoke("k1")
        source.package.key = "k2"
        let again = try await packages.open("a1", source.app, source: source).running
        XCTAssertEqual(again.build, running.build)
        var revoked = await packages.revoked(running)
        XCTAssertTrue(revoked)
        revoked = await packages.revoked(again)
        XCTAssertFalse(revoked)
    }

    /// A list the store took but could not save still ends what runs on a
    /// key it revokes: the check is given the list itself.
    func testARevocationTheStoreCouldNotSaveStillCounts() async throws {
        source.trust.revoke("k9")
        let running = try await packages.open("a1", source.app, source: source).running
        let state = root.appendingPathComponent("instance/trust/nsh-trust.json")
        try FileManager.default.setAttributes([.posixPermissions: 0o444], ofItemAtPath: state.path)
        var given: String?
        trust.revoking = { given = $0 }
        source.trust.revoke("k1")
        let material = try await source.trust.runtimeTrust()
        do {
            try await trust.apply(material)
            XCTFail("the list was saved")
        } catch {}
        XCTAssertEqual(given, material.revocations)
        let revoked = await packages.revoked(running, revocations: given)
        XCTAssertTrue(revoked)
    }

    /// A root the instance dropped is not trusted again from the file kept
    /// before, when the new roots could not be kept.
    func testARootTheInstanceDroppedIsNotTrustedAgainWhenItCouldNotBeKept() async throws {
        let running = try await packages.open("a1", source.app, source: source).running
        let state = root.appendingPathComponent("instance/trust").path
        try FileManager.default.setAttributes([.posixPermissions: 0o555], ofItemAtPath: state)
        defer { try? FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: state) }
        do {
            try await trust.apply(
                RuntimeTrust(initialized: true, roots: ["root2"], revocations: nil, revocationSequence: 0))
            XCTFail("the roots were kept")
        } catch {}
        let revoked = await packages.revoked(running)
        XCTAssertTrue(revoked)
    }

    /// The builds cached before stay until a newer one passed the store: a
    /// download it refuses deletes only itself.
    func testARefusedDownloadLeavesTheCachedBuilds() async throws {
        _ = try await open()
        let cached = root.appendingPathComponent("apps/a1/1.nshpkg")
        XCTAssertTrue(FileManager.default.fileExists(atPath: cached.path))
        source.package.build = 2
        source.package.root = "elsewhere"
        let refused = await code { _ = try await self.open() }
        XCTAssertEqual(refused, "untrusted_package")
        XCTAssertEqual(
            try FileManager.default.contentsOfDirectory(atPath: cached.deletingLastPathComponent().path), ["1.nshpkg"])
        // A build that passes replaces it.
        source.package.root = "root"
        _ = try await open()
        XCTAssertEqual(
            try FileManager.default.contentsOfDirectory(atPath: cached.deletingLastPathComponent().path), ["2.nshpkg"])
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
        let load = Task { try await packages.open("a1", source.app, source: source) }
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
