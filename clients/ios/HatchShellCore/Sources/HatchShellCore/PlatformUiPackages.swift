import Foundation
import HatchAppCore

/// Where an instance's platform UI package and its trust material come from
/// (`PlatformClient` with the instance's session).
public protocol PlatformUiSource: Sendable {
    /// `GetPlatformUiPackage` with `description_only`.
    func describe() async throws -> PlatformUiPackageInfo
    /// The description and the bytes, whole and matching its size and SHA-256.
    func download() async throws -> (PlatformUiPackageInfo, Data)
    /// `GetAppRuntimeTrust`.
    func runtimeTrust() async throws -> RuntimeTrust
}

/// What an engine for an instance runs.
public enum PlatformUiChoice {
    /// The app's own copy.
    case builtIn
    /// The instance's package, verified, with the description it came with.
    case instance(OpenedPackage, PlatformUiPackageInfo)
}

/// What a background refresh found.
public enum PlatformUiRefresh: Equatable, Sendable {
    /// The cached package is what the instance serves.
    case current
    /// A newer package passed every check; it runs from the next start.
    case staged
    /// The instance has no package for hosts: the cache was dropped, and the
    /// next start runs the built-in copy.
    case dropped
    /// The new trust material refuses the package that runs: stop its engine.
    case revoked
}

/// The instance's copy of the platform UI on this device
/// (`docs/platform-ui-host.md`, "The instance's package"): the package that
/// last passed every check, per instance, started at once and checked against
/// the instance in the background.
///
/// Per instance, `<cacheRoot>/<key>/` holds each verified package by its
/// SHA-256 (`<sha256>.nshpkg`) and `current.json`, the description of the one
/// a start runs. The package an engine runs stays on disk while it runs, so
/// a revocation can be checked against it; a start removes the others.
@MainActor
public final class PlatformUiPackages {
    /// The instance's trust store (`InstanceTrust`, shared with its Apps).
    public typealias TrustFor = (String) -> InstanceTrust

    private let cacheRoot: URL
    private let trust: TrustFor
    private let hostGrant: PlatformUiGrant
    private let hostMajors: ClosedRange<Int>
    /// The app's version: a package refused by one version may pass the
    /// next one's checks.
    private let hostVersion: String
    /// How long a refresh waits for the description and the trust material.
    private let budget: TimeInterval

    public init(
        cacheRoot: URL, trust: @escaping TrustFor, hostGrant: PlatformUiGrant, hostMajors: ClosedRange<Int>,
        hostVersion: String, budget: TimeInterval = 5
    ) {
        self.cacheRoot = cacheRoot
        self.trust = trust
        self.hostGrant = hostGrant
        self.hostMajors = hostMajors
        self.hostVersion = hostVersion
        self.budget = budget
    }

    // MARK: - The cache

    private func directory(_ origin: String) -> URL {
        let key = URL(string: origin).map(InstanceKey.of) ?? "invalid"
        return cacheRoot.appendingPathComponent(key, isDirectory: true)
    }

    private func file(_ origin: String, _ sha256: String) -> URL {
        directory(origin).appendingPathComponent("\(sha256).nshpkg")
    }

    private func currentFile(_ origin: String) -> URL {
        directory(origin).appendingPathComponent("current.json")
    }

    /// The description of the cached package, if its file is there.
    public func cached(_ origin: String) -> PlatformUiPackageInfo? {
        guard let data = try? Data(contentsOf: currentFile(origin)),
            let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
            let info = PlatformUiPackageInfo(json: object), Self.isDigest(info.sha256),
            FileManager.default.fileExists(atPath: file(origin, info.sha256).path)
        else { return nil }
        return info
    }

    /// Drops the cached package: the next start runs the built-in copy. A
    /// package an engine runs keeps its file until the next start.
    public func drop(_ origin: String) {
        try? FileManager.default.removeItem(at: currentFile(origin))
    }

    /// The package of `sha256` did not start, or failed a check: it is
    /// dropped, and not downloaded again while the instance serves it and
    /// this version of the app runs.
    public func refuse(_ origin: String, sha256: String) {
        if cached(origin)?.sha256 == sha256 { drop(origin) }
        var digests = refused(origin)
        guard !digests.contains(sha256) else { return }
        digests.append(sha256)
        let record: [String: Any] = ["hostVersion": hostVersion, "digests": Array(digests.suffix(8))]
        try? FileManager.default.createDirectory(at: directory(origin), withIntermediateDirectories: true)
        try? JSONSerialization.data(withJSONObject: record).write(to: refusedFile(origin), options: .atomic)
    }

    private func refusedFile(_ origin: String) -> URL {
        directory(origin).appendingPathComponent("refused.json")
    }

    /// The digests this version of the app refused for the instance.
    private func refused(_ origin: String) -> [String] {
        guard let data = try? Data(contentsOf: refusedFile(origin)),
            let record = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
            record["hostVersion"] as? String == hostVersion
        else { return [] }
        return record["digests"] as? [String] ?? []
    }

    /// Forgets everything kept for the instance.
    public func remove(_ origin: String) {
        try? FileManager.default.removeItem(at: directory(origin))
    }

    private static func isDigest(_ text: String) -> Bool {
        text.count == 64 && text.allSatisfy { $0.isHexDigit && !$0.isUppercase }
    }

    // MARK: - Starting

    /// What an engine for `origin` starts with, without the network: the
    /// cached package if it still passes every check against the last trust
    /// material applied, else the built-in copy. A cached package that fails
    /// is dropped; one that cannot be checked yet (no material applied) is
    /// kept.
    public func choose(_ origin: String) async -> PlatformUiChoice {
        prune(origin)
        guard let info = cached(origin) else { return .builtIn }
        let package = file(origin, info.sha256)
        do {
            let opened = try await trust(origin).open(package)
            if passes(opened, info, file: package) { return .instance(opened, info) }
            refuse(origin, sha256: info.sha256)
        } catch is PackageRefused {
            refuse(origin, sha256: info.sha256)
        } catch {
            // No material applied yet, or the store did not open: keep it.
        }
        return .builtIn
    }

    /// Removes every package file but the cached one.
    private func prune(_ origin: String) {
        let keep = cached(origin).map { "\($0.sha256).nshpkg" }
        let files = (try? FileManager.default.contentsOfDirectory(at: directory(origin), includingPropertiesForKeys: nil))
            ?? []
        for file in files where file.pathExtension == "nshpkg" && file.lastPathComponent != keep {
            try? FileManager.default.removeItem(at: file)
        }
    }

    /// Checks 3 to 5 ("Verifying it") on a package the store opened.
    private func passes(_ opened: OpenedPackage, _ described: PlatformUiPackageInfo, file: URL) -> Bool {
        guard let bytes = try? Data(contentsOf: file) else { return false }
        return PlatformUiCheck.refusal(
            verifiedId: opened.id, verifiedVersion: opened.version, described: described, hostMajors: hostMajors,
            package: bytes, hostGrant: hostGrant) == nil
    }

    // MARK: - Refreshing

    /// Checks the instance in the background: applies its trust material,
    /// checks the package that runs (`running`, nil for the built-in copy)
    /// and the cached one against it, and downloads and checks a package the
    /// instance serves that differs from the cached one.
    ///
    /// A revocation of the running package is reported at once, before any
    /// download: the caller stops that engine, and the engine that replaces
    /// it fetches the package the instance re-signed, if any, for its next
    /// start.
    ///
    /// Throws when the instance did not answer within the budget, or with an
    /// error that asking again may cure, a failed download included, unless
    /// the trust material it did give revokes the package that runs: the
    /// caller asks again later. A failed download changes nothing; a package
    /// that fails a check is not downloaded again while the instance serves
    /// it.
    public func refresh(
        _ origin: String, source: PlatformUiSource, running: PlatformUiPackageInfo?
    ) async throws -> PlatformUiRefresh {
        // The description first: the instance creates its signing keys on
        // the first package request.
        var described: PlatformUiPackageInfo?
        // A description that fails does not keep the trust material from
        // being applied: the package that runs is checked for revocations
        // first, and the failure reported after.
        var describeFailure: Error?
        do {
            described = try await within(budget) { try await source.describe() }
        } catch let error as PlatformError where Self.isDefinite(error) {
            // The engine that runs keeps running; the next start runs the
            // built-in copy. A package that runs is still checked against
            // the trust material below.
            drop(origin)
            guard running != nil else { return .dropped }
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            describeFailure = error
        }
        let material = try await within(budget) { try await source.runtimeTrust() }
        try await trust(origin).apply(material)

        // Revocations, checked without the builds accepted since: a newer
        // build accepted after this one started does not stop it.
        var revoked = false
        if let running, (try? await check(origin, running, acceptedBuilds: false)) == false {
            revoked = true
        }
        var cachedRefused = false
        if let cached = cached(origin) {
            let passes = cached.sha256 == running?.sha256 ? !revoked : (try? await check(origin, cached)) != false
            if !passes {
                refuse(origin, sha256: cached.sha256)
                cachedRefused = true
            }
        }
        // A revoked package must not keep the session while a replacement
        // downloads.
        if revoked { return .revoked }
        if let describeFailure { throw describeFailure }
        guard var described else { return .dropped }
        if cachedRefused {
            // The instance may serve the package re-signed since.
            if let again = try? await within(budget, { try await source.describe() }) { described = again }
        }
        if described.sha256 != cached(origin)?.sha256, !refused(origin).contains(described.sha256),
            try await stage(origin, source: source)
        {
            return .staged
        }
        return .current
    }

    /// Whether the store still takes the package of `info`; nil when its
    /// file is gone or the store could not be asked.
    private func check(_ origin: String, _ info: PlatformUiPackageInfo, acceptedBuilds: Bool = true) async throws
        -> Bool?
    {
        let package = file(origin, info.sha256)
        guard FileManager.default.fileExists(atPath: package.path) else { return nil }
        do {
            let opened = try await trust(origin).probe(package, acceptedBuilds: acceptedBuilds)
            return passes(opened, info, file: package)
        } catch is PackageRefused {
            return false
        }
    }

    /// Downloads the instance's package into a staging file, checks it in a
    /// copy of the store and then the rest, and only then accepts it in the
    /// store and makes it the cached package. False when the package was
    /// refused or the instance serves none; throws when asking again may
    /// succeed (the download or a write failed).
    private func stage(_ origin: String, source: PlatformUiSource) async throws -> Bool {
        let dir = directory(origin)
        let staging = dir.appendingPathComponent("staging-\(UUID().uuidString).nshpkg")
        defer { try? FileManager.default.removeItem(at: staging) }
        do {
            let (info, bytes) = try await source.download()
            guard Self.isDigest(info.sha256) else { return false }
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            try bytes.write(to: staging, options: .atomic)
            let trust = trust(origin)
            let opened: OpenedPackage
            do {
                opened = try await trust.probe(staging)
            } catch is PackageRefused {
                refuse(origin, sha256: info.sha256)
                return false
            }
            guard passes(opened, info, file: staging) else {
                refuse(origin, sha256: info.sha256)
                return false
            }
            let target = file(origin, info.sha256)
            try? FileManager.default.removeItem(at: target)
            try FileManager.default.moveItem(at: staging, to: target)
            // Records the build: older ones are refused from now on.
            _ = try await trust.open(target)
            try JSONSerialization.data(withJSONObject: info.json).write(to: currentFile(origin), options: .atomic)
            return true
        } catch let error as PlatformError where Self.isDefinite(error) {
            drop(origin)
            return false
        }
    }

    /// An answer that holds until the instance changes: it has no package
    /// for hosts, or it is older than the method.
    static func isDefinite(_ error: PlatformError) -> Bool {
        error.code == "unimplemented" || error.publicCode == "PLATFORM_UI_UNAVAILABLE"
    }
}

/// The answer the instance did not give in time.
public struct PlatformUiTimeout: Error {}

/// `body`, or `PlatformUiTimeout` after `seconds`.
func within<T: Sendable>(_ seconds: TimeInterval, _ body: @escaping @Sendable () async throws -> T) async throws -> T {
    try await withThrowingTaskGroup(of: T.self) { group in
        group.addTask { try await body() }
        group.addTask {
            try await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
            throw PlatformUiTimeout()
        }
        defer { group.cancelAll() }
        return try await group.next()!
    }
}
