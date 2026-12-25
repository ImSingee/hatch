import Foundation
import HatchAppCore

/// Where an App's package and its description come from: the signed-in
/// instance (`AppService.GetApp`, `GetAppRuntimeTrust`, `GetAppPackage`).
public protocol AppPackageSource: Sendable {
    func describe(_ appId: String, timeout: TimeInterval) async throws -> AppDescription
    func runtimeTrust() async throws -> RuntimeTrust
    /// Writes the live package to `file`, whole and matching its digest.
    func download(_ appId: String, to file: URL) async throws -> AppPackageInfo
}

extension AppPackageSource {
    func describe(_ appId: String) async throws -> AppDescription { try await describe(appId, timeout: 30) }
}

/// The same source for a background task, which shares its time with those
/// of other instances: a description has `limit` seconds in all.
private struct TaskPackageSource: AppPackageSource {
    let source: AppPackageSource
    let limit = Double(BackgroundSchedule.answerLimit) / 1000

    func describe(_ appId: String, timeout: TimeInterval) async throws -> AppDescription {
        // The request's own timeout starts again with every byte.
        try await within(limit) { try await source.describe(appId, timeout: limit) }
    }
    func runtimeTrust() async throws -> RuntimeTrust { try await source.runtimeTrust() }
    func download(_ appId: String, to file: URL) async throws -> AppPackageInfo {
        try await source.download(appId, to: file)
    }
}

extension AppDescription {
    /// Throws why an engine with no window must not run this App, asked for
    /// as `appId`, by what the platform says of it now; `loaded` is the
    /// deployment whose package it would run.
    func checkHeadless(_ appId: String, capability: String, loaded: String?) throws {
        guard self.appId == appId else {
            throw AppOpenFailure(AppOpenFailure.notFound, "The instance described another App.")
        }
        guard try AppOpenFailure.runtime(of: self) == "native" else {
            throw AppOpenFailure(AppOpenFailure.unsupportedRuntime, "The App is no longer a native one.")
        }
        if let refusal = headlessRefusal(capability: capability, loadedDeployment: loaded ?? "") { throw refusal }
    }
}

/// The signed packages of one instance's native Apps, verified in that
/// instance's one trust store (`InstanceTrust`, which the platform UI's
/// packages use too) after its trust material was applied, and cached by
/// App and build under `directory/<App id>/<build>.nshpkg`. Only
/// the live build of an App is kept.
@MainActor
public final class AppPackages {
    private let directory: URL
    private let trust: InstanceTrust
    private var underway = 0
    private var idle: [CheckedContinuation<Void, Never>] = []
    private var removed = false
    /// Apps a load is under way for, and the loads waiting for each: one
    /// load per App at a time, since a load prunes the App's directory
    /// (an App and its widgets, or two placements of a widget, open it
    /// together).
    private var loading: Set<String> = []
    private var waitingToLoad: [String: [CheckedContinuation<Void, Never>]] = [:]

    public init(directory: URL, trust: InstanceTrust) {
        self.directory = directory
        self.trust = trust
    }

    /// The NSH app id a Hatch App's packages are signed for: the App id
    /// with every character but `[a-wyz0-9]` written as `x` and two hex
    /// digits, so the mapping is reversible (`src/app-native-config.ts`).
    public static func nshAppId(_ appId: String) -> String {
        var encoded = ""
        for scalar in appId.unicodeScalars {
            if ("a"..."w").contains(scalar) || scalar == "y" || scalar == "z" || ("0"..."9").contains(scalar) {
                encoded.unicodeScalars.append(scalar)
            } else {
                for byte in String(scalar).utf8 { encoded += "x" + String(format: "%02x", byte) }
            }
        }
        return "dev.hatch.app.\(encoded)"
    }

    /// The live package of the App `appId` (described by `GetApp` as `app`),
    /// opened in the trust store, and the description of the deployment it
    /// came from, with what to check while it runs (`revoked`). The id is the one the caller asked for: a description of
    /// another App, an id that is not a plain one or a package signed for
    /// another NSH app id never opens. Throws `AppOpenFailure`, or
    /// `CancellationError` once the task was cancelled or the instance
    /// removed.
    public func open(_ appId: String, _ app: AppDescription, source: AppPackageSource) async throws
        -> (package: OpenedPackage, app: AppDescription, running: RunningPackage)
    {
        do {
            return try await openDescribed(appId, app, source: source)
        } catch let error as Undescribed {
            throw Self.failure(error.cause)
        }
    }

    /// The instance did not describe the App again within the load.
    private struct Undescribed: Error { let cause: Error }

    private static func failure(_ error: Error) -> Error {
        switch error {
        case let error as PackageRefused: return AppOpenFailure.refused(error.description)
        case let error as AppOpenFailure: return error
        case is CancellationError, is InstanceTrust.Removed: return CancellationError()
        default:
            return AppOpenFailure(
                AppOpenFailure.packageUnavailable, String(describing: error),
                publicCode: (error as? PlatformError)?.publicCode)
        }
    }

    /// `open`, which throws `Undescribed` too.
    private func openDescribed(_ appId: String, _ app: AppDescription, source: AppPackageSource) async throws
        -> (package: OpenedPackage, app: AppDescription, running: RunningPackage)
    {
        guard !removed else { throw CancellationError() }
        // The id names a directory of the cache: it is checked before any
        // path is made of it.
        guard AppScope.isAppId(appId), app.appId == appId else {
            throw AppOpenFailure(AppOpenFailure.notFound, "The instance described another App.")
        }
        underway += 1
        defer {
            underway -= 1
            if underway == 0 {
                let waiters = idle
                idle = []
                for waiter in waiters { waiter.resume() }
            }
        }
        await takeTurn(appId)
        defer { endTurn(appId) }
        do {
            return try await load(appId, app, source: source)
        } catch let error as Undescribed {
            throw error
        } catch {
            throw Self.failure(error)
        }
    }

    /// The live package of the App `appId` for an engine with no window, and
    /// the App as it is once the package loaded, with what to check while it
    /// runs (`revoked`). Throws why the App must not run, or cannot:
    /// `PlatformError` or `AppOpenFailure`.
    public func openHeadless(_ appId: String, capability: String, source: AppPackageSource) async throws
        -> (package: OpenedPackage, app: AppDescription, running: RunningPackage)
    {
        let source = capability == BackgroundTasks.capability ? TaskPackageSource(source: source) : source
        // Before its package: an App that is not native has none.
        let described = try await source.describe(appId)
        try described.checkHeadless(appId, capability: capability, loaded: described.deploymentId)
        let opened: (package: OpenedPackage, app: AppDescription, running: RunningPackage)
        do {
            opened = try await openDescribed(appId, described, source: source)
        } catch let error as Undescribed {
            // Says the same as when it is asked before and after the load.
            throw error.cause
        }
        // The package may have taken a while to load: the App's grants
        // are those it has now.
        let app = try await source.describe(appId)
        try app.checkHeadless(appId, capability: capability, loaded: opened.app.deploymentId)
        return (opened.package, app, opened.running)
    }

    private func takeTurn(_ appId: String) async {
        if loading.insert(appId).inserted { return }
        // Handed over by `endTurn`, never released in between.
        await withCheckedContinuation { waitingToLoad[appId, default: []].append($0) }
    }

    private func endTurn(_ appId: String) {
        guard var waiting = waitingToLoad[appId], !waiting.isEmpty else {
            loading.remove(appId)
            return
        }
        let next = waiting.removeFirst()
        waitingToLoad[appId] = waiting.isEmpty ? nil : waiting
        next.resume()
    }

    private func ensure() throws {
        if removed || Task.isCancelled { throw CancellationError() }
    }

    private func load(_ appId: String, _ app: AppDescription, source: AppPackageSource) async throws
        -> (package: OpenedPackage, app: AppDescription, running: RunningPackage)
    {
        // A newer revocation list applies before any package opens.
        try await trust.refresh({ try await source.runtimeTrust() }) { material in
            try ensure()
            try await trust.apply(material)
        }
        try ensure()
        let packages = directory.appendingPathComponent(appId, isDirectory: true)
        let cached = app.packageBuild.map { packages.appendingPathComponent("\($0).nshpkg") }
            .flatMap { FileManager.default.fileExists(atPath: $0.path) ? $0 : nil }
        let trust = trust
        let expected = Self.nshAppId(appId)
        // The file a download kept, once the store took it.
        var downloadedFile: URL?
        // Of the file opened last.
        var sha256 = ""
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
                downloadedFile = named
                // The package is the live one: describe that deployment.
                var live = app
                if downloaded.deploymentId != app.deploymentId {
                    do { live = try await source.describe(appId) } catch { throw Undescribed(cause: error) }
                    try self.ensure()
                    guard live.appId == appId, live.deploymentId == downloaded.deploymentId else {
                        throw AppOpenFailure(
                            AppOpenFailure.packageUnavailable, "The App changed while it opened. Try again.")
                    }
                }
                return (named, live)
            },
            open: { file in
                try self.ensure()
                sha256 = await Self.sha256(file) ?? ""
                let opened = try await trust.open(file)
                // A package signed for another App (or the platform UI)
                // would run with this App's scope.
                guard opened.id == expected else {
                    throw PackageRefused("package signed for `\(opened.id)`, not `\(expected)`")
                }
                return opened
            },
            discard: { try? FileManager.default.removeItem(at: $0) })
        try ensure()
        // Only the live build is kept, once it passed: a download the store
        // refuses leaves the builds cached before it.
        if loaded.downloaded != nil, let downloadedFile {
            for old in (try? FileManager.default.contentsOfDirectory(at: packages, includingPropertiesForKeys: nil))
                ?? [] where old.lastPathComponent != downloadedFile.lastPathComponent
            {
                try? FileManager.default.removeItem(at: old)
            }
        }
        return (
            loaded.package, loaded.downloaded ?? app,
            RunningPackage(appId: appId, build: Int(loaded.package.build), sha256: sha256)
        )
    }

    /// Whether the trust store, as it stands on this device, revokes the
    /// package a session runs. The builds accepted since do not count: a
    /// newer one does not stop it. A package that cannot be checked (its
    /// file went with a newer build or was replaced by one signed again, the
    /// store failed) counts as revoked, as the platform UI's does. `revocations` is the list a check follows,
    /// which the store may have taken without saving it.
    public func revoked(_ running: RunningPackage, revocations: String? = nil) async -> Bool {
        guard !removed, AppScope.isAppId(running.appId) else { return true }
        let file = directory.appendingPathComponent(running.appId, isDirectory: true)
            .appendingPathComponent("\(running.build).nshpkg")
        guard !running.sha256.isEmpty, await Self.sha256(file) == running.sha256,
            let opened = try? await trust.probe(file, acceptedBuilds: false, revocations: revocations)
        else { return true }
        return opened.id != Self.nshAppId(running.appId)
    }

    /// Read off the main thread.
    private nonisolated static func sha256(_ file: URL) async -> String? {
        await Task.detached { PlatformUiPackages.digest(of: file)?.sha256 }.value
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
