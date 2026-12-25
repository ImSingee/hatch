import CryptoKit
import Foundation
import HatchAppCore
import OSLog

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
/// Per instance, its directory holds each verified package by its SHA-256
/// (`<sha256>.nshpkg`) and `current.json`, the description of the one a
/// start runs. The package an engine runs stays on disk while it runs, so a
/// revocation can be checked against it; a start removes the others. A
/// package larger than `maxSize` is refused before it downloads.
@MainActor
public final class PlatformUiPackages {
    private static let log = Logger(subsystem: "app.hatch.mobile", category: "platform-ui")
    /// The instance's trust store (`InstanceTrust`, shared with its Apps).
    public typealias TrustFor = (String) -> InstanceTrust

    /// The largest package the host downloads, as the desktop host.
    public static let maxSize = 64 * 1024 * 1024

    private let directory: (String) -> URL
    private let trust: TrustFor
    private let hostGrant: PlatformUiGrant
    private let hostMajors: ClosedRange<Int>
    /// What identifies this build of the app (its built-in copy): a package
    /// refused by one build may pass the next one's checks.
    private let hostBuild: String
    /// How long a refresh waits for the description and the trust material,
    /// and how it waits.
    private let budget: TimeInterval
    private let sleep: @Sendable (TimeInterval) async throws -> Void
    /// Bumped when an instance is removed: a refresh begun before stops at
    /// its next step and writes nothing.
    private var generations: [String: Int] = [:]
    /// Refreshes under way per instance, and who waits for them to end.
    private var underway: [String: Int] = [:]
    private var idle: [String: [CheckedContinuation<Void, Never>]] = [:]
    /// Package files a refresh is staging: a start leaves them alone.
    private var staging: Set<URL> = []
    /// Called when a cached package was read and is not judged yet (tests
    /// replace the file there).
    var readCachedPackage: (() async -> Void)?

    /// `directory` names where an instance's packages are kept
    /// (`InstanceDirectories.platformUiPackages`).
    public init(
        directory: @escaping (String) -> URL, trust: @escaping TrustFor, hostGrant: PlatformUiGrant,
        hostMajors: ClosedRange<Int>, hostBuild: String, budget: TimeInterval = 5,
        sleep: @escaping @Sendable (TimeInterval) async throws -> Void = {
            try await Task.sleep(nanoseconds: UInt64($0 * 1e9))
        }
    ) {
        self.directory = directory
        self.trust = trust
        self.hostGrant = hostGrant
        self.hostMajors = hostMajors
        self.hostBuild = hostBuild
        self.budget = budget
        self.sleep = sleep
    }

    // MARK: - The cache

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
    /// this build of the app runs.
    public func refuse(_ origin: String, sha256: String) {
        if cached(origin)?.sha256 == sha256 { drop(origin) }
        var digests = refused(origin)
        guard !digests.contains(sha256) else { return }
        digests.append(sha256)
        let record: [String: Any] = ["hostBuild": hostBuild, "digests": Array(digests.suffix(8))]
        try? FileManager.default.createDirectory(at: directory(origin), withIntermediateDirectories: true)
        try? JSONSerialization.data(withJSONObject: record).write(to: refusedFile(origin), options: .atomic)
    }

    private func refusedFile(_ origin: String) -> URL {
        directory(origin).appendingPathComponent("refused.json")
    }

    /// The digests this build of the app refused for the instance.
    private func refused(_ origin: String) -> [String] {
        guard let data = try? Data(contentsOf: refusedFile(origin)),
            let record = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
            record["hostBuild"] as? String == hostBuild
        else { return [] }
        return record["digests"] as? [String] ?? []
    }

    /// Forgets everything kept for the instance, once the refreshes under
    /// way for it stopped (they stop at their next step and write nothing).
    public func remove(_ origin: String) async {
        generations[origin, default: 0] += 1
        while underway[origin, default: 0] > 0 {
            await withCheckedContinuation { idle[origin, default: []].append($0) }
        }
        try? FileManager.default.removeItem(at: directory(origin))
    }

    /// Throws once the instance was removed since `generation`.
    private func ensure(_ origin: String, _ generation: Int) throws {
        guard generations[origin, default: 0] == generation else { throw CancellationError() }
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
        guard let info = cached(origin), await intact(origin, info) else { return .builtIn }
        let package = file(origin, info.sha256)
        do {
            let opened = try await trust(origin).open(package)
            if passes(opened, info, file: package) { return .instance(opened, info) }
            refuse(origin, sha256: info.sha256)
        } catch is PackageRefused {
            refuse(origin, sha256: info.sha256)
        } catch {
            // No material applied yet, the file could not be read or the
            // store did not open: keep it.
        }
        return .builtIn
    }

    /// Whether the file of `info` still holds the bytes that were accepted.
    /// One that does not was damaged on disk, which is no verdict on the
    /// instance's package: it is deleted and is no longer the cached package,
    /// so the next refresh downloads it again, its digest not refused. The
    /// file is read and hashed off the main actor (it may be 64 MB).
    private func intact(_ origin: String, _ info: PlatformUiPackageInfo) async -> Bool {
        let package = file(origin, info.sha256)
        let read = await Task.detached(priority: .userInitiated) { Self.digest(of: package) }.value
        await readCachedPackage?()
        guard let read else { return false }
        if read.size == info.size && read.sha256 == info.sha256 { return true }
        Self.log.warning("the cached platform UI \(info.version, privacy: .public) is damaged; it is downloaded again")
        // Not a file a refresh put there while this read the damaged one:
        // that one, and the description naming it, stay.
        if Self.fileNumber(package) == read.fileNumber {
            if cached(origin)?.sha256 == info.sha256 { drop(origin) }
            try? FileManager.default.removeItem(at: package)
        }
        return false
    }

    /// The file the path names now.
    private nonisolated static func fileNumber(_ url: URL) -> UInt64? {
        var info = stat()
        return stat(url.path, &info) == 0 ? UInt64(info.st_ino) : nil
    }

    /// The file's size and SHA-256, read in parts.
    nonisolated static func digest(of url: URL) -> (size: Int, sha256: String, fileNumber: UInt64)? {
        guard let handle = try? FileHandle(forReadingFrom: url) else { return nil }
        defer { try? handle.close() }
        // The file the handle reads, even if the path names another one by
        // the time it is read.
        var info = stat()
        guard fstat(handle.fileDescriptor, &info) == 0 else { return nil }
        let number = UInt64(info.st_ino)
        var hasher = SHA256()
        var size = 0
        do {
            // nil or empty at the end of the file.
            while let part = try handle.read(upToCount: 1 << 20), !part.isEmpty {
                size += part.count
                hasher.update(data: part)
            }
        } catch {
            return nil
        }
        let sha256 = hasher.finalize().map { String(format: "%02x", $0) }.joined()
        return (size, sha256, number)
    }

    /// Removes every package file but the cached one and those a refresh
    /// is staging.
    func prune(_ origin: String) {
        let keep = cached(origin).map { "\($0.sha256).nshpkg" }
        let files = (try? FileManager.default.contentsOfDirectory(at: directory(origin), includingPropertiesForKeys: nil))
            ?? []
        let staged = Set(staging.map(\.lastPathComponent))
        for file in files
        where file.pathExtension == "nshpkg" && file.lastPathComponent != keep && !staged.contains(file.lastPathComponent)
        {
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
        let generation = generations[origin, default: 0]
        underway[origin, default: 0] += 1
        defer {
            underway[origin, default: 1] -= 1
            if underway[origin] == 0 {
                underway[origin] = nil
                for waiter in idle.removeValue(forKey: origin) ?? [] { waiter.resume() }
            }
        }
        // The description first: the instance creates its signing keys on
        // the first package request.
        var described: PlatformUiPackageInfo?
        // A description that fails does not keep the trust material from
        // being applied: the package that runs is checked for revocations
        // first, and the failure reported after.
        var describeFailure: Error?
        do {
            described = try await within(budget, sleep) { try await source.describe() }
        } catch let error as PlatformError where Self.isDefinite(error) {
            // The engine that runs keeps running; the next start runs the
            // built-in copy. A package that runs is still checked against
            // the trust material below.
            try ensure(origin, generation)
            drop(origin)
            guard running != nil else { return .dropped }
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            describeFailure = error
        }
        try ensure(origin, generation)
        // The budget is for the instance's answer, not for an App's open
        // that asks for the same material first.
        let trust = trust(origin)
        try await trust.refresh({ try await within(budget, sleep) { try await source.runtimeTrust() } }) { material in
            try ensure(origin, generation)
            try await trust.apply(material)
        }
        try ensure(origin, generation)

        // Revocations, checked without the builds accepted since: a newer
        // build accepted after this one started does not stop it. A package
        // that cannot be checked (its file was purged, the store failed)
        // counts as revoked: the engine starts again on what passes. Only a
        // verdict refuses it for good.
        var verdict: Bool?
        if let running { verdict = try? await check(origin, running, acceptedBuilds: false) }
        let revoked = running != nil && verdict != true
        try ensure(origin, generation)
        var cachedRefused = false
        if let cached = cached(origin) {
            let passes = cached.sha256 == running?.sha256 ? verdict != false : (try? await check(origin, cached)) != false
            try ensure(origin, generation)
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
            if let again = try? await within(budget, sleep, { try await source.describe() }) { described = again }
            try ensure(origin, generation)
        }
        guard described.sha256 != cached(origin)?.sha256, !refused(origin).contains(described.sha256) else {
            return .current
        }
        // Too large to download: refused like a package that failed a check.
        guard described.size <= Self.maxSize else {
            refuse(origin, sha256: described.sha256)
            return .current
        }
        switch try await stage(origin, source: source, generation: generation) {
        case .staged: return .staged
        case .refused: return .current
        case .dropped: return .dropped
        }
    }

    /// Whether the trust store, as it stands on this device, revokes the
    /// package that runs: after an App's open applied a revocation, without
    /// asking the instance, which may not answer now. As in a refresh, a
    /// package that cannot be checked (its file was purged, the store
    /// failed) counts as revoked, and only a verdict refuses it for good.
    /// `revocations` is the list that open applied, which the store may have
    /// taken without saving it.
    public func revokedHere(_ origin: String, running: PlatformUiPackageInfo, revocations: String? = nil) async -> Bool {
        let verdict = try? await check(origin, running, acceptedBuilds: false, revocations: revocations)
        guard verdict != true else { return false }
        if verdict == false, cached(origin)?.sha256 == running.sha256 { refuse(origin, sha256: running.sha256) }
        return true
    }

    /// Whether the store still takes the package of `info`; nil when its
    /// file is gone or damaged, or the store could not be asked.
    private func check(
        _ origin: String, _ info: PlatformUiPackageInfo, acceptedBuilds: Bool = true, revocations: String? = nil
    ) async throws -> Bool? {
        let package = file(origin, info.sha256)
        guard await intact(origin, info) else { return nil }
        do {
            let opened = try await trust(origin).probe(
                package, acceptedBuilds: acceptedBuilds, revocations: revocations)
            return passes(opened, info, file: package)
        } catch is PackageRefused {
            return false
        }
    }

    private enum Staged {
        /// The package passed every check and is the cached one now.
        case staged
        /// It failed a check, or is too large: not downloaded again.
        case refused
        /// The instance serves none for hosts: the cache was dropped.
        case dropped
    }

    /// Downloads the instance's package into a staging file, checks it in a
    /// copy of the store and then the rest, and only then accepts it in the
    /// store and makes it the cached package. Throws when asking again may
    /// succeed (the download, a read or a write failed).
    private func stage(_ origin: String, source: PlatformUiSource, generation: Int) async throws -> Staged {
        let dir = directory(origin)
        let staging = dir.appendingPathComponent("staging-\(UUID().uuidString).nshpkg")
        self.staging.insert(staging)
        defer {
            try? FileManager.default.removeItem(at: staging)
            self.staging.remove(staging)
        }
        do {
            let (info, bytes) = try await source.download()
            try ensure(origin, generation)
            guard Self.isDigest(info.sha256) else { return .refused }
            guard bytes.count <= Self.maxSize else {
                refuse(origin, sha256: info.sha256)
                return .refused
            }
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            try bytes.write(to: staging, options: .atomic)
            let trust = trust(origin)
            let opened: OpenedPackage
            do {
                opened = try await trust.probe(staging)
            } catch is PackageRefused {
                try ensure(origin, generation)
                refuse(origin, sha256: info.sha256)
                return .refused
            }
            try ensure(origin, generation)
            guard passes(opened, info, file: staging) else {
                refuse(origin, sha256: info.sha256)
                return .refused
            }
            let target = file(origin, info.sha256)
            // Kept from a start's pruning until it is the cached package.
            self.staging.insert(target)
            defer { self.staging.remove(target) }
            try? FileManager.default.removeItem(at: target)
            try FileManager.default.moveItem(at: staging, to: target)
            // Records the build: older ones are refused from now on.
            _ = try await trust.open(target)
            try ensure(origin, generation)
            try JSONSerialization.data(withJSONObject: info.json).write(to: currentFile(origin), options: .atomic)
            return .staged
        } catch let error as PlatformError where Self.isDefinite(error) {
            try ensure(origin, generation)
            drop(origin)
            return .dropped
        }
    }

    /// An answer that holds until the instance changes: it has no package
    /// for hosts, or it is older than the method (`unimplemented`, or
    /// `not_found` from an instance older than the procedure).
    static func isDefinite(_ error: PlatformError) -> Bool {
        error.code == "unimplemented" || error.code == "not_found"
            || error.publicCode == "PLATFORM_UI_UNAVAILABLE"
    }
}

/// The answer the instance did not give in time.
public struct PlatformUiTimeout: Error {}

/// `body`, or `PlatformUiTimeout` once `sleep` waited `seconds`.
func within<T: Sendable>(
    _ seconds: TimeInterval,
    _ sleep: @escaping @Sendable (TimeInterval) async throws -> Void = {
        try await Task.sleep(nanoseconds: UInt64($0 * 1_000_000_000))
    },
    _ body: @escaping @Sendable () async throws -> T
) async throws -> T {
    try await withThrowingTaskGroup(of: T.self) { group in
        group.addTask { try await body() }
        group.addTask {
            try await sleep(seconds)
            throw PlatformUiTimeout()
        }
        defer { group.cancelAll() }
        return try await group.next()!
    }
}
