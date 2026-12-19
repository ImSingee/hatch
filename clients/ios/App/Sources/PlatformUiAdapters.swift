import CryptoKit
import Foundation
import HatchAppCore
import HatchShellCore
import NativeShell

/// NSH's trust store as `InstanceTrust` uses it.
final class NshStore: PackageStore {
    private let trust: NshTrust

    init(directory: URL) throws {
        trust = try NshTrust(stateDirectory: directory)
    }

    func addRoot(_ publicKey: String) throws { try trust.addRoot(publicKey) }
    func updateRevocations(_ json: String) throws { try trust.updateRevocations(json) }

    func openPackage(at file: URL) async throws -> OpenedPackage {
        let package = try await trust.openPackage(at: file)
        return OpenedPackage(
            id: package.info.id, version: package.info.version, build: package.info.build, handle: package)
    }
}

/// An instance's package and trust material, asked with the session the
/// host holds for it when the check starts.
struct InstancePackageSource: PlatformUiSource {
    let client: PlatformClient

    init(origin: URL, token: String, transport: HTTPTransport) {
        client = PlatformClient(origin: origin, credential: { token }, transport: transport)
    }

    func describe() async throws -> PlatformUiPackageInfo { try await client.describePlatformUi() }
    func download() async throws -> (PlatformUiPackageInfo, Data) {
        try await client.downloadPlatformUi(hasher: SHA256Digest())
    }
    func runtimeTrust() async throws -> RuntimeTrust { try await client.runtimeTrust() }
}

/// SHA-256 of a streamed package.
struct SHA256Digest: PackageHasher {
    private var hash = SHA256()
    mutating func update(_ data: Data) { hash.update(data: data) }
    func hexDigest() -> String { hash.finalize().map { String(format: "%02x", $0) }.joined() }
}
