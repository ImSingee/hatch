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
        var units: [WidgetUnits] = []
        var refreshes: [String] = []
        var package: RunningPackage?
        init(appId: String) { self.appId = appId }
        var userClosed = false
        var userCloses: @MainActor () -> Void { { self.userClosed = true } }
        func stop() { stopped = true }
        func theme(_ theme: Any) { themes.append(theme as? String ?? "") }
        func visibilityChanged(_ visible: Bool) { visibility.append(visible) }
        func widgetUnits(_ units: WidgetUnits) { self.units.append(units) }
        func widgetRefresh(requestId: String) { refreshes.append(requestId) }
    }

    final class Slot: AppSurfaceSlot {
        func show(_ runner: AppSessionRunner) {
            (runner as? Runner)?.shownIn = self
            (runner as? Runner)?.isOnScreen = true
        }
    }

    final class Launcher: AppSessionLauncher {
        var launched: [AppOpenRequest] = []
        var pages: [String] = []
        var runners: [Runner] = []
        var events: [AppSessionEvents] = []
        var ends: [(String) -> Void] { events.map(\.end) }
        var failure: AppOpenFailure?
        /// The package a native App's runner runs.
        var package: RunningPackage?
        /// Holds every launch until it opens.
        var gate: Gate?
        /// The runner ends with this reason before the launch returns it,
        /// as a web App's page that dies right after it loaded.
        var endsAsItStarts: String?
        /// The App opens another before the launch returns it; what it heard.
        var movesOnAsItStarts = false
        var movedOn: [OpenAppResult] = []

        func launch(_ request: AppOpenRequest, events: AppSessionEvents) async throws -> AppSessionRunner {
            launched.append(request)
            return try await run(request.appId, events)
        }

        func launchPage(_ path: String, events: AppSessionEvents) async throws -> AppSessionRunner {
            pages.append(path)
            return try await run(path, events)
        }

        private func run(_ name: String, _ events: AppSessionEvents) async throws -> AppSessionRunner {
            // Read before it waits, as a package that opened before a
            // revocation came.
            let package = package
            try await gate?.wait()
            if let failure { throw failure }
            let runner = Runner(appId: name)
            runner.package = package
            runners.append(runner)
            self.events.append(events)
            if let reason = endsAsItStarts { events.end(reason) }
            if movesOnAsItStarts { movedOn.append(events.navigate("notes", "")) }
            return runner
        }
    }

    var launcher: Launcher!
    var closed: [(String, String)] = []
    var sent: [(String, [String: Any])] = []
    var clock = ContinuousClock.now
    var sessions: AppSessions!

    override func setUp() async throws {
        launcher = Launcher()
        closed = []
        sent = []
        clock = .now
        sessions = makeSessions(limit: 3)
    }

    func makeSessions(limit: Int) -> AppSessions {
        AppSessions(
            launcher: launcher, limit: limit, closed: { [unowned self] in self.closed.append(($0, $1)) },
            send: { [unowned self] in self.sent.append(($0, $1)) }, now: { [unowned self] in self.clock },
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

    /// Going back to an App inside the UI tells the host nothing.
    func testAPageEndsNotTheAppTheUserCameFrom() async {
        sessions = makeSessions(limit: 2)
        let seen = id(await sessions.open(AppOpenRequest(appId: "a1")))
        let other = id(await sessions.open(AppOpenRequest(appId: "a2")))
        launcher.runners[0].isOnScreen = true
        let page = id(await sessions.openPage("/settings"))
        XCTAssertNotNil(page)
        XCTAssertEqual(closed.map(\.0), [other])
        XCTAssertTrue(sessions.sessionIds.contains(seen ?? ""))
    }

    /// A release key revoked while its App runs ends that App, and only it:
    /// not the one whose package still passes, nor a web App, which has none.
    func testARevokedPackageEndsTheSessionsThatRunIt() async {
        let revoked = id(await sessions.open(AppOpenRequest(appId: "a1")))
        _ = await sessions.open(AppOpenRequest(appId: "a2"))
        _ = await sessions.open(AppOpenRequest(appId: "web"))
        launcher.runners[0].package = RunningPackage(appId: "a1", build: 1, sha256: "s1")
        launcher.runners[1].package = RunningPackage(appId: "a2", build: 4, sha256: "s2")
        var asked: [RunningPackage] = []
        await sessions.endRevoked { package in
            asked.append(package)
            return package.appId == "a1"
        }
        XCTAssertEqual(Set(asked.map(\.appId)), ["a1", "a2"])
        XCTAssertEqual(closed.map(\.0), [revoked])
        XCTAssertEqual(closed.map(\.1), ["closed"])
        XCTAssertEqual(launcher.runners.map(\.stopped), [true, false, false])
    }

    /// A revocation that comes while an App opens finds no session to end:
    /// the open itself fails.
    func testAPackageRevokedWhileItOpensNeverBecomesASession() async {
        for (appId, refused) in [("a1", true), ("a2", false)] {
            let gate = Gate()
            launcher.gate = gate
            launcher.package = RunningPackage(appId: appId, build: 1, sha256: "s1")
            let sessions = sessions!
            let opening = Task { await sessions.open(AppOpenRequest(appId: appId)) }
            await gate.waiting()
            await sessions.endRevoked { _ in refused }
            gate.open()
            let answer = await opening.value
            XCTAssertEqual(code(answer), refused ? AppOpenFailure.packageUnavailable : nil)
            XCTAssertEqual(launcher.runners.last?.stopped, refused)
        }
    }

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
        // A surface the contract does not name.
        let other = await sessions.open(AppOpenRequest(appId: "a1", surface: "glance"))
        XCTAssertEqual(code(other), "unsupported_runtime")
        XCTAssertEqual(launcher.launched.count, 1)
    }

    func widget(_ appId: String, _ placement: String, w: Int = 4, h: Int = 3) -> AppOpenRequest {
        AppOpenRequest(
            appId: appId, slug: appId, name: appId, runtime: "native", surface: "widget:counter",
            widget: WidgetOpen(widgetId: "counter", instanceId: placement, units: WidgetUnits(w: w, h: h)!))
    }

    /// Desk widgets: one session per placement, counted apart from
    /// the App sessions, so they never evict an App or end in the
    /// background; at `widgetLimit` a further widget answers `too_many`.
    func testWidgetsRunPerPlacementApartFromTheAppLimit() async {
        sessions = makeSessions(limit: 1)
        let app = id(await sessions.open(AppOpenRequest(appId: "a1")))!
        let p1 = id(await sessions.open(widget("a1", "p1")))!
        let p2 = id(await sessions.open(widget("a1", "p2")))!
        let again = id(await sessions.open(widget("a1", "p1")))
        XCTAssertEqual(again, p1)
        XCTAssertEqual(Set([app, p1, p2]).count, 3)
        XCTAssertTrue(closed.isEmpty)
        sessions.setBackgroundMinutes(1)
        sessions.setAppActive(false)
        clock = clock.advanced(by: .seconds(120))
        sessions.refreshVisibility()
        XCTAssertEqual(closed.map(\.0), [app])
        XCTAssertFalse(launcher.runners[1].stopped)
        for index in 3...AppSessions.widgetLimit {
            let answer = await sessions.open(widget("a1", "p\(index)"))
            XCTAssertNotNil(id(answer))
        }
        let over = await sessions.open(widget("a1", "p99"))
        XCTAssertEqual(code(over), "too_many")
        sessions.close(sessionId: p2)
        let room = await sessions.open(widget("a1", "p99"))
        XCTAssertNotNil(id(room))
        // A sign-out ends widgets too.
        sessions.endAll(reason: AppSessions.Reason.signedOut)
        XCTAssertTrue(launcher.runners.allSatisfy(\.stopped))
    }

    /// A Desk that opens more widgets at once than run gets `too_many` for
    /// the extra ones only, while the others still start.
    func testWidgetsOpenedTogetherPastTheLimitRefuseOnlyTheExtraOnes() async {
        // Every open is asked for before any of them starts.
        let sessions = sessions!
        let opens = (0...AppSessions.widgetLimit).map { index in
            Task { await sessions.open(widget("a1", "p\(index)")) }
        }
        var answers: [[String: Any]] = []
        for open in opens { answers.append(await open.value) }
        XCTAssertEqual(answers.filter { code($0) == "too_many" }.count, 1)
        XCTAssertEqual(answers.compactMap(id).count, AppSessions.widgetLimit)
    }

    /// The UI's posts reach only the widget session they name, and the
    /// widget's reports go back as `widgets.*` events with its session id.
    func testWidgetPostsAndReportsGoToTheirSession() async {
        let app = id(await sessions.open(AppOpenRequest(appId: "a1")))!
        let w = id(await sessions.open(widget("a1", "p1")))!
        sessions.widgetUnits(sessionId: w, units: WidgetUnits(w: 8, h: 2)!)
        sessions.widgetUnits(sessionId: app, units: WidgetUnits(w: 8, h: 2)!)
        sessions.widgetRefresh(sessionId: w, requestId: "r1")
        sessions.widgetRefresh(sessionId: "gone", requestId: "r2")
        XCTAssertEqual(launcher.runners[1].units, [WidgetUnits(w: 8, h: 2)!])
        XCTAssertEqual(launcher.runners[1].refreshes, ["r1"])
        XCTAssertTrue(launcher.runners[0].units.isEmpty)
        let events = launcher.events[1]
        events.widget(.started)
        events.widget(.refreshable(true))
        events.widget(.refreshed(requestId: "r1", ok: false))
        XCTAssertEqual(launcher.events[0].navigate("notes", "/n/1"), .opened)
        XCTAssertEqual(
            sent.map(\.0),
            [
                "hatch.host.widgets.started", "hatch.host.widgets.refreshable", "hatch.host.widgets.refreshed",
                "hatch.host.apps.navigate",
            ])
        XCTAssertEqual(sent[1].1["supported"] as? Bool, true)
        XCTAssertEqual(sent[2].1["requestId"] as? String, "r1")
        XCTAssertEqual(sent[2].1["ok"] as? Bool, false)
        XCTAssertEqual(sent[2].1["sessionId"] as? String, w)
        XCTAssertEqual(sent[3].1["sessionId"] as? String, app)
        XCTAssertEqual(sent[3].1["route"] as? String, "/n/1")
        // An ended session reports nothing more.
        sessions.close(sessionId: app)
        XCTAssertEqual(launcher.events[0].navigate("notes", ""), .unavailable)
        XCTAssertEqual(sent.count, 4)
    }

    /// An App may move on as it opens, before it shows. Once the user saw
    /// it, only while they see it: the UI hides a surface without a word.
    func testAnAppOffScreenOpensNoOther() async {
        launcher.movesOnAsItStarts = true
        let app = id(await sessions.open(AppOpenRequest(appId: "a1")))!
        XCTAssertEqual(launcher.movedOn, [.opened])
        let events = launcher.events[0], runner = launcher.runners[0]
        XCTAssertEqual(events.navigate("notes", ""), .opened)
        XCTAssertEqual(sent.compactMap { $0.1["sessionId"] as? String }, [app, app])
        for (onScreen, result) in [(true, OpenAppResult.opened), (false, .notInFront), (true, .opened)] {
            runner.isOnScreen = onScreen
            XCTAssertEqual(events.navigate("notes", ""), result)
        }
        sessions.setAppActive(false)
        XCTAssertEqual(events.navigate("notes", ""), .notInFront)
        XCTAssertEqual(sent.count, 4)
        // Past its background minutes it ends as it asks.
        sessions.setBackgroundMinutes(1)
        clock = clock.advanced(by: .seconds(120))
        XCTAssertEqual(events.navigate("notes", ""), .unavailable)
        XCTAssertTrue(runner.stopped)
    }

    /// What an App may start only while the user sees it, by the same rule.
    func testAnAppIsInFrontWhileTheUserSeesIt() async {
        _ = await sessions.open(AppOpenRequest(appId: "a1"))
        _ = await sessions.open(widget("a1", "p1"))
        let app = launcher.events[0], placed = launcher.events[1]
        XCTAssertTrue(app.inFront(), "they just opened it")
        XCTAssertFalse(placed.inFront())
        launcher.runners[0].isOnScreen = true
        XCTAssertTrue(app.inFront())
        sessions.setAppActive(false)
        XCTAssertFalse(app.inFront())
        sessions.endAll(reason: AppSessions.Reason.signedOut)
        XCTAssertFalse(app.inFront())
    }

    /// Only that ends what the App plays.
    func testOnlyACloseByTheUserIsTheirs() async {
        sessions = makeSessions(limit: 1)
        _ = await sessions.open(AppOpenRequest(appId: "a1"))
        let restarted = id(await sessions.open(AppOpenRequest(appId: "a2")))!
        sessions.close(sessionId: restarted)
        let closed = id(await sessions.open(AppOpenRequest(appId: "a2")))!
        sessions.close(sessionId: closed, byUser: true)
        XCTAssertEqual(launcher.runners.map(\.stopped), [true, true, true])
        XCTAssertEqual(launcher.runners.map(\.userClosed), [false, false, true])
    }

    /// Closed to start again, an App plays on: until it runs again, the user
    /// may still close it.
    func testTheUserClosesAnAppThatIsAboutToStartAgain() async {
        let first = id(await sessions.open(AppOpenRequest(appId: "a1")))!
        sessions.close(sessionId: first)
        sessions.close(sessionId: first, byUser: true)
        XCTAssertEqual(launcher.runners.map(\.userClosed), [true])

        let second = id(await sessions.open(AppOpenRequest(appId: "a1")))!
        sessions.close(sessionId: second)
        _ = await sessions.open(AppOpenRequest(appId: "a1"))
        sessions.close(sessionId: second, byUser: true)
        XCTAssertEqual(launcher.runners.map(\.userClosed), [true, false, false], "it runs again")
    }

    /// The app made for one App: another App opens outside it, by the same
    /// rule.
    func testAnAppOffScreenLeavesForNoOther() async {
        var left: [String] = []
        let sessions = AppSessions(
            launcher: launcher, limit: 1, stays: true,
            leaves: { slug, _ in
                guard slug != "todo" else { return false }
                left.append(slug)
                return true
            },
            closed: { _, _ in }, send: { [weak self] event, data in self?.sent.append((event, data)) })
        let app = id(await sessions.open(AppOpenRequest(appId: "a1")))!
        let events = launcher.events[0], runner = launcher.runners[0]
        runner.isOnScreen = true
        XCTAssertEqual(events.navigate("notes", ""), .opened)
        XCTAssertTrue(sent.isEmpty)
        XCTAssertEqual(events.navigate("todo", "/1"), .opened)
        XCTAssertEqual(sent.compactMap { $0.1["sessionId"] as? String }, [app])
        runner.isOnScreen = false
        XCTAssertEqual(events.navigate("notes", ""), .notInFront)
        sessions.close(sessionId: app)
        XCTAssertEqual(events.navigate("notes", ""), .unavailable)
        XCTAssertEqual(left, ["notes"])
    }

    /// A widget is on the Desk or nowhere: it never moves on as it starts.
    func testAWidgetOpensAnAppOnlyOnScreen() async {
        launcher.movesOnAsItStarts = true
        _ = await sessions.open(widget("a1", "p1"))
        XCTAssertEqual(launcher.movedOn, [.notInFront])
        XCTAssertEqual(launcher.events[0].navigate("notes", ""), .notInFront)
        launcher.runners[0].isOnScreen = true
        XCTAssertEqual(launcher.events[0].navigate("notes", ""), .opened)
        XCTAssertEqual(sent.count, 1)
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

    /// Only one engine of an App runs at a time: its open session, or one
    /// a background task gets of its own.
    func testABackgroundTaskRunsInTheOpenSessionAndNeverBesideAnOpen() async {
        func engine() -> String {
            switch sessions.engine(for: "a1") {
            case .none: return "none"
            case .starting: return "starting"
            case .ended: return "ended"
            case .open(let runner): return (runner as? Runner)?.appId ?? ""
            }
        }
        sessions.setBackgroundMinutes(1)
        sessions.setAppActive(false)
        _ = await sessions.open(widget("a1", "p1"))
        XCTAssertEqual(engine(), "none", "a widget is not the App")
        let gate = Gate()
        launcher.gate = gate
        let open = Task { await sessions.open(AppOpenRequest(appId: "a1")) }
        while launcher.launched.count < 2 { await Task.yield() }
        XCTAssertEqual(engine(), "starting")
        // Whoever waits for the App may give up before it runs.
        let impatient = Task { await sessions.started("a1") }
        impatient.cancel()
        await impatient.value
        XCTAssertEqual(engine(), "starting")
        let waits = Task {
            await sessions.started("a1")
            return engine()
        }
        await Task.yield()
        gate.open()
        _ = await open.value
        XCTAssertEqual(engine(), "a1")
        let found = await waits.value
        XCTAssertEqual(found, "a1")
        // iOS suspended the app, and the timer that ends the session.
        clock = clock.advanced(by: .seconds(120))
        XCTAssertEqual(engine(), "none")
        XCTAssertEqual(closed.map(\.1), ["closed"])
        sessions.endAll(reason: "signed_out")
        XCTAssertEqual(engine(), "ended")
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
            AppOpenRequest.read(["appId": "a1", "surface": "app", "route": "/x"]), AppOpenRequest(appId: "a1", route: "/x"))
        XCTAssertEqual(
            AppOpenRequest.read([
                "appId": "a1", "slug": "notes", "name": "Notes", "runtime": "web", "surface": "app", "route": "",
            ]),
            AppOpenRequest(appId: "a1", slug: "notes", name: "Notes", runtime: "web"))
        XCTAssertEqual(
            AppOpenRequest.read([
                "appId": "a1", "surface": "widget:counter", "route": "",
                "widget": ["instanceId": "01maa9", "units": ["w": 4, "h": 3]],
            ])?.widget,
            WidgetOpen(widgetId: "counter", instanceId: "01maa9", units: WidgetUnits(w: 4, h: 3)!))
        // The longest ids the Desk sends (`desk.ts`).
        let long = String(repeating: "w", count: 191)
        XCTAssertEqual(
            AppOpenRequest.read([
                "appId": "a1", "surface": "widget:\(long)", "route": "",
                "widget": ["instanceId": long, "units": ["w": 4, "h": 3]],
            ])?.widget,
            WidgetOpen(widgetId: long, instanceId: long, units: WidgetUnits(w: 4, h: 3)!))
        for input: [String: Any] in [
            [:], ["appId": "../a", "surface": "app"], ["appId": "a1", "route": "/x"], ["appId": "a1", "surface": 1],
            ["appId": "a1", "surface": "app", "route": 3],
            ["appId": "a1", "surface": "app", "slug": String(repeating: "s", count: 192)],
            ["appId": "a1", "surface": "widget:counter"],
            ["appId": "a1", "surface": "widget:../x", "widget": ["instanceId": "p", "units": ["w": 4, "h": 3]]],
            ["appId": "a1", "surface": "widget:c", "widget": ["instanceId": "../p", "units": ["w": 4, "h": 3]]],
            ["appId": "a1", "surface": "widget:c", "widget": ["instanceId": long + "w", "units": ["w": 4, "h": 3]]],
            ["appId": "a1", "surface": "widget:\(long)w", "widget": ["instanceId": "p", "units": ["w": 4, "h": 3]]],
            ["appId": "a1", "surface": "widget:c", "widget": ["instanceId": "p", "units": ["w": 13, "h": 3]]],
            ["appId": "a1", "surface": "widget:c", "widget": ["instanceId": "p", "units": ["w": 4.5, "h": 3]]],
            ["appId": "a1", "surface": "widget:c", "widget": ["instanceId": "p", "units": ["w": true, "h": 3]]],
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
        // NSH's words (0.11.0).
        for message in [
            "package `dev.hatch.app.x` build 2 is older than build 3", "needs NSH 0.12.0 or newer; the host runs 0.11.0",
            "bytecode version 9, which this runtime does not support (a newer runtime does)",
            "not a valid nsh package: format 3, this runtime reads 1 and 2",
            "not a valid nsh package: flags 0x2, this runtime knows 0x1",
        ] {
            XCTAssertEqual(AppOpenFailure.refused(message).code, "incompatible_package", message)
        }
        for message in ["Invalid signature: x", "revoked: k1", "signed by `k2`, which is not trusted", "bad magic"] {
            XCTAssertEqual(AppOpenFailure.refused(message).code, "untrusted_package", message)
        }
    }

    /// A session whose runner ended before the open registered it is not
    /// answered as running: its runner is stopped and the open fails.
    func testASessionThatEndsAsItStartsIsNotLeftRunning() async {
        launcher.endsAsItStarts = AppSessions.Reason.crashed
        let answer = await sessions.open(AppOpenRequest(appId: "harvest"))
        XCTAssertNil(id(answer))
        XCTAssertEqual((answer["error"] as? [String: Any])?["code"] as? String, AppOpenFailure.packageUnavailable)
        XCTAssertEqual(launcher.runners.first?.stopped, true)
        XCTAssertTrue(sessions.sessionIds.isEmpty)
        XCTAssertTrue(closed.isEmpty)
        // The next open starts the App again.
        launcher.endsAsItStarts = nil
        let again = await sessions.open(AppOpenRequest(appId: "harvest"))
        XCTAssertNotNil(id(again))
        XCTAssertEqual(launcher.launched.count, 2)
    }
}
