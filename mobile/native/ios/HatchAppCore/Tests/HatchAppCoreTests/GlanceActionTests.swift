import Foundation
import XCTest

@testable import HatchAppCore

/// A glance tap runs one headless engine: the App learns the request from
/// its params, only its answer for that request ends the run, and the
/// engine stops on every outcome.
final class GlanceActionTests: XCTestCase {
    /// Starts nothing: records the start and answers as the test says.
    final class FakeLauncher: HeadlessEngineLauncher, @unchecked Sendable {
        final class Handle: HeadlessEngineHandle, @unchecked Sendable {
            private let lock = NSLock()
            private var _stops = 0
            var stops: Int { lock.withLock { _stops } }
            func stop() async { lock.withLock { _stops += 1 } }
        }

        private let lock = NSLock()
        let handle = Handle()
        let failure: Error?
        /// How long `start` takes; it does not stop early when cancelled.
        let delay: TimeInterval
        /// Runs as the App, once the engine started.
        let app: @Sendable (_ params: [String: Any], _ handlers: [String: HeadlessHostCall]) async -> Void
        private(set) var started: (appId: String, capability: String, params: [String: Any], names: [String])?

        init(
            failure: Error? = nil, delay: TimeInterval = 0,
            app: @escaping @Sendable ([String: Any], [String: HeadlessHostCall]) async -> Void = { _, _ in }
        ) {
            self.failure = failure
            self.delay = delay
            self.app = app
        }

        func start(
            appId: String, capability: String, params: [String: Any], handlers: [String: HeadlessHostCall]
        ) async throws -> HeadlessEngineHandle {
            if delay > 0 { try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000)) }
            if let failure { throw failure }
            lock.withLock { started = (appId, capability, params, handlers.keys.sorted()) }
            let app = self.app
            Task { await app(params, handlers) }
            return handle
        }
    }

    private static func requestId(_ params: [String: Any]) -> String? {
        (params["glanceAction"] as? [String: Any])?["requestId"] as? String
    }

    let widgetTap = GlanceActionRequest(appId: "app1", actionId: "server.restart", source: .widget("build"))
    let activityTap = GlanceActionRequest(appId: "app1", actionId: "order.done", source: .activity("act1"))

    func testTheEngineParamsCarryTheRequest() throws {
        let params = activityTap.engineParams(requestId: "r1")
        XCTAssertEqual(params["surface"] as? String, "glance-action")
        let action = try XCTUnwrap(params["glanceAction"] as? [String: Any])
        XCTAssertEqual(action["requestId"] as? String, "r1")
        XCTAssertEqual(action["actionId"] as? String, "order.done")
        XCTAssertEqual(action["source"] as? [String: String], ["kind": "activity", "activityId": "act1"])
        XCTAssertEqual(
            (widgetTap.engineParams(requestId: "r2")["glanceAction"] as? [String: Any])?["source"] as? [String: String],
            ["kind": "widget", "widgetId": "build"])
        // Params cross into JS as JSON.
        XCTAssertTrue(JSONSerialization.isValidJSONObject(params))
    }

    func testTheDoneCallIsTheSourcesCapabilityAndTheOnlyNameAddedToTheGrant() throws {
        XCTAssertEqual(widgetTap.doneCall, "hatch.native.widget.actionDone")
        XCTAssertEqual(activityTap.doneCall, "hatch.native.live-activity.actionDone")
        let grant = try JSONSerialization.jsonObject(
            with: Data(HostCalls.grant(adding: [activityTap.doneCall]).utf8)) as? [String: [String]]
        XCTAssertEqual(grant, ["host": HostCalls.names + ["hatch.native.live-activity.actionDone"]])
    }

    func testTheAppsAnswerEndsTheRunAndStopsTheEngine() async {
        for ok in [true, false] {
            let launcher = FakeLauncher { params, handlers in
                let answer = await handlers["hatch.native.widget.actionDone"]?(
                    ["requestId": Self.requestId(params) ?? "", "ok": ok])
                XCTAssertEqual(answer?["ok"] as? Bool, true)
            }
            let outcome = await GlanceActionDispatcher(launcher: launcher, makeRequestId: { "r1" }).run(widgetTap)
            XCTAssertEqual(outcome, ok ? .ok : .failed)
            XCTAssertEqual(launcher.started?.appId, "app1")
            // The launcher refuses an App that no longer holds the tap's capability.
            XCTAssertEqual(launcher.started?.capability, "widget")
            XCTAssertEqual(launcher.started?.names, ["hatch.native.widget.actionDone"])
            XCTAssertEqual(launcher.started.flatMap { Self.requestId($0.params) }, "r1")
            XCTAssertEqual(launcher.handle.stops, 1)
        }
    }

    func testAnotherRequestsOrAMalformedAnswerIsIgnoredUntilTheTimeout() async {
        let launcher = FakeLauncher { _, handlers in
            let done = handlers["hatch.native.live-activity.actionDone"]
            let stale = await done?(["requestId": "someone-else", "ok": true])
            XCTAssertEqual(stale?["code"] as? String, "not_found")
            let malformed = await done?(["requestId": "r1", "ok": 1])
            XCTAssertEqual(malformed?["code"] as? String, "invalid_argument")
            let missing = await done?(nil)
            XCTAssertEqual(missing?["code"] as? String, "invalid_argument")
        }
        let started = Date()
        let outcome = await GlanceActionDispatcher(launcher: launcher, timeout: 0.2, makeRequestId: { "r1" })
            .run(activityTap)
        XCTAssertEqual(outcome, .timedOut)
        XCTAssertGreaterThanOrEqual(Date().timeIntervalSince(started), 0.2)
        XCTAssertEqual(launcher.handle.stops, 1)
    }

    func testOnlyTheFirstAnswerCounts() async {
        let launcher = FakeLauncher { params, handlers in
            let done = handlers["hatch.native.widget.actionDone"]
            _ = await done?(["requestId": Self.requestId(params) ?? "", "ok": false])
            _ = await done?(["requestId": Self.requestId(params) ?? "", "ok": true])
        }
        let outcome = await GlanceActionDispatcher(launcher: launcher, timeout: 5).run(widgetTap)
        XCTAssertEqual(outcome, .failed)
        XCTAssertEqual(launcher.handle.stops, 1)
    }

    func testAnEngineThatCannotStartFails() async {
        struct Refused: Error {}
        let launcher = FakeLauncher(failure: Refused())
        let outcome = await GlanceActionDispatcher(launcher: launcher, timeout: 5).run(widgetTap)
        XCTAssertEqual(outcome, .failed)
        XCTAssertNil(launcher.started)
        XCTAssertEqual(launcher.handle.stops, 0)
    }

    func testTheTimeoutHoldsWhileTheEngineStartsAndALateEngineIsStopped() async throws {
        let launcher = FakeLauncher(delay: 0.6)
        let started = Date()
        let outcome = await GlanceActionDispatcher(launcher: launcher, timeout: 0.1).run(widgetTap)
        XCTAssertEqual(outcome, .timedOut)
        XCTAssertLessThan(Date().timeIntervalSince(started), 0.5)
        try await Task.sleep(nanoseconds: 1_000_000_000)
        XCTAssertNotNil(launcher.started)
        XCTAssertEqual(launcher.handle.stops, 1)
    }

    func testCancellingTheRunStopsTheEngine() async {
        let launcher = FakeLauncher()
        let run = Task { await GlanceActionDispatcher(launcher: launcher, timeout: 30).run(widgetTap) }
        try? await Task.sleep(nanoseconds: 50_000_000)
        run.cancel()
        let outcome = await run.value
        XCTAssertEqual(outcome, .failed)
        XCTAssertEqual(launcher.handle.stops, 1)
    }
}
