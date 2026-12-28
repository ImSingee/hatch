import Foundation
import XCTest

@testable import HatchAppCore

/// Leaving the instance (`AppEngineManager.configure` signing out) ends
/// every headless engine: its tap fails at once, whether the App runs or
/// its package still loads, and an engine still loading never runs its App.
@MainActor
final class HeadlessEnginesTests: XCTestCase {
    /// Starts engines as the iOS runtime does: each registered in `engines`
    /// as its start begins, its loading given up once the engine no longer
    /// runs, and the App started only through `runApp` while it does.
    final class RuntimeLikeLauncher: HeadlessEngineLauncher, @unchecked Sendable {
        @MainActor
        final class Handle: HeadlessEngineHandle {
            let engine: HeadlessEngines.Engine
            private(set) var stops = 0

            init(_ engine: HeadlessEngines.Engine) { self.engine = engine }

            func stop() async {
                stops += 1
                engine.release()
            }
        }

        let engines: HeadlessEngines
        /// Whether the package is still loading: it loads until the engine stops.
        let loading: Bool
        let appStarted = GlanceActionTests.FakeLauncher.Latch()
        private let lock = NSLock()
        private var _codes: [String] = []
        private var _gaveUp = false
        private var _handle: Handle?
        /// The codes the engines' `failed` heard.
        var codes: [String] { lock.withLock { _codes } }
        /// Whether a start gave up while its package loaded.
        var gaveUp: Bool { lock.withLock { _gaveUp } }
        var handle: Handle? { lock.withLock { _handle } }

        init(engines: HeadlessEngines, loading: Bool = false) {
            self.engines = engines
            self.loading = loading
        }

        func start(
            instance: String?, appId: String, capability: String, params: [String: Any],
            handlers: [String: HeadlessHostCall], runApp: @escaping HeadlessAppStart, failed: @escaping HeadlessEngineFailure
        ) async throws -> HeadlessEngineHandle {
            let engines = self.engines
            let engine = await MainActor.run {
                engines.begin { code, message in
                    self.lock.withLock { self._codes.append(code) }
                    failed(code, message)
                }
            }
            if loading {
                // As the runtime's package load checks the engine between steps.
                while await MainActor.run(body: { engine.running }) {
                    try? await Task.sleep(nanoseconds: 5_000_000)
                }
                lock.withLock { _gaveUp = true }
                throw CancellationError()
            }
            let running = await MainActor.run { engine.running }
            guard running else { throw CancellationError() }
            guard runApp({ self.appStarted.release() }) else { throw CancellationError() }
            let handle = await MainActor.run { Handle(engine) }
            lock.withLock { _handle = handle }
            return handle
        }
    }

    let widgetTap = GlanceActionRequest(appId: "app1", actionId: "server.restart", source: .widget("build"))

    /// Waits on the main actor until `condition` holds, for up to `timeout`.
    func until(within timeout: TimeInterval = 5, _ condition: @escaping () -> Bool) async -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while !condition() {
            if Date() >= deadline { return false }
            try? await Task.sleep(nanoseconds: 5_000_000)
        }
        return true
    }

    func testLeavingTheInstanceFailsATapWhoseEngineStillLoads() async {
        let engines = HeadlessEngines()
        let launcher = RuntimeLikeLauncher(engines: engines, loading: true)
        let dispatcher = GlanceActionDispatcher(launcher: launcher, timeout: 10)
        let started = Date()
        let run = Task.detached { await dispatcher.run(self.widgetTap) }
        let registered = await until { engines.count == 1 }
        XCTAssertTrue(registered, "the engine never began")

        engines.endAll(code: "unauthenticated", message: "Signed out of this instance.")
        let outcome = await run.value
        XCTAssertEqual(outcome, .failed)
        XCTAssertLessThan(Date().timeIntervalSince(started), 5)
        XCTAssertEqual(launcher.codes, ["unauthenticated"])
        XCTAssertEqual(engines.count, 0)
        // Its start gives up and the App never runs.
        let gaveUp = await until { launcher.gaveUp }
        XCTAssertTrue(gaveUp)
        let ran = await launcher.appStarted.opens(within: 0.2)
        XCTAssertFalse(ran)
    }

    func testLeavingTheInstanceFailsATapWhoseAppRuns() async {
        let engines = HeadlessEngines()
        let launcher = RuntimeLikeLauncher(engines: engines)
        let dispatcher = GlanceActionDispatcher(launcher: launcher, timeout: 10)
        let started = Date()
        let run = Task.detached { await dispatcher.run(self.widgetTap) }
        let began = await launcher.appStarted.opens(within: 5)
        XCTAssertTrue(began, "the App never started")
        // The App runs and has not answered.
        let handedOver = await until { launcher.handle != nil }
        XCTAssertTrue(handedOver)

        engines.endAll(code: "unauthenticated", message: "Signed out of this instance.")
        let outcome = await run.value
        XCTAssertEqual(outcome, .failed)
        XCTAssertLessThan(Date().timeIntervalSince(started), 5)
        XCTAssertEqual(launcher.codes, ["unauthenticated"])
        XCTAssertEqual(engines.count, 0)
        // The run may end before the dispatcher holds the engine; it stops it then.
        let stopped = await until { launcher.handle?.stops == 1 }
        XCTAssertTrue(stopped)
        // A released engine's tap has its outcome: ending again tells it nothing.
        engines.endAll(code: "unauthenticated", message: "Signed out of this instance.")
        XCTAssertEqual(launcher.codes, ["unauthenticated"])
    }
}
