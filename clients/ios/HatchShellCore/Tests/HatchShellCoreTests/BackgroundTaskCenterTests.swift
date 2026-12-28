import Foundation
import HatchAppCore
import XCTest

@testable import HatchShellCore

@MainActor
final class BackgroundTaskCenterTests: XCTestCase {
    private final class System: BackgroundTaskSystem {
        var wakes: [Date?] = []
        var obstacle: BackgroundTaskObstacle?
        func wake(at date: Date?) { wakes.append(date) }
    }

    private final class Apps: BackgroundTaskApps {
        var accounts: [String: BackgroundTaskAccount] = [:]
        var results: [String: BackgroundTaskResult] = [:]
        /// What the instance says was behind a failure, and how long it had.
        var behind: BackgroundTaskResult?
        var checks: [TimeInterval] = []
        /// Holds the check's answer, cancelled or not, until it is opened.
        var checkGate: Gate?
        /// Holds a run's end, cancelled or not, until it is opened.
        var runGate: Gate?
        var ran: [BackgroundTaskRequest] = []
        /// Apps whose run lasts until it is cancelled, and those whose
        /// engine stopped.
        var lasting: Set<String> = []
        var stopped: [String] = []
        var during: (BackgroundTaskRequest) -> Void = { _ in }

        var taskOrigins: [String] { accounts.keys.sorted() }
        func taskAccount(_ origin: String) -> BackgroundTaskAccount? { accounts[origin] }
        func behindFailure(_ origin: String, appId: String, within seconds: TimeInterval) async
            -> BackgroundTaskResult?
        {
            checks.append(seconds)
            let gate = checkGate
            // A task of its own hears of no cancellation.
            await Task { try? await gate?.wait() }.value
            return behind
        }
        func runTask(_ request: BackgroundTaskRequest) async -> BackgroundTaskResult {
            ran.append(request)
            during(request)
            if lasting.contains(request.appId) {
                while !Task.isCancelled { await Task.yield() }
                // An engine takes a moment to stop.
                for _ in 0..<50 { await Task.yield() }
                stopped.append(request.appId)
                return .failed
            }
            let result = results[request.appId] ?? .done
            let gate = runGate
            await Task { try? await gate?.wait() }.value
            return result
        }
    }

    private let one = "https://one.example", two = "https://two.example"
    private let minute = 60_000
    private var clock = 1_800_000_000_000
    private var root: URL!
    private var apps: Apps!
    private var system: System!
    private var center: BackgroundTaskCenter!

    override func setUp() async throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        apps = Apps()
        system = System()
        signIn(one)
        center = BackgroundTaskCenter(apps: apps, system: system, now: { [unowned self] in self.clock })
    }

    override func tearDown() async throws { try? FileManager.default.removeItem(at: root) }

    private func signIn(_ origin: String, token: String = "t") {
        apps.accounts[origin] = BackgroundTaskAccount(
            token: token, directory: root.appendingPathComponent(URL(string: origin)!.host!))
    }

    @discardableResult
    private func set(
        _ appId: String, _ names: [String] = ["sync"], every: Int = 60, on origin: String? = nil, token: String = "t",
        deployment: String = "d1"
    ) -> [String: Any] {
        center.set(
            origin ?? one, token: token, appId: appId, deploymentId: deployment,
            ["tasks": names.map { ["name": $0, "triggers": [["kind": "interval", "everyMinutes": every]]] }])
    }

    private func task(_ appId: String, on origin: String? = nil, token: String = "t") -> [String: Any]? {
        (center.status(origin ?? one, token: token, appId: appId)["tasks"] as? [[String: Any]])?.first
    }

    private func outcome(_ appId: String) -> String? { (task(appId)?["lastRun"] as? [String: Any])?["outcome"] as? String }

    private func runDue(seconds: Int = 27) async {
        await center.runDue(until: Date(timeIntervalSince1970: Double(clock + seconds * 1000) / 1000))
    }

    private func passed(_ minutes: Int) { clock += minutes * minute }

    private func waitUntil(_ condition: () -> Bool) async {
        for _ in 0..<10_000 where !condition() { await Task.yield() }
        XCTAssertTrue(condition())
    }

    /// The tasks were set on this device: a new phone starts with none.
    func testTheTasksAreInNoBackup() throws {
        let directory = apps.accounts[one]!.directory
        for name in ["sync", "clean"] {
            set("notes", [name])
            let file = directory.appendingPathComponent("background-tasks.json")
            XCTAssertEqual(try file.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup, true)
        }
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: directory.path), ["background-tasks.json"])
    }

    func testADueTaskRunsOnceAndTheSystemIsAskedForTheNext() async {
        set("a")
        XCTAssertEqual(system.wakes.last, Date(timeIntervalSince1970: Double(clock + 60 * minute) / 1000))
        await runDue()
        XCTAssertEqual(apps.ran, [], "not due yet")
        passed(60)
        await runDue()
        XCTAssertEqual(
            apps.ran,
            [BackgroundTaskRequest(origin: one, appId: "a", name: "sync", deadline: clock + 25_000, limit: 25)])
        XCTAssertEqual(outcome("a"), "done")
        XCTAssertEqual(system.wakes.last, Date(timeIntervalSince1970: Double(clock + 60 * minute) / 1000))
        set("a", [])
        XCTAssertEqual(system.wakes.last, .some(nil), "no task, nothing to wake for")
    }

    /// A build for another App, under the same bundle id, ran here before.
    func testAnAppMadeForOneAppRunsNoOthersTasks() async {
        set("a", every: 60)
        set("b", every: 15)
        center = BackgroundTaskCenter(
            apps: apps, system: system, onlyApp: "a", now: { [unowned self] in self.clock })
        center.schedule()
        XCTAssertEqual(system.wakes.last, Date(timeIntervalSince1970: Double(clock + 60 * minute) / 1000))
        passed(60)
        await runDue()
        XCTAssertEqual(apps.ran.map(\.appId), ["a"])
        XCTAssertEqual(system.wakes.last, Date(timeIntervalSince1970: Double(clock + 60 * minute) / 1000))
        set("a", [])
        XCTAssertEqual(system.wakes.last, .some(nil), "nothing to wake for")
    }

    /// Opening the App again and again must not put its task off.
    func testRegisteringAgainKeepsWhenATaskIsDue() async {
        set("a")
        passed(40)
        set("a")
        passed(20)
        await runDue()
        XCTAssertEqual(apps.ran.count, 1)
    }

    func testOnlyAFailureOfTheAppItselfCounts() async {
        set("a")
        passed(60)
        apps.results["a"] = .failed
        apps.behind = .unreachable
        await runDue()
        XCTAssertEqual(task("a")?["failures"] as? Int, 0, "its instance does not answer")
        for skipped in [BackgroundTaskResult.skipped, .unreachable] {
            apps.results["a"] = skipped
            await runDue()
            XCTAssertEqual(task("a")?["failures"] as? Int, 0)
            XCTAssertNil(outcome("a"))
        }
        XCTAssertEqual(apps.ran.count, 3, "it stayed due")

        apps.behind = nil
        for (result, failures) in [(BackgroundTaskResult.failed, 1), (.timedOut, 2)] {
            apps.results["a"] = result
            await runDue()
            XCTAssertEqual(task("a")?["failures"] as? Int, failures)
            passed(60)
        }
        set("a", deployment: "d2")
        XCTAssertEqual(task("a")?["failures"] as? Int, 0, "a new deployment starts afresh")
    }

    /// Saved before the App starts: if the App takes Hatch down, the task is
    /// not run again at the next launch.
    func testARunThatNeverEndsHasCountedAndIsNotRepeatedAtOnce() async {
        set("a")
        passed(60)
        var saved: Data?
        let file = apps.accounts[one]!.directory.appendingPathComponent("background-tasks.json")
        apps.during = { _ in saved = try? Data(contentsOf: file) }
        await runDue()
        try? saved!.write(to: file)
        center = BackgroundTaskCenter(apps: apps, system: system, now: { [unowned self] in self.clock })
        XCTAssertEqual(task("a")?["failures"] as? Int, 1)
        apps.ran = []
        await runDue()
        XCTAssertEqual(apps.ran, [])
    }

    func testATaskThatMayNoLongerRunIsForgotten() async {
        set("a", ["one", "two"])
        set("b")
        passed(60)
        apps.results["a"] = .gone
        await runDue()
        XCTAssertEqual(apps.ran.map(\.appId), ["a", "b"], "the App's other task did not start either")
        XCTAssertNil(task("a"))
        XCTAssertNotNil(task("b"))
    }

    func testAnInstanceThatDoesNotAnswerCostsTheOthersNoTime() async {
        signIn(two)
        for app in ["a", "b"] { set(app) }
        passed(1)
        set("c", on: two)
        passed(60)
        for app in ["a", "b"] { apps.results[app] = .unreachable }
        await runDue()
        XCTAssertEqual(apps.ran.map(\.appId), ["a", "c"])
    }

    /// The platform's word on the App is an answer: its list goes, and the
    /// instance's other Apps keep their turn.
    func testAFailedAppThatIsGoneCostsItsInstancesOtherAppsNothing() async {
        set("a")
        passed(1)
        set("b")
        passed(60)
        apps.results["a"] = .failed
        apps.behind = .gone
        await runDue()
        XCTAssertEqual(apps.ran.map(\.appId), ["a", "b"])
        XCTAssertNil(task("a"))
        XCTAssertEqual(outcome("b"), "done")
    }

    /// The check after a failed run hangs, and iOS takes its time back: the
    /// next time iOS gives must not find the last one still going on.
    func testACheckThatHangsHoldsUpNoLaterWindow() async {
        set("a")
        set("b")
        passed(60)
        apps.results["a"] = .timedOut
        apps.during = { [unowned self] _ in clock += 25_000 }
        let gate = Gate()
        apps.checkGate = gate
        let first = Task { await runDue() }
        await gate.waiting()
        XCTAssertLessThanOrEqual(apps.checks[0], 2, "no longer than the window goes on")
        center.expire()
        XCTAssertEqual(task("a")?["failures"] as? Int, 0)

        apps.during = { _ in }
        apps.checkGate = nil
        apps.results = [:]
        system.wakes = []
        passed(15)
        await runDue()
        XCTAssertEqual(apps.ran.map(\.appId), ["a", "b", "a"])
        XCTAssertFalse(system.wakes.isEmpty)
        // The late answer changes nothing, and starts nothing.
        let ran = apps.ran.count
        gate.open()
        await first.value
        XCTAssertEqual(apps.ran.count, ran)
        XCTAssertEqual(outcome("b"), "done")
    }

    /// The same for an engine that is slow to stop.
    func testARunThatStopsLateHoldsUpNoLaterWindow() async {
        set("a")
        set("b")
        passed(60)
        apps.results["a"] = .failed
        let gate = Gate()
        apps.runGate = gate
        let first = Task { await runDue() }
        await gate.waiting()
        center.expire()

        apps.runGate = nil
        apps.results = [:]
        passed(15)
        await runDue()
        XCTAssertEqual(apps.ran.map(\.appId), ["a", "a", "b"])
        gate.open()
        await first.value
        XCTAssertEqual(apps.ran.count, 3)
        XCTAssertEqual(outcome("a"), "done")
        XCTAssertEqual(task("a")?["failures"] as? Int, 0)
    }

    /// The failure a run is saved with before it starts is no failure yet.
    func testStatusDuringARunShowsTheFailuresBeforeIt() async {
        set("a")
        passed(60)
        for (result, before) in [(BackgroundTaskResult.failed, 0), (.failed, 1), (.failed, 2), (.done, 3)] {
            var seen: [String: Any]?
            apps.during = { [unowned self] _ in seen = task("a") }
            apps.results["a"] = result
            await runDue()
            XCTAssertEqual(seen?["failures"] as? Int, before)
            XCTAssertEqual(seen?["dueAt"] as? Int, clock + (before == 3 ? 120 : 60) * minute)
            passed(120)
        }
    }

    func testNoRunStartsWithTooLittleTimeLeft() async {
        set("a")
        set("b")
        passed(60)
        apps.during = { [unowned self] _ in clock += 18_000 }
        await runDue()
        XCTAssertEqual(apps.ran.count, 1)
        apps.during = { _ in }
        await runDue(seconds: 12)
        XCTAssertEqual(apps.ran.last?.limit, 10.5, "a run ends before the window does")
    }

    /// iOS ends the app if it goes on after its time: what the run left is
    /// saved when `expire` returns, not at some later turn.
    func testTheEndOfTheSystemsTimeSkipsTheRunAtOnce() async {
        set("a")
        set("b")
        passed(60)
        apps.lasting = ["a"]
        let window = Task { await runDue() }
        await waitUntil { apps.ran.count == 1 }
        center.expire()
        XCTAssertEqual(task("a")?["failures"] as? Int, 0)
        XCTAssertNil(outcome("a"))
        // The user opens the App at once: its engine still stops.
        await center.userOpens(one, appId: "a")
        XCTAssertEqual(apps.stopped, ["a"])
        await window.value
        XCTAssertEqual(apps.ran.count, 1, "nothing starts afterwards")
        XCTAssertNil(outcome("a"))
    }

    /// The list changed after the wake was asked for: the skipped task waits
    /// its 15 minutes instead of having iOS wake the app at once again.
    func testTheEndOfTheSystemsTimeAsksForTheNextWakeAnew() async {
        set("a")
        passed(60)
        apps.lasting = ["a"]
        let window = Task { await runDue() }
        await waitUntil { apps.ran.count == 1 }
        clock += 5_000
        center.expire()
        XCTAssertEqual(system.wakes.last, Date(timeIntervalSince1970: Double(clock + 15 * minute) / 1000))
        await window.value
    }

    /// An open App took its task back during the run and registered the name
    /// again: a task of its own, which has not run yet.
    func testARunSaysNothingOfATaskRegisteredAnewMeanwhile() async {
        set("a")
        passed(60)
        apps.results["a"] = .failed
        apps.during = { _ in
            self.clock += 1_000
            self.set("a", [])
            self.set("a")
        }
        await runDue()
        XCTAssertNil(outcome("a"))
        XCTAssertEqual(task("a")?["failures"] as? Int, 0)
        XCTAssertEqual(task("a")?["dueAt"] as? Int, clock + 60 * minute)
    }

    /// A file that is there and cannot be read holds the other Apps' tasks:
    /// one App's list must not replace them.
    func testAListThatCannotBeReadNowIsNotReplaced() async throws {
        set("a")
        let file = apps.accounts[one]!.directory.appendingPathComponent("background-tasks.json")
        try FileManager.default.setAttributes([.posixPermissions: 0], ofItemAtPath: file.path)
        XCTAssertEqual(set("b")["ok"] as? Bool, false)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
        XCTAssertNotNil(task("a"))
        XCTAssertEqual(set("b")["ok"] as? Bool, true)

        try Data("{".utf8).write(to: file)
        XCTAssertEqual(set("b")["ok"] as? Bool, true, "a damaged one never reads again")
    }

    /// One account's lists may hold the first task due: what the system was
    /// asked for before stands, also for the other accounts.
    func testTheSystemStillWakesTheAppForListsThatCannotBeReadNow() async throws {
        signIn(two)
        set("a")
        set("b", every: 120, on: two)
        let asked = system.wakes
        let file = apps.accounts[one]!.directory.appendingPathComponent("background-tasks.json")
        try FileManager.default.setAttributes([.posixPermissions: 0], ofItemAtPath: file.path)
        center.schedule()
        set("b", [], on: two)
        XCTAssertEqual(system.wakes, asked, "nothing new is asked for, and nothing taken back")

        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
        center.schedule()
        XCTAssertEqual(system.wakes.last, Date(timeIntervalSince1970: Double(clock + 60 * minute) / 1000))
        try Data("{".utf8).write(to: file)
        center.schedule()
        XCTAssertEqual(system.wakes.last, .some(nil), "a damaged one holds no task")
    }

    /// iOS used up its request when it gave the time: none is left to stand.
    func testAWindowInWhichTheListsCannotBeReadIsFollowedByAnother() async throws {
        set("a")
        passed(60)
        let file = apps.accounts[one]!.directory.appendingPathComponent("background-tasks.json")
        try FileManager.default.setAttributes([.posixPermissions: 0], ofItemAtPath: file.path)
        await runDue()
        XCTAssertEqual(apps.ran, [])
        XCTAssertEqual(system.wakes.last, Date(timeIntervalSince1970: Double(clock + 15 * minute) / 1000))

        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
        passed(15)
        await runDue()
        XCTAssertEqual(apps.ran.map(\.appId), ["a"])
        XCTAssertEqual(system.wakes.last, Date(timeIntervalSince1970: Double(clock + 60 * minute) / 1000))
        set("a", [])
        await runDue()
        XCTAssertEqual(system.wakes.last, .some(nil), "without tasks no other window follows")
    }

    /// Two engines of one App at once could send its outbox twice.
    func testAnAppTheUserOpensWaitsUntilItsTasksEngineStopped() async {
        set("a")
        passed(60)
        apps.lasting = ["a"]
        let window = Task { await runDue() }
        await waitUntil { apps.ran.count == 1 }
        await center.userOpens(one, appId: "b")
        XCTAssertEqual(apps.stopped, [], "another App's run goes on")
        await center.userOpens(one, appId: "a")
        XCTAssertEqual(apps.stopped, ["a"])
        XCTAssertEqual(task("a")?["failures"] as? Int, 0)
        await window.value
    }

    /// Else the next one takes the App's turn before the tap or the open
    /// that ended the first.
    func testNoOtherTaskOfAnAppTheUserOpensStartsInTheSameWindow() async {
        set("a", ["first", "second"])
        set("b")
        passed(60)
        apps.lasting = ["a"]
        let window = Task { await runDue() }
        await waitUntil { apps.ran.contains { $0.appId == "a" } }
        await center.userOpens(one, appId: "a")
        apps.lasting = []
        await window.value
        XCTAssertEqual(apps.ran.filter { $0.appId == "a" }.count, 1)
        XCTAssertEqual(apps.ran.filter { $0.appId == "b" }.count, 1, "another App's run is not held back")

        await runDue()
        XCTAssertEqual(apps.ran.filter { $0.appId == "a" }.count, 3, "both are still due")
    }

    func testAnEndedSessionRunsNothingAndItsAppsChangeNothing() async {
        set("a")
        passed(60)
        apps.lasting = ["a"]
        let window = Task { await runDue() }
        await waitUntil { apps.ran.count == 1 }
        // As a sign-out does: the session goes, then what its Apps saved.
        let directory = apps.accounts[one]!.directory
        apps.accounts[one] = nil
        center.endAll(one)
        XCTAssertEqual(system.wakes.last, .some(nil))
        try? FileManager.default.removeItem(at: directory)
        await window.value
        XCTAssertEqual(apps.stopped, ["a"])
        XCTAssertFalse(FileManager.default.fileExists(atPath: directory.path), "written again after the sign-out")

        // A late call of an engine of the session before.
        signIn(one, token: "next")
        XCTAssertEqual(set("a")["code"] as? String, "unauthenticated")
        XCTAssertNil(task("a", token: "next"))
    }

    func testStatusSaysWhenTheSystemGivesNoTime() {
        set("a")
        var status = center.status(one, token: "t", appId: "a")
        XCTAssertEqual(status["available"] as? Bool, true)
        XCTAssertTrue(status["reason"] is NSNull)
        system.obstacle = .refreshOff
        status = center.status(one, token: "t", appId: "a")
        XCTAssertEqual(status["available"] as? Bool, false)
        XCTAssertEqual(status["reason"] as? String, "refresh-off")
        XCTAssertTrue(JSONSerialization.isValidJSONObject(status))
    }

    // MARK: - What came of a run

    func testWhatARunInItsOwnEngineCameTo() {
        func of(_ outcome: HeadlessOutcome, accepted: Bool = true) -> BackgroundTaskResult { .init(outcome, accepted: accepted) }
        XCTAssertEqual(of(.answered(AppAnswer(ok: true))), .done)
        XCTAssertEqual(of(.answered(AppAnswer(ok: false))), .failed)
        XCTAssertEqual(of(.failed(code: "app_error")), .failed)
        XCTAssertEqual(of(.failed(code: "unauthenticated")), .skipped)
        XCTAssertEqual(of(.busy), .skipped)
        XCTAssertEqual(of(.cancelled), .skipped)
        // Its key was revoked while it ran: the next run opens the package
        // the instance signed again, or is refused.
        XCTAssertEqual(of(.failed(code: AppOpenFailure.untrustedPackage)), .skipped)
        // Its package took all the time.
        XCTAssertEqual(of(.timedOut(ran: 0), accepted: false), .skipped)
        XCTAssertEqual(of(.timedOut(ran: 3), accepted: false), .skipped)
        XCTAssertEqual(of(.timedOut(ran: 20)), .timedOut)
        XCTAssertEqual(of(.timedOut(ran: 20), accepted: false), .gone)

        let archived = PlatformError(code: "failed_precondition", publicCode: "APP_ARCHIVED", message: "")
        for (error, result) in [
            (archived, .gone), (PlatformError(code: "not_found", message: ""), .gone),
            (PlatformError(code: "permission_denied", message: ""), .gone),
            // A proxy's 404 while the instance restarts.
            (PlatformError(code: "not_found", message: "", fromPlatform: false), .unreachable),
            (PlatformError(code: "unauthenticated", message: ""), .unreachable),
            (PlatformError(code: "internal", message: ""), .unreachable),
            (URLError(.notConnectedToInternet), .unreachable), (CancellationError(), .skipped),
            (AppOpenFailure.revokedAsItStarted, .skipped),
            // Its key was revoked, or the package is damaged.
            (AppOpenFailure(AppOpenFailure.untrustedPackage, ""), .gone),
            (AppOpenFailure(AppOpenFailure.unsupportedRuntime, ""), .gone),
            (AppOpenFailure(AppOpenFailure.packageUnavailable, ""), .skipped),
        ] as [(Error, BackgroundTaskResult)] {
            XCTAssertEqual(of(.refused(error), accepted: false), result, "\(error)")
        }
    }

    // MARK: - An App that is open

    private func request(limit: TimeInterval = 20) -> BackgroundTaskRequest {
        BackgroundTaskRequest(origin: one, appId: "a", name: "sync", deadline: 5, limit: limit)
    }

    func testAnOpenAppRunsItsTaskAndOnlyItsOwnAnswerCounts() async {
        let open = OpenAppTask(acceptWithin: 0.1)
        var sent: [String: Any] = [:]
        let run = Task { await open.run(request()) { sent = $0 } }
        await waitUntil { !sent.isEmpty }
        XCTAssertEqual(sent["name"] as? String, "sync")
        XCTAssertEqual(sent["deadline"] as? Int, 5)
        let id = sent["requestId"] as? String ?? ""
        XCTAssertTrue(open.started(id))
        try? await Task.sleep(nanoseconds: 200_000_000)
        XCTAssertTrue(open.running, "it took the request, so it has its whole time")
        XCTAssertFalse(open.done("another", ok: true))
        XCTAssertTrue(open.done(id, ok: false))
        let result = await run.value
        XCTAssertEqual(result, .failed)
        XCTAssertFalse(open.running)
        XCTAssertFalse(open.done(id, ok: true))
    }

    /// Reading its widgets with the session just refused would end the
    /// session, and a run ends none.
    func testACallRefusedInARunHasNoGlanceReadAgain() async {
        let refused = HostBridge.refuse("unauthenticated", "Unauthorized")
        XCTAssertTrue(OpenAppCall.mayHaveActed(refused), "the user is there")
        await OpenAppCall.$inTask.withValue(true) {
            XCTAssertFalse(OpenAppCall.mayHaveActed(refused))
            XCTAssertFalse(OpenAppCall.mayHaveActed(["ok": true, "status": 401]), "an upload")
            for other in [["ok": true], HostBridge.refuse("unavailable", "")] {
                XCTAssertTrue(OpenAppCall.mayHaveActed(other))
            }
        }
    }

    /// The instance's 401 can come after the run it belongs to timed out,
    /// and that of a call the user caused while one is under way.
    func testACallStaysTheRunsOrTheUsersUntilItsAnswer() async throws {
        let open = OpenAppTask()
        let answers = Gate()
        func call() -> Task<Bool, Never> {
            Task {
                await open.call {
                    try? await answers.wait()
                    return OpenAppCall.inTask
                }
            }
        }
        let users = call()
        for _ in 0..<50 { await Task.yield() }
        let run = Task { await open.run(request()) { _ in } }
        await waitUntil { open.running }
        let tasks = call()
        for _ in 0..<50 { await Task.yield() }
        run.cancel()
        _ = await run.value
        XCTAssertFalse(open.running)
        let later = call()
        answers.open()
        let inTask = [await users.value, await tasks.value, await later.value]
        XCTAssertEqual(inTask, [false, true, false])
    }

    func testAnOpenAppThatSaysNothingOrEndsIsSkipped() async {
        let open = OpenAppTask(acceptWithin: 0.05)
        let silent = await open.run(request()) { _ in }
        XCTAssertEqual(silent, .skipped)
        for end in [{ open.end() }, nil] as [(() -> Void)?] {
            let run = Task { await open.run(request()) { _ = open.started($0["requestId"] as? String ?? "") } }
            await waitUntil { open.running }
            if let end { end() } else { run.cancel() }
            let result = await run.value
            XCTAssertEqual(result, .skipped)
        }
    }
}
