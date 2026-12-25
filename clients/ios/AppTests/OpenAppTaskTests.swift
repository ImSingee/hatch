import NativeShell
import UIKit
import XCTest

@testable import Hatch
@testable import HatchAppCore
@testable import HatchShellCore

/// A background task that an App runs while it is open, in the engine the
/// app runs it with.
@MainActor
final class OpenAppTaskTests: XCTestCase {
    /// Answers every request with 401, the first one only when told to.
    private final class Refusing: HTTPTransport, @unchecked Sendable {
        private let lock = NSLock()
        private var held: CheckedContinuation<Void, Never>?
        private var count = 0
        var asked: Int { lock.withLock { count } }

        func answer() { lock.withLock { held }?.resume() }

        func send(_ request: HTTPRequest) async throws -> HTTPResponse {
            await withCheckedContinuation { continuation in
                let first = lock.withLock {
                    count += 1
                    if count == 1 { held = continuation }
                    return count == 1
                }
                if !first { continuation.resume() }
            }
            return HTTPResponse(status: 401, body: Data(#"{"code":"unauthenticated"}"#.utf8))
        }

        func lines(_ request: HTTPRequest, _ line: @Sendable (String) -> Bool) async throws -> HTTPResponse {
            throw URLError(.notConnectedToInternet)
        }
    }

    /// A background run ends no session, also when the instance's 401 comes
    /// after the run's time is over; the App's next call does.
    func testARefusalThatComesAfterTheRunsTimeEndsNoSession() async throws {
        let bundle = Bundle(for: Self.self)
        let file = try XCTUnwrap(bundle.url(forResource: "task-probe", withExtension: "nshpkg", subdirectory: "TestFixtures"))
        let root = try XCTUnwrap(bundle.url(forResource: "root", withExtension: "pub", subdirectory: "TestFixtures"))
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = try NshStore(directory: directory.appendingPathComponent("trust"))
        try store.addRoot(String(contentsOf: root, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines))
        let opened = try await store.openPackage(at: file)
        let package = try XCTUnwrap(opened.handle as? NshPackage)

        var app = AppDescription(
            appId: "task-probe", slug: "task-probe", name: "Task probe", runtime: "native",
            packageBuild: Int(package.info.build), deploymentId: "d1",
            rpcMethods: ["probe.v1.ProbeService": ["Ask"]], hasData: false)
        app.nativeGrants = NativeGrants.parse([["capability": "background-task", "params": [String: Any]()]])
        let instance = Refusing()
        /// How many requests were made when a session ended.
        var ended: [Int] = []
        let origin = "https://hatch.example.test"
        let runner = try NativeAppRunner(
            package: package, running: RunningPackage(appId: app.appId, build: Int(package.info.build), sha256: ""), app: app,
            route: "", instance: origin, origin: XCTUnwrap(URL(string: origin)), token: "test",
            transport: instance, accountDirectory: directory, cacheRoot: directory, offered: [],
            consents: NativeConsentStore(directory: directory), shell: NativeAppRunner.Shell(
                themeJSON: { nil }, unauthorized: { ended.append(instance.asked) }, describe: { nil },
                navigate: { _, _ in .unavailable }),
            tasks: HatchHost.shared.tasks)
        defer { runner.stop() }
        runner.engine.onError = { XCTFail($0) }
        var ready = false
        runner.engine.handle("hatch.nav.setTitle") { _ in
            ready = true
            return ["ok": true]
        }
        let window = try XCTUnwrap(
            UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.windows.first }.first)
        runner.view.frame = window.bounds
        window.addSubview(runner.view)
        try await waitUntil { ready }

        let limit: TimeInterval = 3
        let deadline = Int((Date().timeIntervalSince1970 + limit) * 1000)
        _ = await runner.backgroundTask(
            BackgroundTaskRequest(origin: origin, appId: "task-probe", name: "ask", deadline: deadline, limit: limit))
        XCTAssertEqual(instance.asked, 1, "its request is still open")

        instance.answer()
        try await waitUntil { !ended.isEmpty }
        XCTAssertEqual(ended, [2], "by the App's own call after it")
    }
}
