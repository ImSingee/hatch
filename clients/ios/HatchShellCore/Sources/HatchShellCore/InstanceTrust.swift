import Foundation
import HatchAppCore

/// A package the trust store verified: what NSH read from its signed header,
/// and NSH's own package for the engine to run (`handle`, nil in tests).
public struct OpenedPackage: @unchecked Sendable {
    public let id: String
    public let version: String
    public let build: UInt64
    public let handle: AnyObject?

    public init(id: String, version: String, build: UInt64, handle: AnyObject? = nil) {
        self.id = id
        self.version = version
        self.build = build
        self.handle = handle
    }
}

/// An NSH trust store as the host uses it (`NshTrust`).
public protocol PackageStore: TrustStore {
    /// Verifies the package at `file` (signature, release key, revocations,
    /// runtime, its build against the highest accepted) and records its
    /// build as accepted. Throws `PackageRefused` when the store refuses it,
    /// and any other error when it could not decide.
    func openPackage(at file: URL) async throws -> OpenedPackage
}

/// The one trust store of an instance (`docs/platform-ui-host.md`, "Verifying
/// it"), kept in `<directory>/trust`. The platform UI's packages and the
/// instance's App packages open in it, so it is shared by everything the
/// host starts for the instance, and one caller uses it at a time.
///
/// NSH opens a store trusting no root and saves only its revocation list and
/// accepted builds. The roots of the last material applied are kept beside
/// it (`roots.json`), so a cached package opens before the network answers,
/// against the last revocation list applied.
///
/// NSH records a package's build when it opens it. `probe` therefore opens a
/// package in a throwaway copy of the store: a package a later check refuses
/// must not make the store refuse the cached one.
@MainActor
public final class InstanceTrust {
    /// Nothing was applied yet: the store trusts no root.
    public struct NoRoots: Error {}
    /// The instance was removed: its store is gone and opens nothing.
    public struct Removed: Error {}

    private let directory: URL
    private let makeStore: (URL) throws -> PackageStore
    private var store: PackageStore?
    private var busy = false
    private var waiting: [CheckedContinuation<Void, Never>] = []
    private var removed = false
    /// A `refresh` runs, and those that wait for it, first come first served.
    private var refreshing = false
    private var refreshers: [(id: UUID, turn: CheckedContinuation<Void, Error>)] = []
    /// How many times the material was asked for, and the last answer with
    /// the number of its request.
    private var requests = 0
    private var answer: (request: Int, material: RuntimeTrust)?
    /// An `apply` asked the store to revoke something (a newer revocation
    /// list, or a root the instance dropped), whether or not it got to keep
    /// it: what runs from the store is checked again
    /// (`docs/platform-ui-host.md`, "Revocation"). Given the instance's
    /// list, if there was one, for that check (`probe`).
    public var revoking: (@MainActor (String?) -> Void)?

    /// `makeStore` opens a store kept in the directory it is given.
    public init(directory: URL, makeStore: @escaping (URL) throws -> PackageStore) {
        self.directory = directory
        self.makeStore = makeStore
    }

    private var stateDirectory: URL { directory.appendingPathComponent("trust", isDirectory: true) }
    private var rootsFile: URL { stateDirectory.appendingPathComponent("roots.json") }

    private var sequenceFile: URL { stateDirectory.appendingPathComponent("revocations-sequence") }

    /// The sequence of the last revocation list applied (`TrustRefresh`).
    private var appliedSequence: Int {
        (try? String(contentsOf: sequenceFile, encoding: .utf8))
            .flatMap { Int($0.trimmingCharacters(in: .whitespacesAndNewlines)) } ?? 0
    }

    /// The roots of the last material applied, kept here as well as in
    /// `rootsFile`: keeping them there may fail after the store took them.
    private var appliedRoots: [String]?

    /// The roots of the last material applied.
    public var savedRoots: [String] {
        if let appliedRoots { return appliedRoots }
        return (try? Data(contentsOf: rootsFile)).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String] } ?? []
    }

    /// Asks the instance for its material (`fetch`) and hands it to `use`,
    /// which applies it, one caller at a time: the material names no
    /// version of its roots, so of two answers under way at once the older
    /// one could be applied last and bring back a root the instance dropped.
    /// A caller that waited takes an answer asked for since it came instead
    /// of asking again. Opening packages does not wait for this.
    public func refresh<T>(
        _ fetch: () async throws -> RuntimeTrust, _ use: (RuntimeTrust) async throws -> T
    ) async throws -> T {
        let earlier = requests
        try await takeRefresh()
        defer { endRefresh() }
        // Cancelled as its turn came: too late for `leaveRefresh`.
        try Task.checkCancellation()
        if let answer, answer.request > earlier { return try await use(answer.material) }
        requests += 1
        let material = try await fetch()
        answer = (requests, material)
        return try await use(material)
    }

    /// Waits for the refresh under way; a caller cancelled meanwhile stops
    /// waiting.
    private func takeRefresh() async throws {
        try Task.checkCancellation()
        guard refreshing else {
            refreshing = true
            return
        }
        let id = UUID()
        try await withTaskCancellationHandler {
            // Handed over by `endRefresh`, never released in between.
            try await withCheckedThrowingContinuation { refreshers.append((id, $0)) }
        } onCancel: {
            Task { @MainActor in self.leaveRefresh(id) }
        }
    }

    private func leaveRefresh(_ id: UUID) {
        guard let index = refreshers.firstIndex(where: { $0.id == id }) else { return }
        refreshers.remove(at: index).turn.resume(throwing: CancellationError())
    }

    private func endRefresh() {
        if refreshers.isEmpty { refreshing = false } else { refreshers.removeFirst().turn.resume() }
    }

    /// Brings the store up to the instance's material: its roots, and its
    /// revocation list when it is newer than the one applied. The host calls
    /// it from `refresh`, which keeps an older answer from coming last.
    public func apply(_ material: RuntimeTrust) async throws {
        var revokes = false
        defer { if revokes { revoking?(material.revocations) } }
        try await turn {
            let dropsRoot = !Set(savedRoots).isSubset(of: material.roots)
            revokes = dropsRoot || (material.revocations != nil && material.revocationSequence > appliedSequence)
            // NSH keeps every root a store was given until it closes: a root
            // the instance dropped goes with a store opened afresh.
            if dropsRoot { store = nil }
            // From here on these are the roots, kept or not: a root the
            // instance dropped is not trusted again from the file.
            if material.initialized { appliedRoots = material.roots }
            let refresh = TrustRefresh(
                marker: sequenceFile,
                state: stateDirectory.appendingPathComponent("nsh-trust.json"))
            try refresh.refresh(
                try current(), material: material,
                reopen: {
                    let reopened = try makeStore(stateDirectory)
                    store = reopened
                    return reopened
                },
                fresh: { try ThrowawayStore(self.makeStore) })
            try FileManager.default.createDirectory(at: stateDirectory, withIntermediateDirectories: true)
            try JSONSerialization.data(withJSONObject: material.roots).write(to: rootsFile, options: .atomic)
        }
    }

    /// Opens `file` in the store, which records its build as accepted.
    /// Throws `PackageRefused` when the store refuses it, `NoRoots` before
    /// any material was applied, and any other error when the file could not
    /// be read or the store could not decide: only a refusal is a verdict on
    /// the package.
    public func open(_ file: URL) async throws -> OpenedPackage {
        try await turn {
            try Self.readable(file)
            let store = try current()
            let roots = savedRoots
            guard !roots.isEmpty else { throw NoRoots() }
            for root in roots { try store.addRoot(root) }
            return try await store.openPackage(at: file)
        }
    }

    /// A file NSH can read, so what it throws next is about the package.
    private static func readable(_ file: URL) throws {
        let handle = try FileHandle(forReadingFrom: file)
        try handle.close()
    }

    /// Opens `file` in a copy of the store and throws the copy away: the
    /// same verdict as `open`, and nothing recorded. Without
    /// `acceptedBuilds` the copy keeps the revocations but not the builds
    /// accepted, so a package that runs is not refused because a newer
    /// build was accepted after it started. A `revocations` list (the
    /// instance's, signed) is given to the copy too: the store may have
    /// taken a list it could not save, and the copy starts from what it
    /// saved.
    public func probe(_ file: URL, acceptedBuilds: Bool = true, revocations: String? = nil) async throws
        -> OpenedPackage
    {
        try await turn {
            try Self.readable(file)
            let roots = savedRoots
            guard !roots.isEmpty else { throw NoRoots() }
            let copy = FileManager.default.temporaryDirectory
                .appendingPathComponent("hatch-trust-probe-\(UUID().uuidString)", isDirectory: true)
            defer { try? FileManager.default.removeItem(at: copy) }
            try FileManager.default.createDirectory(at: copy, withIntermediateDirectories: true)
            // NSH reads its second copy when the first is damaged or missing.
            for name in ["nsh-trust.json", "nsh-trust.json.bak"] {
                guard let saved = try? Data(contentsOf: stateDirectory.appendingPathComponent(name)) else { continue }
                var copied = saved
                if !acceptedBuilds,
                    var object = (try? JSONSerialization.jsonObject(with: saved)) as? [String: Any]
                {
                    object["builds"] = [String: Any]()
                    copied = try JSONSerialization.data(withJSONObject: object)
                }
                try copied.write(to: copy.appendingPathComponent(name))
            }
            let probe = try makeStore(copy)
            for root in roots { try probe.addRoot(root) }
            // Refused when the copy holds it, or a newer one, already.
            if let revocations { try? probe.updateRevocations(revocations) }
            return try await probe.openPackage(at: file)
        }
    }

    /// Forgets the store and everything kept with it, once no caller uses
    /// it. Every later call throws `Removed`, so nothing writes the store
    /// back; an instance added again gets a new `InstanceTrust`.
    public func remove() async {
        await acquire()
        defer { release() }
        removed = true
        store = nil
        try? FileManager.default.removeItem(at: stateDirectory)
    }

    private func current() throws -> PackageStore {
        if let store { return store }
        let opened = try makeStore(stateDirectory)
        store = opened
        return opened
    }

    /// Runs `body` once no other caller uses the store.
    private func turn<T>(_ body: () async throws -> T) async throws -> T {
        await acquire()
        defer { release() }
        guard !removed else { throw Removed() }
        return try await body()
    }

    private func acquire() async {
        if busy {
            await withCheckedContinuation { waiting.append($0) }
        } else {
            busy = true
        }
    }

    private func release() {
        if waiting.isEmpty { busy = false } else { waiting.removeFirst().resume() }
    }
}

/// A store in a directory of its own, removed with it: `TrustRefresh`'s
/// check of a revocation list the real store refused.
private final class ThrowawayStore: TrustStore {
    private let store: PackageStore
    private let directory: URL

    init(_ makeStore: (URL) throws -> PackageStore) throws {
        directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("hatch-trust-fresh-\(UUID().uuidString)", isDirectory: true)
        store = try makeStore(directory)
    }

    deinit { try? FileManager.default.removeItem(at: directory) }

    func addRoot(_ publicKey: String) throws { try store.addRoot(publicKey) }
    func updateRevocations(_ json: String) throws { try store.updateRevocations(json) }
}
