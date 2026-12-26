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

    /// Before its engine starts, a tap waits for its App's background task
    /// to stop. The session may end meanwhile, and another account sign in.
    func testATapWhoseSessionEndsBeforeItIsReadyNeverRuns() async throws {
        let launcher = Launcher()
        let taps = GlanceTaps(dispatcher: GlanceActionDispatcher(launcher: launcher, timeout: 1, drain: 0))
        var stopped: CheckedContinuation<Void, Never>?
        let tap = Task {
            await taps.run(
                GlanceActionRequest(appId: "app1", actionId: "add", source: .widget("today")), on: "one",
                ready: { await withCheckedContinuation { stopped = $0 } })
        }
        for _ in 0..<200 where stopped == nil { try await Task.sleep(nanoseconds: 5_000_000) }
        // No task of the App takes the place of the one that stops.
        XCTAssertTrue(taps.atWork("one", appId: "app1"))
        XCTAssertFalse(taps.atWork("one", appId: "app2"))
        XCTAssertFalse(taps.atWork("two", appId: "app1"))

        taps.endAll("one")
        try XCTUnwrap(stopped).resume()
        let outcome = await tap.value
        XCTAssertEqual(outcome, .failed)
        XCTAssertEqual(launcher.started, [])
        XCTAssertFalse(taps.atWork("one", appId: "app1"))
        // It kept no turn: the next session's tap runs.
        _ = await taps.run(
            GlanceActionRequest(appId: "app1", actionId: "add", source: .widget("today")), on: "one")
        XCTAssertEqual(launcher.started, ["one"])
    }

    func testTheWaitBeforeATapRunsCountsAsItsTime() async {
        let launcher = Launcher()
        let taps = GlanceTaps(dispatcher: GlanceActionDispatcher(launcher: launcher, timeout: 0.2, drain: 0))
        let outcome = await taps.run(
            GlanceActionRequest(appId: "app1", actionId: "add", source: .widget("today")), on: "one",
            ready: { try? await Task.sleep(nanoseconds: 300_000_000) })
        XCTAssertEqual(outcome, .timedOut)
        XCTAssertEqual(launcher.started, [])
    }
}
