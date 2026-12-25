import NativeShell
import UIKit
import XCTest

@testable import Hatch
@testable import HatchAppCore
@testable import HatchShellCore

/// The engine the app itself links: which of NSH's optional runtime parts
/// Apps may use is settled when that engine is built.
@MainActor
final class RuntimePartsTests: XCTestCase {
    /// A signed App package that needs every optional part NSH records
    /// (`plot`, `editor`, …) runs as the app runs an instance's Apps. An
    /// engine without one refuses it: "it needs the runtime part `…`".
    func testAnAppThatNeedsEveryRuntimePartRuns() async throws {
        let bundle = Bundle(for: Self.self)
        let file = try XCTUnwrap(bundle.url(forResource: "parts-probe", withExtension: "nshpkg", subdirectory: "TestFixtures"))
        let root = try XCTUnwrap(bundle.url(forResource: "root", withExtension: "pub", subdirectory: "TestFixtures"))
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: directory) }
        let store = try NshStore(directory: directory.appendingPathComponent("trust"))
        try store.addRoot(String(contentsOf: root, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines))
        let package = try await store.openPackage(at: file)

        // The probe reads the theme once its module ran and drew.
        let ran = expectation(description: "the probe runs")
        ran.assertForOverFulfill = false
        let shell = NativeAppRunner.Shell(
            themeJSON: { ran.fulfill(); return nil }, unauthorized: {}, describe: { nil }, navigate: { _, _ in })
        let runner = try NativeAppRunner(
            package: XCTUnwrap(package.handle as? NshPackage),
            app: AppDescription(
                appId: "parts-probe", slug: "parts-probe", name: "Parts probe", runtime: "native",
                packageBuild: Int(package.build), deploymentId: "d1", rpcMethods: [:], hasData: false),
            route: "", instance: "https://hatch.example.test",
            origin: XCTUnwrap(URL(string: "https://hatch.example.test")), token: "test",
            transport: NoNetwork(), accountDirectory: directory, cacheRoot: directory, offered: [],
            shell: shell)
        defer { runner.stop() }
        var failure: String?
        runner.engine.onError = {
            failure = $0
            ran.fulfill()
        }
        // An engine runs while its view is in a window.
        let window = try XCTUnwrap(
            UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.windows.first }.first)
        runner.view.frame = window.bounds
        window.addSubview(runner.view)
        await fulfillment(of: [ran], timeout: patience)
        XCTAssertNil(failure)
    }

    private struct NoNetwork: HTTPTransport {
        func send(_ request: HTTPRequest) async throws -> HTTPResponse { throw URLError(.notConnectedToInternet) }
        func lines(_ request: HTTPRequest, _ line: @Sendable (String) -> Bool) async throws -> HTTPResponse {
            throw URLError(.notConnectedToInternet)
        }
    }
}
