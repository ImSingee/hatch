import XCTest

@testable import HatchAppCore

final class BackgroundTasksTests: XCTestCase {
    private struct Key: Decodable, Equatable {
        let instance: String
        let appId: String
        let name: String
    }
    /// As the fixtures write a record: absent failures are 0.
    private struct Task: Decodable {
        let record: BackgroundTaskRecord
        private enum Keys: CodingKey { case name, everyMinutes, registeredAt, startedAt, triedAt, failures, lastRun, previous }
        init(from decoder: Decoder) throws {
            let values = try decoder.container(keyedBy: Keys.self)
            var record = BackgroundTaskRecord(
                name: try values.decode(String.self, forKey: .name),
                everyMinutes: try values.decode(Int.self, forKey: .everyMinutes),
                registeredAt: try values.decode(Int.self, forKey: .registeredAt))
            record.startedAt = try values.decodeIfPresent(Int.self, forKey: .startedAt)
            record.triedAt = try values.decodeIfPresent(Int.self, forKey: .triedAt)
            record.failures = try values.decodeIfPresent(Int.self, forKey: .failures) ?? 0
            record.lastRun = try values.decodeIfPresent(BackgroundTaskRecord.Run.self, forKey: .lastRun)
            record.previous = try values.decodeIfPresent(BackgroundTaskRecord.Previous.self, forKey: .previous)
            self.record = record
        }
    }
    private struct Fixture: Decodable {
        struct Entry: Decodable {
            let instance: String
            let appId: String
            let task: Task
        }
        struct Next: Decodable {
            let name: String
            let now: Int
            let left: Int
            let tried: [Key]
            let skipping: [String]
            let entries: [Entry]
            let expected: Key?
            let wake: Int?
        }
        struct Started: Decodable {
            let before: Task
            let at: Int
            let expected: Task
        }
        struct Outcome: Decodable {
            let name: String
            let before: Task
            let startedAt: Int
            let endedAt: Int
            let outcome: BackgroundTaskOutcome
            let expected: Task
        }
        let next: [Next]
        let started: Started
        let outcomes: [Outcome]
        struct Merge: Decodable {
            struct Declared: Decodable {
                let name: String
                let everyMinutes: Int
            }
            let name: String
            let before: [Task]
            let declared: [Declared]
            let newDeployment: Bool
            let at: Int
            let expected: [Task]
        }
        let merge: [Merge]
    }

    private func fixture() throws -> Fixture {
        let file = URL(fileURLWithPath: #filePath).appendingPathComponent(
            "../../../../../fixtures/background-tasks/schedule.json"
        ).standardized
        return try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: file))
    }

    func testTheSharedScheduleCases() throws {
        let fixture = try fixture()
        XCTAssertFalse(fixture.next.isEmpty)
        for test in fixture.next {
            let entries = test.entries.map {
                BackgroundSchedule.Entry(instance: $0.instance, appId: $0.appId, task: $0.task.record)
            }
            let next = BackgroundSchedule.next(
                entries, now: test.now, left: test.left,
                tried: Set(test.tried.map { .init(instance: $0.instance, appId: $0.appId, name: $0.name) }),
                skipping: Set(test.skipping))
            XCTAssertEqual(
                next.map { Key(instance: $0.instance, appId: $0.appId, name: $0.task.name) }, test.expected, test.name)
            XCTAssertEqual(BackgroundSchedule.wake(entries, now: test.now), test.wake, test.name)
        }
        XCTAssertEqual(
            fixture.started.before.record.started(at: fixture.started.at), fixture.started.expected.record)
        for test in fixture.outcomes {
            XCTAssertEqual(
                test.before.record.finished(test.outcome, started: test.startedAt, ended: test.endedAt),
                test.expected.record, test.name)
        }
        for test in fixture.merge {
            XCTAssertEqual(
                BackgroundTaskRecord.merge(
                    test.before.map(\.record),
                    declared: test.declared.map { .init(name: $0.name, everyMinutes: $0.everyMinutes) },
                    newDeployment: test.newDeployment, now: test.at),
                test.expected.map(\.record), test.name)
        }
    }

    func testAnAppsListIsReadWholeOrRefused() throws {
        func read(_ tasks: Any) throws -> [BackgroundTaskDeclaration] {
            try BackgroundTaskDeclaration.read(["tasks": tasks])
        }
        func every(_ minutes: Any) -> [String: Any] { ["kind": "interval", "everyMinutes": minutes] }
        XCTAssertEqual(try read([[String: Any]]()), [])
        // A trigger from a newer SDK does not take the known one with it, and
        // a task with nothing but such triggers never runs here.
        XCTAssertEqual(
            try read([
                ["name": "outbox", "triggers": [["kind": "push"], every(60)]],
                ["name": "steps", "triggers": [["kind": "health", "types": ["steps"]]]],
            ]), [BackgroundTaskDeclaration(name: "outbox", everyMinutes: 60)])
        for wrong: Any in [
            "outbox", [["name": "outbox"]], [["name": "a b", "triggers": [every(60)]]],
            [["name": "", "triggers": [every(60)]]], [["name": "a", "triggers": [every(14)]]],
            [["name": "a", "triggers": [every(10081)]]], [["name": "a", "triggers": [every(15.5)]]],
            [["name": "a", "triggers": [every(true)]]], [["name": "a", "triggers": [[String: Any]()]]],
            [["name": "a", "triggers": [every(60)]], ["name": "a", "triggers": [every(60)]]],
            (0...8).map { ["name": "t\($0)", "triggers": [every(60)]] as [String: Any] },
        ] {
            XCTAssertThrowsError(try read(wrong), "\(wrong)") {
                XCTAssertEqual(($0 as? PlatformError)?.code, "invalid_argument")
            }
        }
    }
}
