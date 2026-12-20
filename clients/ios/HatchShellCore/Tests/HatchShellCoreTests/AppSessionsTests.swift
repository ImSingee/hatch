import Foundation
@testable import HatchAppCore
import XCTest

@testable import HatchShellCore

/// `apps.open`, `apps.attach`, `apps.close` and `apps.closed` against played
/// runners (`docs/platform-ui-host.md`, "App sessions").
@MainActor
final class AppSessionsTests: XCTestCase {
    final class Runner: AppSessionRunner {
        let appId: String
        var stopped = false
        var themes: [String] = []
        var visibility: [Bool] = []
        var isOnScreen = false
        var shownIn: Slot?
        init(appId: String) { self.appId = appId }
        func stop() { stopped = true }
        func theme(_ theme: Any) { themes.append(theme as? String ?? "") }
        func visibilityChanged(_ visible: Bool) { visibility.append(visible) }
    }

    final class Slot: AppSurfaceSlot {
        func show(_ runner: AppSessionRunner) {
            (runner as? Runner)?.shownIn = self
            (runner as? Runner)?.isOnScreen = true
        }
    }

    final class Launcher: AppSessionLauncher {
        var launched: [AppOpenRequest] = []
        var runners: [Runner] = []
        var ends: [(String) -> Void] = []
        var failure: AppOpenFailure?
        /// Holds every launch until it opens.
        var gate: Gate?

        func launch(_ request: AppOpenRequest, end: @escaping @MainActor (String) -> Void) async throws
            -> AppSessionRunner
        {
            launched.append(request)
            try await gate?.wait()
            if let failure { throw failure }
            let runner = Runner(appId: request.appId)
            runners.append(runner)
            ends.append(end)
            return runner
        }
    }

    var launcher: Launcher!
    var closed: [(String, String)] = []
    var clock = ContinuousClock.now
    var sessions: AppSessions!

    override func setUp() async throws {
        launcher = Launcher()
        closed = []
        clock = .now
        sessions = makeSessions(limit: 3)
    }

    func makeSessions(limit: Int) -> AppSessions {
        AppSessions(
            launcher: launcher, limit: limit, closed: { [unowned self] in self.closed.append(($0, $1)) },
            now: { [unowned self] in self.clock },
            // The timer never fires: the test checks the time itself.
            sleep: { _ in try await Task.sleep(nanoseconds: 60_000_000_000) })
    }

    func id(_ answer: [String: Any]) -> String? { answer["sessionId"] as? String }

    /// An attach that is still waiting a moment later.
    func waitingAttach(_ sessionId: String, _ viewId: String) async -> Task<Bool, Never> {
        let sessions = sessions!
        let answered = expectation(description: "answered early")
        answered.isInverted = true
        let task = Task {
            let attached = await sessions.attach(sessionId: sessionId, viewId: viewId)
            answered.fulfill()
            return attached
        }
        await fulfillment(of: [answered], timeout: 0.2)
        return task
    }
    func code(_ answer: [String: Any]) -> String? { (answer["error"] as? [String: Any])?["code"] as? String }

    func testOpeningARunningAppAnswersItsSessionAndANewSessionGetsANewId() async {
        let first = await sessions.open(AppOpenRequest(appId: "a1"))
        let again = await sessions.open(AppOpenRequest(appId: "a1", route: "/other"))
        XCTAssertNotNil(id(first))
        XCTAssertEqual(id(again), id(first))
        XCTAssertEqual(first["presentation"] as? String, "embedded")
        XCTAssertEqual(launcher.launched.count, 1)
        sessions.close(sessionId: id(first)!)
        XCTAssertTrue(launcher.runners[0].stopped)
        // The UI closed it: nothing goes back.
        XCTAssertTrue(closed.isEmpty)
        let reopened = await sessions.open(AppOpenRequest(appId: "a1"))
        XCTAssertNotEqual(id(reopened), id(first))
        // Closing an ended session changes nothing.
        sessions.close(sessionId: id(first)!)
        XCTAssertFalse(launcher.runners[1].stopped)
    }

    func testOpensOfOneAppWhileItStartsShareTheStart() async {
        let gate = Gate()
        launcher.gate = gate
        let sessions = sessions!
        let first = Task { await sessions.open(AppOpenRequest(appId: "a1")) }
        await gate.waiting()
        let early = expectation(description: "second answered early")
        early.isInverted = true
        let second = Task {
            let answer = await sessions.open(AppOpenRequest(appId: "a1"))
            early.fulfill()
            return answer
        }
        await fulfillment(of: [early], timeout: 0.2)
        gate.open()
        let (a, b) = (await first.value, await second.value)
        XCTAssertNotNil(id(a))
        XCTAssertEqual(id(a), id(b))
        XCTAssertEqual(launcher.launched.count, 1)
    }

    func testAnOpenThatFailedAnswersItsCodeAndStartsNothing() async {
        launcher.failure = AppOpenFailure(AppOpenFailure.untrustedPackage, "revoked: k1")
        let answer = await sessions.open(AppOpenRequest(appId: "a1"))
        XCTAssertEqual(code(answer), "untrusted_package")
        XCTAssertTrue(sessions.sessionIds.isEmpty)
        // Desk widgets run from a later version.
        let widget = await sessions.open(AppOpenRequest(appId: "a1", surface: "widget:w1"))
        XCTAssertEqual(code(widget), "unsupported_runtime")
        XCTAssertEqual(launcher.launched.count, 1)
    }

    func testAnAttachBeforeItsSurfaceHasItsViewIdWaitsForIt() async {
        let sessionId = id(await sessions.open(AppOpenRequest(appId: "a1")))!
        let attached = await waitingAttach(sessionId, "v1")
        let slot = Slot()
        sessions.register(slot, viewId: "v1")
        let answer = await attached.value
        XCTAssertTrue(answer)
        XCTAssertTrue(launcher.runners[0].shownIn === slot)
        // Another surface takes it over at once.
        let other = Slot()
        sessions.register(other, viewId: "v2")
        let moved = await sessions.attach(sessionId: sessionId, viewId: "v2")
        XCTAssertTrue(moved)
        XCTAssertTrue(launcher.runners[0].shownIn === other)
        let unknown = await sessions.attach(sessionId: "gone", viewId: "v2")
        XCTAssertFalse(unknown)
    }

    func testAnAttachWaitingForASessionThatEndsAnswersFalse() async {
        let sessionId = id(await sessions.open(AppOpenRequest(appId: "a1")))!
        let attached = await waitingAttach(sessionId, "v1")
        launcher.ends[0](AppSessions.Reason.crashed)
        let answer = await attached.value
        XCTAssertFalse(answer)
        XCTAssertEqual(closed.map(\.1), ["crashed"])
        XCTAssertEqual(closed.map(\.0), [sessionId])
    }

    func testStoppingEndsEverySessionAndAnOpenFinishedAfterwardsRunsNothing() async {
        let running = id(await sessions.open(AppOpenRequest(appId: "a1")))!
        let gate = Gate()
        launcher.gate = gate
        let sessions = sessions!
        let late = Task { await sessions.open(AppOpenRequest(appId: "a2")) }
        await gate.waiting()
        let waiting = await waitingAttach(running, "v1")
        sessions.endAll(reason: AppSessions.Reason.signedOut)
        XCTAssertEqual(closed.map(\.1), ["signed_out"])
        let answered = await waiting.value
        XCTAssertFalse(answered)
        // The start under way is cancelled: it goes no further.
        let answer = await late.value
        XCTAssertEqual(code(answer), "package_unavailable")
        XCTAssertEqual(launcher.runners.count, 1)
        XCTAssertTrue(launcher.runners.allSatisfy(\.stopped))
        let after = await sessions.open(AppOpenRequest(appId: "a3"))
        XCTAssertNil(id(after))
        XCTAssertEqual(launcher.launched.count, 2)
    }

    func testAtTheLimitTheSessionShownLeastRecentlyEnds() async {
        sessions = makeSessions(limit: 2)
        let a = id(await sessions.open(AppOpenRequest(appId: "a1")))!
        let b = id(await sessions.open(AppOpenRequest(appId: "a2")))!
        // a1 is on screen, so a2 goes first.
        let slot = Slot()
        sessions.register(slot, viewId: "v1")
        _ = await sessions.attach(sessionId: a, viewId: "v1")
        let c = id(await sessions.open(AppOpenRequest(appId: "a3")))
        XCTAssertNotNil(c)
        XCTAssertEqual(closed.map(\.0), [b])
        XCTAssertEqual(closed.map(\.1), ["evicted"])
        XCTAssertFalse(launcher.runners[0].stopped)
        XCTAssertTrue(launcher.runners[1].stopped)
    }

    func testASessionOffScreenForTheBackgroundMinutesEnds() async {
        sessions.setBackgroundMinutes(1)
        let a = id(await sessions.open(AppOpenRequest(appId: "a1")))!
        let slot = Slot()
        sessions.register(slot, viewId: "v1")
        _ = await sessions.attach(sessionId: a, viewId: "v1")
        XCTAssertEqual(launcher.runners[0].visibility.last, true)
        sessions.setAppActive(false)
        XCTAssertEqual(launcher.runners[0].visibility.last, false)
        clock = clock.advanced(by: .seconds(59))
        sessions.refreshVisibility()
        XCTAssertTrue(closed.isEmpty)
        clock = clock.advanced(by: .seconds(2))
        sessions.refreshVisibility()
        XCTAssertEqual(closed.map(\.1), ["closed"])
        XCTAssertTrue(launcher.runners[0].stopped)
    }

    func testASessionBackOnScreenAfterTheBackgroundMinutesStillEnds() async {
        // iOS suspends the app: no timer runs, and the next thing the
        // sessions hear is that the app is active again.
        sessions.setBackgroundMinutes(1)
        let a = id(await sessions.open(AppOpenRequest(appId: "a1")))!
        let slot = Slot()
        sessions.register(slot, viewId: "v1")
        _ = await sessions.attach(sessionId: a, viewId: "v1")
        sessions.setAppActive(false)
        clock = clock.advanced(by: .seconds(50))
        sessions.setAppActive(true)
        XCTAssertTrue(closed.isEmpty)
        XCTAssertEqual(launcher.runners[0].visibility.last, true)
        sessions.setAppActive(false)
        clock = clock.advanced(by: .seconds(120))
        sessions.setAppActive(true)
        XCTAssertEqual(closed.map(\.1), ["closed"])
        XCTAssertTrue(launcher.runners[0].stopped)
    }

    func testASessionBackOnScreenInsideTheUiBeforeItsDeadlineSurvivesThePoll() async {
        sessions.setBackgroundMinutes(5)
        let a = id(await sessions.open(AppOpenRequest(appId: "a1")))!
        let slot = Slot()
        sessions.register(slot, viewId: "v1")
        _ = await sessions.attach(sessionId: a, viewId: "v1")
        let runner = launcher.runners[0]
        // The user leaves the Apps section: the next poll sees it hidden.
        runner.isOnScreen = false
        sessions.refreshVisibility()
        // Back at 4:45, which the UI does not report; the timer fires at
        // the deadline.
        clock = clock.advanced(by: .seconds(285))
        runner.isOnScreen = true
        clock = clock.advanced(by: .seconds(15))
        sessions.refreshVisibility()
        XCTAssertTrue(closed.isEmpty)
        XCTAssertEqual(runner.visibility.last, true)
        // Hidden again past the deadline, it ends at the next poll.
        runner.isOnScreen = false
        sessions.refreshVisibility()
        clock = clock.advanced(by: .seconds(301))
        sessions.refreshVisibility()
        XCTAssertEqual(closed.map(\.1), ["closed"])
        XCTAssertTrue(runner.stopped)
    }

    func testASurfaceWhoseViewIdChangedNoLongerAnswersToTheOldOne() async {
        let a = id(await sessions.open(AppOpenRequest(appId: "a1")))!
        let slot = Slot()
        sessions.register(slot, viewId: "v1")
        sessions.register(slot, viewId: "v2")
        let old = await waitingAttach(a, "v1")
        let attached = await sessions.attach(sessionId: a, viewId: "v2")
        XCTAssertTrue(attached)
        sessions.end(a, reason: nil)
        let answered = await old.value
        XCTAssertFalse(answered)
    }

    func testEverySessionGetsTheHostsTheme() async {
        sessions.setTheme("dark")
        _ = await sessions.open(AppOpenRequest(appId: "a1"))
        sessions.setTheme("light")
        XCTAssertEqual(launcher.runners[0].themes, ["dark", "light"])
    }

    func testReadsWhatTheUiSendsAndRefusesWhatItCouldNot() {
        XCTAssertEqual(
            AppOpenRequest.read(["appId": "a1", "route": "/x"]), AppOpenRequest(appId: "a1", route: "/x"))
        XCTAssertEqual(
            AppOpenRequest.read([
                "appId": "a1", "slug": "notes", "name": "Notes", "runtime": "web", "surface": "app", "route": "",
            ]),
            AppOpenRequest(appId: "a1", slug: "notes", name: "Notes", runtime: "web"))
        for input: [String: Any] in [
            [:], ["appId": "../a"], ["appId": "a1", "route": 3], ["appId": "a1", "slug": String(repeating: "s", count: 192)],
        ] {
            XCTAssertNil(AppOpenRequest.read(input))
        }
    }

    func testNamesWhyAnAppDidNotOpen() {
        func app(runtime: String?, deployment: String? = "d1", archived: Bool = false) -> AppDescription {
            var app = AppDescription(
                appId: "a1", slug: "a", name: "A", runtime: runtime, packageBuild: 1, deploymentId: deployment,
                rpcMethods: [:], hasData: false)
            app.archived = archived
            return app
        }
        func code(_ app: AppDescription) -> String? {
            do {
                _ = try AppOpenFailure.runtime(of: app)
                return nil
            } catch { return (error as? AppOpenFailure)?.code }
        }
        XCTAssertNil(code(app(runtime: "native")))
        XCTAssertNil(code(app(runtime: "web")))
        XCTAssertEqual(code(app(runtime: nil)), "not_deployed")
        XCTAssertEqual(code(app(runtime: "native", deployment: nil)), "not_deployed")
        XCTAssertEqual(code(app(runtime: "native", archived: true)), "not_deployed")
        XCTAssertEqual(code(app(runtime: "flutter")), "unsupported_runtime")
        XCTAssertEqual(
            AppOpenFailure.describing(PlatformError(code: "not_found", message: "no")).code, "not_found")
        XCTAssertEqual(
            AppOpenFailure.describing(URLError(.notConnectedToInternet)).code, "package_unavailable")
        // Only codes of the contract's table are answered.
        XCTAssertEqual(
            AppOpenFailure.describing(PlatformError(code: "unauthenticated", message: "no")).code,
            "package_unavailable")
        // NSH's words (0.10.1).
        for message in [
            "package `dev.hatch.app.x` build 2 is older than build 3", "needs NSH 0.11.0 or newer; the host runs 0.10.1",
            "bytecode version 9, which this runtime does not support (a newer runtime does)",
        ] {
            XCTAssertEqual(AppOpenFailure.refused(message).code, "incompatible_package", message)
        }
        for message in ["Invalid signature: x", "revoked: k1", "signed by `k2`, which is not trusted", "bad magic"] {
            XCTAssertEqual(AppOpenFailure.refused(message).code, "untrusted_package", message)
        }
    }
}
