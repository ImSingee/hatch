import Foundation
import XCTest

@testable import HatchAppCore
@testable import HatchShellCore

@MainActor
final class GlanceTapsTests: XCTestCase {
    /// Engines with no window, whose Apps never answer.
    private final class Launcher: HeadlessEngineLauncher, @unchecked Sendable {
        final class Engine: HeadlessEngineHandle, @unchecked Sendable {
            private let launcher: Launcher
            init(_ launcher: Launcher) { self.launcher = launcher }
            func stop() async { launcher.lock.withLock { launcher._stops += 1 } }
        }
        private let lock = NSLock()
        private var _started: [String] = []
        private var _stops = 0
        private var _handsOver = true
        var started: [String] { lock.withLock { _started } }
        var stops: Int { lock.withLock { _stops } }
        /// While false, an App that started keeps its engine from being
        /// handed over.
        var handsOver: Bool {
            get { lock.withLock { _handsOver } }
            set { lock.withLock { _handsOver = newValue } }
        }

        func start(
            instance: String?, appId: String, capability: String, params: [String: Any],
            handlers: [String: HeadlessHostCall], runApp: @escaping HeadlessAppStart,
            failed: @escaping HeadlessEngineFailure
        ) async throws -> HeadlessEngineHandle {
            _ = runApp { lock.withLock { _started.append(instance ?? "") } }
            // A run that ends does not cut this short.
            await Task.detached { while !self.handsOver { try? await Task.sleep(nanoseconds: 2_000_000) } }.value
            return Engine(self)
        }
    }

    /// An App that is open, and what it was sent.
    private final class OpenApp: AppSessionRunner {
        let taps = OpenAppTaps()
        var capabilities: Set<String> = ["widget"]
        var sent: [[String: Any]] = []
        var ids: [String] { sent.compactMap { $0["requestId"] as? String } }
        func stop() { taps.end() }
        func theme(_ theme: NativeTheme) {}
        func visibilityChanged(_ visible: Bool) {}
        var isOnScreen: Bool { false }
        func takesRequests(of capability: String) -> Bool { capabilities.contains(capability) }
        func request(_ request: AppRequest) async -> AppRequestOutcome {
            await taps.run(request) { sent.append($1) }
        }
        /// Whether something waited for this answer.
        func done(_ requestId: String, capability: String, ok: Bool) -> Bool {
            taps.done(["requestId": requestId, "ok": ok], capability: capability)["ok"] as? Bool == true
        }
    }

    private final class Host: GlanceTapApps {
        var engines: [String: AppSessions.Engine] = [:]
        var described = GlanceTapsTests.app(grants: ["widget"])
        var duringDescribe: () -> Void = {}
        /// The instance does not answer: the read ends as its task does.
        var describeHangs = false
        /// Resumed by `runs`.
        private var starts: [AsyncStream<Void>.Continuation] = []

        func appEngine(_ origin: String, appId: String) -> AppSessions.Engine { engines[appId] ?? .none }
        func appStarted(_ origin: String, appId: String) async {
            let (stream, start) = AsyncStream.makeStream(of: Void.self)
            starts.append(start)
            for await _ in stream {}
        }
        func describeApp(_ origin: String, appId: String) async throws -> AppDescription {
            duringDescribe()
            if describeHangs {
                do { try await Task.sleep(nanoseconds: 10_000_000_000) } catch { throw URLError(.cancelled) }
            }
            return described
        }
        func runs(_ engine: AppSessions.Engine) {
            engines["app1"] = engine
            starts.forEach { $0.finish() }
        }
    }

    private static func app(grants: [String], archived: Bool = false, deployment: String = "d1") -> AppDescription {
        var app = AppDescription(
            appId: "app1", slug: "app", name: "App", runtime: "native", packageBuild: 1, deploymentId: deployment,
            rpcMethods: [:], hasData: false)
        app.archived = archived
        app.nativeGrants = NativeGrants.parse(grants.map { ["capability": $0, "params": [String: Any]()] })
        return app
    }

    private let launcher = Launcher()
    private let host = Host()
    private let open = OpenApp()

    private func taps(timeout: TimeInterval = 5, openWaits: TimeInterval = 0.05) -> GlanceTaps {
        GlanceTaps(
            dispatcher: GlanceActionDispatcher(launcher: launcher, drain: 0), apps: host, timeout: timeout,
            openWaits: openWaits)
    }

    private func tap(
        _ taps: GlanceTaps, _ actionId: String = "add", on origin: String = "one", app appId: String = "app1"
    ) -> Task<GlanceActionOutcome, Never> {
        Task {
            await taps.run(
                GlanceActionRequest(appId: appId, actionId: actionId, source: .widget("today")), on: origin)
        }
    }

    private struct NeverCame: Error {}

    private func until(_ holds: () -> Bool) async throws {
        for _ in 0..<400 where !holds() { try await Task.sleep(nanoseconds: 5_000_000) }
        if !holds() { throw NeverCame() }
    }

    /// One App runs one tap at a time: the second waits when the session
    /// ends, and must not run with the next one.
    func testTapsThatWaitEndWithTheirSession() async throws {
        let taps = taps(timeout: 1)
        // The App never answers, so each holds its turn.
        let first = tap(taps)
        try await until { launcher.started == ["one"] }
        let second = tap(taps)
        let other = tap(taps, on: "two", app: "app2")
        try await until { launcher.started.count == 2 }

        taps.endAll("one")
        let ended = [await first.value, await second.value]
        XCTAssertEqual(ended, [.failed, .failed])
        XCTAssertEqual(launcher.started, ["one", "two"])
        // Another instance's goes on.
        let outcome = await other.value
        XCTAssertEqual(outcome, .timedOut)
    }

    func testAnOpenAppRunsItsTapsOneAfterTheOther() async throws {
        host.engines["app1"] = .open(open)
        let taps = taps()
        let first = tap(taps, "add")
        try await until { open.sent.count == 1 }
        let second = tap(taps, "clear")
        try? await Task.sleep(nanoseconds: 50_000_000)
        XCTAssertEqual(open.sent.count, 1)
        XCTAssertEqual(open.sent[0]["actionId"] as? String, "add")
        XCTAssertEqual(open.sent[0]["source"] as? [String: String], ["kind": "widget", "widgetId": "today"])

        // Only the answer to the request that waits, by its capability.
        XCTAssertFalse(open.done("another", capability: "widget", ok: true))
        XCTAssertFalse(open.done(open.ids[0], capability: "live-activity", ok: true))
        XCTAssertTrue(open.done(open.ids[0], capability: "widget", ok: true))
        XCTAssertFalse(open.done(open.ids[0], capability: "widget", ok: true))
        try await until { open.sent.count == 2 }
        XCTAssertTrue(open.done(open.ids[1], capability: "widget", ok: false))
        let outcomes = [await first.value, await second.value]
        XCTAssertEqual(outcomes, [.ok, .failed])
        XCTAssertEqual(launcher.started, [])
    }

    func testATapInAnOpenAppEndsWithItsTimeItsAppOrItsSession() async throws {
        host.engines["app1"] = .open(open)
        let silent = await tap(taps(timeout: 0.05)).value
        XCTAssertEqual(silent, .timedOut)
        XCTAssertFalse(open.done(open.ids[0], capability: "widget", ok: true), "nothing waits any more")

        let taps = taps()
        for (index, end) in [{ self.open.stop() }, { taps.endAll("one") }].enumerated() {
            let run = tap(taps)
            try await until { open.sent.count == index + 2 }
            end()
            let outcome = await run.value
            XCTAssertEqual(outcome, .failed)
        }
        XCTAssertEqual(launcher.started, [], "an action that was sent never runs again")
    }

    /// The instance is no reason for a tap that ends while its App's grant
    /// is read.
    func testATapThatEndsWhileItsGrantIsReadSaysSo() async throws {
        host.engines["app1"] = .open(open)
        host.describeHangs = true
        let silent = await tap(taps(timeout: 0.05)).value
        XCTAssertEqual(silent, .timedOut)

        var reads = 0
        host.duringDescribe = { reads += 1 }
        let taps = taps()
        let request = GlanceActionRequest(appId: "app1", actionId: "add", source: .widget("today"), instance: "one").request
        let run = Task { await taps.run(request, on: "one") }
        try await until { reads == 1 }
        taps.endAll("one")
        guard case .failed = await run.value else { return XCTFail("the end of the session is no refusal") }
        XCTAssertEqual(open.sent.count, 0)
    }

    /// The open App keeps the grant it started with, and goes on with the
    /// deployment it started from.
    func testAnOpenAppGetsATapOnlyWhileItMayRunIt() async throws {
        host.engines["app1"] = .open(open)
        let taps = taps()
        for refused in [Self.app(grants: []), Self.app(grants: ["widget"], archived: true)] {
            host.described = refused
            let outcome = await tap(taps).value
            XCTAssertEqual(outcome, .failed)
        }
        XCTAssertEqual(open.sent.count, 0)
        XCTAssertEqual(launcher.started, [])

        host.described = Self.app(grants: ["widget"], deployment: "d2")
        let run = tap(taps)
        try await until { open.sent.count == 1 }
        XCTAssertTrue(open.done(open.ids[0], capability: "widget", ok: true))
        let outcome = await run.value
        XCTAssertEqual(outcome, .ok)
    }

    func testAnAppThatCannotAnswerOrClosedMeanwhileRunsATapWithNoWindow() async throws {
        host.engines["app1"] = .open(open)
        open.capabilities = []
        let web = tap(taps(timeout: 0.3))
        try await until { launcher.started.count == 1 }
        _ = await web.value

        open.capabilities = ["widget"]
        host.duringDescribe = { self.host.engines["app1"] = nil }
        let closed = tap(taps(timeout: 0.3))
        try await until { launcher.started.count == 2 }
        _ = await closed.value
        XCTAssertEqual(open.sent.count, 0)
    }

    func testATapWaitsForAnAppThatStarts() async throws {
        host.engines["app1"] = .starting
        let late = await tap(taps(timeout: 0.05)).value
        XCTAssertEqual(late, .timedOut)
        let run = tap(taps())
        try? await Task.sleep(nanoseconds: 50_000_000)
        XCTAssertEqual(launcher.started, [])
        host.runs(.open(open))
        try await until { open.sent.count == 1 }
        XCTAssertTrue(open.done(open.ids[0], capability: "widget", ok: true))
        let outcome = await run.value
        XCTAssertEqual(outcome, .ok)
        XCTAssertEqual(launcher.started, [])
    }

    /// The App runs in one engine: opening it waits a moment for the tap
    /// that runs, and takes those behind it.
    func testAnAppTheUserOpensEndsItsTapWithNoWindow() async throws {
        let taps = taps()
        let first = tap(taps)
        try await until { launcher.started.count == 1 }
        let second = tap(taps, "clear")
        host.engines["app1"] = .starting
        await taps.userOpens("one", appId: "app1")
        let ended = await first.value
        XCTAssertEqual(ended, .failed)
        await taps.userOpens("one", appId: "app1")
        host.runs(.open(open))
        try await until { open.sent.count == 1 }
        XCTAssertEqual(open.sent[0]["actionId"] as? String, "clear")
        XCTAssertTrue(open.done(open.ids[0], capability: "widget", ok: true))
        let outcome = await second.value
        XCTAssertEqual(outcome, .ok)
        XCTAssertEqual(launcher.started.count, 1)
    }

    /// A tap may end while its engine is still being handed over: the App
    /// the user opens starts only once that engine stopped.
    func testAnAppTheUserOpensWaitsForTheEngineOfItsTapToStop() async throws {
        launcher.handsOver = false
        let taps = taps()
        let tap = tap(taps)
        try await until { launcher.started.count == 1 }
        let opens = Task {
            await taps.userOpens("one", appId: "app1")
            return launcher.stops
        }
        // Well past the wait after which the tap ends.
        try await Task.sleep(nanoseconds: 200_000_000)
        launcher.handsOver = true
        let stops = await opens.value
        XCTAssertEqual(stops, 1, "the App started beside the tap's engine")
        let ended = await tap.value
        XCTAssertEqual(ended, .failed)
    }

    func testTheOpenAppsAnswerNeedsARequestAndAFlag() async throws {
        let calls = GlanceTapCalls(capability: "widget", open: open.taps)
        let scope = AppScope(appId: "app1", deploymentId: "d1", rpcMethods: [:], hasData: false)!
        let unnamed = await calls.call("actionDone", ["ok": true], scope: scope)
        XCTAssertEqual(unnamed["code"] as? String, "invalid_argument")
        let run = Task {
            await open.request(
                GlanceActionRequest(appId: "app1", actionId: "add", source: .widget("today")).request)
        }
        try await until { open.sent.count == 1 }
        let stale = await calls.call("actionDone", ["requestId": "r1", "ok": true], scope: scope)
        XCTAssertEqual(stale["code"] as? String, "not_found")
        for args in [["requestId": open.ids[0]], ["requestId": open.ids[0], "ok": 1]] as [[String: Any]] {
            let answer = await calls.call("actionDone", args, scope: scope)
            XCTAssertEqual(answer["code"] as? String, "invalid_argument")
        }
        let answer = await calls.call("actionDone", ["requestId": open.ids[0], "ok": true], scope: scope)
        XCTAssertEqual(answer["ok"] as? Bool, true)
        let outcome = GlanceActionOutcome(await run.value)
        XCTAssertEqual(outcome, .ok)
    }

    /// Before its engine starts, a tap waits for its App's background task
    /// to stop. The session may end meanwhile, and another account sign in.
    func testATapWhoseSessionEndsBeforeItIsReadyNeverRuns() async throws {
        let taps = taps(timeout: 1)
        var stopped: CheckedContinuation<Void, Never>?
        let tap = Task {
            await taps.run(
                GlanceActionRequest(appId: "app1", actionId: "add", source: .widget("today")), on: "one",
                ready: { await withCheckedContinuation { stopped = $0 } })
        }
        try await until { stopped != nil }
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
        _ = await self.tap(taps).value
        XCTAssertEqual(launcher.started, ["one"])
    }

    func testTheWaitBeforeATapRunsCountsAsItsTime() async {
        let outcome = await taps(timeout: 0.2).run(
            GlanceActionRequest(appId: "app1", actionId: "add", source: .widget("today")), on: "one",
            ready: { try? await Task.sleep(nanoseconds: 300_000_000) })
        XCTAssertEqual(outcome, .timedOut)
        XCTAssertEqual(launcher.started, [])
    }

    /// Actions take turns with the taps of their App, and the whole answer
    /// comes back, with where it is from.
    func testAnActionWaitsBehindATapAndBringsItsAnswer() async throws {
        host.engines["app1"] = .open(open)
        host.described = Self.app(grants: ["widget", "actions"])
        open.capabilities = ["widget", "actions"]
        let taps = taps()
        let tap = tap(taps)
        try await until { open.sent.count == 1 }
        let request = AppAction(name: "log", title: "Log", inputs: []).request("app1", on: "one", values: [:])
        let action = Task { await taps.run(request, on: "one") }
        try? await Task.sleep(nanoseconds: 50_000_000)
        XCTAssertEqual(open.sent.count, 1)
        XCTAssertTrue(open.done(open.ids[0], capability: "widget", ok: true))
        _ = await tap.value
        try await until { open.sent.count == 2 }
        XCTAssertEqual(open.sent[1]["name"] as? String, "log")
        XCTAssertFalse(open.done(open.ids[1], capability: "widget", ok: true))
        let taken = open.taps.done(["requestId": open.ids[1], "say": "Logged."], capability: "actions")
        XCTAssertEqual(taken["ok"] as? Bool, true)
        guard case .answered(let answer, open: true) = await action.value else { return XCTFail("no answer") }
        XCTAssertEqual(answer.fields["say"] as? String, "Logged.")
    }

    /// The time a run has left may be less than a tap's.
    func testAnActionEndsWithTheTimeItHasLeft() async {
        host.engines["app1"] = .open(open)
        host.described = Self.app(grants: ["actions"])
        open.capabilities = ["actions"]
        let request = AppAction(name: "log", title: "Log", inputs: []).request("app1", on: "one", values: [:])
        let outcome = await taps(timeout: 5).run(request, on: "one", limit: 0.05)
        guard case .timedOut = outcome else { return XCTFail("\(outcome)") }
    }

    func testARefusedActionSaysWhy() async {
        host.engines["app1"] = .open(open)
        host.described = Self.app(grants: [])
        open.capabilities = ["actions"]
        let request = AppAction(name: "log", title: "Log", inputs: []).request("app1", on: "one", values: [:])
        guard case .refused(let error as PlatformError) = await taps().run(request, on: "one") else {
            return XCTFail("it ran")
        }
        XCTAssertEqual(error.code, "permission_denied")
        XCTAssertEqual(open.sent.count, 0)
    }
}
