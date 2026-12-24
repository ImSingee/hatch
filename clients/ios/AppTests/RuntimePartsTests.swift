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
        try await probe { runner, ran, failure in
            await self.fulfillment(of: [ran], timeout: patience)
            XCTAssertNil(failure())
            runner.stop()
        }
    }

    /// The probe waits for changes to its data; the wait goes with the
    /// session, not half a minute after it.
    func testAWaitForChangesEndsWithTheSession() async throws {
        let network = WaitingNetwork()
        try await probe(network) { runner, _, _ in
            try await waitUntil { network.waiting == 1 }
            XCTAssertEqual(network.waiting, 1)
            let stopped = Date()
            runner.stop()
            try await waitUntil { network.waiting == 0 }
            XCTAssertLessThan(Date().timeIntervalSince(stopped), 15)
        }
    }

    /// Runs the probe, on screen, for `body`: with what it fulfils once it
    /// drew or failed, and how it failed.
    private func probe(
        _ network: HTTPTransport = NoNetwork(),
        _ body: (NativeAppRunner, XCTestExpectation, () -> String?) async throws -> Void
    ) async throws {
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
                packageBuild: Int(package.build), deploymentId: "d1", rpcMethods: [:], hasData: true),
            route: "", origin: XCTUnwrap(URL(string: "https://hatch.example.test")), token: "test",
            transport: network, accountDirectory: directory, cacheRoot: directory, shell: shell)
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
        try await body(runner, ran, { failure })
    }

    /// An instance where nothing changes.
    private final class WaitingNetwork: HTTPTransport, @unchecked Sendable {
        private let lock = NSLock()
        private var count = 0
        var waiting: Int { lock.withLock { count } }

        func send(_ request: HTTPRequest) async throws -> HTTPResponse { throw URLError(.notConnectedToInternet) }
        func lines(_ request: HTTPRequest, _ line: @Sendable (String) -> Bool) async throws -> HTTPResponse {
            lock.withLock { count += 1 }
            defer { lock.withLock { count -= 1 } }
            try await Task.sleep(nanoseconds: 60_000_000_000)
            throw URLError(.timedOut)
        }
    }

    private struct NoNetwork: HTTPTransport {
        func send(_ request: HTTPRequest) async throws -> HTTPResponse { throw URLError(.notConnectedToInternet) }
        func lines(_ request: HTTPRequest, _ line: @Sendable (String) -> Bool) async throws -> HTTPResponse {
            throw URLError(.notConnectedToInternet)
        }
    }
}
