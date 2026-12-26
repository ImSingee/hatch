import HatchAppCore
import NativeShell
import UIKit
import XCTest

@testable import Hatch

/// What NSH lets an App do under the setup the app gives every App's engine.
/// The App (`grant-probe` in `clients/phone-core/fixtures`) declares every
/// capability and reports what it reached.
@MainActor
final class AppGrantTests: XCTestCase {
    func testAnAppGetsOnlyTheHostCalls() async throws {
        let results = try await probe { try $0.apply(setup()) }
        XCTAssertEqual(
            results,
            [
                "fetch": "ERR_ACCESS_DENIED", "clipboard": "ERR_ACCESS_DENIED", "openUrl": "ERR_ACCESS_DENIED",
                "host": "ERR_ACCESS_DENIED", "nativeGranted": "ERR_ACCESS_DENIED",
                "nativeUngranted": "ERR_ACCESS_DENIED",
            ])
    }

    /// A granted native capability adds its calls, and only its calls.
    func testAGrantedCapabilityAddsOnlyItsCalls() async throws {
        let health = NativeGrants(grants: [NativeGrant(capability: "health", params: ["types": ["steps"]])])
        let results = try await probe { try $0.apply(setup(health)) }
        XCTAssertEqual(
            results,
            [
                "fetch": "ERR_ACCESS_DENIED", "clipboard": "ERR_ACCESS_DENIED", "openUrl": "ERR_ACCESS_DENIED",
                "host": "ERR_ACCESS_DENIED", "nativeGranted": "OK", "nativeUngranted": "ERR_ACCESS_DENIED",
            ])
    }

    /// Why the grant must always be set: without one NSH lets a package do
    /// whatever it declares.
    func testWithoutAGrantAnAppGetsWhatItDeclares() async throws {
        let results = try await probe { try $0.grantCapabilities(nil) }
        XCTAssertEqual(results["clipboard"], "OK")
        XCTAssertEqual(results["host"], "OK")
    }

    private func setup(_ grants: NativeGrants = .none) -> EngineSetup {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: directory) }
        return EngineSetup(
            platform: "ios", route: "", packageBuild: 1, appId: "grant-probe", accountDirectory: directory,
            cacheRoot: directory, grants: grants)
    }

    /// Runs the probe on an engine set up by `configure`: what each thing it
    /// tried did.
    private func probe(_ configure: (NshAppView) throws -> Void) async throws -> [String: String] {
        let bundle = Bundle(for: Self.self)
        let file = try XCTUnwrap(bundle.url(forResource: "app-grant-probe", withExtension: "nshpkg", subdirectory: "TestFixtures"))
        let root = try XCTUnwrap(bundle.url(forResource: "root", withExtension: "pub", subdirectory: "TestFixtures"))
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: directory) }
        let trust = try NshTrust(stateDirectory: directory)
        try trust.addRoot(String(contentsOf: root, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines))
        let package = try await trust.openPackage(at: file)

        let view = NshAppView()
        var failure: String?
        view.onError = { failure = $0 }
        try configure(view)
        // Each answers when the grant lets the call through.
        for name in ["probe.reach", "hatch.native.health.read", "hatch.native.widget.reload"] {
            view.handle(name) { _ in ["ok": true] }
        }
        var results: [String: String]?
        view.handle("hatch.nav.setTitle") { data in
            let title = (data as? [String: Any])?["title"] as? String ?? ""
            results = try? JSONDecoder().decode([String: String].self, from: Data(title.utf8))
            return ["ok": true]
        }
        // An engine runs while its view is in a window.
        let window = try XCTUnwrap(
            UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.windows.first }.first)
        view.frame = window.bounds
        window.addSubview(view)
        defer { view.removeFromSuperview() }
        view.run(package)

        try await waitUntil { results != nil || failure != nil }
        XCTAssertNil(failure)
        return try XCTUnwrap(results)
    }
}
