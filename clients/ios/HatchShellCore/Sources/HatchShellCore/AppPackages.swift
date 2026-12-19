import Foundation
import HatchAppCore

/// Where an App's package and its description come from: the signed-in
/// instance (`AppService.GetApp`, `GetAppRuntimeTrust`, `GetAppPackage`).
public protocol AppPackageSource: Sendable {
    func describe(_ appId: String) async throws -> AppDescription
    func runtimeTrust() async throws -> RuntimeTrust
    /// Writes the live package to `file`, whole and matching its digest.
    func download(_ appId: String, to file: URL) async throws -> AppPackageInfo
}

/// The signed packages of one instance's native Apps, verified in that
/// instance's one trust store (`InstanceTrust`, which the platform UI's
/// packages use too) after its trust material was applied, and cached by
/// App and build under `directory/packages/<App id>/<build>.nshpkg`. Only
/// the live build of an App is kept.
@MainActor
public final class AppPackages {
    private let directory: URL
    private let trust: InstanceTrust
    private var underway = 0
    private var idle: [CheckedContinuation<Void, Never>] = []
    private var removed = false

    public init(directory: URL, trust: InstanceTrust) {
        self.directory = directory
        self.trust = trust
    }

    /// The live package of `app` (described by `GetApp`), opened in the
    /// trust store, and the description of the deployment it came from.
    /// Throws `AppOpenFailure`, or `CancellationError` once the task was
    /// cancelled or the instance removed.
    public func open(_ app: AppDescription, source: AppPackageSource) async throws
        -> (package: OpenedPackage, app: AppDescription)
    {
        guard !removed else { throw CancellationError() }
        underway += 1
        defer {
            underway -= 1
            if underway == 0 {
                let waiters = idle
                idle = []
                for waiter in waiters { waiter.resume() }
            }
        }
        do {
            return try await load(app, source: source)
        } catch let error as PackageRefused {
            throw AppOpenFailure.refused(error.description)
        } catch let error as AppOpenFailure {
            throw error
        } catch is CancellationError {
            throw CancellationError()
        } catch is InstanceTrust.Removed {
            throw CancellationError()
        } catch {
            throw AppOpenFailure(AppOpenFailure.packageUnavailable, String(describing: error))
        }
    }

    private func ensure() throws {
        if removed || Task.isCancelled { throw CancellationError() }
    }

    private func load(_ app: AppDescription, source: AppPackageSource) async throws
        -> (package: OpenedPackage, app: AppDescription)
    {
        // A newer revocation list applies before any package opens.
        let material = try await source.runtimeTrust()
        try ensure()
        try await trust.apply(material)
        try ensure()
        let appId = app.appId
        let packages = directory.appendingPathComponent("packages/\(appId)", isDirectory: true)
        let cached = app.packageBuild.map { packages.appendingPathComponent("\($0).nshpkg") }
            .flatMap { FileManager.default.fileExists(atPath: $0.path) ? $0 : nil }
        let trust = trust
        // A cached package the store refuses now (its key was revoked, a
        // newer build was accepted) is replaced by the live one, once.
        let loaded = try await PackageLoad.open(
            cached: cached,
            download: { () async throws -> (URL, AppDescription) in
                try self.ensure()
                try FileManager.default.createDirectory(at: packages, withIntermediateDirectories: true)
                let target = packages.appendingPathComponent("download-\(UUID().uuidString).part")
                let downloaded: AppPackageInfo
                do {
                    downloaded = try await source.download(appId, to: target)
                    try self.ensure()
                } catch {
                    try? FileManager.default.removeItem(at: target)
                    throw error
                }
                let named = packages.appendingPathComponent("\(downloaded.build).nshpkg")
                try? FileManager.default.removeItem(at: named)
                try FileManager.default.moveItem(at: target, to: named)
                for old in (try? FileManager.default.contentsOfDirectory(at: packages, includingPropertiesForKeys: nil))
                    ?? [] where old.lastPathComponent != named.lastPathComponent
                {
                    try? FileManager.default.removeItem(at: old)
                }
                // The package is the live one: describe that deployment.
                var live = app
                if downloaded.deploymentId != app.deploymentId {
                    live = try await source.describe(appId)
                    try self.ensure()
                    guard live.deploymentId == downloaded.deploymentId else {
                        throw AppOpenFailure(
                            AppOpenFailure.packageUnavailable, "The App changed while it opened. Try again.")
                    }
                }
                return (named, live)
            },
            open: { file in
                try self.ensure()
                return try await trust.open(file)
            },
            discard: { try? FileManager.default.removeItem(at: $0) })
        try ensure()
        return (loaded.package, loaded.downloaded ?? app)
    }

    /// Ends every load (it throws `CancellationError` at its next step),
    /// waits for them, then deletes the cache: nothing is written for the
    /// instance afterwards.
    public func remove() async {
        removed = true
        while underway > 0 {
            await withCheckedContinuation { idle.append($0) }
        }
        try? FileManager.default.removeItem(at: directory)
    }
}
