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
        try await probe { _, probe in
            try await waitUntil { probe.ran || probe.failure != nil }
            XCTAssertTrue(probe.ran)
            XCTAssertNil(probe.failure)
        }
    }

    /// The probe waits for changes to its data; the wait goes with the
    /// session, not half a minute after it.
    func testAWaitForChangesEndsWithTheSession() async throws {
        let network = WaitingNetwork()
        try await probe(network) { runner, _ in
            try await waitUntil { network.waiting == 1 }
            XCTAssertEqual(network.waiting, 1)
            let stopped = Date()
            runner.stop()
            try await waitUntil { network.waiting == 0 }
            XCTAssertLessThan(Date().timeIntervalSince(stopped), 15)
        }
    }

    /// What the probe did so far.
    private final class Probe {
        /// Its module ran and it drew: it reads the theme then.
        var ran = false
        var failure: String?
    }

    /// Runs the probe, on screen, for `body`.
    private func probe(
        _ network: HTTPTransport = NoNetwork(),
        _ body: (NativeAppRunner, Probe) async throws -> Void
    ) async throws {
        let (package, directory) = try await package()

        let probe = Probe()
        let shell = NativeAppRunner.Shell(
            themeJSON: { probe.ran = true; return nil }, unauthorized: {}, describe: { nil }, navigate: { _, _ in .unavailable })
        let runner = try NativeAppRunner(
            package: package, running: Self.running(package),
            app: AppDescription(
                appId: "parts-probe", slug: "parts-probe", name: "Parts probe", runtime: "native",
                packageBuild: Int(package.info.build), deploymentId: "d1", rpcMethods: [:], hasData: true),
            route: "", instance: "https://hatch.example.test",
            origin: XCTUnwrap(URL(string: "https://hatch.example.test")), token: "test",
            transport: network, accountDirectory: directory, cacheRoot: directory, offered: [], consents: NativeConsentStore(directory: directory), shell: shell)
        defer { runner.stop() }
        runner.engine.onError = { probe.failure = $0 }
        // An engine runs while its view is in a window.
        let window = try XCTUnwrap(
            UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.windows.first }.first)
        runner.view.frame = window.bounds
        window.addSubview(runner.view)
        try await body(runner, probe)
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

    /// `supports` in an App's own engine and in its Desk widget's: a
    /// capability nothing answers for in an engine is not offered there.
    func testWhatAnAppAndItsWidgetAreOffered() async throws {
        let (package, directory) = try await package()
        var app = AppDescription(
            appId: "parts-probe", slug: "parts-probe", name: "Parts probe", runtime: "native",
            packageBuild: Int(package.info.build), deploymentId: "d1", rpcMethods: [:], hasData: false)
        app.nativeGrants = NativeGrants.parse(
            ["background-task", "media"].map { ["capability": $0, "params": [String: Any]()] })
        let widget = try XCTUnwrap(WidgetSurface(widgetId: "today", placementId: "p1", width: 4, height: 3))
        for (surface, offered) in [(nil, ["background-task", "media"]), (widget, ["media"])] as [(WidgetSurface?, [String])] {
            let runner = try NativeAppRunner(
                package: package, running: Self.running(package), app: app, route: "", widget: surface, instance: "https://hatch.example.test",
                origin: XCTUnwrap(URL(string: "https://hatch.example.test")), token: "test", transport: NoNetwork(),
                accountDirectory: directory, cacheRoot: directory, offered: HatchHost.shared.glance.offered,
                consents: NativeConsentStore(directory: directory), shell: NativeAppRunner.Shell(
                    themeJSON: { nil }, unauthorized: {}, describe: { nil }, navigate: { _, _ in .unavailable }),
                tasks: surface == nil ? HatchHost.shared.tasks : nil, media: HatchHost.shared.media)
            defer { runner.stop() }
            let answer = await runner.bridge.call("hatch.native.supports", [String: Any]())
            XCTAssertEqual(answer["capabilities"] as? [String], offered)
        }
    }

    /// An App runs its glance taps itself where it can answer them: it held
    /// the capability when it opened, and it is no Desk widget.
    func testAnOpenAppAnswersTapsOfTheCapabilitiesItWasOpenedWith() async throws {
        let (package, directory) = try await package()
        var app = AppDescription(
            appId: "parts-probe", slug: "parts-probe", name: "Parts probe", runtime: "native",
            packageBuild: Int(package.info.build), deploymentId: "d1", rpcMethods: [:], hasData: false)
        app.nativeGrants = NativeGrants.parse([["capability": "widget", "params": [String: Any]()]])
        let desk = try XCTUnwrap(WidgetSurface(widgetId: "today", placementId: "p1", width: 4, height: 3))
        let args: [String: Any] = ["requestId": "r1", "ok": true]
        for (surface, code) in [(nil, "not_found"), (desk, "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM")]
            as [(WidgetSurface?, String)]
        {
            let runner = try NativeAppRunner(
                package: package, running: Self.running(package), app: app, route: "", widget: surface,
                instance: "https://hatch.example.test", origin: XCTUnwrap(URL(string: "https://hatch.example.test")), token: "test",
                transport: NoNetwork(), accountDirectory: directory, cacheRoot: directory, offered: ["widget", "live-activity"],
                consents: NativeConsentStore(directory: directory), shell: NativeAppRunner.Shell(
                    themeJSON: { nil }, unauthorized: {}, describe: { nil }, navigate: { _, _ in .unavailable }))
            XCTAssertEqual(runner.takesGlanceActions(from: "widget"), surface == nil)
            XCTAssertFalse(runner.takesGlanceActions(from: "live-activity"))
            let widget = await runner.bridge.call("hatch.native.widget.actionDone", args)
            XCTAssertEqual(widget["code"] as? String, code)
            let activity = await runner.bridge.call("hatch.native.live-activity.actionDone", args)
            XCTAssertEqual(activity["code"] as? String, "ERR_ACCESS_DENIED")
            runner.stop()
            XCTAssertFalse(runner.takesGlanceActions(from: "widget"))
        }
    }

    /// The signed App package, opened in a trust store of its own.
    private func package() async throws -> (package: NshPackage, directory: URL) {
        let bundle = Bundle(for: Self.self)
        let file = try XCTUnwrap(bundle.url(forResource: "parts-probe", withExtension: "nshpkg", subdirectory: "TestFixtures"))
        let root = try XCTUnwrap(bundle.url(forResource: "root", withExtension: "pub", subdirectory: "TestFixtures"))
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: directory) }
        let store = try NshStore(directory: directory.appendingPathComponent("trust"))
        try store.addRoot(String(contentsOf: root, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines))
        let opened = try await store.openPackage(at: file)
        return (try XCTUnwrap(opened.handle as? NshPackage), directory)
    }

    private static func running(_ package: NshPackage) -> RunningPackage {
        RunningPackage(appId: "parts-probe", build: Int(package.info.build), sha256: "")
    }

    private struct NoNetwork: HTTPTransport {
        func send(_ request: HTTPRequest) async throws -> HTTPResponse { throw URLError(.notConnectedToInternet) }
        func lines(_ request: HTTPRequest, _ line: @Sendable (String) -> Bool) async throws -> HTTPResponse {
            throw URLError(.notConnectedToInternet)
        }
    }
}
