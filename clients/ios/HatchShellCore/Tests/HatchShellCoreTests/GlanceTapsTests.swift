import Foundation
import HatchAppCore
import XCTest

@testable import HatchShellCore

@MainActor
final class GlanceTapsTests: XCTestCase {
    private final class Launcher: HeadlessEngineLauncher, @unchecked Sendable {
        final class Engine: HeadlessEngineHandle { func stop() async {} }
        private let lock = NSLock()
        private var _started: [String] = []
        var started: [String] { lock.withLock { _started } }

        func start(
            instance: String?, appId: String, capability: String, params: [String: Any],
            handlers: [String: HeadlessHostCall], runApp: @escaping HeadlessAppStart,
            failed: @escaping HeadlessEngineFailure
        ) async throws -> HeadlessEngineHandle {
            _ = runApp { lock.withLock { _started.append(instance ?? "") } }
            return Engine()
        }
    }

    /// One App runs one tap at a time: the second waits when the session
    /// ends, and must not run with the next one.
    func testTapsThatWaitEndWithTheirSession() async throws {
        let launcher = Launcher()
        let taps = GlanceTaps(dispatcher: GlanceActionDispatcher(launcher: launcher, timeout: 2, drain: 0))
        func tap(_ origin: String, _ appId: String) -> Task<GlanceActionOutcome, Never> {
            Task {
                await taps.run(
                    GlanceActionRequest(appId: appId, actionId: "add", source: .widget("today")), on: origin)
            }
        }
        // The App never answers, so each holds its turn.
        let first = tap("one", "app1")
        for _ in 0..<200 where launcher.started.isEmpty { try await Task.sleep(nanoseconds: 5_000_000) }
        let second = tap("one", "app1")
        let other = tap("two", "app2")
        for _ in 0..<200 where launcher.started.count < 2 { try await Task.sleep(nanoseconds: 5_000_000) }
        XCTAssertEqual(launcher.started, ["one", "two"])

        taps.endAll("one")
        let ended = [await first.value, await second.value]
        XCTAssertEqual(ended, [.failed, .failed])
        XCTAssertEqual(launcher.started, ["one", "two"])
        // Another instance's goes on.
        let outcome = await other.value
        XCTAssertEqual(outcome, .timedOut)
    }
}
