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

    override func setUp() async throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("ui-packages-\(UUID().uuidString)")
        source = FakeSource()
        packages = try makePackages(hostVersion: "1")
    }

    /// The packages as a version of the app sees them, over the same files.
    func makePackages(hostVersion: String) throws -> PlatformUiPackages {
        let trustRoot = root.appendingPathComponent("instances")
        return PlatformUiPackages(
            cacheRoot: root.appendingPathComponent("cache"),
            trust: { [unowned self] origin in
                if let trust = self.trusts[origin] { return trust }
                let trust = InstanceTrust(
                    directory: trustRoot.appendingPathComponent(InstanceKey.of(URL(string: origin)!)),
                    makeStore: { try FakeStore(directory: $0) })
                self.trusts[origin] = trust
                return trust
            },
            hostGrant: try PlatformUiGrant(reading: try StrictJSON.read(Data(Self.grant.utf8))),
            hostMajors: 1...1, hostVersion: hostVersion, budget: 1)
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
        packages = try makePackages(hostVersion: "2")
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
        packages.remove(Self.origin)
        await trusts[Self.origin]!.remove()
        await assertStarts(nil)
        // A new store accepts an older build again.
        source.serve(FakePackage(build: 1))
        _ = try await packages.refresh(Self.origin, source: source, running: nil)
        await assertStarts(FakePackage(build: 1).version)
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

    func testANudgeChecksAtOnceAndAStoppedScheduleChecksNoMore() async {
        var checks = 0
        var sleeping: [CheckedContinuation<Void, Error>] = []
        let schedule = RefreshSchedule(
            check: {
                checks += 1
                return false
            },
            sleep: { _ in try await withCheckedThrowingContinuation { sleeping.append($0) } })
        func settle() async { for _ in 0..<50 { await Task.yield() } }
        schedule.now()
        await settle()
        XCTAssertEqual(checks, 1)
        XCTAssertEqual(sleeping.count, 1)
        // Back in the foreground: no waiting out the retry.
        schedule.now()
        sleeping.removeFirst().resume(throwing: CancellationError())
        await settle()
        XCTAssertEqual(checks, 2)
        schedule.stop()
        sleeping.forEach { $0.resume(throwing: CancellationError()) }
        schedule.now()
        await settle()
        XCTAssertEqual(checks, 2)
    }
}

/// Whether the instance's package started.
@MainActor
final class StartWatchTests: XCTestCase {
    var failures = 0
    var timeout: CheckedContinuation<Void, Error>?

    func watch() async -> StartWatch {
        let watch = StartWatch(
            major: 1, sleep: { [unowned self] _ in try await self.parkTimeout() },
            failed: { [unowned self] in self.failures += 1 })
        await settle()
        return watch
    }

    func parkTimeout() async throws {
        try await withCheckedThrowingContinuation { timeout = $0 }
    }

    func settle() async {
        for _ in 0..<20 { await Task.yield() }
        // `failed` runs on a later turn of the main queue.
        await withCheckedContinuation { done in DispatchQueue.main.async { done.resume() } }
    }

    func testAHelloForTheHostsMajorStartedIt() async {
        let watch = await watch()
        watch.hello(contractMajor: 1)
        watch.error()
        timeout?.resume()
        await settle()
        XCTAssertEqual(failures, 0)
    }

    func testAnErrorBeforeHelloAWrongMajorOrNoHelloInTimeDidNot() async {
        let errored = await watch()
        errored.error()
        errored.error()
        await settle()
        XCTAssertEqual(failures, 1)
        let refused = await watch()
        refused.hello(contractMajor: 2)
        await settle()
        XCTAssertEqual(failures, 2)
        let silent = await watch()
        timeout?.resume()
        await settle()
        XCTAssertEqual(failures, 3)
        XCTAssertTrue(silent.settled)
    }

    func testAStoppedEngineDecidesNothing() async {
        let watch = await watch()
        watch.cancel()
        watch.error()
        await settle()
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
    var capabilities: String? = PlatformUiPackagesTests.grant
    var hostApi = 1
    var id = PlatformUiPackageInfo.nshAppId

    var version: String { "0.1.0+hostapi.\(hostApi).5.0123456789ab" }

    var bytes: Data {
        var header = #"{"id":"\#(id)","version":"\#(version)","build":\#(build),"key":"\#(key)""#
        if let capabilities { header += #","capabilities":\#(capabilities)"# }
        header += "}"
        var out = Data("NSHP".utf8) + Data([1, 0, 0, 0])
        withUnsafeBytes(of: UInt32(header.utf8.count).littleEndian) { out.append(contentsOf: $0) }
        return out + Data(header.utf8) + Data(repeating: 0, count: 64)
    }

    var served: (info: PlatformUiPackageInfo, bytes: Data) { (info, bytes) }

    var info: PlatformUiPackageInfo {
        // A digest of the bytes (FNV-1a, four lanes): every variant differs.
        let digest = (0..<4).map { lane -> String in
            var hash: UInt64 = 0xcbf2_9ce4_8422_2325 &+ UInt64(lane)
            for byte in bytes { hash = (hash ^ UInt64(byte)) &* 0x100_0000_01b3 }
            return String(format: "%016llx", hash)
        }.joined()
        return PlatformUiPackageInfo(json: [
            "nshAppId": PlatformUiPackageInfo.nshAppId, "version": version, "build": build,
            "hostApi": ["major": hostApi, "minor": 5], "sha256": digest, "size": bytes.count, "keyId": key,
        ])!
    }
}

/// NSH's trust store as far as the host relies on it: roots it is given,
/// a revocation list (newer only) and the builds it accepted, kept in
/// `nsh-trust.json`; opening a package records its build.
final class FakeStore: PackageStore {
    let directory: URL
    var roots: Set<String> = []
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
        guard roots.contains("root") else { throw URLError(.userAuthenticationRequired) }
        let bytes = try Data(contentsOf: file)
        guard bytes.prefix(4) == Data("NSHP".utf8), bytes.count > 76 else { throw URLError(.cannotDecodeContentData) }
        let header = bytes.subdata(in: 12..<(bytes.count - 64))
        let object = try JSONSerialization.jsonObject(with: header) as! [String: Any]
        let id = object["id"] as! String
        let build = (object["build"] as! NSNumber).uint64Value
        let key = object["key"] as! String
        if (revocations?["keys"] as? [String] ?? []).contains(key) { throw URLError(.userCancelledAuthentication) }
        if let accepted = builds[id], build < accepted { throw URLError(.dataNotAllowed) }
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
    var describeError: Error?
    var downloadFails = false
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
        if downloadFails { throw URLError(.networkConnectionLost) }
        return served!
    }

    func runtimeTrust() async throws -> RuntimeTrust {
        calls.append("trust")
        try await reach()
        let list = sequence == 0 ? nil : #"{"sequence":\#(sequence),"keys":["\#(revokedKeys.joined(separator: "\",\""))"]}"#
        return RuntimeTrust(initialized: true, roots: ["root"], revocations: list, revocationSequence: sequence)
    }
}
