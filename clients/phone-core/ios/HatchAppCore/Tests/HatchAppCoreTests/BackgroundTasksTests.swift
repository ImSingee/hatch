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
    private struct Declared: Decodable {
        let name: String
        let everyMinutes: Int
        var declaration: BackgroundTaskDeclaration { .init(name: name, everyMinutes: everyMinutes) }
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
            let name: String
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
        let started: [Started]
        let outcomes: [Outcome]
        struct Merge: Decodable {
            let name: String
            let before: [Task]
            let declared: [Declared]
            let newDeployment: Bool
            let at: Int
            let expected: [Task]
        }
        let merge: [Merge]
        /// What it expects; the call itself is read as the shell gets it.
        struct Set: Decodable {
            let name: String
            let expected: [Declared]?
        }
        let set: [Set]
    }

    private func fixture() throws -> Data {
        let file = URL(fileURLWithPath: #filePath).appendingPathComponent(
            "../../../../../fixtures/background-tasks/schedule.json"
        ).standardized
        return try Data(contentsOf: file)
    }

    func testTheSharedScheduleCases() throws {
        let data = try fixture()
        let fixture = try JSONDecoder().decode(Fixture.self, from: data)
        let raw = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let calls = try XCTUnwrap(raw["set"] as? [[String: Any]])
        XCTAssertFalse(fixture.next.isEmpty)
        for (test, call) in zip(fixture.set, calls) {
            let tasks = try XCTUnwrap(call["tasks"])
            do {
                let read = try BackgroundTaskDeclaration.read(["tasks": tasks])
                XCTAssertEqual(read, test.expected?.map(\.declaration), test.name)
            } catch {
                XCTAssertNil(test.expected, test.name)
                XCTAssertEqual((error as? PlatformError)?.code, "invalid_argument", test.name)
            }
        }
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
        for test in fixture.started {
            XCTAssertEqual(test.before.record.started(at: test.at), test.expected.record, test.name)
        }
        for test in fixture.outcomes {
            XCTAssertEqual(
                test.before.record.finished(test.outcome, started: test.startedAt, ended: test.endedAt),
                test.expected.record, test.name)
        }
        for test in fixture.merge {
            XCTAssertEqual(
                BackgroundTaskRecord.merge(
                    test.before.map(\.record),
                    declared: test.declared.map(\.declaration),
                    newDeployment: test.newDeployment, now: test.at),
                test.expected.map(\.record), test.name)
        }
    }
}
