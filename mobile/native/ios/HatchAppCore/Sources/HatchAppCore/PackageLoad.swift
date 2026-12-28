import Foundation

/// Opens an App's signed package, from the cache when it holds the live
/// build. The trust store can refuse a cached package it took before: its
/// release key was revoked since, or the store accepted a newer build. Such a
/// package is discarded and the live one is downloaded and opened at once,
/// once, so the open still succeeds (after a revocation the platform serves
/// the package re-signed with its new key). A package just downloaded that is
/// refused is discarded and the open fails: it is not fetched again.
///
/// Only a refusal (`PackageRefused`, which `open` throws when the trust store
/// refuses the file) replaces the cache; any other failure, such as the trust
/// material not arriving, fails the open and keeps the cached package.
public enum PackageLoad {
    /// `downloaded` is what `download` reported when the package came from
    /// it, nil when the cached package opened.
    public static func open<Package, Info>(
        cached: URL?,
        download: () async throws -> (URL, Info),
        open: (URL) async throws -> Package,
        discard: (URL) -> Void
    ) async throws -> (package: Package, downloaded: Info?) {
        if let cached {
            do {
                return (try await open(cached), nil)
            } catch is PackageRefused {
                discard(cached)
            }
        }
        try Task.checkCancellation()
        let (file, info) = try await download()
        do {
            return (try await open(file), info)
        } catch let refused as PackageRefused {
            discard(file)
            throw refused
        }
    }
}

/// The trust store refused a package: its signature, its release key (revoked)
/// or its build (older than one the store accepted).
public struct PackageRefused: Error, CustomStringConvertible {
    public let description: String

    public init(_ description: String) {
        self.description = description
    }
}
