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

            /// Whether `stop()` was called within `timeout`: a run may stop
            /// an engine that started late after it returned.
            func stopped(within timeout: TimeInterval) async -> Bool {
                await GlanceActionTests.eventually(within: timeout) { self.stops > 0 }
            }
        }

        typealias App = @Sendable (
            _ params: [String: Any], _ handlers: [String: HeadlessHostCall], _ failed: HeadlessEngineFailure
        ) async -> Void

        /// Opens once; waiting on it before then suspends.
        final class Latch: @unchecked Sendable {
            private let lock = NSLock()
            private var open = false
            private var waiters: [CheckedContinuation<Void, Never>] = []

            func release() {
                let waiting: [CheckedContinuation<Void, Never>] = lock.withLock {
                    open = true
                    defer { waiters = [] }
                    return waiters
                }
                waiting.forEach { $0.resume() }
            }

            /// Whether it opens within `timeout`.
            func opens(within timeout: TimeInterval) async -> Bool {
                await GlanceActionTests.eventually(within: timeout) { self.lock.withLock { self.open } }
            }

            func wait() async {
                await withCheckedContinuation { continuation in
                    let ready: Bool = lock.withLock {
                        if open { return true }
                        waiters.append(continuation)
                        return false
                    }
                    if ready { continuation.resume() }
                }
            }
        }

        private let lock = NSLock()
        let handle = Handle()
        let failure: Error?
        /// When set, `start` waits for it before the App would run.
        let hold: Latch?
        /// When set, `start` waits for it after the App ran, before it
        /// returns the engine.
        let handOver: Latch?
        /// Runs inside the App's start, on the starting thread, with the
        /// engine's `failed`; set before the run.
        var starting: @Sendable (_ failed: HeadlessEngineFailure) -> Void = { _ in }
        /// How long `start` takes before the App runs; cancelling does not shorten it.
        let delay: TimeInterval
        /// When above 0, `start` lets the App run first and returns this
        /// much later: an App that answers while its engine is starting.
        let returnDelay: TimeInterval
        /// Runs as the App, once the engine started.
        let app: App
        private var _started: (appId: String, capability: String, params: [String: Any], names: [String])?
        var started: (appId: String, capability: String, params: [String: Any], names: [String])? {
            lock.withLock { _started }
        }
        /// What `runApp` answered: whether the App ran.
        private var _allowed: Bool?
        var allowed: Bool? { lock.withLock { _allowed } }

        init(
            failure: Error? = nil, hold: Latch? = nil, handOver: Latch? = nil, delay: TimeInterval = 0,
            returnDelay: TimeInterval = 0, app: @escaping App = { _, _, _ in }
        ) {
            self.failure = failure
            self.hold = hold
            self.handOver = handOver
            self.delay = delay
            self.returnDelay = returnDelay
            self.app = app
        }

        func start(
            instance: String?, appId: String, capability: String, params: [String: Any],
            handlers: [String: HeadlessHostCall], runApp: @escaping HeadlessAppStart, failed: @escaping HeadlessEngineFailure
        ) async throws -> HeadlessEngineHandle {
            await hold?.wait()
            if delay > 0 { await GlanceActionTests.pause(delay) }
            if let failure { throw failure }
            // As a launcher must: the App starts only through `runApp`.
            let starting = self.starting
            let allowed = runApp {
                lock.withLock { _started = (appId, capability, params, handlers.keys.sorted()) }
                starting(failed)
            }
            lock.withLock { _allowed = allowed }
            guard allowed else { throw CancellationError() }
            await handOver?.wait()
            let app = self.app
            if returnDelay > 0 {
                await app(params, handlers, failed)
                await GlanceActionTests.pause(returnDelay)
            } else {
                Task { await app(params, handlers, failed) }
            }
            return handle
        }
    }

    /// Sleeps `seconds` whether or not the task is cancelled.
    static func pause(_ seconds: TimeInterval) async {
        await withCheckedContinuation { continuation in
            DispatchQueue.global().asyncAfter(deadline: .now() + seconds) { continuation.resume() }
        }
    }

    /// Whether `condition` holds within `timeout`, checked every few milliseconds.
    static func eventually(within timeout: TimeInterval, _ condition: @escaping @Sendable () -> Bool) async -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while !condition() {
            if Date() >= deadline { return false }
            try? await Task.sleep(nanoseconds: 5_000_000)
        }
        return true
    }

    static func requestId(_ params: [String: Any]) -> String? {
        (params["glanceAction"] as? [String: Any])?["requestId"] as? String
    }

    let widgetTap = GlanceActionRequest(appId: "app1", actionId: "server.restart", source: .widget("build"))
    let activityTap = GlanceActionRequest(appId: "app1", actionId: "order.done", source: .activity("act1"))

    func testTheEngineParamsCarryTheRequest() throws {
        let params = activityTap.request.engineParams(requestId: "r1")
        XCTAssertEqual(params["surface"] as? String, "glance-action")
        let action = try XCTUnwrap(params["glanceAction"] as? [String: Any])
        XCTAssertEqual(action["requestId"] as? String, "r1")
        XCTAssertEqual(action["actionId"] as? String, "order.done")
        XCTAssertEqual(action["source"] as? [String: String], ["kind": "activity", "activityId": "act1"])
        XCTAssertEqual(
            (widgetTap.request.engineParams(requestId: "r2")["glanceAction"] as? [String: Any])?["source"] as? [String: String],
            ["kind": "widget", "widgetId": "build"])
        // Params cross into JS as JSON.
        XCTAssertTrue(JSONSerialization.isValidJSONObject(params))
    }

    func testTheDoneCallIsTheSourcesCapabilityAndTheOnlyNameAddedToTheGrant() throws {
        XCTAssertEqual(widgetTap.request.doneCall, "hatch.native.widget.actionDone")
        XCTAssertEqual(activityTap.request.doneCall, "hatch.native.live-activity.actionDone")
        let grant = try JSONSerialization.jsonObject(
            with: Data(HostCalls.grant(adding: [activityTap.request.doneCall]).utf8)) as? [String: [String]]
        XCTAssertEqual(grant, ["host": HostCalls.names + ["hatch.native.live-activity.actionDone"]])
    }

    func testTheAppsAnswerEndsTheRunAndStopsTheEngine() async {
        for ok in [true, false] {
            let launcher = FakeLauncher { params, handlers, _ in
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
            let stopped = await launcher.handle.stopped(within: 2)
            XCTAssertTrue(stopped)
            XCTAssertEqual(launcher.handle.stops, 1)
        }
    }

    func testAnotherRequestsOrAMalformedAnswerIsIgnoredUntilTheTimeout() async {
        let launcher = FakeLauncher { _, handlers, _ in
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
        let stopped = await launcher.handle.stopped(within: 2)
        XCTAssertTrue(stopped)
        XCTAssertEqual(launcher.handle.stops, 1)
    }

    func testOnlyTheFirstAnswerCounts() async {
        let launcher = FakeLauncher { params, handlers, _ in
            let done = handlers["hatch.native.widget.actionDone"]
            _ = await done?(["requestId": Self.requestId(params) ?? "", "ok": false])
            _ = await done?(["requestId": Self.requestId(params) ?? "", "ok": true])
        }
        let outcome = await GlanceActionDispatcher(launcher: launcher, timeout: 5).run(widgetTap)
        XCTAssertEqual(outcome, .failed)
        let stopped = await launcher.handle.stopped(within: 2)
        XCTAssertTrue(stopped)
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

    func testAnAppThatFailsInItsEngineEndsTheRunWithoutWaitingForTheTimeout() async {
        let launcher = FakeLauncher { _, _, failed in failed("app_error", "Uncaught TypeError") }
        let started = Date()
        let outcome = await GlanceActionDispatcher(launcher: launcher, timeout: 5).run(widgetTap)
        XCTAssertEqual(outcome, .failed)
        XCTAssertLessThan(Date().timeIntervalSince(started), 2)
        let stopped = await launcher.handle.stopped(within: 2)
        XCTAssertTrue(stopped)
        XCTAssertEqual(launcher.handle.stops, 1)
    }

    /// The timeout holds while the package loads, and a run that timed out
    /// before its App would run never runs it.
    func testATapThatTimedOutWhileItsEngineLoadedNeverRunsTheApp() async {
        let hold = FakeLauncher.Latch()
        let launcher = FakeLauncher(hold: hold)
        let outcome = await GlanceActionDispatcher(launcher: launcher, timeout: 0.1).run(widgetTap)
        XCTAssertEqual(outcome, .timedOut)
        // The launch reaches the App's start only after the run ended.
        hold.release()
        let asked = await Self.eventually(within: 2) { launcher.allowed != nil }
        XCTAssertTrue(asked)
        XCTAssertEqual(launcher.allowed, false)
        XCTAssertNil(launcher.started)
    }

    /// An outcome that comes while the App starts, on the starting thread
    /// as from any other, ends the run only once the start returned; a run
    /// that ended starts nothing.
    func testAnOutcomeWhileTheAppStartsIsHeldBackUntilTheStartReturns() {
        let waiter = HeadlessRuns.Waiter()
        XCTAssertTrue(
            waiter.runApp {
                waiter.timeOut()
                XCTAssertNil(waiter.ready)
                waiter.finish(.answered(AppAnswer(ok: true)))
            })
        guard case .timedOut = waiter.ready else {
            return XCTFail("ended as \(String(describing: waiter.ready))")
        }
        var ran = false
        XCTAssertFalse(waiter.runApp { ran = true })
        XCTAssertFalse(ran)
    }

    /// The App failing inside its start ends the run (once the start
    /// returned) and stops the engine.
    func testAnAppThatFailsWhileItStartsEndsTheRun() async {
        let launcher = FakeLauncher()
        launcher.starting = { failed in failed("app_error", "Uncaught TypeError") }
        let outcome = await GlanceActionDispatcher(launcher: launcher, timeout: 30).run(widgetTap)
        XCTAssertEqual(outcome, .failed)
        XCTAssertNotNil(launcher.started)
        let stopped = await launcher.handle.stopped(within: 3)
        XCTAssertTrue(stopped)
        XCTAssertEqual(launcher.handle.stops, 1)
    }

    /// An App that started, in an engine handed over after its run ended, is stopped.
    func testAnEngineHandedOverAfterTheRunEndedIsStopped() async {
        let appStarted = FakeLauncher.Latch()
        let handOver = FakeLauncher.Latch()
        let launcher = FakeLauncher(handOver: handOver)
        launcher.starting = { _ in appStarted.release() }
        let run = Task { await GlanceActionDispatcher(launcher: launcher, timeout: 30).run(widgetTap) }
        let began = await appStarted.opens(within: 5)
        XCTAssertTrue(began, "the App never started")
        run.cancel()
        let outcome = await run.value
        XCTAssertEqual(outcome, .failed)
        XCTAssertNotNil(launcher.started)
        XCTAssertEqual(launcher.handle.stops, 0)
        handOver.release()
        let stopped = await launcher.handle.stopped(within: 3)
        XCTAssertTrue(stopped)
        XCTAssertEqual(launcher.handle.stops, 1)
    }

    /// The App the user opens starts once its task's run returned: its
    /// engine must not run then.
    func testARunThatOwnsItsAppReturnsOnceTheEngineStopped() async {
        let appStarted = FakeLauncher.Latch()
        let handOver = FakeLauncher.Latch()
        let launcher = FakeLauncher(handOver: handOver)
        launcher.starting = { _ in appStarted.release() }
        let request = HeadlessRun(
            instance: nil, appId: "app1", capability: "background-task", doneCall: "done", params: { _ in [:] })
        let run = Task {
            let outcome = await HeadlessRuns(launcher: launcher).run(request, timeout: 30, untilStopped: true)
            return (outcome, launcher.handle.stops)
        }
        let began = await appStarted.opens(within: 5)
        XCTAssertTrue(began, "the App never started")
        run.cancel()
        await Self.pause(0.1)
        handOver.release()
        let (outcome, stops) = await run.value
        guard case .cancelled = outcome else { return XCTFail("\(outcome)") }
        XCTAssertEqual(stops, 1)
    }

    /// The App can answer before `start` returns; the run ends then, not
    /// when `start` does, and the engine still stops once it is handed over.
    func testAnAnswerWhileTheEngineIsStillStartingEndsTheRunAtOnce() async {
        let launcher = FakeLauncher(returnDelay: 1) { params, handlers, _ in
            let done = handlers["hatch.native.widget.actionDone"]
            _ = await done?(["requestId": Self.requestId(params) ?? "", "ok": true])
        }
        let started = Date()
        let outcome = await GlanceActionDispatcher(launcher: launcher, timeout: 5).run(widgetTap)
        XCTAssertEqual(outcome, .ok)
        XCTAssertLessThan(Date().timeIntervalSince(started), 0.8)
        let stopped = await launcher.handle.stopped(within: 3)
        XCTAssertTrue(stopped)
        XCTAssertEqual(launcher.handle.stops, 1)
    }

    func testCancellingTheRunStopsTheEngine() async {
        let launcher = FakeLauncher()
        let run = Task { await GlanceActionDispatcher(launcher: launcher, timeout: 30).run(widgetTap) }
        let running = await Self.eventually(within: 2) { launcher.started != nil }
        XCTAssertTrue(running)
        run.cancel()
        let outcome = await run.value
        XCTAssertEqual(outcome, .failed)
        let stopped = await launcher.handle.stopped(within: 2)
        XCTAssertTrue(stopped)
        XCTAssertEqual(launcher.handle.stops, 1)
    }

    /// Counts engines from `start` until `stop`, per App and in all; each
    /// App answers `answerAfter` after it ran, and not before `answer`
    /// opens when set.
    final class CountingLauncher: HeadlessEngineLauncher, @unchecked Sendable {
        final class Engine: HeadlessEngineHandle, @unchecked Sendable {
            private let lock = NSLock()
            private var stopped = false
            private let onStop: @Sendable () -> Void
            init(onStop: @escaping @Sendable () -> Void) { self.onStop = onStop }
            func stop() async {
                let first: Bool = lock.withLock {
                    defer { stopped = true }
                    return !stopped
                }
                if first { onStop() }
            }
        }

        private let lock = NSLock()
        private var live: [String: Int] = [:]
        private var _most = 0
        private var _mostPerApp = 0
        private var _starts: [String] = []
        var most: Int { lock.withLock { _most } }
        var mostPerApp: Int { lock.withLock { _mostPerApp } }
        var starts: [String] { lock.withLock { _starts } }
        let answerAfter: TimeInterval
        let answer: FakeLauncher.Latch?

        init(answerAfter: TimeInterval, answer: FakeLauncher.Latch? = nil) {
            self.answerAfter = answerAfter
            self.answer = answer
        }

        func start(
            instance: String?, appId: String, capability: String, params: [String: Any],
            handlers: [String: HeadlessHostCall], runApp: @escaping HeadlessAppStart, failed: @escaping HeadlessEngineFailure
        ) async throws -> HeadlessEngineHandle {
            lock.withLock {
                _starts.append(appId)
                live[appId, default: 0] += 1
                _most = max(_most, live.values.reduce(0, +))
                _mostPerApp = max(_mostPerApp, live[appId]!)
            }
            let engine = Engine { [self] in lock.withLock { live[appId]! -= 1 } }
            guard runApp({}) else {
                await engine.stop()
                throw CancellationError()
            }
            let answerAfter = self.answerAfter
            let answer = self.answer
            let requestId = GlanceActionTests.requestId(params) ?? ""
            let done = handlers.values.first
            Task {
                await answer?.wait()
                await GlanceActionTests.pause(answerAfter)
                _ = await done?(["requestId": requestId, "ok": true])
            }
            return engine
        }
    }

    private func tap(_ appId: String) -> GlanceActionRequest {
        GlanceActionRequest(appId: appId, actionId: "x", source: .widget("w"))
    }

    func testEnginesRunOnePerAppAndTwoInAll() async {
        let launcher = CountingLauncher(answerAfter: 0.05)
        let dispatcher = GlanceActionDispatcher(launcher: launcher, timeout: 10, drain: 0)
        let taps = ["a", "a", "a", "b", "b", "c"].map(tap)
        let outcomes = await withTaskGroup(of: GlanceActionOutcome.self) { group in
            for request in taps { group.addTask { await dispatcher.run(request) } }
            return await group.reduce(into: [GlanceActionOutcome]()) { $0.append($1) }
        }
        XCTAssertEqual(outcomes, Array(repeating: .ok, count: 6))
        XCTAssertEqual(launcher.starts.count, 6)
        // A repeated tap waited for the one before it, the rest for a turn.
        XCTAssertEqual(launcher.mostPerApp, 1)
        XCTAssertLessThanOrEqual(launcher.most, 2)
    }

    /// A run that is not to wait ends at once while its App runs, and
    /// takes no turn from it.
    func testARunThatDoesNotWaitEndsWhileItsAppIsBusy() async {
        let launcher = FakeLauncher()
        let runs = HeadlessRuns(launcher: launcher, drain: 0)
        let run = HeadlessRun(
            instance: nil, appId: "a", capability: "background-task", doneCall: "done", params: { _ in [:] })
        let first = Task { await runs.run(run, timeout: 10, waits: false) }
        let started = await Self.eventually(within: 2) { launcher.started != nil }
        XCTAssertTrue(started)
        guard case .busy = await runs.run(run, timeout: 10, waits: false) else { return XCTFail("not busy") }
        XCTAssertFalse(runs.gate.tryAcquire("a"))
        first.cancel()
        _ = await first.value
        // The engine may still be handed over when the run returns.
        let free = await Self.eventually(within: 2) { runs.gate.tryAcquire("a") }
        XCTAssertTrue(free)
    }

    func testATapGivenUpWhileItWaitsNeverStartsAndTakesNoTurn() async {
        let answer = FakeLauncher.Latch()
        let launcher = CountingLauncher(answerAfter: 0, answer: answer)
        let dispatcher = GlanceActionDispatcher(launcher: launcher, timeout: 10, drain: 0)
        let first = Task { await dispatcher.run(tap("a")) }
        let running = await Self.eventually(within: 2) { launcher.starts.count == 1 }
        XCTAssertTrue(running)
        // The first App holds its answer, so the second tap stays queued.
        let waiting = Task { await dispatcher.run(tap("a")) }
        let queued = await Self.eventually(within: 2) { dispatcher.runs.gate.waiting == 1 }
        XCTAssertTrue(queued)
        waiting.cancel()
        let givenUp = await waiting.value
        XCTAssertEqual(givenUp, .failed)
        // It left the queue as its run ended.
        XCTAssertEqual(dispatcher.runs.gate.waiting, 0)
        answer.release()
        let answered = await first.value
        XCTAssertEqual(answered, .ok)
        XCTAssertEqual(launcher.starts, ["a"])
        // Its turn was not kept: the next tap runs.
        let next = await dispatcher.run(tap("a"))
        XCTAssertEqual(next, .ok)
        XCTAssertEqual(launcher.starts, ["a", "a"])
    }

    func testAWaiterGivenUpLeavesTheQueueAndTheOwnerKeepsItsTurn() async throws {
        let gate = TurnGate()
        try await gate.acquire("a")
        let left = FakeLauncher.Latch()
        let waiter = Task {
            defer { left.release() }
            try await gate.acquire("a")
        }
        let queued = await Self.eventually(within: 2) { gate.waiting == 1 }
        XCTAssertTrue(queued)
        waiter.cancel()
        // It leaves at once, not when the owner gives the turn back.
        let leftAtOnce = await left.opens(within: 2)
        XCTAssertTrue(leftAtOnce)
        if !leftAtOnce { gate.release("a") }
        do {
            try await waiter.value
            XCTFail("A cancelled waiter took a turn.")
        } catch {
            XCTAssertTrue(error is CancellationError)
        }
        guard leftAtOnce else { return }
        XCTAssertEqual(gate.waiting, 0)
        // "a" is still taken: the next waits until its owner gives it back.
        let next = FakeLauncher.Latch()
        let nextTurn = Task {
            try await gate.acquire("a")
            next.release()
        }
        let waitingAgain = await Self.eventually(within: 2) { gate.waiting == 1 }
        XCTAssertTrue(waitingAgain)
        let early = await next.opens(within: 0.1)
        XCTAssertFalse(early)
        gate.release("a")
        let admitted = await next.opens(within: 2)
        XCTAssertTrue(admitted)
        try await nextTurn.value
    }

    func testATapCancelledBeforeItRunsNeverReachesTheLauncher() async {
        let launcher = CountingLauncher(answerAfter: 0)
        let dispatcher = GlanceActionDispatcher(launcher: launcher, timeout: 10, drain: 0)
        // Cancellation that comes before the run is watching for it: a race
        // in which the launch could take a turn and load, so tried often.
        for _ in 0..<1000 {
            let outcome = await Task {
                withUnsafeCurrentTask { $0?.cancel() }
                return await dispatcher.run(tap("a"))
            }.value
            XCTAssertEqual(outcome, .failed)
        }
        // No turn was kept, and only this tap reached the launcher.
        let next = await dispatcher.run(tap("a"))
        XCTAssertEqual(next, .ok)
        XCTAssertEqual(launcher.starts, ["a"])
    }

    func testTheEngineRunsOnBrieflyAfterItsAppAnswered() async {
        let launcher = FakeLauncher { params, handlers, _ in
            _ = await handlers["hatch.native.widget.actionDone"]?(["requestId": Self.requestId(params) ?? "", "ok": true])
        }
        let started = Date()
        let outcome = await GlanceActionDispatcher(launcher: launcher, drain: 0.3).run(widgetTap)
        XCTAssertEqual(outcome, .ok)
        // The engine stops, and the run ends, only after the drain.
        XCTAssertGreaterThanOrEqual(Date().timeIntervalSince(started), 0.3)
        XCTAssertEqual(launcher.handle.stops, 1)
    }

    func testATapsAppMustBeLiveGrantedAndTheLoadedDeployment() {
        var app = AppDescription(
            appId: "app1", slug: "app1", name: "App", runtime: "native", packageBuild: 1, deploymentId: "d1",
            rpcMethods: [:], hasData: false)
        app.nativeGrants = NativeGrants(grants: [NativeGrant(capability: "widget")])
        XCTAssertNil(app.headlessRefusal(capability: "widget", loadedDeployment: "d1"))
        // Revoked (or never granted) for the tap's capability.
        XCTAssertEqual(
            app.headlessRefusal(capability: "live-activity", loadedDeployment: "d1")?.code, "permission_denied")
        // Redeployed while the package loaded.
        XCTAssertEqual(app.headlessRefusal(capability: "widget", loadedDeployment: "d0")?.code, "unavailable")
        app.archived = true
        XCTAssertEqual(app.headlessRefusal(capability: "widget", loadedDeployment: "d1")?.publicCode, "APP_ARCHIVED")
    }
}
