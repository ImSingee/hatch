import HatchAppCore
import XCTest

@testable import HatchShellCore

@MainActor
private final class FakeHealth: HealthStore {
    var asked = false
    var writing: HealthAccess.Writing = .allowed
    var failure: PlatformError?
    /// What the system's sheet waits for.
    var sheet: () async -> Void = {}
    /// Whether the user answers it.
    var answers = true
    /// What happens while a record is read.
    var reading: () async -> Void = {}
    private(set) var questions: [(reading: [HealthType], writing: [HealthType])] = []
    var records: [HealthSample] = []
    private(set) var written: [(type: HealthType, entries: [HealthEntry], app: String)] = []

    func access(reading: [HealthType], writing: [HealthType]) async throws -> HealthAccess {
        if let failure { throw failure }
        let state = asked ? self.writing : .notAsked
        return HealthAccess(asked: asked, writing: Dictionary(uniqueKeysWithValues: writing.map { ($0, state) }))
    }

    func ask(reading: [HealthType], writing: [HealthType]) async throws {
        questions.append((reading, writing))
        await sheet()
        asked = answers
    }

    func totals(_ type: HealthType, _ days: [HealthDay]) async throws -> [HealthTotal?] {
        days.enumerated().map { $0.offset == 0 ? nil : .sum(Double($0.offset)) }
    }

    func records(_ type: HealthType, touching from: Date, _ to: Date) async throws -> [HealthSample] {
        records.filter { $0.end > from && $0.start < to }
    }

    func records(_ type: HealthType, from: Date, to: Date, limit: Int) async throws -> [HealthSample] {
        Array(records.filter { $0.start >= from && $0.start < to }.prefix(limit))
    }

    func latest(_ type: HealthType, limit: Int) async throws -> [HealthSample] {
        await reading()
        return Array(records.reversed().prefix(limit))
    }

    func write(_ type: HealthType, _ entries: [HealthEntry], app: String) async throws -> [String] {
        written.append((type, entries, app))
        return entries.indices.map { "new\($0)" }
    }

    func remove(_ type: HealthType, _ ids: [String], app: String) async throws -> Int {
        records.filter { ids.contains($0.id) && $0.app == app }.count
    }
}

@MainActor
final class HealthHostTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)
    private let store = FakeHealth()
    private var inFront = true
    private var isRunning = true
    private var isConsented = true
    private var isSignedIn = true
    private var time: Date!

    override func setUp() async throws { time = now }

    private func calls() -> HealthCalls {
        nonisolated(unsafe) let test = self
        return HealthCalls(
            store: store, isConsented: { scope in MainActor.assumeIsolated { test.isConsented && scope.appId == "garden" } },
            isSignedIn: { [unowned self] in self.isSignedIn }, asking: { [unowned self] in self.inFront }, isRunning: { [unowned self] in self.isRunning },
            now: { MainActor.assumeIsolated { test.time } })
    }

    private func scope(_ params: [String: [String]] = ["read": ["steps", "sleep"], "write": ["weight"]]) -> AppScope {
        AppScope(
            appId: "garden", deploymentId: "d1", rpcMethods: [:], hasData: false,
            nativeGrants: NativeGrants(grants: [NativeGrant(capability: "health", params: params)]))!
    }

    private func code(_ answer: [String: Any]) -> String? { answer["code"] as? String }

    func testOnlyWhatIsGrantedIsUsedAndAskedFor() async {
        let calls = calls()
        let scope = scope()
        for (method, type) in [
            ("daily", "weight"), ("latest", "heart-rate"), ("samples", "weight"), ("write", "steps"),
            ("remove", "sleep"),
        ] {
            let answer = await calls.call(method, ["type": type], scope: scope)
            XCTAssertEqual(code(answer), "type_not_granted", method)
        }
        XCTAssertTrue(store.questions.isEmpty)
        let answer = await calls.call("latest", ["type": "steps"], scope: scope)
        XCTAssertEqual(answer["ok"] as? Bool, true)
        XCTAssertEqual(store.questions.map(\.reading), [[.steps, .sleep]])
        XCTAssertEqual(store.questions.map(\.writing), [[.weight]])
        // The system asks once.
        _ = await calls.call("latest", ["type": "steps"], scope: scope)
        XCTAssertEqual(store.questions.count, 1)
    }

    func testATypeTheDeviceComputesIsNeverAskedForToWrite() async {
        // HealthKit ends an app that does.
        _ = await calls().call(
            "request", [:], scope: scope(["write": ["weight", "exercise-minutes", "blood-type"]]))
        XCTAssertEqual(store.questions.map(\.writing), [[.weight]])
    }

    func testCallsMadeWhileTheUserIsAskedWaitForTheAnswer() async {
        let calls = calls()
        let scope = scope()
        let shown = expectation(description: "the sheet shows")
        let (answered, answer) = AsyncStream.makeStream(of: Void.self)
        store.sheet = {
            shown.fulfill()
            for await _ in answered { break }
        }
        let first = Task { await self.code(calls.call("latest", ["type": "steps"], scope: scope)) }
        await fulfillment(of: [shown], timeout: 5)
        let second = Task { await self.code(calls.call("daily", ["type": "steps", "days": 2], scope: scope)) }
        for _ in 0..<20 { await Task.yield() }
        answer.yield()
        let codes = await [first.value, second.value]
        XCTAssertEqual(codes, [nil, nil])
        XCTAssertEqual(store.questions.count, 1)
    }

    /// The user takes as long as they like: meanwhile they withdraw the
    /// consent on the web, or the App ends.
    func testWhatEndedWhileTheUserWasAskedIsNotUsed() async {
        let sample: [String: Any] = ["at": 1_799_999_000_000, "value": 71.5]
        store.records = [HealthSample(id: "a", start: now, end: now, value: .number(71), source: "Scale")]
        for (end, expected) in [
            ({ self.isConsented = false }, "not_consented"), ({ self.isRunning = false }, "unavailable"),
        ] as [(() -> Void, String)] {
            for (method, args) in [
                ("latest", ["type": "steps"]), ("write", ["type": "weight", "samples": [sample]]),
            ] as [(String, [String: Any])] {
                (store.asked, isConsented, isRunning) = (false, true, true)
                store.sheet = { end() }
                let answer = await calls().call(method, args, scope: scope())
                XCTAssertEqual(code(answer), expected, method)
                XCTAssertNil(answer["sample"])
            }
        }
        XCTAssertTrue(store.written.isEmpty)
    }

    func testAnAnswerIsHeldBackWhenTheConsentEndsWhileItIsRead() async {
        store.asked = true
        store.records = [HealthSample(id: "a", start: now, end: now, value: .number(71), source: "Scale")]
        store.reading = { self.isConsented = false }
        let answer = await calls().call("latest", ["type": "steps"], scope: scope())
        XCTAssertEqual(code(answer), "not_consented")
        XCTAssertNil(answer["sample"])
    }

    /// The user closed the App right after they saved in it.
    func testWhatNeededNoQuestionIsWrittenAfterTheAppEnded() async {
        store.asked = true
        isRunning = false
        let sample: [String: Any] = ["at": 1_799_999_000_000, "value": 71.5]
        let answer = await calls().call("write", ["type": "weight", "samples": [sample]], scope: scope())
        XCTAssertNil(code(answer))
        XCTAssertEqual(store.written.count, 1)
    }

    /// The instance refuses the token as the App's write begins: the consent
    /// still stands, and nobody was asked.
    func testNothingIsUsedAfterTheSessionEnded() async {
        store.asked = true
        isSignedIn = false
        let sample: [String: Any] = ["at": 1_799_999_000_000, "value": 71.5]
        for (method, args) in [
            ("write", ["type": "weight", "samples": [sample]]), ("remove", ["type": "weight", "ids": ["a"]]),
            ("latest", ["type": "steps"]),
        ] as [(String, [String: Any])] {
            let answer = await calls().call(method, args, scope: scope())
            XCTAssertEqual(code(answer), "unavailable", method)
        }
        XCTAssertTrue(store.written.isEmpty)
    }

    func testASheetPutOffIsNoAnswer() async {
        store.answers = false
        let request = await calls().call("request", [:], scope: scope())
        XCTAssertEqual(request["ok"] as? Bool, true)
        XCTAssertEqual(request["answered"] as? Bool, false)
        let latest = await calls().call("latest", ["type": "steps"], scope: scope())
        XCTAssertEqual(code(latest), "not_in_front")
    }

    func testTheNewestWholeRecordIsFoundBehindThoseReadInPart() async throws {
        let whole = HealthValue.pressure(systolic: 118, diastolic: 76)
        store.records = (0..<30).map { index in
            HealthSample(
                id: "id\(index)", start: now.addingTimeInterval(Double(index)), end: now.addingTimeInterval(Double(index)),
                value: index == 3 ? whole : nil, source: "Cuff")
        }
        let scope = scope(["read": ["blood-pressure"]])
        let answer = await calls().call("latest", ["type": "blood-pressure"], scope: scope)
        XCTAssertEqual((answer["sample"] as? [String: Any])?["id"] as? String, "id3")
        store.records.remove(at: 3)
        let none = await calls().call("latest", ["type": "blood-pressure"], scope: scope)
        XCTAssertEqual(none["sample"] as? NSNull, NSNull())
    }

    func testNobodyIsAskedAwayFromTheApp() async {
        inFront = false
        let calls = calls()
        for method in ["request", "latest"] {
            let answer = await calls.call(method, ["type": "steps"], scope: scope())
            XCTAssertEqual(code(answer), "not_in_front", method)
        }
        XCTAssertTrue(store.questions.isEmpty)
        // What was asked before is used there too.
        store.asked = true
        let answer = await calls.call("latest", ["type": "steps"], scope: scope())
        XCTAssertNil(code(answer))
    }

    func testAMistakeIsToldBeforeTheUserIsAsked() async {
        let answer = await calls().call("daily", ["type": "steps", "days": 0], scope: scope())
        XCTAssertEqual(code(answer), "invalid_argument")
        XCTAssertTrue(store.questions.isEmpty)
    }

    func testStatusNeverAsks() async {
        let before = await calls().call("status", [:], scope: scope())
        XCTAssertEqual(
            before as NSDictionary,
            [
                "ok": true, "available": true, "consent": true, "read": ["steps": "not-asked", "sleep": "not-asked"],
                "write": ["weight": "not-asked"],
            ])
        XCTAssertTrue(store.questions.isEmpty)
        store.asked = true
        store.writing = .refused
        let after = await calls().call("status", [:], scope: scope())
        XCTAssertEqual(after["read"] as? [String: String], ["steps": "unknown", "sleep": "unknown"])
        XCTAssertEqual(after["write"] as? [String: String], ["weight": "refused"])
        store.failure = PlatformError(code: "unavailable", message: "")
        let restricted = await calls().call("status", [:], scope: scope())
        XCTAssertEqual(restricted["available"] as? Bool, false)
        XCTAssertEqual(restricted["reason"] as? String, "restricted")
    }

    func testRequestAnswersWhatTheUserSaid() async {
        store.writing = .refused
        let answer = await calls().call("request", [:], scope: scope())
        XCTAssertEqual(
            answer as NSDictionary,
            [
                "ok": true, "answered": true, "read": ["steps": "unknown", "sleep": "unknown"],
                "write": ["weight": "refused"],
            ])
    }

    func testDaysWithoutDataAreLeftOut() async {
        let answer = await calls().call("daily", ["type": "steps", "days": 3], scope: scope())
        XCTAssertEqual((answer["days"] as? [[String: Any]])?.compactMap { $0["sum"] as? Double }, [1, 2])
    }

    func testNightsComeFromTheRecordsOfSleep() async throws {
        let today = Calendar.current.startOfDay(for: now)
        store.records = [
            HealthSample(
                id: "a", start: today.addingTimeInterval(-3600), end: today.addingTimeInterval(6 * 3600),
                value: .sleep(.asleep), source: "Watch"),
            // The night before.
            HealthSample(
                id: "b", start: today.addingTimeInterval(-22 * 3600), end: today.addingTimeInterval(-20 * 3600),
                value: .sleep(.deep), source: "Watch"),
        ].sorted { $0.start < $1.start }
        let answer = await calls().call("daily", ["type": "sleep", "days": 2], scope: scope())
        let days = try XCTUnwrap(answer["days"] as? [[String: Any]])
        XCTAssertEqual(days.map { $0["asleep"] as? Int }, [120, 420])
        XCTAssertEqual(days.map { $0["deep"] as? Int }, [120, 0])
    }

    func testAnAppWritesInItsOwnName() async {
        let sample: [String: Any] = ["at": 1_799_999_000_000, "value": 71.5]
        let answer = await calls().call("write", ["type": "weight", "samples": [sample, sample]], scope: scope())
        XCTAssertEqual(answer["ids"] as? [String], ["new0", "new1"])
        XCTAssertEqual(store.written.map(\.app), ["garden"])
        XCTAssertEqual(store.written.first?.entries.map(\.value), [.number(71.5), .number(71.5)])
    }

    func testNothingIsWrittenWhereTheUserRefused() async {
        store.writing = .refused
        let sample: [String: Any] = ["at": 1_799_999_000_000, "value": 71.5]
        for (method, args) in [
            ("write", ["type": "weight", "samples": [sample]]), ("remove", ["type": "weight", "ids": ["a"]]),
        ] as [(String, [String: Any])] {
            let answer = await calls().call(method, args, scope: scope())
            XCTAssertEqual(code(answer), "not_allowed", method)
        }
        XCTAssertTrue(store.written.isEmpty)
    }

    func testAnAppThatAsksWithoutEndIsHeldBack() async {
        let calls = calls()
        for _ in 0..<HealthCalls.callsPerMinute {
            let answer = await calls.call("latest", ["type": "steps"], scope: scope())
            XCTAssertNil(code(answer))
        }
        let held = await calls.call("latest", ["type": "steps"], scope: scope())
        XCTAssertEqual(code(held), "busy")
        time = now.addingTimeInterval(60)
        let later = await calls.call("latest", ["type": "steps"], scope: scope())
        XCTAssertNil(code(later))
    }

    func testTheStoresOwnRefusalReachesTheApp() async {
        store.asked = true
        store.failure = PlatformError(code: "device_locked", message: "")
        let answer = await calls().call("latest", ["type": "steps"], scope: scope())
        XCTAssertEqual(code(answer), "device_locked")
    }
}
