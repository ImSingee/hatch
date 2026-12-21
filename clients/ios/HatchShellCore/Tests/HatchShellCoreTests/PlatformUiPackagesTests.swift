import CryptoKit
import HatchAppCore
import XCTest

@testable import HatchShellCore

/// The instance's copy of the platform UI on the device
/// (`docs/platform-ui-host.md`, "The instance's package"): what a start runs,
/// and what a background refresh changes, for each row of the fallback table.
@MainActor
final class PlatformUiPackagesTests: XCTestCase {
    static let origin = "https://hatch.example.com"
    nonisolated static let grant = #"{"host":["hatch.host.hello"]}"#

    var root: URL!
    var source: FakeSource!
    var trusts: [String: InstanceTrust] = [:]
    var packages: PlatformUiPackages!
    /// Runs inside every store's `openPackage`, before it reads the file.
    var onOpen: (@MainActor @Sendable () async -> Void)?
    /// Every store fails to read what it opens (an I/O error, no verdict).
    var storesFail = false

    override func setUp() async throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("ui-packages-\(UUID().uuidString)")
        source = FakeSource()
        packages = try makePackages(hostBuild: "1")
    }

    func cacheDirectory(_ origin: String) -> URL {
        root.appendingPathComponent("cache/\(InstanceDirectories.key(origin))")
    }

    /// The packages as a build of the app sees them, over the same files.
    func makePackages(hostBuild: String) throws -> PlatformUiPackages {
        let trustRoot = root.appendingPathComponent("instances")
        let source = source!
        return PlatformUiPackages(
            directory: { [unowned self] in self.cacheDirectory($0) },
            trust: { [unowned self] origin in
                if let trust = self.trusts[origin] { return trust }
                let trust = InstanceTrust(
                    directory: trustRoot.appendingPathComponent(InstanceDirectories.key(origin)),
                    makeStore: { [unowned self] in
                        let store = try FakeStore(directory: $0)
                        store.onOpen = self.onOpen
                        store.fails = self.storesFail
                        return store
                    })
                self.trusts[origin] = trust
                return trust
            },
            hostGrant: try PlatformUiGrant(reading: try StrictJSON.read(Data(Self.grant.utf8))),
            hostMajors: 1...1, hostBuild: hostBuild,
            // The budget runs out at once for an instance that hangs, and
            // never otherwise.
            sleep: { _ in
                if !source.hangs { try await Task.sleep(nanoseconds: 60_000_000_000) }
            })
    }

    override func tearDown() async throws {
        try? FileManager.default.removeItem(at: root)
    }

    func version(_ choice: PlatformUiChoice) -> String? {
        if case .instance(let opened, _) = choice { return opened.version }
        return nil
    }

    /// What a start runs now: the instance's package version, nil for the
    /// built-in copy.
    func assertStarts(_ expected: String?, file: StaticString = #filePath, line: UInt = #line) async {
        let started = version(await packages.choose(Self.origin))
        XCTAssertEqual(started, expected, file: file, line: line)
    }

    func testRunsTheBuiltInCopyUntilAPackagePassedEveryCheck() async throws {
        let first = await packages.choose(Self.origin)
        XCTAssertNil(version(first))
        source.serve(FakePackage(build: 1))
        let refreshed = try await packages.refresh(Self.origin, source: source, running: nil)
        XCTAssertEqual(refreshed, .staged)
        await assertStarts(FakePackage(build: 1).version)
    }

    func testAsksForTheDescriptionBeforeTheTrustMaterial() async throws {
        // The instance creates its signing keys on the first package request.
        source.serve(FakePackage(build: 1))
        _ = try await packages.refresh(Self.origin, source: source, running: nil)
        XCTAssertEqual(Array(source.calls.prefix(2)), ["describe", "trust"])
    }

    func testStartsTheCachedPackageWithoutTheNetwork() async throws {
        source.serve(FakePackage(build: 1))
        _ = try await packages.refresh(Self.origin, source: source, running: nil)
        source.offline = true
        source.calls = []
        await assertStarts(FakePackage(build: 1).version)
        XCTAssertEqual(source.calls, [])
    }

    func testAnInstanceWithoutAPackageDropsTheCacheAndLeavesTheEngineRunning() async throws {
        for error in [
            PlatformError(code: "failed_precondition", publicCode: "PLATFORM_UI_UNAVAILABLE", message: "none"),
            PlatformError(code: "unimplemented", message: "older"),
            // An instance older than the procedure answers 404.
            PlatformError(code: "not_found", message: "no such procedure"),
        ] {
            source.serve(FakePackage(build: 1))
            _ = try await packages.refresh(Self.origin, source: source, running: nil)
            guard case .instance(_, let running) = await packages.choose(Self.origin) else {
                return XCTFail("the package did not start")
            }
            source.describeError = error
            let refreshed = try await packages.refresh(Self.origin, source: source, running: running)
            XCTAssertEqual(refreshed, .dropped)
            await assertStarts(nil)
            source.describeError = nil
        }
    }

    func testAnUnreachableInstanceKeepsTheCachedPackage() async throws {
        source.serve(FakePackage(build: 1))
        _ = try await packages.refresh(Self.origin, source: source, running: nil)
        for error: Error in [
            URLError(.notConnectedToInternet),
            PlatformError(code: "aborted", publicCode: "PLATFORM_UI_CHANGED", message: "changed"),
        ] {
            source.describeError = error
            do {
                _ = try await packages.refresh(Self.origin, source: source, running: nil)
                XCTFail("a transient failure was not reported")
            } catch {}
            await assertStarts(FakePackage(build: 1).version)
        }
        source.describeError = nil
        source.hangs = true
        do {
            _ = try await packages.refresh(Self.origin, source: source, running: nil)
            XCTFail("a slow instance was waited for")
        } catch is PlatformUiTimeout {}
        await assertStarts(FakePackage(build: 1).version)
    }

    func testAPackageThatFailsACheckIsNotCachedAndDoesNotRetireTheCachedOne() async throws {
        source.serve(FakePackage(build: 1))
        _ = try await packages.refresh(Self.origin, source: source, running: nil)
        var garbage = FakePackage(build: 2).info.json
        garbage["sha256"] = String(repeating: "f", count: 64)
        for refused in [
            FakePackage(build: 2, capabilities: #"{"host":["hatch.host.hello","hatch.host.files"]}"#).served,
            FakePackage(build: 2, capabilities: nil).served,
            FakePackage(build: 2, hostApi: 2).served,
            FakePackage(build: 2, id: "dev.hatch.app.other").served,
            (PlatformUiPackageInfo(json: garbage)!, Data("not a package".utf8)),
        ] {
            source.served = refused
            let refreshed = try await packages.refresh(Self.origin, source: source, running: nil)
            XCTAssertEqual(refreshed, .current)
            // Build 2 was never accepted: build 1 still opens.
            await assertStarts(FakePackage(build: 1).version)
            // Not downloaded again while the instance serves it.
            source.calls = []
            _ = try await packages.refresh(Self.origin, source: source, running: nil)
            XCTAssertFalse(source.calls.contains("download"))
        }
    }

    func testAPackageThatDidNotStartRunsNoMoreUntilTheInstanceOrTheAppChanges() async throws {
        source.serve(FakePackage(build: 1))
        _ = try await packages.refresh(Self.origin, source: source, running: nil)
        guard case .instance(_, let running) = await packages.choose(Self.origin) else {
            return XCTFail("the package did not start")
        }
        packages.refuse(Self.origin, sha256: running.sha256)
        await assertStarts(nil)
        source.calls = []
        _ = try await packages.refresh(Self.origin, source: source, running: nil)
        XCTAssertFalse(source.calls.contains("download"))
        await assertStarts(nil)
        // Another version of the app tries it again.
        packages = try makePackages(hostBuild: "2")
        let found1 = try await packages.refresh(Self.origin, source: source, running: nil)
        XCTAssertEqual(found1, .staged)
        await assertStarts(FakePackage(build: 1).version)
        // So does a new package from the instance.
        packages.refuse(Self.origin, sha256: running.sha256)
        source.serve(FakePackage(build: 2))
        let found2 = try await packages.refresh(Self.origin, source: source, running: nil)
        XCTAssertEqual(found2, .staged)
        await assertStarts(FakePackage(build: 2).version)
    }

    /// Damages the cached package's file on disk, as storage can.
    func damageCachedFile() throws {
        guard let info = packages.cached(Self.origin) else { return XCTFail("no cached package") }
        let file = cacheDirectory(Self.origin).appendingPathComponent("\(info.sha256).nshpkg")
        var bytes = try Data(contentsOf: file)
        bytes[bytes.count / 2] ^= 0xFF
        try bytes.write(to: file)
    }

    func testADamagedCachedPackageIsDownloadedAgainNotRefused() async throws {
        source.serve(FakePackage(build: 1))
        _ = try await packages.refresh(Self.origin, source: source, running: nil)
        // Found at a start: the built-in copy runs, and the next refresh
        // downloads the same package again.
        try damageCachedFile()
        await assertStarts(nil)
        source.calls = []
        let again = try await packages.refresh(Self.origin, source: source, running: nil)
        XCTAssertEqual(again, .staged)
        XCTAssertTrue(source.calls.contains("download"))
        await assertStarts(FakePackage(build: 1).version)
        // Found by a refresh while the package runs: the engine starts again
        // on what passes, and the package is downloaded again.
        guard case .instance(_, let running) = await packages.choose(Self.origin) else {
            return XCTFail("the package did not start")
        }
        try damageCachedFile()
        source.calls = []
        let revoked = try await packages.refresh(Self.origin, source: source, running: running)
        XCTAssertEqual(revoked, .revoked)
        let next = try await packages.refresh(Self.origin, source: source, running: nil)
        XCTAssertEqual(next, .staged)
        XCTAssertTrue(source.calls.contains("download"))
        await assertStarts(FakePackage(build: 1).version)
    }

    func testAPackageARefreshPutInPlaceOfADamagedOneBeingReadStays() async throws {
        source.serve(FakePackage(build: 1))
        _ = try await packages.refresh(Self.origin, source: source, running: nil)
        try damageCachedFile()
        // A start read the damaged file; before it judges what it read, a
        // refresh downloads the same package again, to the same path.
        var refreshed: PlatformUiRefresh?
        packages.readCachedPackage = { [unowned self] in
            self.packages.readCachedPackage = nil
            refreshed = try? await self.packages.refresh(Self.origin, source: self.source, running: nil)
        }
        await assertStarts(nil)
        XCTAssertEqual(refreshed, .staged)
        // The new file and the description naming it are still there.
        XCTAssertEqual(packages.cached(Self.origin)?.sha256, FakePackage(build: 1).info.sha256)
        source.offline = true
        await assertStarts(FakePackage(build: 1).version)
    }

    func testANewerBuildStagedWhileAnOlderRunsDoesNotStopIt() async throws {
        source.serve(FakePackage(build: 1))
        _ = try await packages.refresh(Self.origin, source: source, running: nil)
        guard case .instance(_, let running) = await packages.choose(Self.origin) else {
            return XCTFail("the package did not start")
        }
        source.serve(FakePackage(build: 2))
        let found3 = try await packages.refresh(Self.origin, source: source, running: running)
        XCTAssertEqual(found3, .staged)
        // Back in the foreground with build 1 still running.
        source.calls = []
        let found4 = try await packages.refresh(Self.origin, source: source, running: running)
        XCTAssertEqual(found4, .current)
        XCTAssertFalse(source.calls.contains("download"))
        await assertStarts(FakePackage(build: 2).version)
    }

    func testAnOlderBuildThanOneAcceptedIsRefused() async throws {
        source.serve(FakePackage(build: 3))
        _ = try await packages.refresh(Self.origin, source: source, running: nil)
        source.serve(FakePackage(build: 2))
        _ = try await packages.refresh(Self.origin, source: source, running: nil)
        await assertStarts(FakePackage(build: 3).version)
    }

    func testARevocationStopsTheRunningPackageBeforeItsReplacementDownloads() async throws {
        source.serve(FakePackage(build: 1, key: "k1"))
        _ = try await packages.refresh(Self.origin, source: source, running: nil)
        guard case .instance(_, let running) = await packages.choose(Self.origin) else {
            return XCTFail("the package did not start")
        }
        // The key is revoked and the instance re-signs the same build.
        source.revoke("k1")
        source.serve(FakePackage(build: 1, key: "k2"))
        source.calls = []
        let refreshed = try await packages.refresh(Self.origin, source: source, running: running)
        XCTAssertEqual(refreshed, .revoked)
        XCTAssertFalse(source.calls.contains("download"))
        // The engine that replaces it runs the built-in copy and fetches the
        // re-signed package for the next start.
        await assertStarts(nil)
        let next = try await packages.refresh(Self.origin, source: source, running: nil)
        XCTAssertEqual(next, .staged)
        guard case .instance(let opened, _) = await packages.choose(Self.origin) else {
            return XCTFail("the re-signed package did not start")
        }
        XCTAssertEqual(opened.handle as? String, "k2")
    }

    /// A revocation an App's open applied to the shared store stops the
    /// package that runs without asking the instance again.
    func testARevocationAppliedOnThisDeviceStopsTheRunningPackage() async throws {
        source.serve(FakePackage(build: 1, key: "k1"))
        _ = try await packages.refresh(Self.origin, source: source, running: nil)
        guard case .instance(_, let running) = await packages.choose(Self.origin) else {
            return XCTFail("the package did not start")
        }
        let notRevoked = await packages.revokedHere(Self.origin, running: running)
        XCTAssertFalse(notRevoked)
        source.revoke("k1")
        try await trusts[Self.origin]!.apply(try await source.runtimeTrust())
        source.calls = []
        let revoked = await packages.revokedHere(Self.origin, running: running)
        XCTAssertTrue(revoked)
        XCTAssertTrue(source.calls.isEmpty)
        await assertStarts(nil)
    }

    /// A running package whose file can no longer be checked counts as
    /// revoked there too, as a refresh counts it, without the instance.
    func testARunningPackageThatCannotBeCheckedOnThisDeviceCountsAsRevoked() async throws {
        source.serve(FakePackage(build: 1, key: "k1"))
        _ = try await packages.refresh(Self.origin, source: source, running: nil)
        guard case .instance(_, let running) = await packages.choose(Self.origin) else {
            return XCTFail("the package did not start")
        }
        try damageCachedFile()
        source.calls = []
        let revoked = await packages.revokedHere(Self.origin, running: running)
        XCTAssertTrue(revoked)
        XCTAssertTrue(source.calls.isEmpty)
        // Not refused for good: the next refresh downloads it again.
        let next = try await packages.refresh(Self.origin, source: source, running: nil)
        XCTAssertEqual(next, .staged)
    }

    func testARevocationStopsTheRunningPackageWhenItsDescriptionFails() async throws {
        source.serve(FakePackage(build: 1, key: "k1"))
        _ = try await packages.refresh(Self.origin, source: source, running: nil)
        guard case .instance(_, let running) = await packages.choose(Self.origin) else {
            return XCTFail("the package did not start")
        }
        source.revoke("k1")
        source.describeError = PlatformError(code: "aborted", publicCode: "PLATFORM_UI_CHANGED", message: "changed")
        let refreshed = try await packages.refresh(Self.origin, source: source, running: running)
        XCTAssertEqual(refreshed, .revoked)
        await assertStarts(nil)
    }

    func testARevocationStopsTheRunningPackageWhenTheInstanceServesNoneAnyMore() async throws {
        source.serve(FakePackage(build: 1, key: "k1"))
        _ = try await packages.refresh(Self.origin, source: source, running: nil)
        guard case .instance(_, let running) = await packages.choose(Self.origin) else {
            return XCTFail("the package did not start")
        }
        source.revoke("k1")
        source.describeError = PlatformError(
            code: "failed_precondition", publicCode: "PLATFORM_UI_UNAVAILABLE", message: "none")
        let found5 = try await packages.refresh(Self.origin, source: source, running: running)
        XCTAssertEqual(found5, .revoked)
        await assertStarts(nil)
    }

    func testADownloadThatFailsIsReportedSoItIsTriedAgain() async throws {
        source.serve(FakePackage(build: 1))
        source.downloadFails = true
        do {
            _ = try await packages.refresh(Self.origin, source: source, running: nil)
            XCTFail("a failed download was reported as a check that reached the instance")
        } catch {}
        await assertStarts(nil)
        source.downloadFails = false
        let again = try await packages.refresh(Self.origin, source: source, running: nil)
        XCTAssertEqual(again, .staged)
        await assertStarts(FakePackage(build: 1).version)
    }

    func testRemovingAnInstanceForgetsItsPackageAndTrust() async throws {
        source.serve(FakePackage(build: 2))
        _ = try await packages.refresh(Self.origin, source: source, running: nil)
        await packages.remove(Self.origin)
        await trusts.removeValue(forKey: Self.origin)!.remove()
        await assertStarts(nil)
        // A new store accepts an older build again.
        source.serve(FakePackage(build: 1))
        _ = try await packages.refresh(Self.origin, source: source, running: nil)
        await assertStarts(FakePackage(build: 1).version)
    }
}

extension PlatformUiPackagesTests {
    func testAPackageLargerThanTheHostTakesIsRefusedBeforeItDownloads() async throws {
        var large = FakePackage(build: 1).info.json
        large["size"] = PlatformUiPackages.maxSize + 1
        source.served = (PlatformUiPackageInfo(json: large)!, FakePackage(build: 1).bytes)
        let refreshed = try await packages.refresh(Self.origin, source: source, running: nil)
        XCTAssertEqual(refreshed, .current)
        XCTAssertFalse(source.calls.contains("download"))
        await assertStarts(nil)
    }

    func testARunningPackageThatCannotBeCheckedAnyMoreCountsAsRevoked() async throws {
        source.serve(FakePackage(build: 1))
        _ = try await packages.refresh(Self.origin, source: source, running: nil)
        guard case .instance(_, let running) = await packages.choose(Self.origin) else {
            return XCTFail("the package did not start")
        }
        // The system purged the caches while it ran.
        try FileManager.default.removeItem(at: cacheDirectory(Self.origin))
        let refreshed = try await packages.refresh(Self.origin, source: source, running: running)
        XCTAssertEqual(refreshed, .revoked)
    }

    func testARunningPackageTheStoreCouldNotCheckStopsButIsNotRefused() async throws {
        source.serve(FakePackage(build: 1))
        _ = try await packages.refresh(Self.origin, source: source, running: nil)
        guard case .instance(_, let running) = await packages.choose(Self.origin) else {
            return XCTFail("the package did not start")
        }
        trusts = [:]
        storesFail = true
        let refreshed = try await packages.refresh(Self.origin, source: source, running: running)
        XCTAssertEqual(refreshed, .revoked)
        // Once the store reads again, the same package starts.
        trusts = [:]
        storesFail = false
        await assertStarts(FakePackage(build: 1).version)
    }

    func testAPackageWhoseFileWasPurgedIsDownloadedAgain() async throws {
        source.serve(FakePackage(build: 1))
        _ = try await packages.refresh(Self.origin, source: source, running: nil)
        // The system purged the file and kept its description.
        try FileManager.default.removeItem(
            at: cacheDirectory(Self.origin).appendingPathComponent("\(FakePackage(build: 1).info.sha256).nshpkg"))
        let refreshed = try await packages.refresh(Self.origin, source: source, running: nil)
        XCTAssertEqual(refreshed, .staged)
        await assertStarts(FakePackage(build: 1).version)
    }

    func testAPackageTheStoreCouldNotReadIsKeptNotRefused() async throws {
        source.serve(FakePackage(build: 1))
        _ = try await packages.refresh(Self.origin, source: source, running: nil)
        trusts = [:]
        storesFail = true
        await assertStarts(nil)
        trusts = [:]
        storesFail = false
        await assertStarts(FakePackage(build: 1).version)
    }

    func testAStartWhileAPackageDownloadsLeavesTheDownloadAlone() async throws {
        source.serve(FakePackage(build: 1))
        let packages = packages!
        // A start prunes the cache while the download is being checked.
        onOpen = { packages.prune(Self.origin) }
        let refreshed = try await packages.refresh(Self.origin, source: source, running: nil)
        XCTAssertEqual(refreshed, .staged)
    }

    func testARootTheInstanceDroppedOpensNothingAnyMore() async throws {
        source.serve(FakePackage(build: 1))
        _ = try await packages.refresh(Self.origin, source: source, running: nil)
        await assertStarts(FakePackage(build: 1).version)
        // The instance replaced its root: what it signed under the old one
        // opens no more, without a relaunch.
        try await trusts[Self.origin]!.apply(
            RuntimeTrust(initialized: true, roots: ["root2"], revocations: nil, revocationSequence: 0))
        await assertStarts(nil)
    }

    func testADownloadTheInstanceNoLongerServesDropsTheCache() async throws {
        source.serve(FakePackage(build: 1))
        _ = try await packages.refresh(Self.origin, source: source, running: nil)
        source.serve(FakePackage(build: 2))
        source.downloadError = PlatformError(
            code: "failed_precondition", publicCode: "PLATFORM_UI_UNAVAILABLE", message: "none")
        let refreshed = try await packages.refresh(Self.origin, source: source, running: nil)
        XCTAssertEqual(refreshed, .dropped)
        await assertStarts(nil)
    }

    func testRemovingAnInstanceWaitsForTheRefreshUnderWayAndKeepsNothing() async throws {
        source.serve(FakePackage(build: 1))
        let gate = Gate()
        source.downloadGate = gate
        let packages = packages!
        let source = source!
        let refresh = Task { try await packages.refresh(Self.origin, source: source, running: nil) }
        await gate.waiting()
        let removed = expectation(description: "removed")
        let early = expectation(description: "removed before the refresh ended")
        early.isInverted = true
        let removal = Task {
            await packages.remove(Self.origin)
            early.fulfill()
            removed.fulfill()
        }
        // The refresh is still downloading: the removal waits for it.
        await fulfillment(of: [early], timeout: 0.3)
        gate.open()
        await fulfillment(of: [removed], timeout: 5)
        await removal.value
        do {
            _ = try await refresh.value
            XCTFail("a refresh of a removed instance went on")
        } catch is CancellationError {}
        XCTAssertFalse(FileManager.default.fileExists(atPath: cacheDirectory(Self.origin).path))
    }
}

/// The directories kept per instance.
final class InstanceDirectoriesTests: XCTestCase {
    func testTheFirstBuildsDirectoriesMoveToTheirSHA256Names() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("dirs-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        let directories = InstanceDirectories(
            support: root.appendingPathComponent("support"), caches: root.appendingPathComponent("caches"))
        let origin = "https://hatch.example.com", other = "https://other.example.com"
        let old = InstanceKey.of(URL(string: origin)!)
        let files = FileManager.default
        let legacy = [
            directories.support.appendingPathComponent("Instances/\(old)/trust"),
            directories.caches.appendingPathComponent("PlatformUI/\(old)"),
            directories.support.appendingPathComponent("PlatformUI/instance-\(old)"),
            directories.caches.appendingPathComponent("PlatformUIEngine/instance-\(old)"),
        ]
        for directory in legacy { try files.createDirectory(at: directory, withIntermediateDirectories: true) }
        // Already under its new name: kept as it is.
        let kept = directories.platformUiPackages(other)
        try files.createDirectory(at: kept, withIntermediateDirectories: true)
        let oldOther = directories.caches.appendingPathComponent(
            "PlatformUI/\(InstanceKey.of(URL(string: other)!))")
        try files.createDirectory(at: oldOther, withIntermediateDirectories: true)

        directories.migrate([origin, other])

        XCTAssertTrue(files.fileExists(atPath: directories.instance(origin).appendingPathComponent("trust").path))
        XCTAssertTrue(files.fileExists(atPath: directories.platformUiPackages(origin).path))
        XCTAssertTrue(files.fileExists(atPath: directories.platformUiStorage(.signedIn(origin: origin)).path))
        XCTAssertTrue(files.fileExists(atPath: directories.platformUiCache(.signedIn(origin: origin)).path))
        for directory in legacy { XCTAssertFalse(files.fileExists(atPath: directory.path)) }
        XCTAssertTrue(files.fileExists(atPath: kept.path))
        XCTAssertTrue(files.fileExists(atPath: oldOther.path))
        // Removing the instance takes the old directory that stayed too.
        XCTAssertTrue(directories.all(other).map(\.path).contains(oldOther.path))
    }
}

/// When a failed check is tried again.
@MainActor
final class RefreshScheduleTests: XCTestCase {
    func testRetriesFiveSecondsAfterAFailureThenAtMostAMinuteApartUntilOneReaches() async {
        var results = [false, false, false, false, false, false, true]
        var waits: [TimeInterval] = []
        var checks = 0
        let done = expectation(description: "reached")
        let schedule = RefreshSchedule(
            check: {
                checks += 1
                let reached = results.removeFirst()
                if reached { done.fulfill() }
                return reached
            },
            sleep: { waits.append($0) })
        schedule.now()
        await fulfillment(of: [done], timeout: 5)
        XCTAssertEqual(checks, 7)
        XCTAssertEqual(waits, [5, 10, 20, 40, 60, 60])
    }

    /// A nudge while a check runs changes nothing; a recheck (the trust
    /// store applied a newer revocation list meanwhile) checks once more
    /// after it, at once.
    func testARecheckWhileACheckRunsChecksOnceMoreAfterIt() async throws {
        let gate = Gate()
        var checks = 0
        let done = expectation(description: "two checks")
        let schedule = RefreshSchedule(
            check: {
                checks += 1
                if checks == 1 { try? await gate.wait() }
                if checks == 2 { done.fulfill() }
                return true
            },
            // No retry waits: a check that reached the instance ends the run.
            sleep: { _ in XCTFail("no retry expected") })
        schedule.now()
        await gate.waiting()
        schedule.now()
        schedule.recheck()
        schedule.recheck()
        gate.open()
        await fulfillment(of: [done], timeout: 2)
        await schedule.task?.value
        XCTAssertEqual(checks, 2)
        // Idle, a recheck checks now.
        schedule.recheck()
        await schedule.task?.value
        XCTAssertEqual(checks, 3)
        schedule.stop()
    }

    /// A failed check that asks for another (its trust update failed and
    /// reported a newer revocation list) still waits before retrying.
    func testAFailedCheckThatAsksForAnotherKeepsItsWait() async throws {
        var checks = 0
        var schedule: RefreshSchedule!
        let waited = expectation(description: "retry wait")
        let held = Gate()
        schedule = RefreshSchedule(
            check: {
                checks += 1
                if checks > 3 {
                    // Retrying without a wait: end it rather than spin.
                    schedule.stop()
                    XCTFail("a failed check retried at once")
                }
                schedule.recheck()
                return false
            },
            sleep: { wait in
                XCTAssertEqual(wait, RefreshSchedule.firstRetry)
                waited.fulfill()
                try await held.wait()
            })
        schedule.now()
        await fulfillment(of: [waited], timeout: 2)
        XCTAssertEqual(checks, 1)
        schedule.stop()
    }

    func testANudgeChecksAtOnceAndAStoppedScheduleChecksNoMore() async {
        var checks = 0
        let first = expectation(description: "first wait"), second = expectation(description: "second wait")
        var waits = [first, second]
        // Never opened: a wait ends only when its check is cut short.
        let timer = Gate()
        let schedule = RefreshSchedule(
            check: {
                checks += 1
                return false
            },
            sleep: { _ in
                if !waits.isEmpty { waits.removeFirst().fulfill() }
                try await timer.wait()
            })
        schedule.now()
        await fulfillment(of: [first], timeout: 5)
        XCTAssertEqual(checks, 1)
        // Back in the foreground: no waiting out the retry.
        schedule.now()
        await fulfillment(of: [second], timeout: 5)
        XCTAssertEqual(checks, 2)
        schedule.stop()
        schedule.now()
        XCTAssertEqual(checks, 2)
    }
}

/// Whether the instance's package started.
@MainActor
final class StartWatchTests: XCTestCase {
    var failures = 0
    var failed: XCTestExpectation?

    /// A watch whose 20-second timer is `timer`.
    func watch(_ timer: Gate) -> StartWatch {
        StartWatch(
            major: 1, sleep: { _ in try await timer.wait() },
            failed: { [unowned self] in
                failures += 1
                failed?.fulfill()
            })
    }

    func expectFailure() -> XCTestExpectation {
        let expectation = expectation(description: "failed")
        failed = expectation
        return expectation
    }

    /// Runs what the main queue holds: `failed` runs on a later turn.
    func drain() async {
        await withCheckedContinuation { done in DispatchQueue.main.async { done.resume() } }
    }

    func testAHelloForTheHostsMajorStartedIt() async {
        let timer = Gate()
        let watch = watch(timer)
        watch.hello(contractMajor: 1)
        watch.error()
        timer.open()
        await drain()
        XCTAssertEqual(failures, 0)
    }

    func testAnErrorBeforeHelloAWrongMajorOrNoHelloInTimeDidNot() async {
        let errored = watch(Gate())
        let first = expectFailure()
        errored.error()
        errored.error()
        await fulfillment(of: [first], timeout: 5)
        await drain()
        XCTAssertEqual(failures, 1)
        let refused = watch(Gate())
        let second = expectFailure()
        refused.hello(contractMajor: 2)
        await fulfillment(of: [second], timeout: 5)
        XCTAssertEqual(failures, 2)
        let timer = Gate()
        let silent = watch(timer)
        let third = expectFailure()
        timer.open()
        await fulfillment(of: [third], timeout: 5)
        XCTAssertEqual(failures, 3)
        XCTAssertTrue(silent.settled)
    }

    func testAStoppedEngineDecidesNothing() async {
        let watch = watch(Gate())
        watch.cancel()
        watch.error()
        await drain()
        XCTAssertEqual(failures, 0)
    }
}

// MARK: - Fakes

/// A package as the fake store reads it: the NSH package layout (`NSHP`,
/// format 1, the header's length, the header, a 64-byte signature), with the
/// identity the signature would cover in the header.
struct FakePackage {
    var build: UInt64
    var key = "k1"
    var root = "root"
    var capabilities: String? = PlatformUiPackagesTests.grant
    var hostApi = 1
    var id = PlatformUiPackageInfo.nshAppId

    var version: String { "0.1.0+hostapi.\(hostApi).5.0123456789ab" }

    var bytes: Data {
        var header = #"{"id":"\#(id)","version":"\#(version)","build":\#(build),"key":"\#(key)","root":"\#(root)""#
        if let capabilities { header += #","capabilities":\#(capabilities)"# }
        header += "}"
        var out = Data("NSHP".utf8) + Data([1, 0, 0, 0])
        withUnsafeBytes(of: UInt32(header.utf8.count).littleEndian) { out.append(contentsOf: $0) }
        return out + Data(header.utf8) + Data(repeating: 0, count: 64)
    }

    var served: (info: PlatformUiPackageInfo, bytes: Data) { (info, bytes) }

    var info: PlatformUiPackageInfo {
        // The bytes' SHA-256, as the instance describes its package.
        let digest = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
        return PlatformUiPackageInfo(json: [
            "nshAppId": PlatformUiPackageInfo.nshAppId, "version": version, "build": build,
            "hostApi": ["major": hostApi, "minor": 5], "sha256": digest, "size": bytes.count, "keyId": key,
        ])!
    }
}

/// NSH's trust store as far as the host relies on it: roots it is given
/// (kept until it closes), a revocation list (newer only) and the builds it
/// accepted, kept in `nsh-trust.json`; opening a package records its build.
/// A refusal is a `PackageRefused`; a file it cannot read throws as it is.
final class FakeStore: PackageStore {
    let directory: URL
    var roots: Set<String> = []
    var onOpen: (@MainActor @Sendable () async -> Void)?
    var fails = false
    var revocations: [String: Any]?
    var builds: [String: UInt64] = [:]

    init(directory: URL) throws {
        self.directory = directory
        if let data = try? Data(contentsOf: directory.appendingPathComponent("nsh-trust.json")),
            let state = try JSONSerialization.jsonObject(with: data) as? [String: Any]
        {
            revocations = state["revocations"] as? [String: Any]
            builds = (state["builds"] as? [String: NSNumber] ?? [:]).mapValues(\.uint64Value)
        }
    }

    func addRoot(_ publicKey: String) throws { roots.insert(publicKey) }

    func updateRevocations(_ json: String) throws {
        let list = try JSONSerialization.jsonObject(with: Data(json.utf8)) as! [String: Any]
        let have = (revocations?["sequence"] as? Int) ?? 0
        guard (list["sequence"] as? Int ?? 0) > have else { throw URLError(.cannotParseResponse) }
        revocations = list
        try save()
    }

    func openPackage(at file: URL) async throws -> OpenedPackage {
        await onOpen?()
        if fails { throw CocoaError(.fileReadUnknown) }
        let bytes = try Data(contentsOf: file)
        guard bytes.prefix(4) == Data("NSHP".utf8), bytes.count > 76,
            let object = try? JSONSerialization.jsonObject(with: bytes.subdata(in: 12..<(bytes.count - 64)))
                as? [String: Any]
        else { throw PackageRefused("not a package") }
        guard roots.contains(object["root"] as? String ?? "") else { throw PackageRefused("not trusted") }
        let id = object["id"] as! String
        let build = (object["build"] as! NSNumber).uint64Value
        let key = object["key"] as! String
        if (revocations?["keys"] as? [String] ?? []).contains(key) { throw PackageRefused("revoked") }
        if let accepted = builds[id], build < accepted { throw PackageRefused("build \(build) is older than build \(accepted)") }
        builds[id] = max(builds[id] ?? 0, build)
        try save()
        return OpenedPackage(id: id, version: object["version"] as! String, build: build, handle: key as NSString)
    }

    private func save() throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let state: [String: Any] = ["revocations": revocations ?? NSNull(), "builds": builds]
        try JSONSerialization.data(withJSONObject: state).write(to: directory.appendingPathComponent("nsh-trust.json"))
    }
}

/// The instance: the package it serves and its trust material.
final class FakeSource: PlatformUiSource, @unchecked Sendable {
    var served: (info: PlatformUiPackageInfo, bytes: Data)?
    var revokedKeys: [String] = []
    var sequence = 0
    /// The root keys the instance trusts.
    var roots = ["root"]
    var describeError: Error?
    var downloadFails = false
    var downloadError: Error?
    /// Holds the download until the test opens it.
    var downloadGate: Gate?
    var offline = false
    var hangs = false
    var calls: [String] = []

    func serve(_ package: FakePackage) { served = package.served }

    func revoke(_ key: String) {
        revokedKeys.append(key)
        sequence += 1
    }

    private func reach() async throws {
        if offline { throw URLError(.notConnectedToInternet) }
        if hangs { try await Task.sleep(nanoseconds: 10_000_000_000) }
    }

    func describe() async throws -> PlatformUiPackageInfo {
        calls.append("describe")
        try await reach()
        if let describeError { throw describeError }
        guard let served else {
            throw PlatformError(code: "failed_precondition", publicCode: "PLATFORM_UI_UNAVAILABLE", message: "none")
        }
        return served.info
    }

    func download() async throws -> (PlatformUiPackageInfo, Data) {
        calls.append("download")
        try await reach()
        try await downloadGate?.wait()
        if downloadFails { throw URLError(.networkConnectionLost) }
        if let downloadError { throw downloadError }
        return served!
    }

    func runtimeTrust() async throws -> RuntimeTrust {
        calls.append("trust")
        try await reach()
        let list = sequence == 0 ? nil : #"{"sequence":\#(sequence),"keys":["\#(revokedKeys.joined(separator: "\",\""))"]}"#
        return RuntimeTrust(initialized: true, roots: roots, revocations: list, revocationSequence: sequence)
    }
}
